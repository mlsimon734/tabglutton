import type { ClipFailureReason, ClipSelectedTabsResponse, PopupTab } from "../src/background.js";
import { clipMarkFor, type ClipMemoryEntry, type ClipTarget } from "../src/clip-memory.js";
import { groupDuplicates, pickKeeper, type SyncedTab } from "../src/dedup.js";
import {
  clipsToFile,
  hasClipDestination,
  hasVault,
  normalizeOptsFrom,
  type Settings,
} from "../src/storage.js";

/**
 * A duplicate set (several tabs sharing one canonical URL) or a domain bucket.
 * Duplicates are their own groups and are *removed* from the domain buckets, so
 * every tab still renders exactly once — which is what lets selection, the
 * keyboard queue, and every bulk action keep working off the group list
 * unchanged. They sort ahead of everything else because they are the cheapest
 * decision on the list: nothing is lost by closing a copy of a tab you kept.
 */
export type TabGroupKind = "duplicate" | "domain";

export interface TabGroup {
  kind: TabGroupKind;
  /** Identity for sticky ordering: `dup:<canonical url>` or `host:<host>`. */
  key: string;
  /** Header text — the shared canonical URL for a duplicate set, else the host. */
  label: string;
  host: string;
  tabs: PopupTab[];
  /** The copy Dedup keeps, first in `tabs`. Null on domain groups. */
  keeperId: number | null;
}

export function hostOf(url: string | undefined): string {
  if (!url) return "(no url)";
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.hostname.replace(/^www\./, "");
    }
    return u.protocol.replace(/:$/, "");
  } catch {
    return "(invalid url)";
  }
}

export function hostInitial(host: string): string {
  const cleaned = host.replace(/^[^a-z0-9]+/i, "");
  return (cleaned[0] ?? "·").toUpperCase();
}

export function tokens(s: string): string[] {
  return s.toLowerCase().trim().split(/\s+/).filter(Boolean);
}

export function matchTokens(haystack: string, ts: string[]): boolean {
  if (ts.length === 0) return true;
  const lower = haystack.toLowerCase();
  return ts.every((t) => lower.includes(t));
}

export function tabMatches(tab: PopupTab, ts: string[]): boolean {
  if (ts.length === 0) return true;
  return matchTokens(`${tab.url ?? ""}\n${tab.title ?? ""}`, ts);
}

function byPosition(a: PopupTab, b: PopupTab): number {
  return (a.windowId ?? 0) - (b.windowId ?? 0) || a.index - b.index;
}

/**
 * Sort one section. Groups the user has already seen hold their slot (that is
 * what `rank` carries), so selecting or closing inside a group cannot reshuffle
 * the list under the cursor; everything new falls in by size.
 */
function sortSection(groups: TabGroup[], rank: Map<string, number> | null): void {
  groups.sort((a, b) => {
    if (rank) {
      const ra = rank.get(a.key);
      const rb = rank.get(b.key);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
    }
    return b.tabs.length - a.tabs.length || a.label.localeCompare(b.label);
  });
}

/**
 * The duplicate sets among `tabs`, keeper first in each. Keeper selection is
 * `pickKeeper` itself, not a copy of its rule: the pill this puts on a row is a
 * claim about what the Dedup button will do, and it has to stay true.
 */
export function duplicateGroups(
  tabs: PopupTab[],
  settings: Settings | null,
  syncedWindows?: readonly SyncedTab[],
): TabGroup[] {
  if (!settings) return [];
  const opts = normalizeOptsFrom(settings);
  return groupDuplicates(tabs, opts, syncedWindows).map((set) => {
    const keeper = pickKeeper(set.tabs, opts);
    const extras = set.tabs.filter((t) => t.id !== keeper.id).sort(byPosition);
    return {
      kind: "duplicate" as const,
      key: `dup:${set.key}`,
      label: set.key,
      host: hostOf(keeper.url),
      tabs: [keeper, ...extras],
      keeperId: keeper.id,
    };
  });
}

/** The copies Dedup would close — every tab in a duplicate set but its keeper. */
export function extraTabIds(groups: TabGroup[]): number[] {
  const ids: number[] = [];
  for (const g of groups) {
    if (g.kind !== "duplicate") continue;
    for (const t of g.tabs) {
      if (t.id !== g.keeperId) ids.push(t.id);
    }
  }
  return ids;
}

/**
 * Which side of the clip memory the list is showing. `unclipped` is the second
 * pass over a backlog — everything already filed drops out of the way — and
 * `clipped` is the other half of the same question, the tabs that can go.
 */
export type ClipFilter = "all" | "clipped" | "unclipped";

export function clipFilterMatches(tab: PopupTab, filter: ClipFilter): boolean {
  if (filter === "all") return true;
  return filter === "clipped" ? tab.clipped !== undefined : tab.clipped === undefined;
}

function clipTargetLabel(destination: ClipTarget): string {
  switch (destination) {
    case "obsidian":
      return "Obsidian";
    case "file":
      return "a file in the download folder";
    case "zotero":
      return "Zotero";
  }
}

/**
 * The pill's text. "Clipped" is the whole claim — never "in your vault", which
 * the extension cannot know: a refused `obsidian://` launch looks exactly like a
 * taken one from in here. The tick separates the two states without asserting
 * anything more, and `clipMarkTitle` spells out what it means.
 */
export function clipMarkLabel(entry: ClipMemoryEntry): string {
  return clipMarkFor(entry) === "verified" ? "clipped ✓" : "clipped";
}

/**
 * Built once rather than per row: a cockpit list runs to hundreds of rows, and
 * `toLocaleDateString` with an options bag rebuilds the formatter on each call.
 * The year is always shown — a conditional one would save four characters and
 * cost a second formatter.
 */
let dateFormat: Intl.DateTimeFormat | null = null;
function formatDay(at: number): string {
  dateFormat ??= new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return dateFormat.format(new Date(at));
}

/**
 * The hover text behind the pill, where the honest version has room to live.
 *
 * The two facts are reported separately on purpose. `at` and `destination`
 * describe the **most recent** clip, while `verifiedAt` is when a note was last
 * actually seen — and those can be different clips to different destinations.
 * Folding them into one sentence let a sticky `verified` claim a disk sighting
 * on the day of a handoff nothing observed.
 */
export function clipMarkTitle(entry: ClipMemoryEntry): string {
  const clipped = `Clipped to ${clipTargetLabel(entry.destination)} on ${formatDay(entry.at)}.`;
  const evidence =
    entry.verifiedAt === undefined
      ? "The handoff was launched — nothing could confirm the note reached disk."
      : entry.verifiedAt === entry.at
        ? "The note was seen on disk then."
        : `A note for this page was seen on disk on ${formatDay(entry.verifiedAt)}.`;
  // One sentence reached by every branch rather than a copy per branch. It is
  // the disclaimer that keeps even a verified mark from reading as a claim
  // about now, so a reworded copy on one path is a claim quietly overstated.
  const since = "It may have been moved or deleted since.";
  return `${clipped} ${evidence} ${since}`;
}

export function visibleGroups(
  scopedTabs: PopupTab[],
  filter: string,
  settings: Settings | null,
  stickyOrder?: readonly string[] | null,
  clipFilter: ClipFilter = "all",
  syncedWindows?: readonly SyncedTab[],
  /** Look: the tabs one suggestion is about (`suggestions.ts`). */
  only?: ReadonlySet<number>,
): TabGroup[] {
  const ts = tokens(filter);
  // Every filter answers the same question — is this row worth looking at — so
  // they narrow the same set, and duplicate sets go on being found across the
  // whole scope and shown whole. A clip filter that split a set would pin `keep`
  // on a copy Dedup is about to close, exactly as a text filter would.
  const matching = new Set(
    scopedTabs
      .filter(
        (tab) =>
          tabMatches(tab, ts) && clipFilterMatches(tab, clipFilter) && (!only || only.has(tab.id)),
      )
      .map((t) => t.id),
  );

  // Duplicate sets are found across the whole scope and shown *whole* as soon as
  // one copy matches the filter. Detecting them among the matching tabs instead
  // would let a filter split a set and pin `keep` on a copy Dedup is about to
  // close — the button has never been filtered, and the pill is a claim about it.
  const dups = duplicateGroups(scopedTabs, settings, syncedWindows).filter((g) =>
    g.tabs.some((t) => matching.has(t.id)),
  );
  const claimed = new Set<number>();
  for (const g of dups) {
    for (const t of g.tabs) claimed.add(t.id);
  }

  const byHost = new Map<string, PopupTab[]>();
  for (const tab of scopedTabs) {
    if (!matching.has(tab.id) || claimed.has(tab.id)) continue;
    const host = hostOf(tab.url);
    let bucket = byHost.get(host);
    if (!bucket) {
      bucket = [];
      byHost.set(host, bucket);
    }
    bucket.push(tab);
  }
  const domains: TabGroup[] = [];
  for (const [host, tabs] of byHost) {
    tabs.sort(byPosition);
    domains.push({ kind: "domain", key: `host:${host}`, label: host, host, tabs, keeperId: null });
  }

  const rank =
    stickyOrder && stickyOrder.length ? new Map(stickyOrder.map((k, i) => [k, i] as const)) : null;
  sortSection(dups, rank);
  sortSection(domains, rank);
  return [...dups, ...domains];
}

export function visibleTabIds(groups: TabGroup[]): number[] {
  const ids: number[] = [];
  for (const g of groups) {
    for (const t of g.tabs) ids.push(t.id);
  }
  return ids;
}

/**
 * `text` cut after each "/", "?", "&", "=", "-", "_", "." or "+", so a caller
 * can put a line-break opportunity between the pieces. Joined back, it is
 * `text` unchanged.
 */
export function breakableSegments(text: string): string[] {
  return text.match(/[^/?&=._+-]*(?:[/?&=._+-]+|$)/g)?.filter(Boolean) ?? [];
}

export function escapeMarkdownText(text: string): string {
  return text.replace(/([\\[\]])/g, "\\$1");
}

export function markdownForTabs(tabs: PopupTab[]): string {
  return tabs
    .filter((tab) => tab.url)
    .map((tab) => {
      const url = tab.url!;
      const title = escapeMarkdownText(tab.title?.trim() || url);
      return `- [${title}](${url})`;
    })
    .join("\n");
}

/**
 * What the Dedup button would close, over the whole scope — deliberately not
 * filtered, because the button is not either.
 */
export function computeDedupCount(
  scopedTabs: PopupTab[],
  settings: Settings | null,
  syncedWindows?: readonly SyncedTab[],
): number {
  if (!settings) return 0;
  return groupDuplicates(scopedTabs, normalizeOptsFrom(settings), syncedWindows).reduce(
    (n, g) => n + g.tabs.length - 1,
    0,
  );
}

/**
 * Both surfaces render the same failure vocabulary; keep them from drifting.
 * Each line says what went wrong and what to do about it — the tooltip keeps
 * the engine's own detail.
 */
export function reasonLabel(reason: ClipFailureReason): string {
  switch (reason) {
    case "extract-failed":
      return "Couldn't read the page — open it, then Retry";
    case "thin-content":
      return "Too little text — clear any bot check, then Retry";
    case "trigger-failed":
      return "Obsidian didn't open — is it running?";
    case "vault-missing":
      return "No vault — set one in Settings";
    case "zotero-failed":
      return "Zotero didn't take it — is it running?";
    case "download-failed":
      return "File not written — check the download";
    case "close-failed":
      return "Clipped, but the tab didn't close";
    case "never-devour":
      return "Kept open by a site rule";
  }
}

/**
 * Devour's tooltip, from where clips actually go. It used to say "into
 * Obsidian" whatever the destination was set to.
 */
export function devourTitle(settings: Settings | null): string {
  if (!hasClipDestination(settings)) return "Set a vault in Settings to Devour";
  const where = clipsToFile(settings)
    ? "markdown files in your download folder"
    : hasVault(settings)
      ? `Obsidian (${settings!.obsidianVault.trim()})`
      : "Zotero";
  const papers =
    settings?.zoteroRoutingEnabled && where !== "Zotero" ? " Papers go to Zotero." : "";
  return `Clip the selected tabs to ${where} and close them (d).${papers}`;
}

/** What a key does in a tab list: the popup's and the full view's Tabs pane alike. */
export type ListCommand =
  | "next"
  | "prev"
  | "next-group"
  | "prev-group"
  | "toggle"
  | "select-all"
  | "show"
  | "devour"
  | "close"
  | "dedup"
  | "bookmark"
  | "clear"
  | "filter";

/**
 * One table for both lists, so a key means the same thing in the popup and in
 * the full view — and agrees with the Digest and Recent panes where they share
 * a meaning: j/k (and the arrows) move, Shift+J/K jump a group, Enter shows the
 * tab, `v` switches view (handled by the full view), `u` undoes (the toast).
 * Modified keys other than Shift belong to the browser.
 */
export function listCommand(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
): ListCommand | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  switch (e.key) {
    case "j":
    case "ArrowDown":
      return "next";
    case "k":
    case "ArrowUp":
      return "prev";
    case "J":
      return "next-group";
    case "K":
      return "prev-group";
    case " ":
      return "toggle";
    case "a":
      return "select-all";
    case "Enter":
      return "show";
    case "d":
      return "devour";
    case "D":
      return "dedup";
    case "x":
      return "close";
    case "b":
      return "bookmark";
    case "Escape":
      return "clear";
    case "/":
      return "filter";
    default:
      return null;
  }
}

/**
 * The pill a rule-driven disposition puts on a tab row, in both popups — the
 * rule has to be visible *before* Devour runs, or its effect reads as the tool
 * acting on its own. `null` for plain subfolder rules: where a note files is
 * the inspector's job, and a pill per GitHub tab would restate the group
 * header down every row.
 */
export function ruleMark(disposition: "never-devour" | "auto-close" | "zotero"): {
  label: string;
  title: string;
} {
  switch (disposition) {
    case "never-devour":
      return {
        label: "no devour",
        title: "A site rule keeps this site out of Devour — the tab stays open.",
      };
    case "auto-close":
      return {
        label: "auto-close",
        title: "A site rule closes this tab without saving when it is devoured.",
      };
    case "zotero":
      return {
        label: "→ Zotero",
        title: "A site rule sends this site to Zotero instead of a note.",
      };
  }
}

/**
 * "Clipped 3 to Zotero, 1 to Obsidian". "Clipped", never "saved": an Obsidian
 * handoff is launched, not confirmed. A destination is named only when it
 * actually took something, and Obsidian alone is left unnamed because it is
 * the default — so the common single-destination run stays short. Rule-driven
 * outcomes are named apart from failures: a tab a rule kept or closed went
 * exactly where the user's own rule sent it.
 */
export function clipSummary(res: ClipSelectedTabsResponse): string {
  const named: string[] = [];
  if (res.zoteroSaved) {
    // Said here because the tab is already closed: the summary is the one place
    // a run can tell the user an item went in without the PDF it came for, or
    // that a paper was already in the library and nothing was filed for it.
    const notes = [
      ...(res.zoteroExisting ? [`${res.zoteroExisting} already there`] : []),
      ...(res.zoteroPdfMissing ? [`${res.zoteroPdfMissing} without its PDF`] : []),
    ];
    named.push(`${res.zoteroSaved} to Zotero${notes.length ? ` (${notes.join(", ")})` : ""}`);
  }
  if (res.fileSaved) named.push(`${res.fileSaved} to files`);
  if (res.obsidianSaved) named.push(`${res.obsidianSaved} to Obsidian`);
  const obsidianOnly = named.length === 1 && res.obsidianSaved > 0;
  const saved =
    named.length === 0 ? "0" : obsidianOnly ? String(res.obsidianSaved) : named.join(", ");
  const kept = res.failures.filter((f) => f.reason === "never-devour").length;
  const failed = res.failed - kept;
  let out = `Clipped ${saved}`;
  if (res.ruleClosed) out += `, closed ${res.ruleClosed} by rule`;
  if (kept) out += `, ${kept} kept by rule`;
  if (failed) out += `, ${failed} failed`;
  return out;
}

/**
 * What an Undo did, for the toast that follows it. Nothing at all means the
 * batch had already gone — undone elsewhere, or aged out of the log.
 */
/** A time of day as people write it: "9:16 PM", never "09:16 PM". */
export function clockTime(ms: number, locale?: string): string {
  return new Date(ms).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** "4:46–8:53 PM": the day-half is said once when both ends share it. */
export function clockRange(from: number, to: number, locale?: string): string {
  const a = clockTime(from, locale);
  const b = clockTime(to, locale);
  if (a === b) return a;
  // The space before "PM" is U+202F in current ICU, so it is matched, not typed.
  const tail = /\s\D+$/u.exec(a)?.[0];
  if (tail && b.endsWith(tail)) return `${a.slice(0, -tail.length)}–${b}`;
  return `${a}–${b}`;
}

/** "Dec 12, 9:40 PM". */
export function dayAndClock(ms: number, locale?: string): string {
  const day = new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "short" });
  return `${day}, ${clockTime(ms, locale)}`;
}

export function reopenedText(res: { restored: number; failed: number }): string {
  if (res.restored === 0 && res.failed === 0) return "Nothing to reopen — already undone";
  if (res.failed === 0) return `Reopened ${res.restored}`;
  return `Reopened ${res.restored} · ${res.failed} could not be reopened`;
}

export function selectedTabsInUiOrder(groups: TabGroup[], selected: Set<number>): PopupTab[] {
  const out: PopupTab[] = [];
  for (const g of groups) {
    for (const t of g.tabs) {
      if (selected.has(t.id)) out.push(t);
    }
  }
  return out;
}

/** Apply a checkbox's state across a visible range; retain its anchor for Shift-clicks. */
export function selectTabRange(
  selected: Set<number>,
  visibleIds: number[],
  anchorId: number | null,
  tabId: number,
  checked: boolean,
): number {
  const anchorIndex = anchorId === null ? -1 : visibleIds.indexOf(anchorId);
  const tabIndex = visibleIds.indexOf(tabId);
  const ids =
    anchorIndex < 0 || tabIndex < 0
      ? [tabId]
      : visibleIds.slice(Math.min(anchorIndex, tabIndex), Math.max(anchorIndex, tabIndex) + 1);
  for (const id of ids) {
    if (checked) selected.add(id);
    else selected.delete(id);
  }
  return anchorId !== null && anchorIndex >= 0 ? anchorId : tabId;
}

export async function sendMessage<T>(msg: unknown): Promise<T | undefined> {
  try {
    return (await browser.runtime.sendMessage(msg)) as T | undefined;
  } catch (err) {
    console.warn("[tabglutton] sendMessage failed", msg, err);
    return undefined;
  }
}

export type PressGate = {
  press(): void;
  release(): void;
  /** Run `fn` now, or right after the release when a pointer is down. */
  run(fn: () => void): void;
};

/**
 * Holds list rewrites that arrive from async work while a pointer is pressed.
 * A click fires only when press and release land on the same element, so a
 * rebuild in between replaces the button under the cursor and the click is lost
 * without a trace — measured as the row × needing a second click once a list
 * rebuild takes longer than the gap between clicks. Held work runs on
 * `schedule`, a task after the release, so the release's own click is
 * dispatched first. §Row close.
 */
export function createPressGate(
  schedule: (fn: () => void) => void = (fn) => void setTimeout(fn, 0),
): PressGate {
  let pressed = false;
  let held: (() => void)[] = [];
  return {
    press() {
      pressed = true;
    },
    release() {
      pressed = false;
      if (!held.length) return;
      const due = held;
      held = [];
      schedule(() => {
        // Input can outrun a timer: a press that landed first holds these again.
        if (pressed) held = [...due, ...held];
        else for (const fn of due) fn();
      });
    },
    run(fn) {
      if (pressed) held.push(fn);
      else fn();
    },
  };
}

/** Arms `fn` to run after `ms`; the return value disarms it. */
export type Schedule = (fn: () => void, ms: number) => () => void;

const realSchedule: Schedule = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

/**
 * Turn a burst of `poke`s into one `run`: `quietMs` after the last poke, or
 * `ceilingMs` after the first when the burst does not stop, so a page that keeps
 * retitling itself cannot hold the update back forever.
 */
export function createCoalescer(
  run: () => void,
  { quietMs, ceilingMs }: { quietMs: number; ceilingMs: number },
  schedule: Schedule = realSchedule,
): { poke: () => void } {
  let cancelQuiet: (() => void) | null = null;
  let cancelCeiling: (() => void) | null = null;
  const fire = (): void => {
    cancelQuiet?.();
    cancelCeiling?.();
    cancelQuiet = cancelCeiling = null;
    run();
  };
  return {
    poke() {
      cancelQuiet?.();
      cancelQuiet = schedule(fire, quietMs);
      cancelCeiling ??= schedule(fire, ceilingMs);
    },
  };
}

/** Whether DOM focus is a region's to put back after it rebuilds. */
export interface FocusClaim {
  /**
   * Focus is in the region, or fell to `<body>` from it: a removed, hidden or
   * disabled element drops focus there without saying where it went, and an
   * async rebuild can land after that has happened.
   */
  held(): boolean;
  /** The region takes focus over, as a view switch hands it on. */
  take(): void;
  /**
   * The region takes focus over from `control` if it has it: a list action
   * (Dedup, Devour) disables the button that started it, and a disabled button
   * drops focus to `<body>` on Chrome.
   */
  takeFrom(control: Element): void;
}

/**
 * Track whether focus last went into `root` rather than somewhere else. Every
 * list that rebuilds itself (the tab lists, Digest, Recent) asks this, so focus
 * survives a rebuild in every pane and never stays on `<body>`.
 */
export function createFocusClaim(root: HTMLElement): FocusClaim {
  let inside = false;
  root.addEventListener("focusin", () => {
    inside = true;
  });
  // A removed element reports no related target; only focus that really went
  // somewhere else outside the region ends its claim.
  root.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (to instanceof Node && !root.contains(to)) inside = false;
  });
  return {
    held() {
      const active = document.activeElement;
      return inside && (active === null || active === document.body || root.contains(active));
    },
    take() {
      inside = true;
    },
    takeFrom(control) {
      if (document.activeElement === control) inside = true;
    },
  };
}

/**
 * Take closed tabs' rows out of `list` in place and return `tabs` without them.
 * Call it only once the browser has closed the tabs: it is the list catching
 * up, not an optimistic hide. The full rebuild that follows fixes counts and
 * sections, and on a large backlog it takes hundreds of ms. §Row close.
 */
export function dropClosedRows(tabs: PopupTab[], list: HTMLElement, tabIds: number[]): PopupTab[] {
  const closed = new Set(tabIds);
  for (const id of tabIds) list.querySelector(`.tab[data-tab-id="${id}"]`)?.remove();
  return tabs.filter((t) => !closed.has(t.id));
}

/**
 * Rebuild `list` without moving what the reader is looking at. The browser's own
 * scroll anchoring cannot help here: a rebuild replaces every row it would anchor
 * to. Rows are tried top-down because the first one on screen may be the tab that
 * just closed. With nothing scrolled there is nothing to hold, and no layout read.
 */
export function rebuildInPlace(
  scrollers: readonly (HTMLElement | null)[],
  list: HTMLElement,
  rebuild: () => void,
): void {
  const scroller = scrollers.find((s) => s !== null && s.scrollTop > 0);
  if (!scroller) {
    rebuild();
    return;
  }
  const view = scroller.getBoundingClientRect();
  const onScreen: { id: string; top: number }[] = [];
  for (const row of list.querySelectorAll<HTMLElement>(".tab[data-tab-id]")) {
    const { top, bottom } = row.getBoundingClientRect();
    if (bottom > view.top && top < view.bottom) onScreen.push({ id: row.dataset.tabId!, top });
  }
  rebuild();
  for (const { id, top } of onScreen) {
    const row = list.querySelector(`.tab[data-tab-id="${id}"]`);
    if (row) {
      scroller.scrollTop += row.getBoundingClientRect().top - top;
      return;
    }
  }
}

/** Wire a gate to the page's pointer: any press holds, a release or lost focus lets go. */
export function trackPress(gate: PressGate): void {
  document.addEventListener("pointerdown", () => gate.press(), true);
  document.addEventListener("pointerup", () => gate.release(), true);
  document.addEventListener("pointercancel", () => gate.release(), true);
  window.addEventListener("blur", () => gate.release());
}

/**
 * Publish the floating chrome stacks' heights onto `root` as `--chrome-top` /
 * `--chrome-bottom`, so the scroll region can pad itself clear of bars it
 * scrolls underneath. Their heights are not knowable from CSS: the warning
 * banner and the Devour-failures panel appear and disappear inside the stacks,
 * and a hard-coded inset would either clip the first row or leave a gap. The
 * observer is never removed — both surfaces live exactly as long as their page.
 */
export function trackChromeHeights(
  root: HTMLElement | null,
  top: HTMLElement | null,
  bottom: HTMLElement | null,
): void {
  if (!root) return;
  const publish = (): void => {
    if (top) root.style.setProperty("--chrome-top", `${Math.round(top.offsetHeight)}px`);
    if (bottom) root.style.setProperty("--chrome-bottom", `${Math.round(bottom.offsetHeight)}px`);
  };
  publish();
  const observer = new ResizeObserver(publish);
  if (top) observer.observe(top);
  if (bottom) observer.observe(bottom);
}

/**
 * Toggle `chrome-lifted` on `root` from whether anything is scrolled underneath
 * the floating chrome. The material is absent at rest — at the top of the list
 * the queue's padding means there is genuinely nothing behind the header, and a
 * bar tinted over nothing is the vibrant-toolbar look this is trying not to be.
 * Two scrollers are passed because the cockpit moves its scroll from `.queue`
 * out to `.cockpit-main` below 980px; whichever is live answers. Crossing that
 * width hands the scroll over without a scroll event (the queue gets back its
 * old offset silently), so a change in either scroller's size asks again;
 * otherwise rows sat under a bare header until the next scroll.
 */
export function trackScrollLift(root: HTMLElement, scrollers: (HTMLElement | null)[]): void {
  const live = scrollers.filter((el): el is HTMLElement => el !== null);
  if (!live.length) return;
  let frame = 0;
  const update = (): void => {
    frame = 0;
    root.classList.toggle(
      "chrome-lifted",
      live.some((el) => el.scrollTop > 8),
    );
  };
  const onScroll = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(update);
  };
  const resized = new ResizeObserver(onScroll);
  for (const el of live) {
    el.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(el);
  }
  update();
}

/* ---------- scroll rail ---------- */

/**
 * Geometry of the scroll thumb, given the band it travels in.
 *
 * Pure so the arithmetic is testable; `mountScrollRail` supplies the live
 * numbers. `null` means there is nothing to scroll and the rail should be
 * absent rather than showing a full-length thumb, which reads as a stuck one.
 */
export interface RailMetrics {
  /** Height of the band the thumb travels in, in px — not the scrollport's. */
  track: number;
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
}

export interface RailThumb {
  height: number;
  /** Distance from the top of the track, in px. */
  offset: number;
}

/**
 * Below this a thumb on a long list becomes a dot too small to grab. Trading
 * proportionality for a usable target is what every native scrollbar does.
 */
export const RAIL_MIN_THUMB = 28;

export function railThumb(m: RailMetrics): RailThumb | null {
  const range = m.scrollHeight - m.clientHeight;
  if (range <= 1 || m.track <= 0) return null;
  const proportional = Math.round((m.track * m.clientHeight) / m.scrollHeight);
  const height = Math.min(m.track, Math.max(RAIL_MIN_THUMB, proportional));
  const travel = m.track - height;
  const progress = Math.min(1, Math.max(0, m.scrollTop / range));
  return { height, offset: Math.round(travel * progress) };
}

/**
 * The `scrollTop` a thumb of `thumbHeight` dragged to `offset` px down the
 * track corresponds to. The inverse of {@link railThumb}, and not derivable
 * from it: the clamp to `RAIL_MIN_THUMB` makes the mapping non-proportional,
 * so a drag has to divide by the thumb's real travel rather than by the track.
 */
/**
 * A wheel event's travel in pixels.
 *
 * `deltaY` is only in pixels when `deltaMode` says so — Gecko reports lines for
 * a real mouse wheel — so a handler that forwards the raw number scrolls a
 * couple of pixels per notch there and feels broken.
 */
export function wheelPixels(deltaY: number, deltaMode: number, pageHeight: number): number {
  if (deltaMode === 1) return deltaY * WHEEL_LINE_HEIGHT;
  if (deltaMode === 2) return deltaY * pageHeight;
  return deltaY;
}

/** Gecko's own default for a wheel line when it has no better answer. */
export const WHEEL_LINE_HEIGHT = 16;

export function railScrollTop(m: RailMetrics, thumbHeight: number, offset: number): number {
  const travel = m.track - thumbHeight;
  const range = m.scrollHeight - m.clientHeight;
  if (travel <= 0 || range <= 0) return 0;
  return (Math.min(travel, Math.max(0, offset)) / travel) * range;
}

/**
 * Draw the list's scroll affordance over the band between the floating chrome
 * stacks, instead of over the whole window.
 *
 * The popup's list and the cockpit's queue are full-viewport-height scroll
 * containers that pad themselves clear of the fixed chrome, so rows pass *under*
 * the glass — that passage is the only thing the material is describing. A
 * native scrollbar always spans its scrollport, so it ran from the top of the
 * window to the bottom, level with bars the list never reaches; in full screen,
 * with no browser chrome above it, that is unmissable ([#67]).
 *
 * Neither engine can inset a native track — Blink takes a margin on
 * `::-webkit-scrollbar-track`, Gecko's entire vocabulary is `scrollbar-width`
 * and `scrollbar-color` — so the native bar is hidden on both (`.u-rail-host`)
 * and the thumb is drawn here. The rail is **decorative**: the scroller stays
 * natively scrollable, so the wheel, the keyboard, and `scroll-padding-block`
 * are untouched, and it is `aria-hidden` because it duplicates no state a
 * screen reader is missing. It only ever reads and sets `scrollTop`, and the
 * track is `pointer-events: none` so the strip it lies over keeps scrolling on
 * a wheel the way the native bar did.
 *
 * `scrollers` takes the same pair `trackScrollLift` does, for the same reason:
 * the cockpit moves its scroll from `.queue` out to `.cockpit-main` below
 * 980px, so which element is live is a question of layout, re-asked on every
 * draw rather than answered once at mount.
 */
export function mountScrollRail(rail: HTMLElement | null, scrollers: (HTMLElement | null)[]): void {
  if (!rail) return;
  const thumb = rail.querySelector<HTMLElement>(".scroll-rail-thumb");
  const live = scrollers.filter((el): el is HTMLElement => el !== null);
  if (!thumb || !live.length) return;

  const active = (): HTMLElement | null =>
    live.find((el) => el.scrollHeight - el.clientHeight > 1) ?? null;

  const metrics = (el: HTMLElement): RailMetrics => ({
    track: rail.clientHeight,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
  });

  let frame = 0;
  const draw = (): void => {
    frame = 0;
    const el = active();
    if (!el) {
      rail.hidden = true;
      return;
    }
    // Unhidden *before* the track is measured, not after: `hidden` is
    // `display: none`, whose `clientHeight` is 0, which `railThumb` reads as
    // nothing to scroll — so a rail that starts hidden could never show
    // itself again. Re-hiding below happens in the same frame, so nothing
    // paints in between.
    rail.hidden = false;
    const geometry = railThumb(metrics(el));
    if (!geometry) {
      rail.hidden = true;
      return;
    }
    // Hung off the scroller's *content* edge, not the window's and not its
    // border box: the queue is a centred measure on a wide display, so the
    // window edge can be several hundred px away from the list, and the two
    // scrollers carry very different padding — matching the border box put the
    // rail flush against the frame in the narrow layout while every other
    // element held the `--edge` inset. CSS pulls it back out into its gutter.
    const box = el.getBoundingClientRect();
    const padding = Number.parseFloat(getComputedStyle(el).paddingRight) || 0;
    rail.style.right = `${Math.max(0, Math.round(window.innerWidth - box.right + padding))}px`;
    thumb.style.height = `${geometry.height}px`;
    thumb.style.transform = `translateY(${geometry.offset}px)`;
  };
  const schedule = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(draw);
  };

  for (const el of live) {
    el.addEventListener("scroll", schedule, { passive: true });
    // A re-render replaces the rows without scrolling or resizing anything, so
    // neither listener above would fire and the thumb would keep the length of
    // the list it was drawn for. Filtering is exactly that.
    new MutationObserver(schedule).observe(el, { childList: true, subtree: true });
    new ResizeObserver(schedule).observe(el);
  }
  // The chrome stacks change height when the warning banner or the failures
  // panel appears, and the rail is inset off their measured heights.
  new ResizeObserver(schedule).observe(rail);
  window.addEventListener("resize", schedule);

  thumb.addEventListener("pointerdown", (ev: PointerEvent) => {
    const el = active();
    if (!el) return;
    ev.preventDefault();
    // Only where the drag *started* is snapshotted. The geometry it maps
    // through is re-read every move, because a Devour run re-renders the rows
    // and grows the failures panel while the pointer is down — that changes
    // `scrollHeight` and, through `--chrome-bottom`, the track itself. Mapping
    // against stale numbers while `draw` repaints from live ones is the thumb
    // visibly sliding away from the cursor.
    const startY = ev.clientY;
    const startOffset = railThumb(metrics(el))?.offset ?? 0;
    const stop = new AbortController();
    thumb.setPointerCapture(ev.pointerId);
    rail.classList.add("dragging");
    const end = (): void => {
      stop.abort();
      rail.classList.remove("dragging");
    };
    thumb.addEventListener(
      "pointermove",
      (move: PointerEvent) => {
        el.scrollTop = railScrollTop(
          metrics(el),
          thumb.offsetHeight,
          startOffset + (move.clientY - startY),
        );
      },
      { signal: stop.signal },
    );
    // One signal for all three: `pointerup` and `pointercancel` are mutually
    // exclusive, so registering them `once` each leaves the loser attached for
    // the life of the page, one closure per drag.
    thumb.addEventListener("pointerup", end, { signal: stop.signal });
    thumb.addEventListener("pointercancel", end, { signal: stop.signal });
  });

  // The thumb has to stay pointer-interactive to be draggable, which makes it
  // the one part of the rail that can still swallow a wheel — measured at
  // exactly that: 600px of travel over a row and over the bare track, zero over
  // the thumb. The native bar this replaces scrolled its element on a wheel, so
  // the event is forwarded rather than the affordance surrendered. Bound on the
  // rail, which the thumb bubbles to.
  rail.addEventListener(
    "wheel",
    (ev: WheelEvent) => {
      const el = active();
      if (!el) return;
      ev.preventDefault();
      el.scrollTop += wheelPixels(ev.deltaY, ev.deltaMode, el.clientHeight);
    },
    { passive: false },
  );

  draw();
}

export function prettifyShortcut(raw: string): string {
  const isMac = navigator.platform.toLowerCase().includes("mac");
  return raw
    .split("+")
    .map((part) => {
      const key = part.trim();
      if (!isMac) return key;
      switch (key) {
        case "Command":
        case "MacCtrl":
          return "⌘";
        case "Ctrl":
          return "⌃";
        case "Alt":
        case "Option":
          return "⌥";
        case "Shift":
          return "⇧";
        default:
          return key.length === 1 ? key.toUpperCase() : key;
      }
    })
    .join(isMac ? "" : "+");
}
