// The full view's Recent panel: the last week of closes, clips and digests, by
// day, newest first (`src/recent.ts` builds it). A close can be expanded to its
// tabs and put back with Undo while its batch is still in the undo log.
//
// Titles and URLs here are page-written. Every string renders through
// `textContent` and `createElement` only (`tests/digest-sinks.test.ts` holds this
// file to that), and nothing becomes a link: a host is parsed from the URL by
// the extension, so a title cannot pass itself off as another site.
//
// It borrows the Digest panel's document, section and row styles rather than a
// vocabulary of its own.

import type { UndoCloseResponse } from "../src/background.js";
import { clipMarkFor } from "../src/clip-memory.js";
import { receiptSegments } from "../src/digest-receipt.js";
import {
  closedByText,
  clipRunText,
  dayLabel,
  eventHeadline,
  eventKey,
  RECENT_DAYS,
  type RecentDay,
  type RecentEvent,
} from "../src/recent.js";
import { iconHost, type SiteIcons } from "../src/site-icons.js";
import {
  clipMarkLabel,
  clipMarkTitle,
  clockTime,
  createFocusClaim,
  hostInitial,
  reopenedText,
  sendMessage,
  type FocusClaim,
} from "./lib.js";
import { button, cssUrl, el } from "./dom.js";
import { focusSurvivor, stepFocus } from "./tab-rows.js";

export interface RecentPanelHost {
  toast: (text: string, undo?: () => void) => void;
  /** Show this digest in the Digest view. */
  openDigest: (digestId: string) => void;
  /** An Undo reopened tabs; the queue behind this panel is stale. */
  onUndone: () => void;
}

/** Host and path of a page, for a row with no title; never a link. */
function hostAndPath(url: string): { host: string; text: string } {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    return { host, text: `${host}${u.pathname === "/" ? "" : u.pathname}` };
  } catch {
    // A clip memory key has no scheme: `a.test/x`.
    const host = url.split("/")[0] ?? url;
    return { host, text: url };
  }
}

export class RecentPanel {
  private readonly root: HTMLElement;
  private readonly host: RecentPanelHost;
  private days: RecentDay[] = [];
  private icons: SiteIcons = {};
  private focusedKey: string | null = null;
  /** The event keys the panel showed last, so a gone row hands its focus on. */
  private renderedKeys: string[] = [];
  private readonly focusClaim: FocusClaim;
  private readonly expanded = new Set<string>();
  private busy = false;
  private active = false;

  constructor(root: HTMLElement, host: RecentPanelHost) {
    this.root = root;
    this.host = host;
    this.focusClaim = createFocusClaim(root);
  }

  /** `takeFocus`: the view switch hands DOM focus over to this panel. */
  setActive(active: boolean, takeFocus = false): void {
    this.active = active;
    if (active && takeFocus) this.focusClaim.take();
    if (active) void this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.active) return;
    const [days, icons] = await Promise.all([
      sendMessage<RecentDay[]>({ type: "get-recent" }),
      sendMessage<SiteIcons>({ type: "get-site-icons" }),
    ]);
    if (!days) return;
    this.icons = icons ?? {};
    this.days = days;
    this.render();
  }

  private events(): RecentEvent[] {
    return this.days.flatMap((d) => d.events);
  }

  private render(): void {
    const events = this.events();
    const holds = this.focusClaim.held();
    const keys = events.map(eventKey);
    // A row is always marked here; an undone close hands the mark to its neighbour.
    this.focusedKey = focusSurvivor(this.renderedKeys, keys, this.focusedKey, true);
    this.renderedKeys = keys;
    const doc = el("article", "digest-doc");
    const head = el("header", "digest-head");
    const bar = el("div", "digest-titlebar");
    const closes = events.filter((e) => e.kind === "close").length;
    bar.append(el("h2", "digest-title", "Recent"));
    head.append(
      bar,
      el(
        "p",
        "digest-meta",
        closes === 0
          ? `Last ${RECENT_DAYS} days`
          : `Last ${RECENT_DAYS} days · ${closes} ${closes === 1 ? "close" : "closes"} still undoable`,
      ),
      el(
        "p",
        "digest-provenance",
        "What closed, what was clipped, and what came of each digest. A close can be undone while it is listed.",
      ),
    );
    doc.append(head);

    if (events.length === 0) {
      const empty = el("div", "empty digest-empty");
      empty.append(
        el("p", undefined, "Nothing in the last week."),
        el("p", "muted", "Closes, clips and digests show up here as they happen."),
      );
      doc.append(empty);
      this.root.replaceChildren(doc);
      // Nothing left to hold focus: the document itself takes it, never `<body>`.
      if (holds) {
        doc.tabIndex = -1;
        doc.focus({ preventScroll: true });
      }
      return;
    }

    const list = el("div", "desk-list");
    const now = Date.now();
    for (const day of this.days) {
      const section = el("section", "digest-section");
      const sectionHead = el("div", "section-head");
      sectionHead.append(
        el("h3", "section-title", dayLabel(day.start, now)),
        el("span", "section-count", String(day.events.length)),
      );
      section.append(sectionHead);
      const rows = el("ul", "digest-rows");
      for (const event of day.events) {
        rows.append(this.renderRow(event));
        if (this.expanded.has(eventKey(event))) {
          const pages = this.renderPages(event);
          if (pages) rows.append(pages);
        }
      }
      section.append(rows);
      list.append(section);
    }
    doc.append(list);
    this.root.replaceChildren(doc);
    if (holds) this.rowEl(this.focusedKey)?.focus({ preventScroll: true });
  }

  private rowEl(key: string | null): HTMLElement | null {
    if (key === null) return null;
    return this.root.querySelector<HTMLElement>(`.recent-row[data-key="${CSS.escape(key)}"]`);
  }

  private renderRow(event: RecentEvent): HTMLLIElement {
    const key = eventKey(event);
    const li = el("li", `dk-row recent-row is-${event.kind}`);
    li.dataset.key = key;
    li.tabIndex = 0;
    if (key === this.focusedKey) li.classList.add("focused");
    const expandable = event.kind !== "digest";
    if (expandable) li.setAttribute("aria-expanded", String(this.expanded.has(key)));

    const tx = el("div", "recent-tx");
    tx.append(el("span", "dk-title", eventHeadline(event)), this.renderDetail(event));

    const acts = el("span", "section-acts");
    if (event.kind === "close") {
      const undo = button("quiet digest-undo", "Undo", "Reopen these tabs (u)");
      undo.disabled = this.busy;
      undo.addEventListener("click", () => {
        // The row the user acted on, so focus moves on from it once it goes.
        this.focus(key);
        void this.undo(event.batchId);
      });
      acts.append(undo);
    } else if (event.kind === "digest") {
      const open = button("quiet", "Open", "Show this digest (↵)");
      open.addEventListener("click", () => this.host.openDigest(event.digestId));
      acts.append(open);
    }

    li.append(el("span", "recent-time", clockTime(event.at)), tx, acts);
    li.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      this.focus(key);
      this.activate(event);
    });
    return li;
  }

  /** The line after the headline: who closed it, where clips went, what came of a digest. */
  private renderDetail(event: RecentEvent): HTMLElement {
    const detail = el("span", "recent-by");
    switch (event.kind) {
      case "close":
        detail.textContent = closedByText(event.by) + (event.digest ? ` · ${event.digest}` : "");
        break;
      case "clip":
        detail.textContent = clipRunText(event.counts);
        break;
      case "digest":
        detail.append(event.label, " · ");
        if (!event.receipt) {
          detail.append("nothing closed from it yet");
          break;
        }
        receiptSegments(event.receipt).forEach((part, i) => {
          if (i > 0) detail.append(" · ");
          detail.append(part.lead, el("strong", undefined, String(part.n)), part.tail);
        });
        break;
    }
    return detail;
  }

  private renderPages(event: RecentEvent): HTMLLIElement | null {
    if (event.kind === "digest") return null;
    const wrap = el("li", "recent-expand");
    const list = el("ul", "recent-pages");
    if (event.kind === "close") {
      for (const page of event.pages) {
        const { host, text } = hostAndPath(page.url);
        list.append(this.renderPage(page.title ? host : "", page.title || text, page.url, host));
      }
    } else {
      for (const page of event.pages) {
        const { host, text } = hostAndPath(page.key);
        const row = this.renderPage(page.title ? host : "", page.title || text, page.key, host);
        const pill = el("span", `clip-pill ${clipMarkFor(page.entry)}`, clipMarkLabel(page.entry));
        pill.title = clipMarkTitle(page.entry);
        row.append(pill);
        list.append(row);
      }
    }
    wrap.append(list);
    return wrap;
  }

  /** `host` is empty when the title already is the address, so it is not said twice. */
  private renderPage(host: string, title: string, full: string, initialOf: string): HTMLLIElement {
    const li = el("li", "recent-page");
    const fav = el("span", "favicon dk-fav is-sm");
    const icon = this.icons[iconHost(full)]?.icon;
    if (icon) {
      fav.style.backgroundImage = cssUrl(icon);
    } else {
      fav.classList.add("fallback");
      fav.textContent = hostInitial(initialOf);
    }
    fav.setAttribute("aria-hidden", "true");
    const titleEl = el("span", "dk-title", title);
    titleEl.title = full;
    li.append(fav, titleEl, el("span", "dk-host", host));
    return li;
  }

  private focus(key: string): void {
    this.focusedKey = key;
    for (const row of this.root.querySelectorAll<HTMLElement>(".recent-row")) {
      row.classList.toggle("focused", row.dataset.key === key);
    }
  }

  /** Enter or a click: fold a close or a clip run open or shut; a digest opens. */
  private activate(event: RecentEvent): void {
    if (event.kind === "digest") {
      this.host.openDigest(event.digestId);
      return;
    }
    const key = eventKey(event);
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
    this.render();
  }

  private async undo(batchId: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.render();
    const res = await sendMessage<UndoCloseResponse>({ type: "undo-close", batchIds: [batchId] });
    this.busy = false;
    await this.refresh();
    this.host.onUndone();
    if (res) this.host.toast(reopenedText(res));
  }

  private focusedEvent(): RecentEvent | undefined {
    return this.events().find((e) => eventKey(e) === this.focusedKey);
  }

  /** Undo the focused close. False when the focused event is not one. */
  undoFocused(): boolean {
    const event = this.focusedEvent();
    if (event?.kind !== "close") return false;
    void this.undo(event.batchId);
    return true;
  }

  /** j/k move, Enter expands (or opens a digest), u undoes a focused close. */
  handleKey(key: string): boolean {
    const events = this.events();
    if (events.length === 0) return false;
    if (key === "j" || key === "ArrowDown" || key === "k" || key === "ArrowUp") {
      const step = key === "j" || key === "ArrowDown" ? 1 : -1;
      const next = stepFocus(events.map(eventKey), this.focusedKey, step);
      if (next === null) return false;
      this.focus(next);
      const row = this.rowEl(next);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return true;
    }
    // A row holding DOM focus is the one the key is for.
    const row = document.activeElement?.closest<HTMLElement>(".recent-row");
    if (row && this.root.contains(row) && row.dataset.key) this.focus(row.dataset.key);
    if (key === "Enter") {
      const event = this.focusedEvent();
      if (!event) return false;
      this.activate(event);
      return true;
    }
    if (key === "u") return this.undoFocused();
    return false;
  }
}
