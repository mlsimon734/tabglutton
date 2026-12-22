import type {
  ClipFailure,
  ClipSelectedTabsResponse,
  CloseDuplicatesResponse,
  CloseTabsResponse,
  UndoCloseResponse,
  GetScopedTabsResponse,
  PopupTab,
} from "../src/background.js";
import type { SyncedTab } from "../src/dedup.js";
import { freshDigest, type DigestSummary } from "../src/digest.js";
import type { GetDigestsResponse } from "../src/digest-actions.js";
import { openOptionsUi } from "../src/open-options.js";
import { CLIP_ORIGINS, DOWNLOADS_GONE, requestOrigins } from "../src/permissions.js";
import type { RecentDay } from "../src/recent.js";
import {
  clipNeedsPageAccess,
  hasClipDestination,
  normalizeOptsFrom,
  saveSettings,
  type Settings,
} from "../src/storage.js";
import {
  backlogHeadline,
  dedupInSection,
  lastCloseFrom,
  type LastClose,
  type NextAction,
} from "./backlog.js";
import {
  clipSummary,
  computeDedupCount,
  createFocusClaim,
  createPressGate,
  devourTitle,
  dropClosedRows,
  listCommand,
  markdownForTabs,
  mountScrollRail,
  prettifyShortcut,
  reopenedText,
  selectTabRange,
  selectedTabsInUiOrder,
  sendMessage,
  trackChromeHeights,
  trackPress,
  visibleGroups,
  visibleTabIds,
  type ListCommand,
  type TabGroup,
} from "./lib.js";
import { suggestions, type Suggestion } from "./suggestions.js";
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
  type RowHost,
} from "./tab-rows.js";
import { announce, mountToast } from "./toast.js";

interface PopupState {
  scopedTabs: PopupTab[];
  /** Every window's tabs on Zen, so duplicate sets pair synced copies as the background does. */
  syncedWindows: SyncedTab[] | undefined;
  settings: Settings | null;
  filter: string;
  selected: Set<number>;
  selectionAnchor: number | null;
  /** The row j/k is on. Null until the keyboard (or Tab) reaches the list. */
  focusedTabId: number | null;
  dedupCount: number;
  clipping: boolean;
  devourFailures: ClipFailure[];
  stickyOrder: string[] | null;
  /** The newest digest still waiting on the user, for the headline. */
  digest: DigestSummary | null;
  lastClose: LastClose | null;
  /** Look: the list shows only the tabs this suggestion is about. */
  looking: Suggestion["setting"] | null;
}

const groupsEl = document.getElementById("groups") as HTMLUListElement;
const suggestionsEl = document.getElementById("suggestions") as HTMLUListElement;
const emptyEl = document.getElementById("empty") as HTMLDivElement;
const emptyTitleEl = document.getElementById("empty-title") as HTMLParagraphElement;
const emptySubEl = document.getElementById("empty-sub") as HTMLParagraphElement;
const clearFilterBtn = document.getElementById("clear-filter") as HTMLButtonElement;
const filterInput = document.getElementById("filter") as HTMLInputElement;
const headlineEl = document.getElementById("headline") as HTMLParagraphElement;
const nextActionBtn = document.getElementById("next-action") as HTMLButtonElement;
const selectAllBtn = document.getElementById("select-all") as HTMLButtonElement;
const selectionSummaryEl = document.getElementById("selection-summary") as HTMLSpanElement;
const optionsBtn = document.getElementById("open-options") as HTMLButtonElement;
const cockpitBtn = document.getElementById("open-cockpit") as HTMLButtonElement;
const clipCurrentBtn = document.getElementById("clip-current") as HTMLButtonElement;
const clipLabelEl = clipCurrentBtn.querySelector(".primary-label") as HTMLSpanElement;
const copyUrlsBtn = document.getElementById("copy-urls") as HTMLButtonElement;
const closeSelectedBtn = document.getElementById("close-selected") as HTMLButtonElement;
const liveEl = document.getElementById("announce") as HTMLDivElement;
const toast = mountToast(document.getElementById("toast") as HTMLDivElement, liveEl);
const shortcutHintEl = document.getElementById("shortcut-hint") as HTMLElement | null;
const logoMarkEl = document.getElementById("logo-mark") as HTMLElement | null;
const devourFailuresEl = document.getElementById("devour-failures") as HTMLElement;
const devourFailuresCountEl = document.getElementById("devour-failures-count") as HTMLSpanElement;
const devourFailuresListEl = document.getElementById("devour-failures-list") as HTMLUListElement;
const devourRetryAllBtn = document.getElementById("devour-retry-all") as HTMLButtonElement;
const devourDismissBtn = document.getElementById("devour-dismiss") as HTMLButtonElement;

/** Holds async list rewrites while a pointer is down (lib.ts `createPressGate`). */
const listGate = createPressGate();
/** Whether DOM focus is the list's to put back after a rebuild (lib.ts `createFocusClaim`). */
const listFocus = createFocusClaim(groupsEl);
/** The row ids the list showed last, so a rebuild can hand a gone row's focus on. */
let renderedIds: number[] = [];

/** The suggestions on screen. Set by `render`, before the list that Look narrows. */
let offered: Suggestion[] = [];

/** What the headline's button does right now. */
let nextAction: NextAction | null = null;

const state: PopupState = {
  scopedTabs: [],
  syncedWindows: undefined,
  settings: null,
  filter: "",
  selected: new Set(),
  selectionAnchor: null,
  focusedTabId: null,
  dedupCount: 0,
  clipping: false,
  devourFailures: [],
  stickyOrder: null,
  digest: null,
  lastClose: null,
  looking: null,
};

function renderEmpty(groups: TabGroup[]): void {
  if (groups.length > 0) {
    emptyEl.hidden = true;
    return;
  }
  emptyEl.hidden = false;
  const filtered = state.filter.trim() !== "";
  clearFilterBtn.hidden = !filtered;
  if (filtered) {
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

const rowHost = (): RowHost => ({
  settings: state.settings,
  selected: state.selected,
  focusedTabId: state.focusedTabId,
  now: Date.now(),
  activate: (tab) => void focusTab(tab.id),
  activateTitle: "Click to switch to this tab (↵)",
  toggle: (tab, checked, shift) => {
    state.selectionAnchor = selectTabRange(
      state.selected,
      visibleTabIds(currentGroups()),
      shift ? state.selectionAnchor : null,
      tab.id,
      checked,
    );
    state.focusedTabId = tab.id;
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
  ...(dedupInSection(state.dedupCount, nextAction)
    ? { dedup: { count: state.dedupCount, run: () => void runDedup() } }
    : {}),
});

/**
 * The bottom bar's count appears only once something is selected — at rest the
 * headline already says how many tabs there are. A selection the filter hides
 * is said outright, because Devour and Close act on it all the same.
 */
function renderSelectionSummary(visibleIds: number[]): void {
  const selected = state.selected.size;
  const visible = new Set(visibleIds);
  const hidden = [...state.selected].filter((id) => !visible.has(id)).length;
  const text =
    selected === 0
      ? ""
      : hidden > 0
        ? `${selected} selected · ${hidden} hidden by filter`
        : `${selected} selected`;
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
}

/** The backlog line and its one action; the action yields the fill to Devour once anything is selected. */
function renderHeadline(): void {
  state.dedupCount = computeDedupCount(state.scopedTabs, state.settings, state.syncedWindows);
  const { counts, next } = backlogHeadline(
    state.scopedTabs,
    state.digest,
    state.dedupCount,
    state.lastClose,
    Date.now(),
  );
  headlineEl.textContent = counts;
  nextActionBtn.hidden = false;
  nextActionBtn.dataset.kind = next.kind;
  (nextActionBtn.querySelector(".next-label") as HTMLElement).textContent = next.label;
  const badge = nextActionBtn.querySelector(".count-badge") as HTMLElement;
  badge.hidden = next.kind === "full-view";
  badge.textContent = next.kind === "full-view" ? "" : String(next.count);
  nextActionBtn.title = next.kind === "dedup" ? `${next.title} (⇧D)` : next.title;
  const leads = state.selected.size === 0 && (next.kind === "digest" || next.kind === "dedup");
  nextActionBtn.className = leads ? "primary" : next.kind === "full-view" ? "quiet" : "";
  nextAction = next;
}

function runNextAction(): void {
  const next = nextAction;
  if (!next) return;
  switch (next.kind) {
    case "digest":
      void openCockpit("digest");
      return;
    case "dedup":
      void runDedup();
      return;
    case "undo":
      void undoBatches([next.batchId]);
      return;
    case "full-view":
      void openCockpit();
      return;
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

/** Rebuilt only when what is offered changes, so a button keeps focus through a refresh. */
function renderSuggestions(): void {
  const settings = state.settings;
  const next =
    settings && state.filter.trim() === ""
      ? suggestions(
          state.scopedTabs,
          settings,
          state.syncedWindows,
          normalizeOptsFrom(settings),
          Date.now(),
        )
      : [];
  if (!next.some((s) => s.setting === state.looking)) state.looking = null;
  const same = JSON.stringify(next) === JSON.stringify(offered);
  offered = next;
  if (!same) suggestionsEl.replaceChildren(...offered.map(renderSuggestion));
  suggestionsEl.hidden = offered.length === 0;
  for (const look of suggestionsEl.querySelectorAll<HTMLButtonElement>("[data-look]")) {
    const on = look.dataset.look === state.looking;
    look.textContent = on ? "Show all" : "Look";
    look.setAttribute("aria-pressed", String(on));
  }
}

function renderSuggestion(s: Suggestion): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "suggestion";
  const text = document.createElement("div");
  text.className = "suggestion-text";
  const title = document.createElement("p");
  title.className = "suggestion-title";
  title.textContent = s.title;
  const detail = document.createElement("p");
  detail.className = "suggestion-detail";
  detail.textContent = s.detail;
  text.append(title, detail);

  const button = (label: string, className: string, run: (b: HTMLButtonElement) => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.addEventListener("click", () => run(b));
    return b;
  };
  const look = button("Look", "quiet", () => {
    state.looking = state.looking === s.setting ? null : s.setting;
    state.stickyOrder = null;
    render();
  });
  look.dataset.look = s.setting;
  look.title = "List only these tabs";
  const act =
    s.kind === "close"
      ? button(`Close ${s.tabIds.length}`, "danger", (b) => {
          listFocus.takeFrom(b);
          void closeTabs(s.tabIds);
        })
      : button("Copy prompt", "", () => void copyPrompt(s.prompt));
  const dismiss = button("×", "icon", (b) => {
    listFocus.takeFrom(b);
    void stopSuggesting(s.setting);
  });
  dismiss.title = "Stop suggesting this";
  dismiss.setAttribute("aria-label", `Stop suggesting this: ${s.title}`);
  li.append(text, look, act, dismiss);
  return li;
}

async function copyPrompt(prompt: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(prompt);
    toast.show("Copied. Paste it into your agent.");
  } catch (err) {
    console.warn("[tabglutton] clipboard failed", err);
    toast.show("Copy failed");
  }
}

/** Dismissing is the switch in Settings, so there is one place that says what is on. */
async function stopSuggesting(setting: Suggestion["setting"]): Promise<void> {
  await saveSettings({ [setting]: false });
  if (state.settings) state.settings = { ...state.settings, [setting]: false };
  state.stickyOrder = null;
  render();
  toast.show("Turned off. Settings turns it back on.");
}

/** The one place the list model is built, so every reader sees the same duplicate sets. */
function currentGroups(): TabGroup[] {
  const looked = offered.find((s) => s.setting === state.looking);
  return visibleGroups(
    state.scopedTabs,
    state.filter,
    state.settings,
    state.stickyOrder,
    "all",
    state.syncedWindows,
    looked && new Set(looked.tabIds),
  );
}

function render(): void {
  renderSuggestions();
  const groups = currentGroups();
  if (state.stickyOrder === null) {
    state.stickyOrder = groups.map((g) => g.key);
  }
  const ids = visibleTabIds(groups);
  const holds = listFocus.held();
  state.focusedTabId = focusSurvivor(renderedIds, ids, state.focusedTabId, holds);
  renderedIds = ids;
  renderEmpty(groups);
  // First: the rows' Duplicates head asks whether the headline already offers Dedup.
  renderHeadline();
  replaceTabList(groupsEl, renderTabList(groups, rowHost()), state.focusedTabId, holds);
  setTabStop(groupsEl, ids, state.focusedTabId);
  renderSelectionSummary(ids);
  renderDevourFailures();
}

async function refresh(): Promise<void> {
  const res = await sendMessage<GetScopedTabsResponse>({ type: "get-scoped-tabs" });
  if (!res) return;
  state.scopedTabs = res.tabs;
  state.syncedWindows = res.syncedElsewhere && [...res.tabs, ...res.syncedElsewhere];
  state.settings = res.settings;
  const live = new Set(state.scopedTabs.map((t) => t.id));
  for (const id of state.selected) {
    if (!live.has(id)) state.selected.delete(id);
  }
  // The rebuild lands whenever the round trip does; never under a pressed button.
  listGate.run(render);
  // A close, an undo or a digest action changes what the headline should offer.
  void loadAnnouncements();
}

// On Zen a page's copies in other windows close a moment after the one that was
// asked for, so the refresh that follows a close can run before they are gone.
let removedTimer: ReturnType<typeof setTimeout> | undefined;
browser.tabs.onRemoved.addListener(() => {
  clearTimeout(removedTimer);
  removedTimer = setTimeout(() => void refresh(), 100);
});

async function focusTab(tabId: number): Promise<void> {
  await sendMessage({ type: "focus-tab", tabId });
  window.close();
}

async function closeTabs(tabIds: number[]): Promise<void> {
  if (!tabIds.length) return;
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
  await refresh();
}

function selectedForOps(): PopupTab[] {
  return selectedTabsInUiOrder(currentGroups(), state.selected);
}

async function copyUrls(): Promise<void> {
  const tabs = selectedForOps();
  if (!tabs.length) return;
  const original = copyUrlsBtn.textContent;
  copyUrlsBtn.disabled = true;
  copyUrlsBtn.textContent = "Copying…";
  const settle = (text: string, ms: number) => {
    copyUrlsBtn.textContent = text;
    announce(liveEl, text);
    setTimeout(() => {
      copyUrlsBtn.textContent = original;
      copyUrlsBtn.disabled = state.selected.size === 0;
    }, ms);
  };
  try {
    await navigator.clipboard.writeText(markdownForTabs(tabs));
    settle(`Copied ${tabs.length}`, 1200);
  } catch (err) {
    console.warn("[tabglutton] clipboard failed", err);
    settle("Copy failed", 1500);
  }
}

function mergeClipFailures(retriedTabIds: number[], newFailures: ClipFailure[]): void {
  const retried = new Set(retriedTabIds);
  state.devourFailures = state.devourFailures.filter((f) => !retried.has(f.tabId));
  state.devourFailures.push(...newFailures);
}

function setDevourProgress(completed: number, total: number): void {
  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  clipCurrentBtn.style.setProperty("--devour-progress", `${pct}%`);
  clipLabelEl.textContent = total > 1 ? `Devouring ${completed}/${total}…` : "Devouring…";
}

function clearDevourProgress(): void {
  clipCurrentBtn.style.removeProperty("--devour-progress");
}

async function clipSelected(): Promise<void> {
  const queue = selectedForOps();
  if (!queue.length) return;
  listFocus.takeFrom(clipCurrentBtn);
  const restore = (text: string, title: string, ms: number) => {
    clipLabelEl.textContent = text;
    clipCurrentBtn.title = title;
    setTimeout(() => {
      clipLabelEl.textContent = "Devour";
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
  // Defuddle — it has to stay synchronous for the same reason.
  if (clipNeedsPageAccess(state.settings) && !(await requestOrigins(CLIP_ORIGINS))) {
    refuse("Needs site access", "Tabglutton needs access to the pages it clips.", 2600);
    return;
  }

  state.clipping = true;
  clipCurrentBtn.disabled = true;
  clipCurrentBtn.title = "";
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
  // A blocked run attempted nothing, so there is nothing to merge — and saying
  // nothing would leave the old failures on screen looking retried. Reachable
  // only since `downloads-revoked`: with no destination at all there are no
  // failures to retry in the first place.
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
  listFocus.takeFrom(nextActionBtn);
  nextActionBtn.disabled = true;
  try {
    const res = await sendMessage<CloseDuplicatesResponse>({ type: "close-duplicates" });
    await refresh();
    if (res?.batchId)
      showUndoToast(`Closed ${res.closed} ${res.closed === 1 ? "duplicate" : "duplicates"}`, [
        res.batchId,
      ]);
  } finally {
    nextActionBtn.disabled = false;
  }
}

async function openCockpit(view?: "digest"): Promise<void> {
  await sendMessage({ type: "open-cockpit", ...(view ? { view } : {}) });
  window.close();
}

/** What the headline needs beyond the tabs: a waiting digest and the last close. */
async function loadAnnouncements(): Promise<void> {
  const [digests, recent] = await Promise.all([
    sendMessage<GetDigestsResponse>({ type: "get-digests" }),
    sendMessage<RecentDay[]>({ type: "get-recent" }),
  ]);
  const now = Date.now();
  state.digest = digests ? freshDigest(digests.list, now) : null;
  state.lastClose = Array.isArray(recent) ? lastCloseFrom(recent) : null;
  // A full render: the headline's action decides whether the Duplicates head
  // carries Dedup itself.
  listGate.run(render);
}

/* ---------- keyboard ---------- */

function moveFocus(target: number | null): void {
  if (target === null) return;
  state.focusedTabId = target;
  focusRow(groupsEl, target, true);
}

function toggleAllVisible(): void {
  const ids = visibleTabIds(currentGroups());
  const allSelected = ids.length > 0 && ids.every((id) => state.selected.has(id));
  for (const id of ids) {
    if (allSelected) state.selected.delete(id);
    else state.selected.add(id);
  }
  render();
}

/** Runs a list key; false when it does nothing here, so the browser keeps it. */
function runCommand(cmd: ListCommand): boolean {
  const groups = currentGroups();
  const ids = visibleTabIds(groups);
  switch (cmd) {
    case "next":
    case "prev":
      moveFocus(stepFocus(ids, state.focusedTabId, cmd === "next" ? 1 : -1));
      return true;
    case "next-group":
    case "prev-group":
      moveFocus(
        stepGroup(
          groups.map((g) => g.tabs.map((t) => t.id)),
          state.focusedTabId,
          cmd === "next-group" ? 1 : -1,
        ),
      );
      return true;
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
      if (state.focusedTabId === null) return false;
      void focusTab(state.focusedTabId);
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
      if (state.dedupCount === 0) return false;
      void runDedup();
      return true;
    case "clear":
      // With nothing selected, Escape is the browser's: it closes the popup.
      if (!state.selected.size && state.looking === null) return false;
      if (state.selected.size) state.selected.clear();
      else {
        state.looking = null;
        state.stickyOrder = null;
      }
      render();
      return true;
    case "filter":
      filterInput.focus();
      filterInput.select();
      return true;
    case "bookmark":
      return false;
  }
}

document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  // A row checkbox keeps focus after a click but holds no text, so it must not
  // swallow the list's keys; Space there is its own toggle.
  const checkbox = tag === "INPUT" && (target as HTMLInputElement).type === "checkbox";
  if (checkbox && e.key === " ") return;
  const inField =
    (tag === "INPUT" && !checkbox) || tag === "TEXTAREA" || target?.isContentEditable === true;
  if (toast.handleKey(e, inField)) return;
  if (inField) {
    // Escape hands the keys back to the list, where they were before `/`.
    if (target === filterInput && e.key === "Escape" && filterInput.value === "") {
      e.preventDefault();
      filterInput.blur();
      const id = state.focusedTabId ?? visibleTabIds(currentGroups())[0];
      if (id !== undefined) moveFocus(id);
    }
    return;
  }
  // A focused button answers Enter and Space itself.
  if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
  const cmd = listCommand(e);
  if (cmd && runCommand(cmd)) e.preventDefault();
});

// Tab into the list lands on a row; that row is the one the keys act on.
groupsEl.addEventListener("focusin", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>(".tab");
  if (!row || e.target !== row) return;
  const id = Number(row.dataset.tabId);
  if (id === state.focusedTabId) return;
  state.focusedTabId = id;
  focusRow(groupsEl, id, false);
});

nextActionBtn.addEventListener("click", runNextAction);
optionsBtn.addEventListener("click", () => {
  // Awaited, not fired-and-forgotten: closing the popup tears down this script,
  // and openOptionsUi has to read a setting before it can open anything.
  void (async () => {
    await openOptionsUi();
    window.close();
  })();
});
cockpitBtn.addEventListener("click", () => void openCockpit());
filterInput.addEventListener("input", () => {
  state.filter = filterInput.value;
  state.stickyOrder = null;
  render();
});
clearFilterBtn.addEventListener("click", () => {
  filterInput.value = "";
  state.filter = "";
  state.stickyOrder = null;
  render();
  filterInput.focus();
});
selectAllBtn.addEventListener("click", toggleAllVisible);
clipCurrentBtn.addEventListener("click", () => void clipSelected());
copyUrlsBtn.addEventListener("click", () => void copyUrls());
closeSelectedBtn.addEventListener("click", () => void closeSelected());
devourRetryAllBtn.addEventListener("click", () => {
  void retryFailures(state.devourFailures.map((f) => f.tabId));
});
devourDismissBtn.addEventListener("click", () => dismissDevourFailures());

browser.runtime.onMessage.addListener((raw: unknown) => {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as { type?: string; completed?: number; total?: number };
  if (
    msg.type === "clip-progress" &&
    typeof msg.completed === "number" &&
    typeof msg.total === "number"
  ) {
    setDevourProgress(msg.completed, msg.total);
  }
});

async function renderShortcutHint(): Promise<void> {
  if (!shortcutHintEl) return;
  const fallback = prettifyShortcut("Alt+Shift+G");
  try {
    const commands = await browser.commands.getAll();
    const action = commands.find((c) => c.name === "_execute_action");
    const shortcut = action?.shortcut;
    shortcutHintEl.textContent = shortcut ? prettifyShortcut(shortcut) : fallback;
  } catch {
    shortcutHintEl.textContent = fallback;
  }
}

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

void renderShortcutHint();
void loadLogoMark();
trackPress(listGate);
trackChromeHeights(
  document.body,
  document.getElementById("chrome-top"),
  document.getElementById("chrome-bottom"),
);
mountScrollRail(document.getElementById("scroll-rail"), [
  document.querySelector<HTMLElement>("main"),
]);
document.body.classList.add("initial-load");
void refresh().then(() => {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.body.classList.remove("initial-load");
    });
  });
});
