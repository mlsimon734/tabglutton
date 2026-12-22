import { hasStrippedParams, normalizeUrl, type NormalizeOpts } from "./normalize.js";

export type Tab = browser.tabs.Tab;

/**
 * The only fields duplicate grouping and keeper selection read. Both
 * `browser.tabs.Tab` and the popup's own `PopupTab` satisfy it, so the two
 * surfaces answer "which copy survives" from this module rather than from a
 * second implementation that can drift from what Dedup actually closes.
 */
export interface DedupTab {
  id?: number;
  url?: string;
  lastAccessed?: number;
  active?: boolean;
  pinned?: boolean;
  /** Position in its window. Read only when windows are synced. */
  index: number;
}

/**
 * A synced window's tab: an address at a position, which is all grouping reads,
 * and whether that copy is in use, which `popup/suggestions.ts` reads.
 */
export type SyncedTab = Pick<DedupTab, "url" | "index" | "active" | "pinned" | "lastAccessed">;

export interface DupGroup<T extends DedupTab = Tab> {
  key: string;
  tabs: T[];
}

/**
 * Only web pages can be duplicates. Zen's window sync shows many pages' copies
 * in another window as discarded `about:blank` tabs, and closing that copy
 * closes the page; grouping those stand-ins closed every synced page that had
 * no duplicate at all (#117).
 */
function isWebUrl(url: string | undefined): boolean {
  return url !== undefined && (url.startsWith("https://") || url.startsWith("http://"));
}

function webKey(url: string | undefined, opts: NormalizeOpts): string | null {
  return isWebUrl(url) ? normalizeUrl(url, opts) : null;
}

/** Never a `normalizeUrl` key, so it only ever makes an index disagree. */
const NOT_WEB = "\0not-web";

/** One candidate for a duplicate set: a page, and the tab that stands for it. */
interface Page<T> {
  key: string;
  tab: T;
}

function tabPages<T extends DedupTab>(tabs: T[], opts: NormalizeOpts): Page<T>[] {
  const pages: Page<T>[] = [];
  for (const tab of tabs) {
    const key = webKey(tab.url, opts);
    if (key) pages.push({ key, tab });
  }
  return pages;
}

/**
 * Zen's window sync (on by default since Zen 1.18) shows every tab of a space
 * in every window. Each window's copy has its own tab id, closing any copy
 * closes the page in every window, and nothing the extension can read names the
 * page a copy belongs to (#117). What the copies share is their position: Zen
 * replays every open, move, pin and group into each window, so a page sits at
 * the same index everywhere. Measured on Zen 1.23.3b across fresh, discarded,
 * moved, selected, reloaded, navigated, space-switched and session-restored
 * windows; the URL, title and last-access time each disagreed somewhere.
 *
 * So the web tabs at one index are one page, standing in as the copy
 * `pickKeeper` would keep. A copy can still report the address its page has since left (Zen
 * never updates a background copy's URL), and closing that copy would close
 * whatever the page shows now; a page whose copies disagree is left out. Every
 * mistaken pairing (an unsynced window, windows on different spaces) can only
 * hide a duplicate, never close a page that has none.
 */
function syncedPages<T extends DedupTab>(
  tabs: T[],
  syncedWindows: readonly SyncedTab[],
  opts: NormalizeOpts,
): Page<T>[] {
  const keysAt = new Map<number, Set<string>>();
  const note = (tab: SyncedTab): string | null => {
    const key = webKey(tab.url, opts);
    // `about:blank` is what a stand-in copy reports, so it says nothing about
    // the page. Any other address that is not a web page is the page itself
    // (it navigated to `about:addons`, say) and disagrees with a stale copy.
    const seen = key ?? (tab.url === undefined || tab.url === "about:blank" ? null : NOT_WEB);
    if (seen !== null) {
      let keys = keysAt.get(tab.index);
      if (!keys) keysAt.set(tab.index, (keys = new Set()));
      keys.add(seen);
    }
    return key;
  };
  for (const tab of syncedWindows) note(tab);
  const copiesAt = new Map<number, T[]>();
  for (const tab of tabs) {
    if (!note(tab)) continue;
    let copies = copiesAt.get(tab.index);
    if (!copies) copiesAt.set(tab.index, (copies = []));
    copies.push(tab);
  }
  const pages: Page<T>[] = [];
  for (const [index, copies] of copiesAt) {
    const keys = [...keysAt.get(index)!];
    if (keys.length === 1) pages.push({ key: keys[0]!, tab: pickKeeper(copies, opts) });
  }
  return pages;
}

/** What `zenStandIns` reads of a tab. */
export type StandInTab = Pick<DedupTab, "id" | "url" | "index"> & { windowId?: number };

/**
 * The ids of Zen's stand-in copies among every window's tabs: the copy of a
 * page in a window that is not showing it, which reports `about:blank` (most
 * often discarded, always titled as the page) while the page itself sits at
 * the same index in another window (see `syncedPages`). Closing a stand-in
 * closes the page, and its undo record could only say `about:blank` (#117), so
 * a stand-in is never offered or closed. A blank tab with no other window
 * showing something at its index is the user's own. Pass every window's tabs,
 * and only on Zen.
 */
export function zenStandIns(windows: readonly StandInTab[]): Set<number> {
  const shownAt = new Map<number, Set<number | undefined>>();
  for (const tab of windows) {
    if (tab.url === "about:blank") continue;
    let shown = shownAt.get(tab.index);
    if (!shown) shownAt.set(tab.index, (shown = new Set()));
    shown.add(tab.windowId);
  }
  const ids = new Set<number>();
  for (const tab of windows) {
    if (tab.id === undefined || tab.url !== "about:blank") continue;
    const shown = shownAt.get(tab.index);
    if (shown && [...shown].some((w) => w !== tab.windowId)) ids.add(tab.id);
  }
  return ids;
}

/** What `zenMirrorCopies` reads of a tab. */
export type MirrorTab = StandInTab &
  Pick<DedupTab, "active" | "lastAccessed"> & { discarded?: boolean };

/**
 * The ids of Zen's mirrored copies that a listing should leave out, so each
 * page is listed once. Pinned, discarded and grouped pages' copies report the
 * page's real URL rather than `about:blank` (docs/ENGINEERING.md §Zen window
 * sync), so `zenStandIns` cannot see them, and a listing of every window
 * counted each such page once per window — and an agent pairing by URL took the
 * copies for duplicates, when closing either closes the page everywhere.
 *
 * Dedup's pairing, applied to a listing: the web tabs at one index across
 * windows are one page when every copy there normalizes to one key. The copy
 * kept is the one an agent can do most with — the active one, then a loaded
 * one, then the most recently used — and the rest are left out. Since every
 * copy reports the same page, the kept one's URL is what a close of it records.
 * An index whose copies disagree (one shows the address its page has left, or
 * a page outside the web) is left whole, as Dedup leaves it: listing a page
 * twice is the safe mistake. `about:blank` copies are stand-ins and say
 * nothing. Pass every window's tabs, and only on Zen.
 */
export function zenMirrorCopies(windows: readonly MirrorTab[], opts: NormalizeOpts): Set<number> {
  const atIndex = new Map<number, MirrorTab[]>();
  for (const tab of windows) {
    if (tab.id === undefined || tab.url === undefined || tab.url === "about:blank") continue;
    let copies = atIndex.get(tab.index);
    if (!copies) atIndex.set(tab.index, (copies = []));
    copies.push(tab);
  }
  const rank = (t: MirrorTab): number[] => [
    t.active ? 1 : 0,
    t.discarded ? 0 : 1,
    t.lastAccessed ?? 0,
  ];
  const ids = new Set<number>();
  for (const copies of atIndex.values()) {
    if (copies.length < 2) continue;
    const keys = new Set(copies.map((t) => webKey(t.url, opts) ?? NOT_WEB));
    if (keys.size !== 1 || keys.has(NOT_WEB)) continue;
    let kept = copies[0]!;
    for (const t of copies) {
      const r = rank(t);
      const best = rank(kept);
      const i = r.findIndex((v, k) => v !== best[k]);
      if (i !== -1 && r[i]! > best[i]!) kept = t;
    }
    for (const t of copies) if (t !== kept) ids.add(t.id!);
  }
  return ids;
}

/**
 * Duplicate sets among `tabs`, one tab per page, so a set's length less one is
 * the number of pages Dedup closes. Pass `syncedWindows` (every window's tabs)
 * when the windows may be Zen's synced copies of each other; see `syncedPages`.
 */
export function groupDuplicates<T extends DedupTab>(
  tabs: T[],
  normalizeOpts: NormalizeOpts,
  syncedWindows?: readonly SyncedTab[],
): DupGroup<T>[] {
  const pages = syncedWindows
    ? syncedPages(tabs, syncedWindows, normalizeOpts)
    : tabPages(tabs, normalizeOpts);
  const groups = new Map<string, T[]>();
  for (const { key, tab } of pages) {
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(tab);
  }
  const dups: DupGroup<T>[] = [];
  for (const [key, bucket] of groups) {
    if (bucket.length > 1) dups.push({ key, tabs: bucket });
  }
  return dups;
}

/**
 * Each duplicate's keeper, by tab id: the tab Dedup would close, mapped to the
 * one it would keep. Keepers themselves are absent, and so is every tab with no
 * duplicate. The same `groupDuplicates` and `pickKeeper` Dedup runs, so an
 * agent told `dupOf` is told exactly what a Dedup press would do, and never
 * pairs a page with copies it does not have (#117).
 */
export function duplicateKeepers<T extends DedupTab>(
  tabs: T[],
  opts: NormalizeOpts,
  syncedWindows?: readonly SyncedTab[],
): Map<number, number> {
  const keepers = new Map<number, number>();
  for (const group of groupDuplicates(tabs, opts, syncedWindows)) {
    const keeper = pickKeeper(group.tabs, opts);
    if (keeper.id === undefined) continue;
    for (const tab of group.tabs) {
      if (tab !== keeper && tab.id !== undefined) keepers.set(tab.id, keeper.id);
    }
  }
  return keepers;
}

/**
 * The copy of a duplicate set that Dedup keeps: a pinned tab (a Zen essential
 * among them) before any other, then the one in front of the user, then a
 * clean address over one carrying a click's tracking params, then the one used
 * most recently. Ties go to the first. Recency alone closed a pinned tab
 * whenever a loose copy had been used since, and kept the `utm_source` copy of
 * a page over the clean one (#92).
 */
export function pickKeeper<T extends DedupTab>(tabs: T[], opts: NormalizeOpts): T {
  const rank = (t: T): number[] => [
    t.pinned ? 1 : 0,
    t.active ? 1 : 0,
    hasStrippedParams(t.url, opts) ? 0 : 1,
    t.lastAccessed ?? 0,
  ];
  let best = tabs[0]!;
  let bestRank = rank(best);
  for (const t of tabs) {
    const r = rank(t);
    const i = r.findIndex((v, k) => v !== bestRank[k]);
    if (i !== -1 && r[i]! > bestRank[i]!) {
      best = t;
      bestRank = r;
    }
  }
  return best;
}
