// The one place a tab is closed, and the one place a close is undone.
//
// Every close — an agent's `tabs_close` and `tab_clip({ close: true })`, a
// digest's Close, Dedup (popup, full view, duplicate notice), Devour, an
// auto-close site rule, and the user's own row × and Close — comes through
// `closeTabs`, which writes it to the undo log as one batch before anything is
// removed and answers with the batch id that `undoClose` reverses. The
// invariants are the bridge's, now everyone's (docs/ENGINEERING.md §Undo
// invariants): each tab is paired with its entry before removal, a tab that
// cannot be recorded stays open, the batch is written before the removal and
// reconciled after, and `closed` always equals `entries.length`.
//
// The pairing rule is pure (`planClose`) and unit-tested; the rest touches
// `browser.*` and is live-only, like the bridge methods it was lifted from.

import type { ClosedTabEntry, UndoCloseResult } from "./bridge-protocol.js";
import { isZen } from "./browser-info.js";
import { zenStandIns } from "./dedup.js";
import { noteDigestUndo } from "./digest-store.js";
import type { NormalizeOpts } from "./normalize.js";
import { createTaskQueue } from "./serialize.js";
import {
  appendBatch,
  findBatch,
  parseUndoLog,
  retainEntries,
  UNDO_LOG_KEY,
  type CloseOrigin,
  type UndoBatch,
} from "./undo-log.js";

/**
 * What a log line may say about a caught error: its name, a closed set in
 * practice. Never its message, which an engine may write a tab's URL into.
 */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

/** Who is closing, written onto the batch. */
export interface CloseBy {
  origin: CloseOrigin;
  /** The digest whose Close this is. */
  digestId?: string;
}

export interface CloseOutcome {
  /** Tabs actually closed. Always `entries.length`. */
  closed: number;
  /** The batch `undoClose` reverses; null when nothing closed and nothing is logged. */
  batchId: string | null;
  entries: ClosedTabEntry[];
  /** Requested ids that no longer resolve. */
  missing: number[];
  /**
   * Left open before anything was attempted: no committed URL to record, or a
   * Zen stand-in (also listed in `standIns`).
   */
  skipped: number[];
  standIns: number[];
  /** Attempted, and the browser left them open. */
  refused: number[];
}

/**
 * Chrome reports `url: ""` until a navigation commits, parking the target in
 * the Chrome-only `pendingUrl`. A tab caught mid-load would otherwise look like
 * it has no address at all — missing from a listing and, worse, unrecordable in
 * the undo log, so closing it would be the one thing an undo cannot reverse.
 *
 * Gecko has no equivalent field: it reports `about:blank` for the same window
 * (verified on Zen 1.21.9b), so a tab closed mid-load is recorded as
 * about:blank and reopens blank. Nothing in the API exposes the pending target
 * there, so that stays a known limitation — narrow in practice, since closes act
 * on tabs that came from a listing and have long since committed.
 */
export function tabUrl(tab: browser.tabs.Tab): string | undefined {
  return tab.url || (tab as { pendingUrl?: string }).pendingUrl || undefined;
}

// `browser.tabs.query({})` with no filter is broken on Zen
// (zen-browser/desktop#11210), so "all windows" is assembled window by window.
export async function queryAllTabs(): Promise<browser.tabs.Tab[]> {
  const windows = await browser.windows.getAll();
  const perWindow = await Promise.all(
    windows.map(async (w) => (w.id === undefined ? [] : browser.tabs.query({ windowId: w.id }))),
  );
  return perWindow.flat();
}

/** What a tab needs to be put back, or null when it has no URL to reopen. */
export function toClosedEntry(tab: browser.tabs.Tab): ClosedTabEntry | null {
  const url = tabUrl(tab);
  if (!url) return null;
  return {
    url,
    title: tab.title ?? "",
    pinned: tab.pinned,
    windowId: tab.windowId ?? -1,
    index: tab.index,
    incognito: tab.incognito,
  };
}

export interface ClosePlan {
  closable: Array<{ id: number; entry: ClosedTabEntry }>;
  missing: number[];
  skipped: number[];
  standIns: number[];
}

/**
 * Pair each requested tab with its undo entry, or leave it standing.
 *
 * Paired rather than filtered, so a tab that cannot be recorded is left open
 * instead of being closed off the end of the undo log: a tab whose navigation
 * has not committed has no URL on either engine (`tabUrl` covers Chrome's
 * `pendingUrl`; nothing exposes Gecko's). A Zen stand-in is left standing too:
 * closing it closes the page it copies, which the log would record as
 * `about:blank`. Ids are deduplicated first — Chrome rejects a whole
 * `tabs.remove` on a repeated id (§Batch removal).
 */
export function planClose(
  requested: readonly number[],
  listing: readonly browser.tabs.Tab[],
  standIns: ReadonlySet<number>,
): ClosePlan {
  const byId = new Map<number, browser.tabs.Tab>();
  for (const tab of listing) if (tab.id !== undefined) byId.set(tab.id, tab);
  const plan: ClosePlan = { closable: [], missing: [], skipped: [], standIns: [] };
  for (const id of new Set(requested)) {
    const tab = byId.get(id);
    if (!tab) {
      plan.missing.push(id);
      continue;
    }
    const entry = standIns.has(id) ? null : toClosedEntry(tab);
    if (entry) plan.closable.push({ id, entry });
    else plan.skipped.push(id);
    if (standIns.has(id)) plan.standIns.push(id);
  }
  return plan;
}

/** The log as it stands. Read-only callers take no lock; writers read inside `withUndoLog`. */
export async function readUndoLog(): Promise<UndoBatch[]> {
  const stored = await browser.storage.local.get(UNDO_LOG_KEY);
  return parseUndoLog((stored as Record<string, unknown>)[UNDO_LOG_KEY]);
}

async function writeUndoLog(log: UndoBatch[]): Promise<void> {
  await browser.storage.local.set({ [UNDO_LOG_KEY]: log });
}

/**
 * Every read-modify-write of the undo log runs here, one at a time.
 *
 * `storage.local` has no compare-and-swap, so the read and the write are two
 * awaits with a gap between them, and closes arrive concurrently — bridge
 * requests are dispatched independently, several agent sessions may share one
 * browser, and the user can close a row while an agent is closing a batch. Two
 * closes interleaving there both read the same log, both append their own
 * batch, and the second write drops the first: those tabs are closed, the batch
 * is gone, and there is nothing to undo. That is the one guarantee the whole
 * close path is built on, so the log gets a lock rather than a hope.
 *
 * An undo holds it across its restores, not just its two critical sections.
 * Slower, but a close landing in the middle of a restore is genuinely ambiguous,
 * and it makes a double undo of one batch safe for free: the second caller
 * re-reads inside the lock and finds the batch already dropped or already
 * narrowed to what failed, instead of reopening everything twice.
 */
const withUndoLog = createTaskQueue();

async function recordClosed(entries: ClosedTabEntry[], by: CloseBy): Promise<string> {
  const batch: UndoBatch = {
    id: crypto.randomUUID(),
    closedAt: Date.now(),
    by: by.origin,
    ...(by.digestId !== undefined ? { digestId: by.digestId } : {}),
    entries,
  };
  return withUndoLog(async () => {
    await writeUndoLog(appendBatch(await readUndoLog(), batch));
    return batch.id;
  });
}

/**
 * Narrow a recorded batch to the tabs that actually closed, dropping it whole if
 * none did. The batch is written *before* `tabs.remove` — a crash mid-remove
 * must not lose the trail — so a removal the browser refuses leaves the log
 * describing a tab that is still open, and an Undo of it would reopen a
 * duplicate of a tab that never went anywhere.
 */
async function reconcileBatch(batchId: string, closed: readonly ClosedTabEntry[]): Promise<void> {
  await withUndoLog(async () => {
    await writeUndoLog(retainEntries(await readUndoLog(), batchId, closed));
  });
}

/**
 * Close tabs, and report which ids are actually gone afterwards.
 *
 * `tabs.remove(ids)` is not all-or-nothing. Chrome removes in order and rejects
 * the whole call at the first id that no longer resolves, leaving the tabs ahead
 * of it closed and the ones behind it open — a stale id takes that path, and
 * Chrome mints a new id every time it discards a tab (§Batch removal).
 *
 * So a rejection only demotes the fast path: every id is retried on its own, and
 * then the browser is asked which of them still exist. Absence is the signal
 * rather than the retry's own result — a tab the batch call already took rejects
 * the retry too, and dropping its entry would be the one close no undo could
 * reverse. Keeping an entry too many costs a duplicate tab on undo; losing one
 * costs a tab.
 */
async function removeTabs(ids: readonly number[]): Promise<Set<number>> {
  try {
    await browser.tabs.remove([...ids]);
    return new Set(ids);
  } catch (err) {
    console.warn("[tabglutton] batch close rejected; closing one at a time", errorName(err));
  }
  const removed = await Promise.allSettled(ids.map((id) => browser.tabs.remove(id)));
  const gone = new Set(ids.filter((_, i) => removed[i]?.status === "fulfilled"));
  const unsure = ids.filter((id) => !gone.has(id));
  const alive = await Promise.allSettled(unsure.map((id) => browser.tabs.get(id)));
  unsure.forEach((id, i) => {
    if (alive[i]?.status === "rejected") gone.add(id);
  });
  return gone;
}

/**
 * Up to this many ids are looked up one `tabs.get` each rather than through a
 * whole listing: a row × closes one tab, and listing every window of a
 * several-thousand-tab browser to record it would be most of the click's cost.
 * A triage batch closes by the hundred, where one listing is the cheaper read.
 */
const FEW_TABS = 16;

async function lookUp(ids: readonly number[]): Promise<browser.tabs.Tab[]> {
  const got = await Promise.allSettled(ids.map((id) => browser.tabs.get(id)));
  return got.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
}

/**
 * Close these tabs as one undoable batch. Never throws for a tab that could not
 * be closed — the outcome says which and why — only for a log that could not be
 * written, in which case nothing was closed.
 */
export async function closeTabs(requested: readonly number[], by: CloseBy): Promise<CloseOutcome> {
  const ids = [...new Set(requested)];
  // Zen's stand-ins can only be told apart against every window's tabs.
  const zen = await isZen();
  const listing = zen || ids.length > FEW_TABS ? await queryAllTabs() : await lookUp(ids);
  const plan = planClose(ids, listing, zen ? zenStandIns(listing) : new Set());
  const outcome: CloseOutcome = {
    closed: 0,
    batchId: null,
    entries: [],
    missing: plan.missing,
    skipped: plan.skipped,
    standIns: plan.standIns,
    refused: [],
  };
  if (plan.closable.length === 0) return outcome;

  // Record before removing: a crash mid-remove must not lose the trail.
  const batchId = await recordClosed(
    plan.closable.map((c) => c.entry),
    by,
  );
  const gone = await removeTabs(plan.closable.map((c) => c.id));
  const closed = plan.closable.filter((c) => gone.has(c.id));
  outcome.refused = plan.closable.filter((c) => !gone.has(c.id)).map((c) => c.id);
  if (outcome.refused.length > 0) {
    await reconcileBatch(
      batchId,
      closed.map((c) => c.entry),
    );
  }
  outcome.closed = closed.length;
  outcome.entries = closed.map((c) => c.entry);
  if (closed.length > 0) outcome.batchId = batchId;
  return outcome;
}

/**
 * Close one of the extension's own pages — the Obsidian launch shim, the
 * onboarding tab. Not a user's tab and nothing anyone would want back, so it is
 * the one close that is not logged.
 */
export async function closeOwnPage(tabId: number): Promise<void> {
  await browser.tabs.remove(tabId);
}

/** Where a fallback restore should land, and whether getting there already placed it. */
interface WindowHome {
  windowId: number;
  /**
   * The tab the window was opened with. `windows.create` always brings a tab of
   * its own, so a new window is seeded with the entry's URL rather than opened
   * blank — creating the restored tab separately would strand that blank one in
   * every undo unlucky enough to need a new window.
   */
  seededTabId?: number;
  seeded: boolean;
}

/**
 * The windows that exist at the moment an undo runs, indexed for restore
 * decisions. A recorded window id is not proof of anything on its own: the undo
 * log survives a browser restart, after which ids start over and the id we
 * stored may belong to a different window — possibly one of the other privacy
 * context. So placement is only trusted when a live window with that id shares
 * the tab's context.
 */
class LiveWindows {
  private readonly contexts = new Map<number, boolean>();
  private readonly preferred = new Map<boolean, number>();

  static async load(): Promise<LiveWindows> {
    return new LiveWindows(await browser.windows.getAll());
  }

  private constructor(windows: browser.windows.Window[]) {
    for (const w of windows) {
      if (w.id === undefined) continue;
      this.contexts.set(w.id, w.incognito);
      // The focused window is where a plain `tabs.create` would have landed, so
      // it is the natural home for a tab whose own window is gone.
      if (w.focused || !this.preferred.has(w.incognito)) this.preferred.set(w.incognito, w.id);
    }
  }

  matches(windowId: number, incognito: boolean): boolean {
    return this.contexts.get(windowId) === incognito;
  }

  /**
   * A window of this privacy context, opening one on `url` if the last was
   * closed. Only the first entry to need a new window is seeded by it; the rest
   * find it cached here and are created normally.
   */
  async windowFor(incognito: boolean, url: string): Promise<WindowHome> {
    const existing = this.preferred.get(incognito);
    if (existing !== undefined) return { windowId: existing, seeded: false };
    const created = await browser.windows.create({ incognito, url });
    if (created.id === undefined) {
      throw new Error(`Could not open a ${incognito ? "private" : "normal"} window.`);
    }
    this.preferred.set(incognito, created.id);
    const seededTabId = created.tabs?.[0]?.id;
    return {
      windowId: created.id,
      seeded: true,
      ...(seededTabId !== undefined ? { seededTabId } : {}),
    };
  }
}

/**
 * Recreate one closed tab. Position is best-effort — the original window may be
 * gone — but the privacy context is not. Closing the last tabs of a private
 * window takes the window with them, and reopening those URLs in a normal
 * window would put them into history and sync, so a private tab is only ever
 * restored into a private window. If none can be opened (the extension has no
 * private-browsing access), this throws and the entry stays in the undo log.
 */
async function restoreEntry(entry: ClosedTabEntry, windows: LiveWindows): Promise<void> {
  const incognito = entry.incognito ?? false;
  if (windows.matches(entry.windowId, incognito)) {
    try {
      await browser.tabs.create({
        url: entry.url,
        windowId: entry.windowId,
        index: entry.index,
        pinned: entry.pinned,
        active: false,
      });
      return;
    } catch (err) {
      // Window closing under us, or an index it will not take: reopen loose
      // rather than lose the tab. The error's name only: an engine's message
      // can quote the URL, and a closed tab's address never goes to a console.
      console.warn("[tabglutton] undo: could not place a tab in its window", errorName(err));
    }
  }
  const home = await windows.windowFor(incognito, entry.url);
  if (home.seeded) {
    // The window came up already showing this entry, so there is no tab left to
    // create — only the pinned state to reapply, which `windows.create` has no
    // way to express.
    if (entry.pinned && home.seededTabId !== undefined) {
      await browser.tabs.update(home.seededTabId, { pinned: true });
    }
    return;
  }
  // `pinned` survives even when the index and window cannot: a pinned tab
  // reopened as an ordinary one is a change the user never asked for and would
  // have to spot to fix.
  await browser.tabs.create({
    url: entry.url,
    windowId: home.windowId,
    pinned: entry.pinned,
    active: false,
  });
}

/**
 * Reopen a batch: the named one, whoever closed it, or with no id the newest
 * an agent closed (`findBatch`). Null when there is no such batch — already
 * undone, aged out of the log, or never there.
 */
export async function undoClose(
  batchId: string | undefined,
  opts: NormalizeOpts,
): Promise<UndoCloseResult | null> {
  // The whole undo runs under the log's lock, restores included — see
  // `withUndoLog`. Reading, restoring, and writing back are one transaction as
  // far as any concurrent close is concerned.
  const done = await withUndoLog(async () => {
    // Taken once the lock is held: a reopen the user made while this Undo was
    // still waiting on another close is theirs, not the Undo's.
    const startedAt = Date.now();
    const batch = findBatch(await readUndoLog(), batchId);
    if (!batch) return null;

    // Ascending index within each window: inserting a low index *after* a high
    // one shifts the tab already sitting there, so the batch would come back in
    // an order that does not match what was recorded.
    const ordered = [...batch.entries].sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    const windows = await LiveWindows.load();
    const failed: ClosedTabEntry[] = [];
    const reasons = new Set<string>();
    for (const entry of ordered) {
      try {
        await restoreEntry(entry, windows);
      } catch (err) {
        reasons.add(errorName(err));
        failed.push(entry);
      }
    }
    if (failed.length > 0) {
      console.warn(
        `[tabglutton] undo: ${failed.length} of ${ordered.length} tabs could not be reopened`,
        [...reasons].join(", "),
      );
    }

    // Only what actually came back leaves the log. Dropping a failed entry
    // would put the tab beyond every retry, which is the one thing undo exists
    // to prevent. Re-read rather than reusing the copy above: restoring is
    // slow, and the lock orders concurrent closes against us but does not stop
    // this process's own view from going stale across those awaits.
    await writeUndoLog(retainEntries(await readUndoLog(), batch.id, failed));
    const result: UndoCloseResult = {
      batchId: batch.id,
      restored: ordered.length - failed.length,
      failed: failed.length,
    };
    const restored = ordered.filter((entry) => !failed.includes(entry));
    return { result, batch, restored, startedAt };
  });
  if (!done) return null;
  // A digest's receipt counts Undo apart from pages the user reopened, so every
  // Undo is reported, whoever closed the batch. After the lock, so the digest
  // store's queue is never taken inside the undo log's.
  if (done.restored.length > 0) {
    await noteDigestUndo(done.batch, done.restored, done.startedAt, opts).catch((err) =>
      console.warn("[tabglutton] undo: could not tell the digests", errorName(err)),
    );
  }
  return done.result;
}
