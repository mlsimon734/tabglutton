// The digest model: what a stored digest is, how its items find their tabs,
// and what the panel may do with them. Pure, so the identity and exclusion
// rules are unit-testable; `digest-store.ts` owns the storage and the browser.
//
// A digest keeps three kinds of fact apart, because later work extends each
// separately: the agent's claims (`fate`, `reason`, `quote`), what the browser
// observed when the report arrived (`observed`, `anchor`), and what the user
// decided (`userFate`, `userLine`, the recorded actions). A fourth, `route`, is
// what Gullet wrote to disk for the item, recorded only from Gullet's own report.

import {
  asRecord,
  DIGEST_FATES,
  DIGEST_ROUTE_FAILURES,
  digestTopicProblem,
  DIGEST_UNREADABLE,
  fateHasLine,
  fromReadwiseItem,
  tabDomain,
  type DigestFate,
  isSaveServiceId,
  type DigestLineChange,
  type DigestLineItem,
  type DigestLineOutcome,
  type DigestLineResult,
  type DigestMirrorState,
  toHex,
  type DigestNoteItem,
  type DigestNoteSource,
  type DigestReportParams,
  type DigestReporter,
  type DigestRoute,
  type DigestRouteFailure,
  type SaveServiceId,
} from "./bridge-protocol.js";
import type { DigestReceipt } from "./digest-receipt.js";
import type { TabPosition } from "./move-to-top.js";
import { displayUrl, normalizeUrl, type NormalizeOpts } from "./normalize.js";
import { factsFor, type PageFacts } from "./page-facts.js";
import type { UndoBatch } from "./undo-log.js";

export const DIGESTS_KEY = "digests";
/**
 * 2: the route fates (0.5.5). 3: `readwise` became `read` (0.6.1). An older
 * store is migrated on read (`migrateV1Record`, `migrateReadwise`).
 */
export const DIGEST_STORE_VERSION = 3;
/**
 * A digest is useful for days, not months; history is the fate ledger's job
 * (#80). At the 200 KB parse cap this bounds the key near 2 MB.
 */
export const DIGEST_RETENTION = 10;
/** The popup's digest line and the view switch's badge stop announcing a digest this old. */
export const DIGEST_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Closes remembered per digest, newest first: three presses of Approve, which
 * records one per closing section. The undo log holds the truth.
 */
const CLOSE_HISTORY = 9;

/** The note a row moved into Note goes to until the user names one, when the agent gave no topic. */
export const DEFAULT_NOTE_TOPIC = "Inbox";

/** The user's own words for a row's line. A field left out is the agent's. */
export interface DigestUserLine {
  text?: string;
  topic?: string;
}

/** What the browser saw of the named tab when the report arrived. */
export interface DigestObserved {
  /** The named tab was open, on the item's page. */
  open: boolean;
}

export interface DigestItemRecord extends DigestNoteItem {
  /** The agent's `tabId`. Trusted only together with the URL. */
  tabIdHint: number;
  /**
   * The window and privacy context of the exact tab the report named, when it
   * was open on the item's URL. A URL-only fallback is confined to this window
   * and context; without an anchor there is no fallback at all.
   */
  anchor?: { windowId: number; incognito: boolean };
  observed: DigestObserved;
  /** The user moved the row. `effectiveFate` is this, else the agent's `fate`. */
  userFate?: DigestFate;
  /** What the user made of the line, kept while the row moves around. */
  userLine?: DigestUserLine;
  /**
   * The line Gullet wrote for this item, or why it could not. Absent: not
   * attempted. It vouches for the row only while it reads as the row does now
   * (`lineIsCurrent`).
   */
  route?: DigestRoute;
  /**
   * Lines Gullet was asked to write with no answer kept, so each may be on disk.
   * Recorded before the request goes out; a clear answer empties it.
   */
  lineTried?: DigestLineItem[];
}

/**
 * What one action did to one item. `moved`/`closed` are successes; the rest
 * say why an item was left alone, and every one of them leaves the tab as it was.
 */
export const DIGEST_ITEM_OUTCOMES = [
  "moved",
  "closed",
  "pinned",
  "active",
  "hidden",
  "in-group",
  "gone",
  "ambiguous",
  "changed",
  "failed",
  "no-line",
  "line-failed",
  "not-saved",
] as const;
export type DigestItemOutcome = (typeof DIGEST_ITEM_OUTCOMES)[number];

/**
 * Why a row's route holds it open whatever its tab is doing: a `note` or `read`
 * row whose line is not on disk as it reads now (`no-line`, or `line-failed`
 * once Gullet could not write it), and, when the user's reading goes to an app,
 * a `read` row the agent did not say it saved (`not-saved`).
 */
export type DigestGate = Extract<DigestItemOutcome, "no-line" | "line-failed" | "not-saved">;

export interface DigestActionRecord {
  /** Written before the browser is touched, so a lost write after it is recoverable. */
  startedAt: number;
  at?: number;
  /** The undo batch a close wrote. Undo state is read from the undo log, not from here. */
  batchId?: string;
  /** The section whose button this was. Absent on a version 1 close: the Close section. */
  fate?: DigestFate;
  /** Lines written by the same press. */
  wrote?: number;
  /** Pages the same press saved to an app. */
  saved?: number;
  outcomes: Array<{ index: number; outcome: DigestItemOutcome }>;
}

/** A Move to top, with where each moved tab sat before so Undo can put it back. */
export interface DigestMoveRecord extends DigestActionRecord {
  from: TabPosition[];
  /** Undo ran; the positions are spent. */
  undoneAt?: number;
}

/**
 * What the user did with a digest's closes afterwards, recorded as it happens so
 * a sitting measures itself; `digest-receipt.ts` reads it into the receipt. The
 * moves and the review time are already on the record (`userFate`, `openedAt`,
 * `closes`), so only the two facts nothing else holds are kept here.
 */
export interface DigestUse {
  /** Closed pages opened again within the watch window, once per item, never by Undo. */
  reopened: Array<{ index: number; at: number }>;
  /** Undos of this digest's closes: when, and which items they put back. */
  undone: Array<{ at: number; indexes: number[] }>;
}

export interface DigestRecord {
  id: string;
  receivedAt: number;
  reporter: DigestReporter;
  sitting: DigestNoteSource["sitting"];
  items: DigestItemRecord[];
  /** First render in the panel: the review's start, and "ready" becomes "not acted on". */
  openedAt?: number;
  /** The latest Move to top. */
  top?: DigestMoveRecord;
  /** Close actions, newest first. */
  closes: DigestActionRecord[];
  mirror: DigestMirrorState;
  use?: DigestUse;
  /**
   * The sitting ended: Approve ran, or a section's button left nothing to press.
   * The panel shows its end screen from then on, across reloads. An Undo, a
   * moved row or an edited line opens the digest again.
   */
  finishedAt?: number;
}

export interface DigestStore {
  v: typeof DIGEST_STORE_VERSION;
  digests: DigestRecord[];
}

/** The two bulk actions, by what they do to a tab. */
export type DigestAction = "top" | "close";

/**
 * What a section's button does: Track moves its tabs to the top and never
 * closes them; Read, Note and Close close theirs, behind the route gate;
 * Could not read has no button.
 */
export function sectionAction(fate: DigestFate): DigestAction | null {
  switch (fate) {
    case "track":
      return "top";
    case "read":
    case "note":
    case "close":
      return "close";
    case "could-not-read":
      return null;
  }
}

/**
 * What an item's line says until the user gives it words of their own. The agent's reason
 * argues for the fate the agent chose, so it is a line only where that fate has
 * one: on a row the user takes out of Close it says why to close the page, and
 * writing it would file the opposite of what they decided. Such a row's line
 * is its link alone.
 */
export function agentLineText(item: Pick<DigestNoteItem, "fate" | "reason">): string {
  return fateHasLine(item.fate) ? item.reason : "";
}

/** The line an item gets under `fate`, in the user's words where they gave any, or null. */
function lineUnder(
  item: DigestNoteItem,
  fate: DigestFate,
  user: DigestUserLine | undefined,
): DigestLineItem | null {
  if (!fateHasLine(fate)) return null;
  // Saved in an app, by the agent's account: a line would be a second copy.
  if (fate === "read" && item.savedTo !== undefined) return null;
  return {
    fate,
    url: item.url,
    title: item.title,
    reason: user?.text ?? agentLineText(item),
    ...(fate === "note" ? { topic: user?.topic ?? item.topic ?? DEFAULT_NOTE_TOPIC } : {}),
    ...(fate === "note" && item.try ? { try: true as const } : {}),
    ...(fate === "track" && item.due ? { due: item.due } : {}),
  };
}

/**
 * The line this row should have where it sits now, or null for one with none.
 * Whether a `read` row is offered its line depends on the user's setting too:
 * see `goesToApp`.
 */
export function wantedLine(
  item: DigestNoteItem & Pick<DigestItemRecord, "userFate" | "userLine" | "route">,
): DigestLineItem | null {
  const fate = effectiveFate(item);
  // In the app already, confirmed: there is nothing left to write.
  if (fate === "read" && item.route?.state === "saved") return null;
  return lineUnder(item, fate, item.userLine);
}

/** The line on disk, as it was written. One from before 0.6.0 is the agent's own. */
function writtenLine(item: DigestItemRecord): DigestLineItem | null {
  if (item.route?.state !== "written") return null;
  return item.route.wrote ?? lineUnder(item, item.fate, undefined);
}

function sameLine(a: DigestLineItem, b: DigestLineItem): boolean {
  const keys = ["fate", "url", "title", "reason", "topic", "try", "due"] as const;
  return keys.every((k) => a[k] === b[k]);
}

/** Whether the row's line is on disk reading exactly as the row does. */
export function lineIsCurrent(item: DigestItemRecord): boolean {
  const want = wantedLine(item);
  const written = writtenLine(item);
  if (want === null || written === null) return false;
  if (sameLine(want, written)) return true;
  // Approved before 0.6.2, when a row taken out of Close still brought the agent's
  // words: that line is what the user approved, and it stays as it is.
  const { reason } = item;
  return want.reason === "" && !item.userLine && sameLine({ ...want, reason }, written);
}

/**
 * Whether this row waits for the agent to save it rather than for a line:
 * `readingApp` is the user's setting, empty for the reading note. A row that
 * already has a line keeps it when the setting changes.
 */
function goesToApp(item: DigestItemRecord, readingApp: string): boolean {
  const kept = item.route?.state === "written" || item.route?.state === "saved";
  return effectiveFate(item) === "read" && readingApp !== "" && !kept;
}

/**
 * Why the row's route holds it open in the section it sits in, or null. Pure
 * and per row: a `note` row closes only once its line is on disk as the user
 * approved it, whoever put the row in Note. A `read` row closes on the agent's
 * `savedTo`, on the app's own confirmation to Gullet, or as a `note` row does
 * when the user's reading goes to a note.
 */
export function routeGate(item: DigestItemRecord, readingApp: string): DigestGate | null {
  const fate = effectiveFate(item);
  if (fate === "read") {
    if (item.savedTo !== undefined || item.route?.state === "saved") return null;
    if (goesToApp(item, readingApp)) return "not-saved";
  }
  if (fate === "note" || fate === "read") {
    if (lineIsCurrent(item)) return null;
    const route = item.route;
    const failed =
      route?.state === "failed" || (route?.state === "written" && route.problem !== undefined);
    return failed ? "line-failed" : "no-line";
  }
  return null;
}

/** The file holding a line for a section the user has since moved the row out of, or null. */
export function lineLeftBehind(item: DigestItemRecord): string | null {
  if (item.route?.state !== "written") return null;
  return wantedLine(item) === null ? item.route.file : null;
}

/** Everything of this item's that may be on disk: what was written, and what was tried. */
function linesOnDisk(item: DigestItemRecord): DigestLineItem[] {
  const written = writtenLine(item);
  return [...(written ? [written] : []), ...(item.lineTried ?? [])];
}

/** The change that brings one row's line to what it reads now, or null when it is there. */
export function lineToWrite(item: DigestItemRecord, index: number): DigestLineChange | null {
  const want = wantedLine(item);
  if (want === null || lineIsCurrent(item)) return null;
  return { index, want, was: linesOnDisk(item) };
}

/**
 * The change that takes out a line its row has left: moved to a section with no
 * line, or from Note to Track or back. The new section's line still waits for
 * the user's approval. Null when nothing of the row's can be on disk.
 */
export function lineToRemove(item: DigestItemRecord, index: number): DigestLineChange | null {
  const was = linesOnDisk(item);
  const fate = effectiveFate(item);
  return was.length > 0 && was.every((line) => line.fate !== fate)
    ? { index, want: null, was }
    : null;
}

const LINES_TRIED = 4;

/** Note, before a request goes out, that these lines may reach the disk. */
export function withLinesTried(
  record: DigestRecord,
  changes: readonly DigestLineChange[],
): DigestRecord {
  const items = record.items.map((item, index) => {
    const want = changes.find((c) => c.index === index)?.want;
    if (!want) return item;
    const tried = (item.lineTried ?? []).filter((line) => !sameLine(line, want));
    return { ...item, lineTried: [want, ...tried].slice(0, LINES_TRIED) };
  });
  return { ...record, items };
}

/** Failures that mean the request was never sent, so nothing new can be on disk. */
const NEVER_SENT: ReadonlySet<DigestRouteFailure> = new Set(["bridge-off", "offline", "outdated"]);

/**
 * Record what became of `changes`. A change with no result is `no-answer`. A
 * failure never unwrites a line: it is kept beside it as `problem`.
 */
export function withLineResults(
  record: DigestRecord,
  changes: readonly DigestLineChange[],
  results: readonly DigestLineResult[],
  at: number,
): DigestRecord {
  const items = record.items.map((item, index): DigestItemRecord => {
    const change = changes.find((c) => c.index === index);
    if (!change) return item;
    const result = results.find((r) => r.index === index);
    const { route, lineTried, ...rest } = item;
    if (result?.state === "removed") return rest;
    if (result?.state === "saved" && change.want) {
      const { service, noted } = result;
      return { ...rest, route: { state: "saved", service, noted, at } };
    }
    if (result?.state === "written" && change.want) {
      const created = result.created ? { created: true as const } : {};
      const wrote = change.want;
      return { ...rest, route: { state: "written", file: result.file, ...created, at, wrote } };
    }
    const reason = result?.state === "failed" ? result.reason : "no-answer";
    const tried = NEVER_SENT.has(reason)
      ? change.was.filter((w) => !isWritten(item, w))
      : lineTried;
    return {
      ...rest,
      ...(tried && tried.length > 0 ? { lineTried: tried } : {}),
      ...(route?.state === "written"
        ? // A line that would not leave its old note is only worth a word on a row
          // that has none of its own now; on another, the new line is what counts.
          { route: change.want || lineLeftBehind(item) ? { ...route, problem: reason } : route }
        : change.want
          ? { route: { state: "failed", reason, at } }
          : {}),
    };
  });
  return { ...record, items };
}

function isWritten(item: DigestItemRecord, line: DigestLineItem): boolean {
  const written = writtenLine(item);
  return written !== null && sameLine(written, line);
}

/** An item whose last failure no longer describes it: the row moved, or its line changed. */
export function withoutLineFailure(item: DigestItemRecord): DigestItemRecord {
  const { route, ...rest } = item;
  if (route?.state === "failed") return rest;
  if (route?.state !== "written" || route.problem === undefined) return item;
  const { problem: _spent, ...kept } = route;
  return { ...rest, route: kept };
}

/**
 * Record the lines a Gullet before 0.6.0 wrote for the agent's fates. This
 * extension never asks for one, so it only hears of a line already written.
 */
export function withRoutes(
  record: DigestRecord,
  lines: readonly DigestLineOutcome[],
  at: number,
): DigestRecord {
  const items = record.items.map((item, index) => {
    const line = lines.find((l) => l.index === index);
    if (!line || !fateHasLine(item.fate)) return item;
    // A written line is the fact; a later failure to re-find it (a retry
    // against a moved vault) does not unwrite it.
    if (item.route?.state === "written") return item;
    const route: DigestRoute =
      line.state === "written"
        ? { state: "written", file: line.file, ...(line.created ? { created: true } : {}), at }
        : { state: "failed", reason: line.reason, at };
    return { ...item, route };
  });
  return { ...record, items };
}

export function effectiveFate(item: Pick<DigestItemRecord, "fate" | "userFate">): DigestFate {
  return item.userFate ?? item.fate;
}

// --- identity ---------------------------------------------------------------

/**
 * The slice of a live tab identity needs. `url` is the **committed** URL only
 * (`tab.url`), never Chrome's `pendingUrl`: a tab still navigating is not yet
 * on any page, so it matches nothing rather than being guessed at.
 */
export interface LiveTab {
  id: number;
  url: string;
  windowId: number;
  incognito: boolean;
  pinned: boolean;
  active: boolean;
  hidden: boolean;
  /** In a tab group. Moving it to the top would take it out of its group. */
  grouped?: boolean;
  lastAccessed?: number;
  favIconUrl?: string;
}

export type DigestResolution =
  | { kind: "exact" | "fallback"; tab: LiveTab }
  | { kind: "gone" }
  | { kind: "ambiguous" };

function urlKey(url: string, opts: NormalizeOpts): string | null {
  return url ? normalizeUrl(url, opts) : null;
}

/**
 * Find each item's tab, or refuse. Never picks by recency, and never lets two
 * items claim one tab.
 *
 * 1. **Exact**: the hinted id is live and its committed URL normalizes to the
 *    item's. Normalized rather than raw because the agent saw Gullet's
 *    shortened URL (tracking params and `www.` dropped), which is the same cut.
 * 2. **Fallback**: otherwise, exactly as many unclaimed live tabs on that URL in
 *    the anchored window and privacy context as items still looking for one,
 *    paired in order — the Chrome-discard shape, where the tab stayed put and
 *    its id changed, and an Undo that reopened every copy of a page.
 * 3. **Ambiguous**: any other count, candidates only outside the anchored
 *    window, or candidates with no anchor to confine them. The item is refused
 *    and nothing is done to it.
 * 4. **Gone**: no live tab on that URL at all (closed, navigated away, or — on
 *    Zen — in another workspace, which `tabs.query` does not return).
 */
export function resolveDigestItems(
  items: ReadonlyArray<Pick<DigestItemRecord, "url" | "tabIdHint" | "anchor">>,
  live: readonly LiveTab[],
  opts: NormalizeOpts,
): DigestResolution[] {
  const byId = new Map(live.map((tab) => [tab.id, tab] as const));
  const byKey = new Map<string, LiveTab[]>();
  for (const tab of live) {
    const key = urlKey(tab.url, opts);
    if (key === null) continue;
    const list = byKey.get(key);
    if (list) list.push(tab);
    else byKey.set(key, [tab]);
  }

  const keys = items.map((item) => urlKey(item.url, opts));
  const out: Array<DigestResolution | null> = items.map((item, i) => {
    const tab = byId.get(item.tabIdHint);
    const key = keys[i];
    return tab && key !== null && urlKey(tab.url, opts) === key ? { kind: "exact", tab } : null;
  });
  const claimed = new Set<number>();
  for (const r of out) if (r && r.kind === "exact") claimed.add(r.tab.id);

  // The items still looking for a tab, by the page and the place they look in.
  const place = (key: string | null, at: DigestItemRecord["anchor"]): string | null =>
    key !== null && at ? JSON.stringify([key, at.windowId, at.incognito]) : null;
  const looking = new Map<string, number[]>();
  items.forEach((item, i) => {
    const spot = out[i] ? null : place(keys[i] ?? null, item.anchor);
    if (spot !== null) looking.set(spot, [...(looking.get(spot) ?? []), i]);
  });

  return items.map((item, i) => {
    const exact = out[i];
    if (exact) return exact;
    const key = keys[i] ?? null;
    const candidates = key === null ? [] : (byKey.get(key) ?? []);
    if (candidates.length === 0) return { kind: "gone" };
    const anchor = item.anchor;
    const peers = looking.get(place(key, anchor) ?? "") ?? [];
    const free = candidates.filter(
      (tab) =>
        tab.windowId === anchor?.windowId &&
        tab.incognito === anchor.incognito &&
        !claimed.has(tab.id),
    );
    const tab = free.length === peers.length ? free[peers.indexOf(i)] : undefined;
    return tab ? { kind: "fallback", tab } : { kind: "ambiguous" };
  });
}

/**
 * The browser's side of a report, taken as it arrives: which named tabs were
 * really open on their pages, where, and when the user last looked at them.
 * Exact matches only — the agent named a tab, and this records whether that
 * tab was what it said. `unmatched` goes back to the agent as information,
 * never as a refusal.
 */
export function observeReport(
  items: DigestReportParams["items"],
  live: readonly LiveTab[],
  opts: NormalizeOpts,
): {
  items: DigestItemRecord[];
  unmatched: number[];
  firstAccessed?: number;
  lastAccessed?: number;
} {
  const byId = new Map(live.map((tab) => [tab.id, tab] as const));
  const unmatched: number[] = [];
  let first: number | undefined;
  let last: number | undefined;
  const records = items.map((item, index): DigestItemRecord => {
    const { tabId, ...rest } = item;
    const tab = byId.get(tabId);
    const key = urlKey(item.url, opts);
    const exact = tab !== undefined && key !== null && urlKey(tab.url, opts) === key;
    // A listing clips a long URL, and the agent hands it back as it saw it. For
    // the tab it named, and only that one, the clipped form is recognised and
    // the stored URL becomes the tab's own, so matching, fallback, and Show all
    // work from the whole address afterwards.
    const clipped =
      !exact && tab !== undefined && item.url.endsWith("…") && displayUrl(tab.url) === item.url;
    if (!tab || !(exact || clipped)) {
      unmatched.push(index);
      return { ...rest, tabIdHint: tabId, observed: { open: false } };
    }
    const claims = clipped ? { ...rest, url: tab.url } : rest;
    const seen = tab.lastAccessed;
    if (seen !== undefined && seen > 0) {
      first = first === undefined ? seen : Math.min(first, seen);
      last = last === undefined ? seen : Math.max(last, seen);
    }
    return {
      ...claims,
      tabIdHint: tabId,
      anchor: { windowId: tab.windowId, incognito: tab.incognito },
      observed: { open: true },
    };
  });
  return {
    items: records,
    unmatched,
    ...(first !== undefined ? { firstAccessed: first } : {}),
    ...(last !== undefined ? { lastAccessed: last } : {}),
  };
}

// --- actions ----------------------------------------------------------------

export interface DigestTarget {
  index: number;
  tabId: number;
  windowId: number;
  /** The committed URL at planning time, re-checked right before acting. */
  url: string;
}

export interface DigestPlan {
  targets: DigestTarget[];
  skipped: Array<{ index: number; outcome: DigestItemOutcome }>;
}

/**
 * Why a resolved tab is left alone by this action, or null when it may be
 * acted on. Pinned tabs never (they already lead the list, and the skill never
 * makes them candidates); active tabs are not closed out from under the user;
 * Firefox-hidden tabs are not moved, which is unmeasured; a tab in a tab group
 * is not moved, because moving it out of the group's span ungroups it.
 */
export function exclusionFor(
  tab: Pick<LiveTab, "pinned" | "active" | "hidden" | "grouped">,
  action: DigestAction,
): DigestItemOutcome | null {
  if (tab.pinned) return "pinned";
  if (action === "close" && tab.active) return "active";
  if (action === "top" && tab.hidden) return "hidden";
  if (action === "top" && tab.grouped) return "in-group";
  return null;
}

/**
 * Plan one section's action against a fresh listing. The plan is what the
 * button reported. A row its route holds open is skipped with the gate's
 * reason before its tab is looked for.
 */
export function planDigestAction(
  record: Pick<DigestRecord, "items">,
  fate: DigestFate,
  live: readonly LiveTab[],
  opts: NormalizeOpts,
  readingApp: string,
): DigestPlan {
  const plan: DigestPlan = { targets: [], skipped: [] };
  const action = sectionAction(fate);
  if (action === null) return plan;
  const resolutions = resolveDigestItems(record.items, live, opts);
  record.items.forEach((item, index) => {
    if (effectiveFate(item) !== fate) return;
    const gate = routeGate(item, readingApp);
    if (gate) {
      plan.skipped.push({ index, outcome: gate });
      return;
    }
    const r = resolutions[index];
    if (!r || r.kind === "gone" || r.kind === "ambiguous") {
      plan.skipped.push({ index, outcome: r?.kind ?? "gone" });
      return;
    }
    const excluded = exclusionFor(r.tab, action);
    if (excluded) {
      plan.skipped.push({ index, outcome: excluded });
      return;
    }
    plan.targets.push({ index, tabId: r.tab.id, windowId: r.tab.windowId, url: r.tab.url });
  });
  return plan;
}

/**
 * The last look before acting. The tab must still be on the page it was
 * planned on and still clear of every exclusion; anything else is `changed`
 * (or the exclusion it now hits), and it is left alone.
 */
export function recheckTarget(
  target: DigestTarget,
  fresh: LiveTab | null,
  action: DigestAction,
  opts: NormalizeOpts,
): DigestItemOutcome | null {
  if (!fresh) return "gone";
  const planned = urlKey(target.url, opts);
  if (planned === null || urlKey(fresh.url, opts) !== planned) return "changed";
  return exclusionFor(fresh, action);
}

// --- close / undo state -------------------------------------------------------

/**
 * The undo batch a close wrote, found in the undo log. By id when the digest
 * recorded one; otherwise, only while the record is still the bare intent (the
 * write after the close was lost), as the earliest batch the close itself
 * recorded as this digest's. The undo log is the only authority on what is
 * still restorable.
 */
export function findCloseBatch(
  record: Pick<DigestRecord, "id">,
  close: DigestActionRecord,
  log: readonly UndoBatch[],
): UndoBatch | null {
  if (close.batchId !== undefined) return log.find((b) => b.id === close.batchId) ?? null;
  // A finished record without a batch closed nothing; only the intent record,
  // whose follow-up write was lost, is looked for.
  if (close.at !== undefined) return null;
  const matches = log.filter((b) => b.digestId === record.id && b.closedAt >= close.startedAt);
  return matches.reduce<UndoBatch | null>(
    (best, b) => (best === null || b.closedAt < best.closedAt ? b : best),
    null,
  );
}

export interface DigestUndoState {
  batchId: string;
  /** The sections it closed: one for a section's own button, several for Approve. */
  fates: DigestFate[];
  /** Entries of the batch the undo log still holds, so Undo can still reopen. */
  restorable: number;
}

/** The newest close batch that still has anything to reopen, or null. */
export function digestUndoState(
  record: Pick<DigestRecord, "id" | "closes">,
  log: readonly UndoBatch[],
): DigestUndoState | null {
  for (const close of record.closes) {
    const batch = findCloseBatch(record, close, log);
    if (batch && batch.entries.length > 0) {
      const same = record.closes.filter((c) => findCloseBatch(record, c, [batch]) !== null);
      return {
        batchId: batch.id,
        fates: same.map((c) => c.fate ?? "close"),
        restorable: batch.entries.length,
      };
    }
  }
  return null;
}

/**
 * Everything of this digest's that Undo can still take back, latest first: its close
 * batches by id, and `"move"` for the latest Move to top. The end screen counts all
 * of it, so its Undo takes all of it, and only in reverse does each step find the
 * row of tabs it left. A move made by the same press as a close came after it.
 */
export function undoableSteps(
  record: Pick<DigestRecord, "id" | "closes" | "top">,
  log: readonly UndoBatch[],
): string[] {
  const at = new Map<string, number>();
  const top = record.top;
  if (top && moveUndoState(record) !== null) at.set("move", top.startedAt);
  for (const close of record.closes) {
    const batch = findCloseBatch(record, close, log);
    if (batch && batch.entries.length > 0 && !at.has(batch.id)) at.set(batch.id, close.startedAt);
  }
  return [...at].sort((a, b) => b[1] - a[1]).map(([step]) => step);
}

/**
 * Rows whose tab a close took, while they sit in the section that closed them and no
 * Undo has given the tab back. What was approved for such a row is done. A tab on its
 * page now is one the user opened since, or a copy the digest never named, and
 * nothing here may close it.
 */
export function takenRows(record: Pick<DigestRecord, "items" | "closes" | "use">): Set<number> {
  const taken = new Set<number>();
  const seen = new Set<number>();
  for (const { startedAt, fate = "close", outcomes } of record.closes) {
    for (const { index, outcome } of outcomes) {
      if (outcome !== "closed" || seen.has(index)) continue;
      seen.add(index);
      const back = record.use?.undone.some((u) => u.at >= startedAt && u.indexes.includes(index));
      const item = record.items[index];
      if (item && !back && effectiveFate(item) === fate) taken.add(index);
    }
  }
  return taken;
}

/** The digest open for review again: the user took something back, or changed a row. */
export function reopened(record: DigestRecord): DigestRecord {
  const { finishedAt: _ended, ...rest } = record;
  return rest;
}

/**
 * Record a close, keeping the close history short. A finished close with no
 * batch took nothing and only says why; it is the first to go, so repeated
 * presses on a section the route gate holds never push out a close whose Undo
 * and receipt still depend on it.
 */
export function withClose(record: DigestRecord, entry: DigestActionRecord): DigestRecord {
  // Approve writes one entry per section with one `startedAt`.
  const same = (c: DigestActionRecord): boolean =>
    c.startedAt === entry.startedAt && c.fate === entry.fate;
  const closes = [entry, ...record.closes.filter((c) => !same(c))];
  while (closes.length > CLOSE_HISTORY) {
    let drop = closes.length - 1;
    for (let i = closes.length - 1; i > 0; i--) {
      const c = closes[i]!;
      if (c.at !== undefined && c.batchId === undefined) {
        drop = i;
        break;
      }
    }
    closes.splice(drop, 1);
  }
  return { ...record, closes };
}

/** How many tabs the latest Move to top can still put back, or null. */
export function moveUndoState(record: Pick<DigestRecord, "top">): number | null {
  const top = record.top;
  if (!top || top.undoneAt !== undefined || top.from.length === 0) return null;
  return top.from.length;
}

// --- ids, retention, parsing ---------------------------------------------------

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const obj = asRecord(value);
  if (!obj) return value;
  return Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, canonical(obj[k])]),
  );
}

/**
 * A content hash of the report, less the reporter. A report re-sent after a
 * timeout is the same digest, so it is stored once and mirrored once.
 */
export async function digestId(params: DigestReportParams): Promise<string> {
  const { reporter: _reporter, ...content } = params;
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(content)));
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).slice(0, 32);
}

/** Newest first, capped. */
export function retainDigests(
  list: readonly DigestRecord[],
  max: number = DIGEST_RETENTION,
): DigestRecord[] {
  return [...list].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, Math.max(0, max));
}

export function noteSourceFor(record: DigestRecord): DigestNoteSource {
  return {
    id: record.id,
    receivedAt: record.receivedAt,
    reporter: record.reporter,
    sitting: record.sitting,
    items: record.items.map(
      ({
        tabIdHint: _t,
        anchor: _a,
        observed: _o,
        userFate: _u,
        userLine: _l,
        route: _r,
        lineTried: _d,
        ...claims
      }) => claims,
    ),
  };
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optStr = (v: unknown): boolean => v === undefined || isStr(v);
const optNum = (v: unknown): boolean => v === undefined || isNum(v);
const isFate = (v: unknown): v is DigestFate =>
  isStr(v) && (DIGEST_FATES as readonly string[]).includes(v);
const isRouteFailure = (v: unknown): v is DigestRouteFailure =>
  isStr(v) && (DIGEST_ROUTE_FAILURES as readonly string[]).includes(v);

const isTopic = (v: unknown): boolean => isStr(v) && digestTopicProblem(v) === null;

function isLine(value: unknown): value is DigestLineItem {
  const o = asRecord(value);
  return (
    o !== null &&
    (o.fate === "note"
      ? isTopic(o.topic)
      : (o.fate === "track" || o.fate === "read") && o.topic === undefined) &&
    isStr(o.url) &&
    isStr(o.title) &&
    isStr(o.reason) &&
    (o.try === undefined || o.try === true) &&
    optStr(o.due)
  );
}

function isUserLine(value: unknown): value is DigestUserLine {
  const o = asRecord(value);
  return o !== null && optStr(o.text) && (o.topic === undefined || isTopic(o.topic));
}

function isRoute(value: unknown): value is DigestRoute {
  const o = asRecord(value);
  if (!o || !isNum(o.at)) return false;
  if (o.state === "written")
    return (
      isStr(o.file) &&
      (o.created === undefined || o.created === true) &&
      (o.wrote === undefined || isLine(o.wrote)) &&
      (o.problem === undefined || isRouteFailure(o.problem))
    );
  if (o.state === "saved") return isSaveServiceId(o.service) && typeof o.noted === "boolean";
  return o.state === "failed" && isRouteFailure(o.reason);
}

function isItem(value: unknown): value is DigestItemRecord {
  const o = asRecord(value);
  if (!o) return false;
  const observed = asRecord(o.observed);
  const anchor = o.anchor === undefined ? null : asRecord(o.anchor);
  return (
    isStr(o.url) &&
    isStr(o.title) &&
    isFate(o.fate) &&
    isStr(o.reason) &&
    optStr(o.quote) &&
    optStr(o.interest) &&
    optStr(o.link) &&
    (o.unreadable === undefined ||
      (isStr(o.unreadable) && (DIGEST_UNREADABLE as readonly string[]).includes(o.unreadable))) &&
    isNum(o.tabIdHint) &&
    (o.userFate === undefined || isFate(o.userFate)) &&
    (o.topic === undefined || (isStr(o.topic) && digestTopicProblem(o.topic) === null)) &&
    (o.try === undefined || o.try === true) &&
    optStr(o.due) &&
    optStr(o.savedTo) &&
    (o.userLine === undefined || isUserLine(o.userLine)) &&
    (o.route === undefined || isRoute(o.route)) &&
    (o.lineTried === undefined || (Array.isArray(o.lineTried) && o.lineTried.every(isLine))) &&
    observed !== null &&
    typeof observed.open === "boolean" &&
    (o.anchor === undefined ||
      (anchor !== null && isNum(anchor.windowId) && typeof anchor.incognito === "boolean"))
  );
}

function isAction(value: unknown): value is DigestActionRecord {
  const o = asRecord(value);
  return (
    o !== null &&
    isNum(o.startedAt) &&
    optNum(o.at) &&
    optStr(o.batchId) &&
    (o.fate === undefined || isFate(o.fate)) &&
    optNum(o.wrote) &&
    optNum(o.saved) &&
    Array.isArray(o.outcomes) &&
    o.outcomes.every((x) => {
      const r = asRecord(x);
      return (
        r !== null &&
        isNum(r.index) &&
        (DIGEST_ITEM_OUTCOMES as readonly unknown[]).includes(r.outcome)
      );
    })
  );
}

function isMove(value: unknown): value is DigestMoveRecord {
  const o = asRecord(value);
  return (
    o !== null &&
    isAction(value) &&
    optNum(o.undoneAt) &&
    Array.isArray(o.from) &&
    o.from.every((x) => {
      const r = asRecord(x);
      return r !== null && isNum(r.tabId) && isNum(r.windowId) && isNum(r.index);
    })
  );
}

function isUse(value: unknown): value is DigestUse {
  const o = asRecord(value);
  return (
    o !== null &&
    Array.isArray(o.reopened) &&
    o.reopened.every((x) => {
      const r = asRecord(x);
      return r !== null && isNum(r.index) && isNum(r.at);
    }) &&
    Array.isArray(o.undone) &&
    o.undone.every((x) => {
      const r = asRecord(x);
      return r !== null && isNum(r.at) && Array.isArray(r.indexes) && r.indexes.every(isNum);
    })
  );
}

function isMirror(value: unknown): value is DigestMirrorState {
  const o = asRecord(value);
  if (!o) return false;
  switch (o.state) {
    case "pending":
      return true;
    case "written":
      return isStr(o.file) && isNum(o.at);
    case "failed":
      return isStr(o.reason) && isNum(o.at);
    case "off":
      return isNum(o.at);
    default:
      return false;
  }
}

function isRecord(value: unknown): value is DigestRecord {
  const o = asRecord(value);
  if (!o) return false;
  const sitting = asRecord(o.sitting);
  const reporter = asRecord(o.reporter);
  return (
    isStr(o.id) &&
    isNum(o.receivedAt) &&
    reporter !== null &&
    optStr(reporter.client) &&
    optStr(reporter.clientVersion) &&
    optStr(reporter.gullet) &&
    sitting !== null &&
    optStr(sitting.label) &&
    Array.isArray(sitting.sources) &&
    sitting.sources.every(isStr) &&
    optNum(sitting.firstAccessed) &&
    optNum(sitting.lastAccessed) &&
    Array.isArray(o.items) &&
    o.items.length > 0 &&
    o.items.every(isItem) &&
    optNum(o.openedAt) &&
    (o.top === undefined || isMove(o.top)) &&
    Array.isArray(o.closes) &&
    o.closes.every(isAction) &&
    isMirror(o.mirror) &&
    (o.use === undefined || isUse(o.use)) &&
    optNum(o.finishedAt)
  );
}

/**
 * A version 1 fate in version 2's terms: the shortlist (`worth-it`) is what is
 * tracked, reference (`file`) is what gets a note. A migrated `note` row has no
 * line, so the route gate keeps it open.
 */
export function migrateV1Fate(fate: unknown): unknown {
  return fate === "worth-it" ? "track" : fate === "file" ? "note" : fate;
}

function migrateV1Record(value: unknown): unknown {
  const o = asRecord(value);
  if (!o || !Array.isArray(o.items)) return value;
  return {
    ...o,
    items: o.items.map((raw) => {
      const item = asRecord(raw);
      if (!item) return raw;
      const { userFate, ...rest } = item;
      return {
        ...rest,
        fate: migrateV1Fate(item.fate),
        ...(userFate === undefined ? {} : { userFate: migrateV1Fate(userFate) }),
      };
    }),
  };
}

/** A version 2 record in version 3's words. Lines were only ever `note` or `track` then. */
function migrateReadwise(value: unknown): unknown {
  const o = asRecord(value);
  if (!o || !Array.isArray(o.items)) return value;
  const renamed = <T>(raw: T, key: string): T => {
    const it = asRecord(raw);
    return it?.[key] === "readwise" ? ({ ...it, [key]: "read" } as T) : raw;
  };
  return {
    ...o,
    items: o.items.map((raw) => renamed(fromReadwiseItem(raw), "userFate")),
    ...(Array.isArray(o.closes) ? { closes: o.closes.map((c) => renamed(c, "fate")) } : {}),
  };
}

/**
 * Storage is user-editable and survives upgrades, so every field is checked.
 * A record that fails is dropped whole rather than half-trusted. Versions 1 and
 * 2 are migrated; any other unknown version yields nothing, and
 * says which version it was — never what was in it.
 */
export function parseDigestStore(raw: unknown): {
  digests: DigestRecord[];
  unknownVersion?: unknown;
} {
  if (raw === undefined) return { digests: [] };
  const obj = asRecord(raw);
  if (!obj || (obj.v !== DIGEST_STORE_VERSION && obj.v !== 2 && obj.v !== 1)) {
    return { digests: [], unknownVersion: obj ? obj.v : typeof raw };
  }
  const stored = Array.isArray(obj.digests) ? obj.digests : [];
  const routed = obj.v === 1 ? stored.map(migrateV1Record) : stored;
  const digests = (obj.v === DIGEST_STORE_VERSION ? routed : routed.map(migrateReadwise)).filter(
    isRecord,
  );
  return { digests: retainDigests(digests) };
}

// --- views ------------------------------------------------------------------------

/**
 * What the page said about itself when the extension read it (`page-facts.ts`).
 * Browser-observed, never taken from the report; still page text, so still
 * `textContent` only.
 */
export type DigestPageView = Omit<PageFacts, "tabId" | "url">;

/** A row's line as the panel edits it: the user's words where `yours`, else the agent's. */
export interface DigestLineView {
  text: string;
  yours: boolean;
  /** The note it goes to. Absent for Track and Read, which have one place each. */
  topic?: string;
  /** The app the page goes to with this line as its note, for a Read row that goes to one. */
  service?: SaveServiceId;
  topicYours: boolean;
  /** Not on disk as it reads here, so the section's button would write it. */
  pending: boolean;
}

/**
 * One row as the panel renders it. Every string here but `host` and `page` is
 * agent text; all of it renders through textContent only.
 */
export interface DigestItemView {
  index: number;
  title: string;
  url: string;
  host: string;
  fate: DigestFate;
  effectiveFate: DigestFate;
  reason: string;
  quote?: string;
  interest?: string;
  link?: string;
  unreadable?: DigestItemRecord["unreadable"];
  topic?: string;
  try?: true;
  due?: string;
  /** The app the agent says it saved the page to. Never checked. */
  savedTo?: string;
  /** What became of the row's line. */
  route?: DigestRoute;
  /** The line this row gets where it sits now. Absent in a section with none. */
  line?: DigestLineView;
  /** Why this row's route holds it open in its current section. */
  gate?: DigestGate;
  /** The file a line was written to for a fate the row has been moved out of. */
  lineLeftBehind?: string;
  /** Where the item's tab is now: found (exactly or by a unique URL), gone, or refused. */
  live: "open" | "gone" | "ambiguous";
  /** Set only when open. */
  tabId?: number;
  pinned: boolean;
  active: boolean;
  hidden: boolean;
  grouped: boolean;
  favIconUrl?: string;
  /** The named tab was not open on this page when the report arrived. */
  unmatchedAtReport: boolean;
  /** The extension's own read of this tab on this page, when there was one. */
  page?: DigestPageView;
  /** What the latest action for this item's section did to it. */
  outcome?: DigestItemOutcome;
  /**
   * A close already took this row and no tab is open on its page, so it cannot be
   * moved to another section. A row moved to the top stays movable: its tab is
   * open, where it was put.
   */
  locked: boolean;
  /** Its section's close is done with it (`takenRows`), even if its page is open again. */
  taken?: boolean;
}

export interface DigestSummary {
  id: string;
  receivedAt: number;
  label: string;
  items: number;
  track: number;
  openedAt?: number;
  /**
   * A press closed a tab, moved one to the top or wrote a line: the announcement's job is
   * done. A press that did nothing (every row held, gone or pinned) is not acting.
   */
  acted: boolean;
}

export interface DigestView {
  id: string;
  receivedAt: number;
  openedAt?: number;
  reporter: DigestReporter;
  sitting: DigestRecord["sitting"];
  mirror: DigestMirrorState;
  items: DigestItemView[];
  /** The app the agent saves the user's reading to, or empty. */
  readingApp: string;
  /** The app Gullet saves the user's reading to, or empty. With neither, the reading note. */
  readingService: SaveServiceId | "";
  top?: DigestMoveRecord;
  /** Each closing section's latest close, by the section's fate. */
  sectionCloses: Partial<Record<DigestFate, DigestActionRecord>>;
  undo: DigestUndoState | null;
  /** Tabs the latest Move to top can put back, or null when there is nothing to undo. */
  moveUndo: number | null;
  /** What the user did with the digest's closes, once a close has taken anything. */
  receipt?: DigestReceipt;
  /** The sitting has ended (`DigestRecord.finishedAt`). */
  finished: boolean;
}

/** What the digest is called: the agent's label for the sitting, else its feeds, else "tabs". */
export function digestLabel(record: Pick<DigestRecord, "sitting">): string {
  if (record.sitting.label) return record.sitting.label;
  if (record.sitting.sources.length > 0) return digestSources(record.sitting.sources).join(" · ");
  return "tabs";
}

/** The sitting's feeds as hosts, without `www.`. */
export function digestSources(sources: readonly string[]): string[] {
  return sources.map((s) => s.replace(/^www\./, ""));
}

export function summarizeDigest(record: DigestRecord): DigestSummary {
  return {
    id: record.id,
    receivedAt: record.receivedAt,
    label: digestLabel(record),
    items: record.items.length,
    track: record.items.filter((i) => effectiveFate(i) === "track").length,
    ...(record.openedAt !== undefined ? { openedAt: record.openedAt } : {}),
    acted:
      record.closes.some(
        (c) => c.wrote || c.saved || c.outcomes.some((o) => o.outcome === "closed"),
      ) ||
      (record.top?.outcomes.some((o) => o.outcome === "moved") ?? false) ||
      (record.top?.wrote ?? 0) > 0,
  };
}

/** Under a week old and never acted on: still worth announcing. */
export function waiting(summary: DigestSummary, now: number): boolean {
  return !summary.acted && now - summary.receivedAt < DIGEST_FRESH_MS;
}

/** The newest digest still waiting. Opening is not acting: docs/ENGINEERING.md §Digest. */
export function freshDigest(list: readonly DigestSummary[], now: number): DigestSummary | null {
  const newest = list[0];
  return newest && waiting(newest, now) ? newest : null;
}

/** The view switch's badge: digests under a week old that nothing has been closed or moved from. */
export function waitingDigests(list: readonly DigestSummary[], now: number): number {
  return list.filter((d) => waiting(d, now)).length;
}

export function buildDigestView(
  record: DigestRecord,
  live: readonly LiveTab[],
  log: readonly UndoBatch[],
  opts: NormalizeOpts,
  context: {
    facts?: readonly PageFacts[];
    readingApp?: string;
    readingService?: SaveServiceId | "";
  } = {},
): DigestView {
  const resolutions = resolveDigestItems(record.items, live, opts);
  const sectionCloses: Partial<Record<DigestFate, DigestActionRecord>> = {};
  for (const close of record.closes) sectionCloses[close.fate ?? "close"] ??= close;
  const outcomeFor = (index: number, fate: DigestFate): DigestItemOutcome | undefined => {
    const action = sectionAction(fate);
    if (action === "top") {
      // An undone move no longer describes where the tabs are.
      const top = record.top?.undoneAt === undefined ? record.top : undefined;
      return top?.outcomes.find((o) => o.index === index)?.outcome;
    }
    if (action === null) return undefined;
    // The newest close that took this row, whichever section ran it: a row
    // closed from Note and then moved still reads as closed.
    for (const close of record.closes) {
      const hit = close.outcomes.find((o) => o.index === index);
      if (hit) return hit.outcome;
    }
    return undefined;
  };
  const taken = takenRows(record);
  const facts = context.facts ?? [];
  const readingApp = context.readingApp ?? "";
  const readingService = context.readingService ?? "";
  const items = record.items.map((item, index): DigestItemView => {
    const r = resolutions[index] ?? { kind: "gone" };
    const tab = r.kind === "exact" || r.kind === "fallback" ? r.tab : null;
    const fate = effectiveFate(item);
    const outcome = outcomeFor(index, fate);
    // The read of the tab the agent named, on the page it named: the same
    // id-plus-URL identity the report itself is held to.
    const read = factsFor(facts, item.tabIdHint, item.url, opts);
    const page: DigestPageView | undefined = read
      ? (({ tabId: _t, url: _u, ...rest }) => rest)(read)
      : undefined;
    const gate = routeGate(item, readingApp);
    const leftBehind = lineLeftBehind(item);
    const line = goesToApp(item, readingApp) ? null : wantedLine(item);
    const topic = item.userLine?.topic ?? item.topic;
    const favIconUrl = tab?.favIconUrl ?? page?.favicon;
    return {
      index,
      title: item.title,
      url: item.url,
      host: tabDomain(item.url),
      fate: item.fate,
      effectiveFate: fate,
      reason: item.reason,
      ...(item.quote ? { quote: item.quote } : {}),
      ...(item.interest ? { interest: item.interest } : {}),
      ...(item.link ? { link: item.link } : {}),
      ...(item.unreadable ? { unreadable: item.unreadable } : {}),
      ...(topic ? { topic } : {}),
      ...(item.try ? { try: true as const } : {}),
      ...(item.due ? { due: item.due } : {}),
      ...(item.savedTo ? { savedTo: item.savedTo } : {}),
      ...(item.route ? { route: item.route } : {}),
      ...(line
        ? {
            line: {
              text: line.reason,
              yours: item.userLine?.text !== undefined,
              ...(line.topic ? { topic: line.topic } : {}),
              ...(line.fate === "read" && readingService && !lineIsCurrent(item)
                ? { service: readingService }
                : {}),
              topicYours: item.userLine?.topic !== undefined,
              pending: !lineIsCurrent(item),
            },
          }
        : {}),
      ...(gate ? { gate } : {}),
      ...(leftBehind ? { lineLeftBehind: leftBehind } : {}),
      live: tab ? "open" : r.kind === "ambiguous" ? "ambiguous" : "gone",
      ...(tab ? { tabId: tab.id } : {}),
      pinned: tab?.pinned ?? false,
      active: tab?.active ?? false,
      hidden: tab?.hidden ?? false,
      grouped: tab?.grouped ?? false,
      ...(favIconUrl ? { favIconUrl } : {}),
      unmatchedAtReport: !item.observed.open,
      ...(page ? { page } : {}),
      ...(outcome ? { outcome } : {}),
      // Gone, not merely unresolved: when one of two copies of a page comes
      // back under a new id, the row is ambiguous — open somewhere — and says so.
      locked: outcome === "closed" && r.kind === "gone",
      ...(taken.has(index) ? { taken: true } : {}),
    };
  });
  return {
    id: record.id,
    receivedAt: record.receivedAt,
    ...(record.openedAt !== undefined ? { openedAt: record.openedAt } : {}),
    reporter: record.reporter,
    sitting: record.sitting,
    mirror: record.mirror,
    items,
    readingApp,
    readingService,
    ...(record.top ? { top: record.top } : {}),
    sectionCloses,
    undo: digestUndoState(record, log),
    moveUndo: moveUndoState(record),
    finished: record.finishedAt !== undefined,
  };
}

// --- the whole digest at once ------------------------------------------------------

/**
 * Whether Approve would still do something to this row, by the view's live state:
 * write its line, close its tab or move it up. The same exclusions
 * `planDigestAction` applies, so the count on a button is the count the
 * background will attempt. A row waiting only for its line counts, since the
 * same press writes it.
 */
export function pressable(row: DigestItemView): boolean {
  const action = sectionAction(row.effectiveFate);
  if (action === null || row.locked) return false;
  if (row.line?.pending) return true;
  return row.outcome !== "moved" && actsOnTab(row);
}

/** Whether the row's section would close or move its tab now. */
export function actsOnTab(row: DigestItemView): boolean {
  const action = sectionAction(row.effectiveFate);
  return (
    action !== null &&
    !row.taken &&
    (row.gate === undefined || row.line?.pending === true) &&
    row.live === "open" &&
    exclusionFor(row, action) === null
  );
}

/** Whether the row's own tab is still there. Not a page opened again after its close. */
function stillOpen(row: DigestItemView): boolean {
  return row.live !== "gone" && !row.taken;
}

/** What pressing Approve would do now: the counts beside the button. */
export interface DigestForecast {
  /** Rows the press does anything to. Zero: there is nothing to approve. */
  presses: number;
  /** Lines written to notes. */
  writes: number;
  /** Pages saved to an app. */
  saves: number;
  closes: number;
  /** Tabs of the digest's still open afterwards. */
  stays: number;
}

export function digestForecast(items: readonly DigestItemView[]): DigestForecast {
  const lines = items.filter((i) => i.line?.pending && !i.locked);
  const saves = lines.filter((i) => i.line?.service).length;
  const closes = items.filter(
    (i) => sectionAction(i.effectiveFate) === "close" && actsOnTab(i),
  ).length;
  return {
    presses: items.filter(pressable).length,
    writes: lines.length - saves,
    saves,
    closes,
    stays: items.filter(stillOpen).length - closes,
  };
}

/** How a finished digest came out: what the end screen says. */
export interface DigestEnding {
  closed: number;
  open: number;
  /** The notes that hold this digest's lines, by file, most lines first. */
  notes: Array<{ file: string; lines: number }>;
  /** Pages an app confirmed, by app. */
  saved: Partial<Record<SaveServiceId, number>>;
  /** Rows that did not come out as approved: a line that failed, a tab not closed or moved. */
  held: DigestItemView[];
}

export function digestEnding(items: readonly DigestItemView[]): DigestEnding {
  const notes = new Map<string, number>();
  const saved: Partial<Record<SaveServiceId, number>> = {};
  for (const { route } of items) {
    if (route?.state === "written") notes.set(route.file, (notes.get(route.file) ?? 0) + 1);
    if (route?.state === "saved") saved[route.service] = (saved[route.service] ?? 0) + 1;
  }
  return {
    closed: items.filter((i) => i.outcome === "closed").length,
    open: items.filter(stillOpen).length,
    notes: [...notes]
      .map(([file, lines]) => ({ file, lines }))
      .sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file)),
    saved,
    held: items.filter(
      (i) =>
        !i.locked &&
        (i.line?.pending ||
          (stillOpen(i) && (sectionAction(i.effectiveFate) === "close" || i.outcome === "failed"))),
    ),
  };
}

// --- message access -------------------------------------------------------------

/**
 * Whether a runtime message came from exactly this extension page. Origin and
 * pathname are compared whole, never by prefix: `notice/dup-notice.html` is
 * web-accessible and so a message sender that any site can embed, and a
 * prefix check is one path segment away from admitting it.
 *
 * Scheme and host rather than `origin`: WHATWG gives a non-special scheme the
 * opaque origin `"null"`, so two different `moz-extension://` hosts would
 * compare equal by origin in any runtime that follows the spec literally.
 */
export function isSenderPage(senderUrl: string | undefined, pageUrl: string): boolean {
  if (!senderUrl) return false;
  try {
    const sender = new URL(senderUrl);
    const page = new URL(pageUrl);
    return (
      page.host !== "" &&
      sender.protocol === page.protocol &&
      sender.host === page.host &&
      sender.pathname === page.pathname
    );
  } catch {
    return false;
  }
}
