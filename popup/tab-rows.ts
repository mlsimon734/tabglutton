// The tab list both surfaces render — the popup and the full view's Tabs pane —
// built once from the list model (`visibleGroups`, lib.ts). Each surface hands
// in what differs: what a click on a row does, and the full view's extra marks
// and actions. Every string here that came from a page (titles, URLs) goes in
// through `textContent` or an attribute, never markup.

import type { ClipFailure, PopupTab } from "../src/background.js";
import { clipMarkFor } from "../src/clip-memory.js";
import { pickRule } from "../src/site-rules.js";
import type { Settings } from "../src/storage.js";
import { ageLabel, ageWords, tabIdleMs } from "./backlog.js";
import {
  clipMarkLabel,
  clipMarkTitle,
  extraTabIds,
  hostInitial,
  hostOf,
  reasonLabel,
  ruleMark,
  type TabGroup,
} from "./lib.js";

export interface RowHost {
  settings: Settings | null;
  selected: ReadonlySet<number>;
  focusedTabId: number | null;
  now: number;
  /** What a click on the row's title does, and the hover text that says so. */
  activate(tab: PopupTab): void;
  activateTitle: string;
  /** A checkbox click; `shift` extends from the anchor. */
  toggle(tab: PopupTab, checked: boolean, shift: boolean): void;
  /** Select or clear a set of tabs, then re-render. */
  setSelection(ids: readonly number[], select: boolean): void;
  close(tab: PopupTab): void;
  /** Marks shown before the pin: the full view's bookmark state. */
  marks?(tab: PopupTab): HTMLElement[];
  /** Actions shown before ×: the full view's bookmark and focus buttons. */
  actions?(tab: PopupTab): HTMLElement[];
  /**
   * Dedup offered on the Duplicates section's own head, so it stays one press
   * away whatever else the surface leads with. Absent: no button there.
   */
  dedup?: { count: number; run(): void };
}

/**
 * What a group's Select button offers. In a duplicate set that is the extras —
 * the keeper is the tab you are choosing to live with, so offering to select it
 * alongside them would be offering to close the lot.
 */
export function selectableTabs(group: TabGroup): PopupTab[] {
  if (group.kind !== "duplicate") return group.tabs;
  return group.tabs.filter((t) => t.id !== group.keeperId);
}

/**
 * Two labels, never more: the button used to cycle through four ("Select",
 * "Select rest", "Select all 4", "Deselect"), and since its width followed its
 * label the count beside it jumped on every press. Anything less than the
 * whole offer reads as Select, which completes it.
 */
export function groupSelectLabel(group: TabGroup, selected: ReadonlySet<number>): string {
  const all = selectableTabs(group).every((t) => selected.has(t.id));
  if (all) return "Deselect";
  return group.kind === "duplicate" ? "Select extras" : "Select";
}

const SVG_NS = "http://www.w3.org/2000/svg";

function makePinIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG_NS, "line");
  line.setAttribute("x1", "12");
  line.setAttribute("y1", "17");
  line.setAttribute("x2", "12");
  line.setAttribute("y2", "22");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z",
  );
  svg.append(line, path);
  return svg;
}

/** A row's title as shown, and as every control in it is named. */
export function tabTitle(tab: PopupTab): string {
  return tab.title?.trim() || tab.url || "(untitled)";
}

/**
 * What a screen reader hears when j/k lands on a row: the title, where it is,
 * and the states the row shows only as marks.
 */
export function rowLabel(
  tab: PopupTab,
  opts: { now: number; selected: boolean; keeper: boolean },
): string {
  const parts = [tabTitle(tab), hostOf(tab.url)];
  if (opts.selected) parts.push("selected");
  if (opts.keeper) parts.push("the copy Dedup keeps");
  if (tab.pinned) parts.push("pinned");
  if (tab.discarded) parts.push("unloaded");
  const idle = tabIdleMs(tab, opts.now);
  if (idle !== null) parts.push(`used ${ageWords(idle)}`);
  return parts.join(", ");
}

/** The age cell's hover text: when it was last used, opened, and from where. */
export function ageTitle(tab: PopupTab, now: number): string {
  const lines: string[] = [];
  if (tab.discarded) lines.push("Unloaded — the browser frees it until you open it.");
  if (tab.lastAccessed > 0)
    lines.push(`Last used ${ageWords(Math.max(0, now - tab.lastAccessed))}.`);
  if (tab.openedAt !== undefined) {
    const from = tab.openerHost ? ` from ${tab.openerHost}` : "";
    lines.push(`Opened ${ageWords(Math.max(0, now - tab.openedAt))}${from}.`);
  }
  return lines.join("\n");
}

function renderMarks(tab: PopupTab, group: TabGroup, host: RowHost): HTMLSpanElement {
  const marks: HTMLElement[] = [];

  // Disposition pills come first: a rule about to keep, close, or reroute a
  // tab has to be readable before Devour runs, not discovered in its report.
  const rule = host.settings && tab.url ? pickRule(tab.url, host.settings.siteRules) : null;
  if (rule && rule.disposition !== "devour") {
    const mark = ruleMark(rule.disposition);
    const pill = document.createElement("span");
    pill.className = `rule-pill rule-${rule.disposition}`;
    pill.textContent = mark.label;
    pill.title = mark.title;
    marks.push(pill);
  }

  if (group.kind === "duplicate" && tab.id === group.keeperId) {
    const keep = document.createElement("span");
    keep.className = "keep-pill";
    keep.textContent = "keep";
    keep.title =
      "Dedup keeps this copy: a pinned one first, then the one you are on, then one without tracking params, then the most recently used";
    marks.push(keep);
  }

  if (tab.clipped) {
    const clipped = document.createElement("span");
    clipped.className = `clip-pill ${clipMarkFor(tab.clipped)}`;
    clipped.textContent = clipMarkLabel(tab.clipped);
    clipped.title = clipMarkTitle(tab.clipped);
    marks.push(clipped);
  }

  marks.push(...(host.marks?.(tab) ?? []));

  if (tab.pinned) {
    const pin = document.createElement("span");
    pin.className = "pin-icon";
    pin.title = "Pinned tab";
    pin.append(makePinIcon());
    marks.push(pin);
  }

  // Always present, so the age and action columns hold their place on every
  // row and the marks line up against them.
  const wrap = document.createElement("span");
  wrap.className = "tab-marks";
  wrap.append(...marks);
  return wrap;
}

function renderAge(tab: PopupTab, now: number): HTMLSpanElement {
  const cell = document.createElement("span");
  cell.className = "tab-age";
  if (tab.discarded) {
    const dot = document.createElement("span");
    dot.className = "unloaded-dot";
    cell.append(dot);
  }
  const idle = tabIdleMs(tab, now);
  if (idle !== null) cell.append(ageLabel(idle));
  const title = ageTitle(tab, now);
  if (title) cell.title = title;
  // The row's own name already carries both facts.
  cell.setAttribute("aria-hidden", "true");
  return cell;
}

function renderTab(tab: PopupTab, group: TabGroup, host: RowHost): HTMLLIElement {
  const selected = host.selected.has(tab.id);
  const keeper = group.kind === "duplicate" && tab.id === group.keeperId;
  const name = tabTitle(tab);

  const row = document.createElement("li");
  row.className = "tab";
  row.dataset.tabId = String(tab.id);
  if (tab.discarded) row.classList.add("is-unloaded");
  if (tab.id === host.focusedTabId) row.classList.add("focused");
  // One stop in the Tab order for the whole list: the focused row. j/k (and
  // the arrows) move it, and every row action has a key, so the controls
  // inside a row are for the pointer and stay out of the sequence.
  row.tabIndex = -1;
  row.setAttribute("aria-label", rowLabel(tab, { now: host.now, selected, keeper }));

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selected;
  checkbox.tabIndex = -1;
  checkbox.title = "Select (Shift-click for a range)";
  checkbox.setAttribute("aria-label", `Select ${name}`);
  checkbox.addEventListener("click", (e) => host.toggle(tab, checkbox.checked, e.shiftKey));

  const fav = document.createElement("span");
  fav.className = "favicon";
  if (tab.favIconUrl) {
    fav.style.backgroundImage = `url("${tab.favIconUrl}")`;
  } else {
    fav.classList.add("fallback");
    fav.textContent = hostInitial(group.host);
  }
  fav.setAttribute("aria-hidden", "true");

  const body = document.createElement("div");
  body.className = "tab-body";
  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = name;
  const meta = document.createElement("span");
  meta.className = "tab-meta";
  meta.textContent = tab.url ?? "";
  body.append(title, meta);
  body.title = `${name}\n${host.activateTitle}`;
  body.addEventListener("click", () => host.activate(tab));

  const actions = document.createElement("div");
  actions.className = "tab-actions";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "icon danger";
  closeBtn.tabIndex = -1;
  closeBtn.textContent = "✕";
  closeBtn.title = "Close this tab";
  closeBtn.setAttribute("aria-label", `Close ${name}`);
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    host.close(tab);
  });
  for (const extra of host.actions?.(tab) ?? []) {
    extra.tabIndex = -1;
    actions.append(extra);
  }
  actions.append(closeBtn);

  row.append(checkbox, fav, body, renderMarks(tab, group, host), renderAge(tab, host.now), actions);
  return row;
}

function renderGroup(group: TabGroup, host: RowHost): HTMLLIElement {
  const dup = group.kind === "duplicate";
  const single = !dup && group.tabs.length === 1;
  const li = document.createElement("li");
  li.className = dup ? "group group-dup" : single ? "group group-single" : "group";

  const header = document.createElement("div");
  header.className = "group-header";
  const hostEl = document.createElement("span");
  hostEl.className = dup ? "group-host group-key" : "group-host";
  hostEl.textContent = group.label;
  if (dup) hostEl.title = group.label;
  header.append(hostEl);

  // A lone tab's header is only its host: a count of 1 and a Select for one
  // row were two more controls than the row itself has.
  if (!single) {
    const countEl = document.createElement("span");
    countEl.className = "group-count";
    countEl.textContent = dup ? `×${group.tabs.length}` : `${group.tabs.length}`;

    const offer = selectableTabs(group).map((t) => t.id);
    const label = groupSelectLabel(group, host.selected);
    const selectBtn = document.createElement("button");
    selectBtn.type = "button";
    selectBtn.className = `select-toggle quiet${label === "Deselect" ? " all" : ""}`;
    selectBtn.textContent = label;
    selectBtn.setAttribute("aria-label", `${label} — ${group.label}`);
    selectBtn.title =
      dup && label !== "Deselect" ? "Select every copy but the one Dedup keeps" : "";
    selectBtn.addEventListener("click", () =>
      // Deselect clears the whole group, a keeper ticked by hand included —
      // that is the selection the button claims to clear.
      label === "Deselect"
        ? host.setSelection(
            group.tabs.map((t) => t.id),
            false,
          )
        : host.setSelection(offer, true),
    );
    header.append(countEl, selectBtn);
  }

  const tabsEl = document.createElement("ul");
  tabsEl.className = "tabs";
  tabsEl.setAttribute("aria-label", group.label);
  for (const tab of group.tabs) tabsEl.append(renderTab(tab, group, host));
  li.append(header, tabsEl);
  return li;
}

/** The "Duplicates" / "Everything else" rules that separate the two sections. */
function renderSectionHead(title: string, dups: TabGroup[] | null, host: RowHost): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "section-head";
  const titleEl = document.createElement("span");
  titleEl.className = "section-title";
  titleEl.textContent = title;
  li.append(titleEl);
  if (!dups) return li;

  const extras = extraTabIds(dups);
  const noteEl = document.createElement("span");
  noteEl.className = "section-note";
  noteEl.textContent = `${extras.length} extra ${extras.length === 1 ? "tab" : "tabs"} · ${dups.length} ${dups.length === 1 ? "set" : "sets"}`;

  const allSelected = extras.every((id) => host.selected.has(id));
  const selectBtn = document.createElement("button");
  selectBtn.type = "button";
  selectBtn.className = "select-toggle quiet";
  selectBtn.textContent = allSelected ? "Deselect" : `Select ${extras.length}`;
  selectBtn.title = "Every copy Dedup would close, across all sets";
  selectBtn.addEventListener("click", () => host.setSelection(extras, !allSelected));
  li.append(noteEl, selectBtn);
  const dedup = host.dedup;
  if (dedup && dedup.count > 0) {
    // Default weight, never the fill: the surface's one primary is elsewhere.
    const dedupBtn = document.createElement("button");
    dedupBtn.type = "button";
    dedupBtn.className = "section-dedup";
    dedupBtn.title = `Close ${dedup.count} duplicate ${dedup.count === 1 ? "tab" : "tabs"}, keeping one copy of each (⇧D)`;
    dedupBtn.setAttribute("aria-keyshortcuts", "Shift+D");
    const label = document.createElement("span");
    label.textContent = "Dedup";
    const badge = document.createElement("span");
    badge.className = "count-badge";
    badge.textContent = String(dedup.count);
    dedupBtn.append(label, badge);
    dedupBtn.addEventListener("click", () => dedup.run());
    li.append(dedupBtn);
  }
  return li;
}

/** Duplicates first under their own rule, then the domain groups under theirs. */
export function renderTabList(groups: TabGroup[], host: RowHost): HTMLLIElement[] {
  const dups = groups.filter((g) => g.kind === "duplicate");
  const rest = groups.filter((g) => g.kind !== "duplicate");
  const items: HTMLLIElement[] = [];
  if (dups.length) {
    items.push(renderSectionHead("Duplicates", dups, host));
    for (const g of dups) items.push(renderGroup(g, host));
    if (rest.length) items.push(renderSectionHead("Everything else", null, host));
  }
  for (const g of rest) items.push(renderGroup(g, host));
  items.forEach((li, idx) => li.style.setProperty("--i", String(Math.min(idx, 12))));
  return items;
}

/**
 * Replace the list, putting DOM focus back on the focused row when the list
 * holds focus (`FocusClaim.held`). A rebuild swaps every row out, and focus on
 * a removed element falls to `<body>` — where a screen reader stops following
 * the list.
 */
export function replaceTabList(
  list: HTMLElement,
  items: HTMLLIElement[],
  focusedTabId: number | null,
  holdsFocus: boolean,
): void {
  list.replaceChildren(...items);
  if (holdsFocus && focusedTabId !== null) focusRow(list, focusedTabId, false);
}

/** The list's one Tab stop: the focused row, else the first. */
export function setTabStop(
  list: HTMLElement,
  ids: readonly number[],
  focusedTabId: number | null,
): void {
  const stop = focusedTabId ?? ids[0];
  if (stop !== undefined) {
    const row = rowFor(list, stop);
    if (row) row.tabIndex = 0;
  }
}

export function rowFor(list: HTMLElement, tabId: number): HTMLElement | null {
  return list.querySelector<HTMLElement>(`.tab[data-tab-id="${tabId}"]`);
}

/** Mark one row focused, give it DOM focus, and bring it into view. */
export function focusRow(list: HTMLElement, tabId: number, scroll: boolean): void {
  for (const row of list.querySelectorAll<HTMLElement>(".tab.focused, .tab[tabindex='0']")) {
    row.classList.remove("focused");
    row.tabIndex = -1;
  }
  const row = rowFor(list, tabId);
  if (!row) return;
  row.classList.add("focused");
  row.tabIndex = 0;
  row.focus({ preventScroll: true });
  if (scroll) row.scrollIntoView({ block: "nearest" });
}

/**
 * The row j/k lands on next, wrapping at the ends as the Digest's j/k does.
 * From nothing focused, the first row (or the last going up); a focused row
 * that has gone restarts from the top.
 */
export function stepFocus(
  ids: readonly number[],
  current: number | null,
  delta: number,
): number | null {
  if (!ids.length) return null;
  const idx = current === null ? -1 : ids.indexOf(current);
  if (idx === -1) return ids[delta >= 0 ? 0 : ids.length - 1] ?? null;
  return ids[(idx + delta + ids.length) % ids.length] ?? null;
}

/**
 * Shift+J/K: the first row of the next (or previous) group, as in the Digest.
 * `groups` are each group's tab ids in list order.
 */
export function stepGroup(
  groups: readonly (readonly number[])[],
  current: number | null,
  delta: number,
): number | null {
  const firsts = groups.map((g) => g[0]).filter((id): id is number => id !== undefined);
  if (!firsts.length) return null;
  const at = current === null ? -1 : groups.findIndex((g) => g.includes(current));
  if (at === -1) return firsts[delta >= 0 ? 0 : firsts.length - 1] ?? null;
  return firsts[(at + delta + firsts.length) % firsts.length] ?? null;
}

/**
 * The row focus belongs on once a list rebuilt from `before` shows `after`
 * (row keys in list order). A row still shown keeps it. When the list holds
 * DOM focus, a row that went (closed by Dedup or Devour, an undone batch)
 * hands it to its nearest neighbour that stayed, the next one first, as `x`
 * does; and a list holding focus with no row marked marks its first. Without
 * focus, a row that went just clears the mark. So focus never falls to
 * `<body>` because the row it was on is gone.
 */
export function focusSurvivor<K>(
  before: readonly K[],
  after: readonly K[],
  current: K | null,
  holdsFocus: boolean,
): K | null {
  if (current !== null && after.includes(current)) return current;
  if (!holdsFocus) return null;
  if (current !== null) {
    const stays = new Set(after);
    const idx = before.indexOf(current);
    if (idx !== -1) {
      for (let i = idx + 1; i < before.length; i++) if (stays.has(before[i]!)) return before[i]!;
      for (let i = idx - 1; i >= 0; i--) if (stays.has(before[i]!)) return before[i]!;
    }
  }
  return after[0] ?? null;
}

/**
 * Where focus goes when the focused row closes: the next row that is staying,
 * else the previous one, so a run of `x` presses walks down the list.
 */
export function focusAfterClose(
  ids: readonly number[],
  current: number | null,
  closed: readonly number[],
): number | null {
  if (current === null || !closed.includes(current)) return current;
  const gone = new Set(closed);
  const idx = ids.indexOf(current);
  for (let i = idx + 1; i < ids.length; i++) if (!gone.has(ids[i]!)) return ids[i]!;
  for (let i = idx - 1; i >= 0; i--) if (!gone.has(ids[i]!)) return ids[i]!;
  return null;
}

/* ---------- Devour failures ---------- */

export function renderFailureRows(
  failures: readonly ClipFailure[],
  clipping: boolean,
  retry: (tabIds: number[]) => void,
): HTMLLIElement[] {
  return failures.map((f) => {
    const li = document.createElement("li");
    li.className = "devour-failures-row";
    const title = document.createElement("span");
    title.className = "devour-failures-title-text";
    title.textContent = f.title.trim() || f.url.trim() || `Tab ${f.tabId}`;
    if (f.url) title.title = f.url;
    const reason = document.createElement("span");
    reason.className = "reason-text";
    reason.textContent = reasonLabel(f.reason);
    const detail = f.detail?.trim();
    reason.title = detail ? `${reason.textContent}\n${detail}` : reason.textContent;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "retry";
    btn.textContent = "Retry";
    btn.disabled = clipping;
    btn.addEventListener("click", () => retry([f.tabId]));
    li.append(title, reason, btn);
    return li;
  });
}
