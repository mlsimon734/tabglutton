import type {
  ApplyGroupingResponse,
  ClipFailure,
  ClipSelectedTabsResponse,
  CloseDuplicatesResponse,
  CloseTabsResponse,
  GetScopedTabsResponse,
  PopupTab,
  UndoCloseResponse,
} from "../src/background.js";
import type { SyncedTab } from "../src/dedup.js";
import { planGrouping, plannedTabCount, type GroupingPlan } from "../src/grouping.js";
import { DigestPanel } from "./digest-panel.js";
import { RecentPanel } from "./recent-panel.js";
import { openOptionsUi } from "../src/open-options.js";
import { CLIP_ORIGINS, DOWNLOADS_GONE, requestOrigins } from "../src/permissions.js";
import { pickRule, ruleLabel, type SiteRule } from "../src/site-rules.js";
import {
  X_ORIGINS,
  xBookmarkFailureText,
  xPostId,
  type XBookmarkOutcome,
} from "../src/x-bookmark.js";
import {
  clipNeedsPageAccess,
  clipsToFile,
  hasClipDestination,
  type Settings,
} from "../src/storage.js";
import {
  clipFilterMatches,
  clipSummary,
  computeDedupCount,
  createCoalescer,
  createFocusClaim,
  createPressGate,
  devourTitle,
  dropClosedRows,
  rebuildInPlace,
  hostInitial,
  breakableSegments,
  hostOf,
  listCommand,
  markdownForTabs,
  reopenedText,
  ruleMark,
  selectTabRange,
  selectedTabsInUiOrder,
  sendMessage,
  type TabGroup,
  mountScrollRail,
  trackChromeHeights,
  trackPress,
  trackScrollLift,
  visibleGroups,
  visibleTabIds,
  type ClipFilter,
  type ListCommand,
} from "./lib.js";
import {
  focusAfterClose,
  focusRow,
  focusSurvivor,
  renderFailureRows,
  renderTabList,
  replaceTabList,
  setTabStop,
  stepFocus,
  stepGroup,
  ageTitle,
  tabTitle,
  type RowHost,
} from "./tab-rows.js";
import { announce, mountToast } from "./toast.js";

type CockpitView = "tabs" | "digest" | "recent";

/** What the address's hash asks for. */
function viewFromHash(hash: string): CockpitView {
  return hash === "#digest" ? "digest" : hash === "#recent" ? "recent" : "tabs";
}

interface CockpitState {
  scopedTabs: PopupTab[];
  /** Every window's tabs on Zen, so duplicate sets pair synced copies as the background does. */
  syncedWindows: SyncedTab[] | undefined;
  settings: Settings | null;
  filter: string;
  /** Deliberately not persisted: a hidden filter surviving a reopen is a bug report. */
  clipFilter: ClipFilter;
  selected: Set<number>;
  selectionAnchor: number | null;
  dedupCount: number;
  clipping: boolean;
  devourFailures: ClipFailure[];
  focusedTabId: number | null;
  stickyOrder: string[] | null;
  /** The grouping plan on preview. Apply sends exactly this; Cancel drops it. */
  groupPlan: GroupingPlan | null;
  /** The queue of tabs, an agent's digest (`#digest`), or the last week (`#recent`). */
  view: CockpitView;
  /**
   * X posts bookmarked (or being bookmarked) from their rows, this visit only:
   * what the page said when Tabglutton clicked, not a claim about X now.
   */
  xBookmarks: Map<number, "pending" | "done">;
}

const CLIPPER_PATH = "Clippings";

const groupsEl = document.getElementById("groups") as HTMLUListElement;
const emptyEl = document.getElementById("empty") as HTMLDivElement;
const emptyTitleEl = document.getElementById("empty-title") as HTMLParagraphElement;
const emptySubEl = document.getElementById("empty-sub") as HTMLParagraphElement;
const filterInput = document.getElementById("filter") as HTMLInputElement;
const clipFilterEl = document.getElementById("clip-filter") as HTMLDivElement;
const selectAllBtn = document.getElementById("select-all") as HTMLButtonElement;
const selectionSummaryEl = document.getElementById("selection-summary") as HTMLSpanElement;
const dedupBtn = document.getElementById("dedup") as HTMLButtonElement;
const dedupCountEl = document.getElementById("dedup-count") as HTMLSpanElement;
const optionsBtn = document.getElementById("open-options") as HTMLButtonElement;
const clipCurrentBtn = document.getElementById("clip-current") as HTMLButtonElement;
const clipCountEl = document.getElementById("clip-count") as HTMLSpanElement;
const copyUrlsBtn = document.getElementById("copy-urls") as HTMLButtonElement;
const closeSelectedBtn = document.getElementById("close-selected") as HTMLButtonElement;
const liveEl = document.getElementById("announce") as HTMLDivElement;
const toast = mountToast(document.getElementById("toast") as HTMLDivElement, liveEl);
const logoMarkEl = document.getElementById("logo-mark") as HTMLElement | null;
const inspectorEl = document.getElementById("inspector-content") as HTMLElement;
const devourFailuresEl = document.getElementById("devour-failures") as HTMLElement;
const devourFailuresCountEl = document.getElementById("devour-failures-count") as HTMLSpanElement;
const devourFailuresListEl = document.getElementById("devour-failures-list") as HTMLUListElement;
const devourRetryAllBtn = document.getElementById("devour-retry-all") as HTMLButtonElement;
const devourDismissBtn = document.getElementById("devour-dismiss") as HTMLButtonElement;
const groupTabsBtn = document.getElementById("group-tabs") as HTMLButtonElement;
const groupPreviewEl = document.getElementById("group-preview") as HTMLElement;
const groupPreviewCountEl = document.getElementById("group-preview-count") as HTMLSpanElement;
const groupPreviewListEl = document.getElementById("group-preview-list") as HTMLUListElement;
const groupPreviewNoteEl = document.getElementById("group-preview-note") as HTMLParagraphElement;
const groupApplyBtn = document.getElementById("group-apply") as HTMLButtonElement;
const groupCancelBtn = document.getElementById("group-cancel") as HTMLButtonElement;
const kbdBookmarkEl = document.getElementById("kbd-bookmark") as HTMLElement;
const viewSwitchEl = document.getElementById("view-switch") as HTMLDivElement;
const digestEl = document.getElementById("digest") as HTMLDivElement;
const digestWaitingEl = document.getElementById("digest-waiting") as HTMLSpanElement;
const recentEl = document.getElementById("recent") as HTMLDivElement;

/** Holds async list rewrites while a pointer is down (lib.ts `createPressGate`). */
const listGate = createPressGate();
/** The list scrolls in `.queue`, or in `.cockpit-main` once the layout narrows. */
const listScrollers = [
  document.querySelector<HTMLElement>(".queue"),
  document.querySelector<HTMLElement>(".cockpit-main"),
] as const;
/** Whether DOM focus is the list's to put back after a rebuild (lib.ts `createFocusClaim`). */
const listFocus = createFocusClaim(groupsEl);
/** The row ids the list showed last, so a rebuild can hand a gone row's focus on. */
let renderedIds: number[] = [];

const state: CockpitState = {
  scopedTabs: [],
  syncedWindows: undefined,
  settings: null,
  filter: "",
  clipFilter: "all",
  selected: new Set(),
  selectionAnchor: null,
  dedupCount: 0,
  clipping: false,
  devourFailures: [],
  focusedTabId: null,
  stickyOrder: null,
  groupPlan: null,
  view: viewFromHash(location.hash),
  xBookmarks: new Map(),
};

const digestPanel = new DigestPanel(digestEl, {
  toast: (text, undo) => toast.show(text, undo),
  onList: () => renderViewSwitch(),
});

const recentPanel = new RecentPanel(recentEl, {
  toast: (text, undo) => toast.show(text, undo),
  openDigest: (digestId) => {
    digestPanel.select(digestId);
    setView("digest");
  },
  onUndone: () => void refresh(),
});

/** The views `v` steps through: Digest only once there is a digest to show. */
function views(): CockpitView[] {
  return digestPanel.hasDigests || state.view === "digest"
    ? ["tabs", "digest", "recent"]
    : ["tabs", "recent"];
}

/**
 * Tabs and Recent are always there; Digest appears once there is a digest to
 * switch to, and stays while it is showing so there is always a way back.
 */
function renderViewSwitch(): void {
  const shown = views();
  for (const btn of viewSwitchEl.querySelectorAll<HTMLButtonElement>(".seg-btn")) {
    const view = btn.dataset.view as CockpitView;
    const on = view === state.view;
    btn.hidden = !shown.includes(view);
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", String(on));
  }
  const waiting = digestPanel.waiting;
  digestWaitingEl.hidden = waiting === 0 || state.view === "digest";
  digestWaitingEl.textContent = String(waiting);
}

/**
 * `carryFocus`: focus was in the pane being left (or had already fallen to
 * `<body>`), so the new pane takes it. Hiding the old pane would otherwise drop
 * it to `<body>`.
 */
function setView(view: CockpitView, carryFocus = false): void {
  if (carryFocus && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  state.view = view;
  const doc = view !== "tabs";
  document.body.classList.toggle("doc-mode", doc);
  document.body.classList.toggle("digest-mode", view === "digest");
  document.body.classList.toggle("recent-mode", view === "recent");
  digestEl.hidden = view !== "digest";
  recentEl.hidden = view !== "recent";
  groupsEl.hidden = doc;
  if (doc) {
    emptyEl.hidden = true;
    discardGroupPreview();
  }
  const hash = doc ? `#${view}` : "";
  if (location.hash !== hash) {
    history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
  }
  if (carryFocus && view === "tabs") listFocus.take();
  digestPanel.setActive(view === "digest", carryFocus);
  recentPanel.setActive(view === "recent", carryFocus);
  renderViewSwitch();
  render();
}

/** `v`: the next view along, wrapping, taking focus along when a pane had it. */
function cycleView(): void {
  const list = views();
  const active = document.activeElement;
  const inPane =
    active === null ||
    active === document.body ||
    [groupsEl, digestEl, recentEl].some((pane) => pane.contains(active));
  setView(list[(list.indexOf(state.view) + 1) % list.length] ?? "tabs", inPane);
}

/** Buttons carry the state; `aria-pressed` is what a screen reader reads off. */
function renderClipFilter(): void {
  const clipped = state.scopedTabs.filter((t) => t.clipped !== undefined).length;
  for (const btn of clipFilterEl.querySelectorAll<HTMLButtonElement>(".seg-btn")) {
    const on = btn.dataset.clipFilter === state.clipFilter;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", String(on));
  }
  // Nothing remembered means nothing to sort by, and three buttons that all
  // show the same list are three ways to wonder what they do.
  clipFilterEl.hidden = clipped === 0 && state.clipFilter === "all";
}

function renderEmpty(groups: TabGroup[]): void {
  if (groups.length > 0) {
    emptyEl.hidden = true;
    return;
  }
  emptyEl.hidden = false;
  if (
    state.clipFilter !== "all" &&
    !state.scopedTabs.some((t) => clipFilterMatches(t, state.clipFilter))
  ) {
    emptyTitleEl.textContent =
      state.clipFilter === "clipped" ? "Nothing here is clipped." : "Everything here is clipped.";
    emptySubEl.textContent =
      state.clipFilter === "clipped"
        ? "Tabglutton has no record of clipping any of these pages."
        : "Every tab in scope is one Tabglutton remembers clipping — which is not a promise the notes are still on disk.";
  } else if (state.filter.trim()) {
    emptyTitleEl.textContent = "No matches.";
    emptySubEl.textContent = `No tabs match “${state.filter}”.`;
  } else {
    emptyTitleEl.textContent = "No tabs in scope.";
    emptySubEl.textContent =
      state.settings?.scope === "current-window"
        ? "Scope: current window only."
        : "Scope: active workspace (visible tabs).";
  }
}

/** Focus a row: the inspector follows, and DOM focus goes with it so a screen reader does too. */
function setFocusedTab(tabId: number | null, scroll = false): void {
  state.focusedTabId = tabId;
  renderInspector();
  if (tabId !== null) focusRow(groupsEl, tabId, scroll);
}

const rowHost = (): RowHost => ({
  settings: state.settings,
  selected: state.selected,
  focusedTabId: state.focusedTabId,
  now: Date.now(),
  activate: (tab) => setFocusedTab(tab.id),
  activateTitle: "Click to inspect (↵ switches to it)",
  toggle: (tab, checked, shift) => {
    state.selectionAnchor = selectTabRange(
      state.selected,
      visibleTabIds(currentGroups()),
      shift ? state.selectionAnchor : null,
      tab.id,
      checked,
    );
    render();
  },
  setSelection: (ids, select) => {
    for (const id of ids) {
      if (select) state.selected.add(id);
      else state.selected.delete(id);
    }
    render();
  },
  close: (tab) => void closeTabs([tab.id]),
  marks: (tab) => {
    const bookmark = state.xBookmarks.get(tab.id);
    if (!bookmark) return [];
    // A mark, not just the row button, because row actions show only on hover.
    const pill = document.createElement("span");
    pill.className = `x-bookmark-pill ${bookmark}`;
    pill.textContent = bookmark === "done" ? "bookmarked" : "bookmarking…";
    pill.title =
      bookmark === "done"
        ? "Bookmarked on X from here: the post showed its bookmark as on"
        : "Waking the tab and clicking bookmark on X";
    return [pill];
  },
  actions: (tab) => {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "icon";
    openBtn.title = "Switch to this tab (↵)";
    openBtn.setAttribute("aria-label", `Switch to ${tabTitle(tab)}`);
    openBtn.append(makeOpenIcon());
    openBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void sendMessage({ type: "focus-tab", tabId: tab.id });
    });
    return xPostId(tab.url) ? [renderBookmarkButton(tab.id), openBtn] : [openBtn];
  },
});

function renderBookmarkButton(tabId: number): HTMLButtonElement {
  const status = state.xBookmarks.get(tabId);
  const btn = document.createElement("button");
  btn.className = "icon x-bookmark";
  if (status) btn.classList.add(status);
  btn.disabled = status !== undefined;
  btn.title =
    status === "done"
      ? "Bookmarked on X"
      : status === "pending"
        ? "Bookmarking on X…"
        : "Bookmark this post on X and close the tab (b)";
  btn.setAttribute("aria-label", btn.title);
  btn.append(makeBookmarkIcon(status === "done"));
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    void bookmarkRow(tabId);
  });
  return btn;
}

/**
 * Bookmarks the row's post by clicking in its tab (src/x-bookmark.ts), then
 * closes the tab: the post is kept on X, which is the point of the press. A
 * failure leaves the tab open. Presses queue in the background, a few tabs
 * waking at a time, so the user can click down the list without waiting.
 */
async function bookmarkRow(tabId: number): Promise<void> {
  if (state.xBookmarks.has(tabId)) return;
  // Marked before the await, so a double press cannot send two clicks into the
  // tab, which on X could toggle the bookmark back off.
  state.xBookmarks.set(tabId, "pending");
  // The first await, deliberately: Chrome asks for x.com access only on the
  // click's own activation (src/permissions.ts `requestOrigins`). Held already,
  // and always on Firefox, it resolves without showing anything.
  if (!(await requestOrigins(X_ORIGINS))) {
    state.xBookmarks.delete(tabId);
    toast.show("Bookmarking needs access to x.com.");
    return;
  }
  listGate.run(render);
  const outcome = await sendMessage<XBookmarkOutcome>({ type: "bookmark-x-post", tabId });
  if (outcome?.ok) {
    // "done" outlives the row only if the close fails, and then says why it is still open.
    state.xBookmarks.set(tabId, "done");
    await closeTabs([tabId]);
    if (!state.scopedTabs.some((t) => t.id === tabId)) state.xBookmarks.delete(tabId);
  } else {
    state.xBookmarks.delete(tabId);
    toast.show(outcome ? xBookmarkFailureText(outcome) : "Tabglutton did not answer. Try again.");
  }
  listGate.run(render);
}

function renderSelectionSummary(visibleIds: number[]): void {
  const total = state.scopedTabs.length;
  const selected = state.selected.size;
  const visible = new Set(visibleIds);
  const hidden = [...state.selected].filter((id) => !visible.has(id)).length;
  // A selection the filter hides is said outright: Devour and Close act on it.
  const text =
    `${selected} of ${total} selected` + (hidden > 0 ? ` · ${hidden} hidden by filter` : "");
  if (selectionSummaryEl.textContent !== text) selectionSummaryEl.textContent = text;

  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => state.selected.has(id));
  selectAllBtn.textContent = allVisibleSelected ? "Deselect all" : "Select all";
  selectAllBtn.disabled = visibleIds.length === 0;

  const hasSelection = selected > 0;
  copyUrlsBtn.disabled = !hasSelection;
  clipCurrentBtn.disabled = !hasSelection || state.clipping;
  closeSelectedBtn.disabled = !hasSelection;
  if (!state.clipping) clipCurrentBtn.title = devourTitle(state.settings);

  if (selected > 0) {
    clipCountEl.hidden = false;
    clipCountEl.textContent = String(selected);
  } else {
    clipCountEl.hidden = true;
  }
}

function renderDedupBadge(): void {
  state.dedupCount = computeDedupCount(state.scopedTabs, state.settings, state.syncedWindows);
  dedupBtn.disabled = state.dedupCount === 0 || state.clipping;
  if (state.dedupCount > 0) {
    dedupCountEl.hidden = false;
    dedupCountEl.textContent = String(state.dedupCount);
  } else {
    dedupCountEl.hidden = true;
  }
}

function renderDevourFailures(): void {
  const failures = state.devourFailures;
  if (!failures.length) {
    devourFailuresEl.hidden = true;
    devourFailuresListEl.replaceChildren();
    return;
  }
  devourFailuresEl.hidden = false;
  devourFailuresCountEl.textContent = String(failures.length);
  devourRetryAllBtn.disabled = state.clipping;
  devourDismissBtn.disabled = state.clipping;
  devourFailuresListEl.replaceChildren(
    ...renderFailureRows(failures, state.clipping, (ids) => void retryFailures(ids)),
  );
}

/* ---------- rule grouping ---------- */

/**
 * The preview is the whole contract with the user: silently reordering a few
 * hundred tabs is alarming even though it is non-destructive, so nothing is
 * grouped until this panel has shown exactly what will move — and Apply sends
 * the previewed plan itself, not a fresh computation that could have drifted.
 */
function previewGrouping(): void {
  if (!state.settings) return;
  state.groupPlan = planGrouping(
    state.scopedTabs,
    state.settings.siteRules,
    state.settings.groupingSkipList,
  );
  renderGroupPreview();
}

function discardGroupPreview(): void {
  state.groupPlan = null;
  renderGroupPreview();
}

function windowLabelsNeeded(plan: GroupingPlan): boolean {
  return new Set(plan.groups.map((g) => g.windowId)).size > 1;
}

function renderGroupPreview(): void {
  const plan = state.groupPlan;
  if (!plan) {
    groupPreviewEl.hidden = true;
    groupPreviewListEl.replaceChildren();
    return;
  }
  groupPreviewEl.hidden = false;

  const moved = plannedTabCount(plan);
  groupPreviewCountEl.hidden = moved === 0;
  groupPreviewCountEl.textContent = String(moved);
  groupApplyBtn.disabled = moved === 0;

  const multiWindow = windowLabelsNeeded(plan);
  const rows = plan.groups.map((g) => {
    const li = document.createElement("li");
    li.className = "group-preview-row";
    const swatch = document.createElement("span");
    swatch.className = `group-swatch swatch-${g.color}`;
    const name = document.createElement("span");
    name.className = "group-preview-name";
    name.textContent = g.name;
    const count = document.createElement("span");
    count.className = "group-preview-tabs";
    count.textContent =
      `${g.tabIds.length} ${g.tabIds.length === 1 ? "tab" : "tabs"}` +
      (multiWindow ? ` · window ${g.windowId}` : "");
    li.append(swatch, name, count);
    return li;
  });
  groupPreviewListEl.replaceChildren(...rows);

  const notes: string[] = [];
  if (moved === 0) {
    notes.push(
      "Nothing to group — no rule with a group matches this scope. Give a rule a group in Settings.",
    );
  }
  if (plan.pinnedExcluded > 0) {
    notes.push(
      `${plan.pinnedExcluded} pinned ${plan.pinnedExcluded === 1 ? "tab" : "tabs"} excluded — grouping would unpin them.`,
    );
  }
  if (plan.skippedBySkipList > 0) {
    notes.push(`${plan.skippedBySkipList} parked by the skip list.`);
  }
  if (plan.unmatched > 0 && moved > 0) {
    notes.push(
      `${plan.unmatched} unmatched ${plan.unmatched === 1 ? "tab stays" : "tabs stay"} put.`,
    );
  }
  groupPreviewNoteEl.textContent = notes.join(" ");
  groupPreviewNoteEl.hidden = notes.length === 0;
}

async function applyGroupPreview(): Promise<void> {
  const plan = state.groupPlan;
  if (!plan || plannedTabCount(plan) === 0) return;
  groupApplyBtn.disabled = true;
  const res = await sendMessage<ApplyGroupingResponse>({
    type: "apply-grouping",
    groups: plan.groups,
  });
  if (!res) {
    groupPreviewNoteEl.textContent = "Grouping failed — the background page did not answer.";
    groupApplyBtn.disabled = false;
    return;
  }
  if (res.unsupported) {
    // A stated fact, in the panel that asked: nothing moved.
    groupPreviewNoteEl.textContent = res.unsupported;
    groupApplyBtn.disabled = false;
    return;
  }
  discardGroupPreview();
  const original = groupTabsBtn.textContent;
  groupTabsBtn.textContent = `Grouped ${res.grouped}`;
  setTimeout(() => {
    groupTabsBtn.textContent = original;
  }, 1600);
  await refresh();
}

/* ---------- inspector ---------- */

function sanitizeFileName(name: string): string {
  let s = Array.from(name)
    .filter((c) => c.charCodeAt(0) >= 32)
    .join("")
    .replace(/[#[\]|^]/g, "")
    .replace(/[/:]/g, "")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 245);
  if (!s) s = "Untitled";
  return s;
}

function targetFolder(rule: SiteRule | null): string {
  return rule ? `${CLIPPER_PATH}/${rule.subfolder}` : CLIPPER_PATH;
}

function focusedTab(): PopupTab | null {
  if (state.focusedTabId === null) return null;
  return state.scopedTabs.find((t) => t.id === state.focusedTabId) ?? null;
}

function renderInspector(): void {
  inspectorEl.replaceChildren();
  const tab = focusedTab();
  // The legend's `b` hint follows the focused row, wherever it moved from.
  kbdBookmarkEl.hidden = !xPostId(tab?.url);
  // What a clip's path is rooted at. File mode writes into the browser's
  // download folder, which needs no setting up, so the setup prompt below
  // belongs only to an Obsidian destination that has no vault yet.
  const root = clipsToFile(state.settings)
    ? "Downloads"
    : (state.settings?.obsidianVault.trim() ?? "");

  // The pane only exists when it has something to say. With a destination set and
  // no tab focused it held nothing but a restatement of the footer's keyboard
  // legend, and reserved ~40% of the window to do it — the queue takes that
  // width instead.
  document.body.classList.toggle("inspecting", !root || tab !== null);

  if (!root) {
    inspectorEl.append(renderInspectorSetup());
    return;
  }
  if (!tab) return;
  inspectorEl.append(renderInspectorPreview(tab, root));
}

const SVG_NS = "http://www.w3.org/2000/svg";

function makeOpenIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", "M6 3H3v3M3 13l10-10M10 3h3v3");
  svg.append(path);
  return svg;
}

function makeBookmarkIcon(filled: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", filled ? "currentColor" : "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", "M4 2.5h8v11l-4-3-4 3z");
  svg.append(path);
  return svg;
}

function renderInspectorSetup(): HTMLElement {
  const div = document.createElement("div");
  div.className = "inspector-setup";
  const h = document.createElement("h3");
  h.textContent = "Set an Obsidian vault first";

  const code = document.createElement("code");
  code.textContent = "Clippings/";
  const p = document.createElement("p");
  p.append(
    "Tabglutton routes devoured pages into your Obsidian vault under ",
    code,
    ". Open settings to point it at the vault name as it appears in Obsidian's switcher.",
  );

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "primary";
  btn.textContent = "Open settings";
  btn.addEventListener("click", () => void openOptionsUi());
  div.append(h, p, btn);
  return div;
}

function renderInspectorPreview(tab: PopupTab, root: string): HTMLElement {
  const wrap = document.createElement("div");

  const head = document.createElement("section");
  head.className = "inspector-section inspector-head";
  const fav = document.createElement("span");
  fav.className = "favicon";
  if (tab.favIconUrl) {
    fav.style.backgroundImage = `url("${tab.favIconUrl}")`;
  } else {
    fav.classList.add("fallback");
    fav.textContent = hostInitial(hostOf(tab.url));
  }
  const headText = document.createElement("div");
  headText.style.minWidth = "0";
  const t = document.createElement("div");
  t.className = "inspector-title";
  t.textContent = tab.title || tab.url || "(untitled)";
  const u = document.createElement("div");
  u.className = "inspector-url";
  appendBreakable(u, tab.url ?? "");
  headText.append(t, u);
  const facts = ageTitle(tab, Date.now()).split("\n").filter(Boolean);
  if (facts.length) {
    const when = document.createElement("div");
    when.className = "inspector-when";
    when.textContent = facts.map((f) => f.replace(/\.$/, "")).join(" · ");
    headText.append(when);
  }
  head.append(fav, headText);
  wrap.append(head);

  const rule = tab.url && state.settings ? pickRule(tab.url, state.settings.siteRules) : null;
  const folder = targetFolder(rule);
  const fileName = sanitizeFileName(tab.title || tab.url || "Untitled");
  const disposition = rule?.disposition ?? "devour";

  const pathSection = document.createElement("section");
  pathSection.className = "inspector-section";
  const pathLabel = document.createElement("span");
  pathLabel.className = "inspector-section-label";
  pathLabel.textContent = disposition === "devour" ? "Will save to" : "On devour";
  const path = document.createElement("div");
  path.className = "inspector-path";
  if (disposition === "devour") {
    const rootEl = document.createElement("strong");
    rootEl.textContent = root;
    path.append(rootEl);
    appendBreakable(path, ` / ${folder} / ${fileName}.md`);
  } else {
    // A rule that keeps, closes, or reroutes the tab means the save path above
    // would describe something that will not happen — say what will instead.
    path.textContent =
      disposition === "never-devour"
        ? "Kept open — a site rule keeps this site out of Devour."
        : disposition === "auto-close"
          ? "Closed without saving — a site rule."
          : "Goes to Zotero — a site rule.";
  }
  pathSection.append(pathLabel, path);
  wrap.append(pathSection);

  // Only a tab that will actually become a note gets a frontmatter preview —
  // under "Kept open" or "Closed without saving" it would preview a note the
  // rule just said will not exist.
  if (disposition === "devour") {
    const fmSection = document.createElement("section");
    fmSection.className = "inspector-section";
    const fmLabel = document.createElement("span");
    fmLabel.className = "inspector-section-label";
    fmLabel.textContent = "Frontmatter preview";
    const fm = document.createElement("pre");
    fm.className = "inspector-frontmatter";
    fm.append(buildFrontmatterPreview(tab));
    fmSection.append(fmLabel, fm);
    wrap.append(fmSection);
  }

  const metaSection = document.createElement("section");
  metaSection.className = "inspector-section";
  const metaLabel = document.createElement("span");
  metaLabel.className = "inspector-section-label";
  metaLabel.textContent = "Routing";
  const dl = document.createElement("dl");
  dl.className = "inspector-meta";
  addDef(dl, "Host", hostOf(tab.url));
  addDef(dl, "Rule", rule ? ruleLabel(rule) : "default");
  if (disposition === "devour") {
    // A folder row under a disposition that files nothing would name a place
    // nothing will go.
    addDef(dl, "Folder", folder);
  } else {
    addDef(dl, "Disposition", ruleMark(disposition).label);
  }
  metaSection.append(metaLabel, dl);
  wrap.append(metaSection);

  return wrap;
}

function buildFrontmatterPreview(tab: PopupTab): DocumentFragment {
  const frag = document.createDocumentFragment();
  const created = new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
  const lines: Array<[label: string, value: string, deferred: boolean]> = [
    ["title", `"${(tab.title ?? "").replace(/"/g, '\\"')}"`, false],
    ["source", `"${tab.url ?? ""}"`, false],
    ["author", "(filled on devour)", true],
    ["published", "(filled on devour)", true],
    ["created", created, false],
    ["description", "(filled on devour)", true],
    ["tags", '\n  - "clippings"', false],
  ];
  frag.append(document.createTextNode("---\n"));
  for (const [k, v, deferred] of lines) {
    const key = document.createElement("span");
    key.className = "fm-key";
    key.textContent = `${k}:`;
    frag.append(key);
    if (deferred) {
      const span = document.createElement("span");
      span.className = "fm-deferred";
      span.textContent = ` ${v}`;
      frag.append(span);
    } else {
      frag.append(document.createTextNode(v.startsWith("\n") ? v : ` ${v}`));
    }
    frag.append(document.createTextNode("\n"));
  }
  frag.append(document.createTextNode("---"));
  return frag;
}

/**
 * Text with a line-break opportunity after every separator, so a long path or
 * URL wraps at "/" rather than mid-word ("Mod / els.md").
 */
function appendBreakable(el: HTMLElement, text: string): void {
  for (const seg of breakableSegments(text)) el.append(seg, document.createElement("wbr"));
}

function addDef(dl: HTMLElement, term: string, definition: string): void {
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  dd.textContent = definition;
  dl.append(dt, dd);
}

/* ---------- render ---------- */

/** The one place the list model is built, so every reader sees the same filters. */
function currentGroups(): TabGroup[] {
  return visibleGroups(
    state.scopedTabs,
    state.filter,
    state.settings,
    state.stickyOrder,
    state.clipFilter,
    state.syncedWindows,
  );
}

function render(): void {
  if (state.view !== "tabs") {
    // The queue's controls act on a selection the documents do not have.
    document.body.classList.remove("inspecting");
    return;
  }
  renderClipFilter();
  const groups = currentGroups();
  if (state.stickyOrder === null) {
    state.stickyOrder = groups.map((g) => g.key);
  }
  renderEmpty(groups);
  const ids = visibleTabIds(groups);
  const holds = listFocus.held();
  state.focusedTabId = focusSurvivor(renderedIds, ids, state.focusedTabId, holds);
  renderedIds = ids;
  renderDedupBadge();
  replaceTabList(groupsEl, renderTabList(groups, rowHost()), state.focusedTabId, holds);
  setTabStop(groupsEl, ids, state.focusedTabId);
  renderSelectionSummary(ids);
  renderDevourFailures();
  renderInspector();
}

/** Answers land in any order, so only the latest request's answer may be used. */
let refreshSeq = 0;
/** The last answer used, so an event that changed nothing shown costs no rebuild. */
let lastListing = "";
/** A caller asked for a rebuild that has not landed, so no answer may skip it. */
let rebuildOwed = false;

/**
 * `live` is a refresh nothing on this page asked for: a tab changed elsewhere. It
 * skips the rebuild when the answer is unchanged, which also covers the tab events
 * of this page's own closes, and holds the scroll position when it does rebuild.
 */
async function refresh(live = false): Promise<void> {
  const seq = ++refreshSeq;
  rebuildOwed ||= !live;
  const res = await sendMessage<GetScopedTabsResponse>({ type: "get-scoped-tabs" });
  if (!res || seq !== refreshSeq) return;
  // Gecko moves the active tab's `lastAccessed` on every read, which is no change.
  const steady = res.tabs.map((t) => (t.active ? { ...t, lastAccessed: 0 } : t));
  const listing = JSON.stringify([steady, res.syncedElsewhere, res.settings]);
  if (!rebuildOwed && listing === lastListing) return;
  rebuildOwed = false;
  lastListing = listing;
  state.scopedTabs = res.tabs;
  state.syncedWindows = res.syncedElsewhere && [...res.tabs, ...res.syncedElsewhere];
  state.settings = res.settings;
  const open = new Set(state.scopedTabs.map((t) => t.id));
  for (const id of state.selected) {
    if (!open.has(id)) state.selected.delete(id);
  }
  // A focused row that closed hands its focus on in `render` (`focusSurvivor`).
  // The rebuild lands whenever the round trip does; never under a pressed button.
  listGate.run(live ? () => rebuildInPlace(listScrollers, groupsEl, render) : render);
}

async function closeTabs(tabIds: number[]): Promise<void> {
  if (!tabIds.length) return;
  // Focus walks on to the next row that stays, so `x` can be pressed down a list.
  state.focusedTabId = focusAfterClose(visibleTabIds(currentGroups()), state.focusedTabId, tabIds);
  const res = await sendMessage<CloseTabsResponse>({ type: "close-tabs", tabIds });
  if (res) {
    const open = new Set(res.open);
    const gone = tabIds.filter((id) => !open.has(id));
    listGate.run(() => {
      const holds = listFocus.held();
      state.scopedTabs = dropClosedRows(state.scopedTabs, groupsEl, gone);
      if (holds && state.focusedTabId !== null) focusRow(groupsEl, state.focusedTabId, true);
    });
    if (res.batchId) showUndoToast(`Closed ${res.closed}`, [res.batchId]);
  }
  for (const id of tabIds) state.selected.delete(id);
  renderInspector();
  await refresh();
}

function selectedForOps(): PopupTab[] {
  const groups = currentGroups();
  return selectedTabsInUiOrder(groups, state.selected);
}

async function copyUrls(): Promise<void> {
  const tabs = selectedForOps();
  if (!tabs.length) return;
  const original = copyUrlsBtn.textContent;
  copyUrlsBtn.disabled = true;
  copyUrlsBtn.textContent = "Copying…";
  try {
    await navigator.clipboard.writeText(markdownForTabs(tabs));
    copyUrlsBtn.textContent = `Copied ${tabs.length}`;
    setTimeout(() => {
      copyUrlsBtn.textContent = original;
      copyUrlsBtn.disabled = state.selected.size === 0;
    }, 1200);
  } catch (err) {
    console.warn("[tabglutton] clipboard failed", err);
    copyUrlsBtn.textContent = "Copy failed";
    setTimeout(() => {
      copyUrlsBtn.textContent = original;
      copyUrlsBtn.disabled = state.selected.size === 0;
    }, 1500);
  }
}

function mergeClipFailures(retriedTabIds: number[], newFailures: ClipFailure[]): void {
  const retried = new Set(retriedTabIds);
  state.devourFailures = state.devourFailures.filter((f) => !retried.has(f.tabId));
  state.devourFailures.push(...newFailures);
}

function setDevourProgress(completed: number, total: number): void {
  const label = clipCurrentBtn.querySelector(".primary-label") as HTMLElement | null;
  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  clipCurrentBtn.style.setProperty("--devour-progress", `${pct}%`);
  if (label) {
    label.textContent = total > 1 ? `Devouring ${completed}/${total}…` : "Devouring…";
  }
}

function clearDevourProgress(): void {
  clipCurrentBtn.style.removeProperty("--devour-progress");
}

async function clipSelected(): Promise<void> {
  const queue = selectedForOps();
  if (!queue.length) return;
  listFocus.takeFrom(clipCurrentBtn);
  const label = clipCurrentBtn.querySelector(".primary-label") as HTMLElement;
  const restore = (text: string, title: string, ms: number) => {
    label.textContent = text;
    clipCurrentBtn.title = title;
    setTimeout(() => {
      label.textContent = "Devour";
      clearDevourProgress();
      state.clipping = false;
      render();
    }, ms);
  };
  // Refusals are said on the button and to a screen reader, which cannot see it.
  const refuse = (text: string, title: string, ms: number) => {
    state.clipping = true;
    clipCurrentBtn.disabled = true;
    announce(liveEl, `${text}. ${title}`);
    restore(text, title, ms);
  };

  if (!hasClipDestination(state.settings)) {
    refuse("Set a vault in Settings", "Devour needs somewhere to put the clips.", 2200);
    return;
  }

  // The first await in this handler, deliberately: Chrome gates
  // permissions.request on the click's transient activation, so any earlier
  // await would spend it and the request would reject as gesture-less. Held
  // already (always, on Firefox) this resolves true without showing anything.
  // `clipNeedsPageAccess` guards it because a Zotero-only run never injects
  // Defuddle — it has to stay synchronous for the same reason. The `d` key
  // reaches here synchronously from its keydown, which is an activation too.
  if (clipNeedsPageAccess(state.settings) && !(await requestOrigins(CLIP_ORIGINS))) {
    refuse("Needs site access", "Tabglutton needs access to the pages it clips.", 2600);
    return;
  }

  state.clipping = true;
  clipCurrentBtn.disabled = true;
  setDevourProgress(0, queue.length);
  announce(liveEl, `Devouring ${queue.length} ${queue.length === 1 ? "tab" : "tabs"}`);

  const tabIds = queue.map((t) => t.id);
  const res = await sendMessage<ClipSelectedTabsResponse>({
    type: "clip-selected-tabs",
    tabIds,
  });

  if (!res) {
    refuse("Devour failed", "Tabglutton didn't answer. Try again.", 2200);
    return;
  }
  if (res.blocked === "downloads-revoked") {
    refuse("Needs downloads", DOWNLOADS_GONE, 2600);
    return;
  }
  if (res.blocked) {
    refuse("Set a vault in Settings", "Devour needs somewhere to put the clips.", 2200);
    return;
  }
  mergeClipFailures(tabIds, res.failures);
  await refresh();
  // The run's result, said where it stays to be read (and is announced) rather
  // than only on the button for a moment, with one Undo for everything it closed.
  showUndoToast(clipSummary(res), res.closedBatchIds);
  restore("Devour", "", 0);
}

async function retryFailures(tabIds: number[]): Promise<void> {
  if (state.clipping || !tabIds.length) return;
  if (!hasClipDestination(state.settings)) return;
  state.clipping = true;
  render();
  const res = await sendMessage<ClipSelectedTabsResponse>({
    type: "clip-selected-tabs",
    tabIds,
  });
  // A blocked run attempted nothing, so there are no fresh outcomes to merge —
  // and saying nothing would leave the old failures on screen looking retried.
  // Reachable only since `downloads-revoked`: with no destination at all there
  // are no failures to retry in the first place.
  if (res?.blocked === "downloads-revoked") toast.show(`Needs downloads. ${DOWNLOADS_GONE}`);
  else if (res && !res.blocked) {
    mergeClipFailures(tabIds, res.failures);
    toast.show(clipSummary(res));
  }
  clearDevourProgress();
  state.clipping = false;
  await refresh();
}

function dismissDevourFailures(): void {
  if (state.clipping) return;
  state.devourFailures = [];
  render();
}

/** `x` and Close: the selection, or with nothing selected, the focused row. */
async function closeSelected(): Promise<void> {
  const ids = state.selected.size
    ? [...state.selected]
    : state.focusedTabId !== null
      ? [state.focusedTabId]
      : [];
  await closeTabs(ids);
}

/** A result line, with Undo for the batches it names (none: no Undo). */
function showUndoToast(text: string, batchIds: string[]): void {
  toast.show(text, batchIds.length > 0 ? () => void undoBatches(batchIds) : undefined);
}

async function undoBatches(batchIds: string[]): Promise<void> {
  const res = await sendMessage<UndoCloseResponse>({ type: "undo-close", batchIds });
  await refresh();
  if (res) toast.show(reopenedText(res));
}

async function runDedup(): Promise<void> {
  if (state.dedupCount === 0) return;
  // Disabled, not relabelled: rewriting its text dropped the count badge
  // element along with the word.
  listFocus.takeFrom(dedupBtn);
  dedupBtn.disabled = true;
  try {
    const res = await sendMessage<CloseDuplicatesResponse>({ type: "close-duplicates" });
    await refresh();
    if (res?.batchId)
      showUndoToast(`Closed ${res.closed} ${res.closed === 1 ? "duplicate" : "duplicates"}`, [
        res.batchId,
      ]);
  } finally {
    renderDedupBadge();
  }
}

/* ---------- keyboard ---------- */

function toggleAllVisible(): void {
  const ids = visibleTabIds(currentGroups());
  const allSelected = ids.length > 0 && ids.every((id) => state.selected.has(id));
  for (const id of ids) {
    if (allSelected) state.selected.delete(id);
    else state.selected.add(id);
  }
  render();
}

/** Runs a list key (lib.ts `listCommand`); false when it does nothing here. */
function runCommand(cmd: ListCommand): boolean {
  const groups = currentGroups();
  const ids = visibleTabIds(groups);
  const move = (id: number | null): boolean => {
    if (id === null) return false;
    setFocusedTab(id, true);
    return true;
  };
  switch (cmd) {
    case "next":
    case "prev":
      return move(stepFocus(ids, state.focusedTabId, cmd === "next" ? 1 : -1));
    case "next-group":
    case "prev-group":
      return move(
        stepGroup(
          groups.map((g) => g.tabs.map((t) => t.id)),
          state.focusedTabId,
          cmd === "next-group" ? 1 : -1,
        ),
      );
    case "toggle": {
      const id = state.focusedTabId;
      if (id === null) return false;
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      state.selectionAnchor = id;
      render();
      return true;
    }
    case "select-all":
      toggleAllVisible();
      return true;
    case "show":
      // As in the Digest: Enter shows the tab. Space is what selects.
      if (state.focusedTabId === null) return false;
      void sendMessage({ type: "focus-tab", tabId: state.focusedTabId });
      return true;
    case "devour":
      if (clipCurrentBtn.disabled) return false;
      void clipSelected();
      return true;
    case "close":
      if (!state.selected.size && state.focusedTabId === null) return false;
      void closeSelected();
      return true;
    case "dedup":
      if (dedupBtn.disabled) return false;
      void runDedup();
      return true;
    case "clear":
      if (!state.selected.size) return false;
      state.selected.clear();
      render();
      return true;
    case "filter":
      filterInput.focus();
      filterInput.select();
      return true;
    case "bookmark": {
      const tab = focusedTab();
      if (!tab || !xPostId(tab.url)) return false;
      void bookmarkRow(tab.id);
      // On to the next row at once, so `b` can be pressed down a list while
      // the tabs above wake and close; the last row stays put rather than wrap.
      if (ids.indexOf(tab.id) < ids.length - 1) move(stepFocus(ids, tab.id, 1));
      return true;
    }
  }
}

document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  // A Digest close row's checkbox takes focus when clicked but holds no text,
  // so there it must not swallow the list's keys.
  // A row checkbox (a queue row's or a Digest close row's) keeps focus after a
  // click but holds no text, so it must not swallow the list's keys; Space
  // there is its own toggle.
  const checkbox = tag === "INPUT" && (target as HTMLInputElement).type === "checkbox";
  if (checkbox && e.key === " ") return;
  const inField =
    (tag === "INPUT" && !checkbox) || tag === "TEXTAREA" || target?.isContentEditable === true;

  if (e.key === "Escape" && inField) {
    // Back to the list, onto the row the keys were on before `/`.
    filterInput.blur();
    if (state.view === "tabs") {
      const id = state.focusedTabId ?? visibleTabIds(currentGroups())[0];
      if (id !== undefined) setFocusedTab(id, true);
    }
    return;
  }
  // In Recent, `u` is for the focused close; the toast still answers ⌘/Ctrl+Z.
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  if (!inField && plain && state.view === "recent" && e.key === "u" && recentPanel.undoFocused()) {
    e.preventDefault();
    return;
  }
  if (toast.handleKey(e, inField)) return;
  if (inField) return;
  if (!plain) return;
  if (e.key === "v") {
    e.preventDefault();
    cycleView();
    return;
  }
  // A focused button answers Enter and Space itself.
  if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
  if (state.view === "recent") {
    if (recentPanel.handleKey(e.key)) e.preventDefault();
    return;
  }
  if (state.view === "digest") {
    // `d` is not bound here and `x` only ticks a row in or out of Close, so a
    // stray key cannot close a section.
    if (digestPanel.handleKey(e)) e.preventDefault();
    return;
  }
  const cmd = listCommand(e);
  if (cmd && runCommand(cmd)) e.preventDefault();
});

// Tab into the list lands on a row; that row is the one the keys act on.
groupsEl.addEventListener("focusin", (e) => {
  const row = e.target as HTMLElement;
  if (!row.classList.contains("tab")) return;
  const id = Number(row.dataset.tabId);
  if (id !== state.focusedTabId) setFocusedTab(id);
});

dedupBtn.addEventListener("click", () => void runDedup());
groupTabsBtn.addEventListener("click", () => previewGrouping());
groupApplyBtn.addEventListener("click", () => void applyGroupPreview());
groupCancelBtn.addEventListener("click", () => discardGroupPreview());
optionsBtn.addEventListener("click", () => void openOptionsUi());
filterInput.addEventListener("input", () => {
  state.filter = filterInput.value;
  state.stickyOrder = null;
  render();
});
clipFilterEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  const next = btn?.dataset.clipFilter;
  if (next !== "all" && next !== "clipped" && next !== "unclipped") return;
  state.clipFilter = next;
  // Same reason the text filter drops it: the list is a different list now, so
  // holding the old order would place groups by where they used to be.
  state.stickyOrder = null;
  render();
});
selectAllBtn.addEventListener("click", () => {
  const groups = currentGroups();
  const ids = visibleTabIds(groups);
  const allSelected = ids.length > 0 && ids.every((id) => state.selected.has(id));
  if (allSelected) {
    for (const id of ids) state.selected.delete(id);
  } else {
    for (const id of ids) state.selected.add(id);
  }
  render();
});
clipCurrentBtn.addEventListener("click", () => void clipSelected());
copyUrlsBtn.addEventListener("click", () => void copyUrls());
closeSelectedBtn.addEventListener("click", () => void closeSelected());
devourRetryAllBtn.addEventListener("click", () => {
  const ids = state.devourFailures.map((f) => f.tabId);
  void retryFailures(ids);
});
devourDismissBtn.addEventListener("click", () => dismissDevourFailures());

async function loadLogoMark(): Promise<void> {
  if (!logoMarkEl) return;
  try {
    const res = await fetch(browser.runtime.getURL("icons/logo-mark.svg"));
    if (!res.ok) return;
    const text = await res.text();
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.documentElement;
    if (svg && svg.nodeName.toLowerCase() === "svg") {
      logoMarkEl.replaceChildren(document.importNode(svg, true));
    }
  } catch (err) {
    console.warn("[tabglutton] logo load failed", err);
  }
}

// Keep this listener synchronous. An async listener returns a Promise for every
// message, including messages it does not handle, which can claim the response
// before the background page answers requests such as `get-scoped-tabs`.
browser.runtime.onMessage.addListener((raw: unknown): void => {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as { type?: string; completed?: number; total?: number };
  if (msg.type === "digests-changed") {
    digestPanel.refreshSoon();
  } else if (
    msg.type === "clip-progress" &&
    typeof msg.completed === "number" &&
    typeof msg.total === "number"
  ) {
    setDevourProgress(msg.completed, msg.total);
  }
});

void loadLogoMark();
trackPress(listGate);
trackChromeHeights(
  document.body,
  document.getElementById("chrome-top"),
  document.getElementById("chrome-bottom"),
);
trackScrollLift(document.body, [...listScrollers]);
mountScrollRail(document.getElementById("scroll-rail"), [...listScrollers]);
document.body.classList.add("initial-load");
void refresh().then(() => {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.body.classList.remove("initial-load");
    });
  });
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  void refresh();
  void digestPanel.refresh();
  void recentPanel.refresh();
});

// Follow tabs changed anywhere else. A hidden page skips the work because the
// listener above catches it up on return.
const liveList = createCoalescer(
  () => {
    if (!document.hidden) void refresh(true);
  },
  { quietMs: 250, ceilingMs: 1000 },
);
const listChanged = (): void => liveList.poke();
browser.tabs.onCreated.addListener(listChanged);
browser.tabs.onRemoved.addListener(listChanged);
browser.tabs.onMoved.addListener(listChanged);
browser.tabs.onAttached.addListener(listChanged);
browser.tabs.onDetached.addListener(listChanged);
browser.tabs.onReplaced.addListener(listChanged);
browser.tabs.onUpdated.addListener((_id, change) => {
  if (
    change.url !== undefined ||
    change.title !== undefined ||
    change.favIconUrl !== undefined ||
    change.pinned !== undefined ||
    change.discarded !== undefined ||
    change.hidden !== undefined ||
    change.status === "complete"
  ) {
    listChanged();
  }
});

viewSwitchEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  const next = btn?.dataset.view;
  if (next === "tabs" || next === "digest" || next === "recent") setView(next);
});
// `openCockpit("digest")` on a reused tab changes only the hash.
window.addEventListener("hashchange", () => setView(viewFromHash(location.hash)));
setView(state.view);
// The Digest segment and its badge need the list even when the view opens on
// another segment; `setActive` fetches it only for the Digest view itself.
if (state.view !== "digest") void digestPanel.refresh();
