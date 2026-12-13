// When a page was opened, and what opened it (#81; docs/ROADMAP.md bet 4).
//
// Neither engine reports when a tab was opened: `lastAccessed` is the last
// view, so a tab opened Thursday and glanced at Sunday reads as Sunday's. So
// Tabglutton records it, in two steps, because a tab has no address worth
// keying at birth (Gecko says `about:blank`, Chrome parks it in `pendingUrl`):
//
// 1. At `tabs.onCreated`, a **pending open** keyed by tab id: when, and the
//    opener's address, queried then because the opener may be gone later. In
//    `storage.session`, so it outlives an MV3 worker restart or an event-page
//    unload but never a browser restart, whose new ids mean nothing to it.
// 2. At the tab's first committed http(s) URL, the pending open becomes a
//    **page record** keyed by `normalizeUrl`, first write wins. Never keyed by
//    tab id: Chrome renumbers a tab on discard and both engines renumber across
//    a restart, so an id-keyed record would go stale for exactly the aged tabs
//    it exists to serve.
//
// The ledger is the first column of the fate ledger (#80): one record per
// page, which later columns extend. Pages open before Tabglutton began
// recording have no record, and stay unknown rather than guessed at.
//
// Pure over plain objects; the `browser.*` half is `page-ledger-store.ts`.

import { tabDomain } from "./bridge-protocol.js";
import { displayUrl, normalizeUrl, type NormalizeOpts } from "./normalize.js";

/** `storage.local`: normalized URL → page record. */
export const PAGE_LEDGER_KEY = "pageLedger";
/** `storage.session`: pending opens by tab id, and when this session began. */
export const PENDING_OPENS_KEY = "pendingOpens";

export interface PageRecord {
  /** Epoch ms the page was first seen opened. */
  firstSeen: number;
  /**
   * The opener's address as a listing shows it (`displayUrl`: tracking params
   * dropped, clipped at `TAB_URL_MAX`). Page-written and untrusted; never log it.
   */
  openedFrom?: string;
  /** The opener's host as `groupBy: "domain"` names it, for sittings. */
  openerHost?: string;
}

export interface PageLedger {
  pages: Record<string, PageRecord>;
  /** Epoch ms of the last prune, so a prune runs at most once a day. */
  prunedAt?: number;
}

export interface PendingOpen {
  createdAt: number;
  /** The opener's committed http(s) address, when there was one. */
  openerUrl?: string;
}

export interface PendingOpens {
  /** Epoch ms this browser session's first event was seen; see `isFreshOpen`. */
  sessionStart?: number;
  tabs: Record<string, PendingOpen>;
}

export interface ProvenanceState {
  ledger: PageLedger;
  pending: PendingOpens;
}

/**
 * How long a pending open waits for its URL. A link opened in a background tab
 * commits within seconds; a new tab left blank and typed into much later, or a
 * tab whose removal the extension never heard (a dead worker), is not worth
 * remembering, and the ledger then says nothing about it.
 */
export const PENDING_OPEN_TTL_MS = 10 * 60_000;

/**
 * Tabs created this soon after a session's first event are taken as session
 * restore, not as opens: a restore that fires `onCreated` would otherwise
 * stamp every restored tab as opened just now (docs/ENGINEERING.md §Page ledger).
 */
export const STARTUP_QUIET_MS = 15_000;

/**
 * How long before its own creation a tab may report its last use and still be
 * a new tab. A new tab's `lastAccessed` is its creation time (Zen: 5 to 8 ms
 * after it) and only moves forward; this covers the time between the browser
 * creating the tab and the ledger applying the event, a worker woken for it
 * included. A restored tab last used within this window is stamped late by at
 * most that much.
 */
export const RESTORE_SLACK_MS = 60_000;

/**
 * A record no open tab matches is dropped after this long. Never pruned by age
 * alone: the aged open tabs are the ones this exists to serve.
 */
export const PAGE_RECORD_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** How often the prune runs. */
export const PAGE_LEDGER_PRUNE_EVERY_MS = 24 * 60 * 60_000;

/** The one-day grace period (docs/ROADMAP.md): a tab touched since is not backlog. */
export const GRACE_PERIOD_MS = 24 * 60 * 60_000;

function isWebUrl(url: string | undefined): url is string {
  return url !== undefined && (url.startsWith("https://") || url.startsWith("http://"));
}

/** The key a page is recorded under, or null for anything but a web page. */
export function ledgerKey(url: string | undefined, opts: NormalizeOpts): string | null {
  return isWebUrl(url) ? normalizeUrl(url, opts) : null;
}

export function emptyProvenance(): ProvenanceState {
  return { ledger: { pages: {} }, pending: { tabs: {} } };
}

/**
 * Whether a tab reports a use from before it was created, which only a
 * restored tab can: session restore (reopen a closed tab or window, Restore
 * Previous Session) hands the tab its old `lastAccessed`. Unknown (absent or
 * 0, as on Chrome before 121) says nothing either way.
 */
export function usedBeforeCreated(lastAccessed: number | undefined, createdAt: number): boolean {
  return (
    lastAccessed !== undefined && lastAccessed > 0 && createdAt - lastAccessed > RESTORE_SLACK_MS
  );
}

/**
 * Whether a newly created tab is an open worth recording. A tab created
 * discarded is a restored or lazily reopened page, not one the user just
 * opened; so is anything in the first moments of a session (`STARTUP_QUIET_MS`),
 * and any tab that arrives already used (`usedBeforeCreated`).
 */
export function isFreshOpen(
  tab: { discarded?: boolean; lastAccessed?: number },
  now: number,
  sessionStart: number,
): boolean {
  return (
    tab.discarded !== true &&
    now - sessionStart >= STARTUP_QUIET_MS &&
    !usedBeforeCreated(tab.lastAccessed, now)
  );
}

export type ProvenanceEvent =
  /** The background woke: the session's start is now, unless already known. */
  | { type: "wake" }
  /** `discarded` and `lastAccessed` as the tab was created; see `isFreshOpen`. */
  | {
      type: "created";
      tabId: number;
      discarded?: boolean;
      lastAccessed?: number;
      openerUrl?: string;
    }
  | { type: "replaced"; added: number; removed: number }
  | { type: "removed"; tabId: number }
  /**
   * `lastAccessed` as the URL committed: a tab restored into after it was
   * created (Firefox's `setTabState`) shows its old use only now.
   */
  | { type: "committed"; tabId: number; url: string; lastAccessed?: number }
  | { type: "prune"; openKeys: ReadonlySet<string> };

function withoutTab(pending: PendingOpens, tabId: number): PendingOpens {
  const key = String(tabId);
  if (!(key in pending.tabs)) return pending;
  const { [key]: _gone, ...tabs } = pending.tabs;
  return { ...pending, tabs };
}

/** Drop pending opens older than the TTL. Returns the same object when none is. */
export function expirePending(pending: PendingOpens, now: number): PendingOpens {
  const stale = Object.entries(pending.tabs).filter(
    ([, open]) => now - open.createdAt > PENDING_OPEN_TTL_MS,
  );
  if (stale.length === 0) return pending;
  const tabs = { ...pending.tabs };
  for (const [key] of stale) delete tabs[key];
  return { ...pending, tabs };
}

/** The record a pending open commits as. */
function recordFor(open: PendingOpen): PageRecord {
  if (!isWebUrl(open.openerUrl)) return { firstSeen: open.createdAt };
  const host = tabDomain(open.openerUrl);
  return {
    firstSeen: open.createdAt,
    openedFrom: displayUrl(open.openerUrl),
    ...(host ? { openerHost: host } : {}),
  };
}

/**
 * Fold one tab event into the state. Pure, and returns the same objects where
 * nothing changed, so the store skips writes that would rewrite what is there.
 * Every event first expires stale pending opens.
 */
export function applyProvenance(
  state: ProvenanceState,
  event: ProvenanceEvent,
  opts: NormalizeOpts,
  now: number,
): ProvenanceState {
  let pending = expirePending(state.pending, now);
  // Whatever event comes first in a session dates it: `storage.session` starts
  // empty with each browser session, so this is the session's first wake.
  if (pending.sessionStart === undefined) pending = { ...pending, sessionStart: now };
  const next = pending === state.pending ? state : { ...state, pending };
  switch (event.type) {
    case "wake":
      return next;
    case "created": {
      if (!isFreshOpen(event, now, pending.sessionStart!)) return next;
      const open: PendingOpen = {
        createdAt: now,
        ...(isWebUrl(event.openerUrl) ? { openerUrl: event.openerUrl } : {}),
      };
      return {
        ...next,
        pending: { ...next.pending, tabs: { ...next.pending.tabs, [String(event.tabId)]: open } },
      };
    }
    case "replaced": {
      const open = next.pending.tabs[String(event.removed)];
      if (!open) return next;
      const moved = withoutTab(next.pending, event.removed);
      return {
        ...next,
        pending: { ...moved, tabs: { ...moved.tabs, [String(event.added)]: open } },
      };
    }
    case "removed": {
      const moved = withoutTab(next.pending, event.tabId);
      return moved === next.pending ? next : { ...next, pending: moved };
    }
    case "committed": {
      const open = next.pending.tabs[String(event.tabId)];
      const key = ledgerKey(event.url, opts);
      // Still blank or on a non-web page: the open waits for its real address.
      if (!open || key === null) return next;
      const pendingAfter = withoutTab(next.pending, event.tabId);
      // A restored page is not an open: its date stays unknown, never guessed.
      if (key in next.ledger.pages || usedBeforeCreated(event.lastAccessed, open.createdAt)) {
        return { ...next, pending: pendingAfter };
      }
      return {
        ledger: { ...next.ledger, pages: { ...next.ledger.pages, [key]: recordFor(open) } },
        pending: pendingAfter,
      };
    }
    case "prune":
      return { ...next, ledger: pruneLedger(next.ledger, event.openKeys, now) };
  }
}

/**
 * Drop records that match no open tab and were first seen over
 * `PAGE_RECORD_MAX_AGE_MS` ago, and stamp the prune. An open page's record is
 * kept however old it is.
 */
export function pruneLedger(
  ledger: PageLedger,
  openKeys: ReadonlySet<string>,
  now: number,
): PageLedger {
  const pages: Record<string, PageRecord> = {};
  for (const [key, record] of Object.entries(ledger.pages)) {
    if (openKeys.has(key) || now - record.firstSeen <= PAGE_RECORD_MAX_AGE_MS) pages[key] = record;
  }
  return { pages, prunedAt: now };
}

export function pruneDue(ledger: PageLedger, now: number): boolean {
  return ledger.prunedAt === undefined || now - ledger.prunedAt >= PAGE_LEDGER_PRUNE_EVERY_MS;
}

export function lookupPage(
  ledger: PageLedger,
  url: string | undefined,
  opts: NormalizeOpts,
): PageRecord | undefined {
  const key = ledgerKey(url, opts);
  return key === null ? undefined : ledger.pages[key];
}

// --- storage parsing: user-editable and survives upgrades --------------------

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parsePageRecord(raw: unknown): PageRecord | null {
  const obj = asObject(raw);
  if (!obj || !finite(obj.firstSeen)) return null;
  return {
    firstSeen: obj.firstSeen,
    ...(typeof obj.openedFrom === "string" ? { openedFrom: displayUrl(obj.openedFrom) } : {}),
    ...(typeof obj.openerHost === "string" ? { openerHost: obj.openerHost } : {}),
  };
}

export function parsePageLedger(raw: unknown): PageLedger {
  const obj = asObject(raw);
  const pages: Record<string, PageRecord> = {};
  for (const [key, value] of Object.entries(asObject(obj?.pages) ?? {})) {
    const record = parsePageRecord(value);
    if (key && record) pages[key] = record;
  }
  return { pages, ...(finite(obj?.prunedAt) ? { prunedAt: obj.prunedAt } : {}) };
}

export function parsePendingOpens(raw: unknown): PendingOpens {
  const obj = asObject(raw);
  const tabs: Record<string, PendingOpen> = {};
  for (const [key, value] of Object.entries(asObject(obj?.tabs) ?? {})) {
    const open = asObject(value);
    if (!open || !finite(open.createdAt)) continue;
    tabs[key] = {
      createdAt: open.createdAt,
      ...(isWebUrl(open.openerUrl as string | undefined)
        ? { openerUrl: open.openerUrl as string }
        : {}),
    };
  }
  return { tabs, ...(finite(obj?.sessionStart) ? { sessionStart: obj.sessionStart } : {}) };
}

// --- what the agent side and later UI read ------------------------------------

/** What the helpers below read of a tab. */
export interface LedgerTab {
  id: number;
  url: string;
  lastAccessed?: number;
  openedAt?: number;
}

/**
 * When a tab was last touched: the browser's `lastAccessed` whenever it reports
 * one, and the ledger's `openedAt` only where it reports none (Chrome before
 * 121). Never the later of the two: the browser measures use, while `openedAt`
 * is the page's first sighting in any tab, so it can only fill a gap, never
 * make a tab younger than the browser says. A tab opened in the background and
 * never focused needs no help where the browser dates its `lastAccessed` at
 * creation, as Gecko does (docs/ENGINEERING.md §Page ledger).
 */
export function lastTouched(tab: {
  lastAccessed?: number | undefined;
  openedAt?: number | undefined;
}): number | undefined {
  return tab.lastAccessed !== undefined && tab.lastAccessed > 0 ? tab.lastAccessed : tab.openedAt;
}

/**
 * Whether a tab is inside the one-day grace period: touched (`lastTouched`)
 * within `graceMs`. A tab with neither time known is not in it.
 */
export function inGrace(
  tab: Pick<LedgerTab, "lastAccessed" | "openedAt">,
  now: number,
  graceMs: number = GRACE_PERIOD_MS,
): boolean {
  const touched = lastTouched(tab);
  return touched !== undefined && now - touched < graceMs;
}

export interface Chain {
  /** The tab at the head: one no open tab opened, such as an aggregator. */
  root: number;
  /** Every tab in the chain, root first, then in the order given. */
  tabs: number[];
}

/**
 * Tabs grouped with the open tab that opened them, transitively: a feed and
 * the posts opened from it are one item. A tab's opener is the first open tab
 * (in the order given) whose page is its record's `openedFrom`; a tab whose
 * opener is closed, or unknown, heads its own chain. Only chains of two or more
 * are returned. A clipped `openedFrom` (over `TAB_URL_MAX`) matches nothing.
 */
export function chainsOf(
  tabs: readonly LedgerTab[],
  ledger: PageLedger,
  opts: NormalizeOpts,
): Chain[] {
  const byKey = new Map<string, number>();
  for (const tab of tabs) {
    const key = ledgerKey(tab.url, opts);
    if (key !== null && !byKey.has(key)) byKey.set(key, tab.id);
  }
  const parent = new Map<number, number>();
  const rootOf = (id: number): number => {
    let at = id;
    for (let up = parent.get(at); up !== undefined; up = parent.get(at)) at = up;
    return at;
  };
  for (const tab of tabs) {
    const from = lookupPage(ledger, tab.url, opts)?.openedFrom;
    const fromKey = from === undefined ? null : ledgerKey(from, opts);
    const opener = fromKey === null ? undefined : byKey.get(fromKey);
    // Two pages that each record the other as opener would loop; the edge that
    // would close the loop is left out, so the chain keeps one head.
    if (opener !== undefined && rootOf(opener) !== tab.id) parent.set(tab.id, opener);
  }
  const chains = new Map<number, number[]>();
  for (const tab of tabs) {
    const root = rootOf(tab.id);
    let members = chains.get(root);
    if (!members) chains.set(root, (members = []));
    if (tab.id !== root) members.push(tab.id);
  }
  const out: Chain[] = [];
  for (const [root, members] of chains) {
    if (members.length > 0) out.push({ root, tabs: [root, ...members] });
  }
  return out;
}
