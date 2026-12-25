// The full view's Digest panel: an agent's verdicts on a sitting, laid out as
// a desk — the rows, grouped by a lens (verdict, site, or topic), beside a
// preview pane for the focused row (below ~880px the pane becomes an
// expansion under that row), with a hover preview card on the compact rows.
//
// Two voices, kept visibly apart. Upright text and images are what the page
// said about itself, recorded by the extension when it read the tab
// (`src/page-facts.ts`); italic text behind a dashed rule, labelled "Agent", is
// the agent's claim. Both are untrusted: every string renders through
// `textContent` and `createElement` only — no `innerHTML`, no
// `insertAdjacentHTML`, no template strings of markup
// (`tests/digest-sinks.test.ts` holds this file to that) — and nothing an agent
// wrote ever becomes an `href`. Images are the extension's own `data:`
// thumbnails, set as a background so no page URL is ever loaded here. A row's
// host is parsed from its URL by the extension, so a title cannot pass itself
// off as a different site.
//
// The one place that holds the user's own words is the line editor in the
// preview: what a Track, Read or Note row will leave in its note. Editing it writes
// nothing; the section's button approves its rows' lines and then acts.
//
// Nothing here acts on a tab by itself. The verdict sections' buttons send the
// background a request; the background re-resolves every row against the
// browser at that moment and reports what it did per row. A lens only gathers
// rows differently, and a group-wide move is a fate change, never a close.

import {
  DIGEST_FATES,
  DIGEST_LIMITS,
  fateHasLine,
  READING_NOTE,
  SAVE_SERVICES,
  type DigestFate,
  type DigestRouteFailure,
} from "../src/bridge-protocol.js";
import type {
  DigestActResponse,
  DigestEditLineResponse,
  DigestLinesDone,
  GetDigestsResponse,
} from "../src/digest-actions.js";
import {
  digestSources,
  sectionAction,
  waitingDigests,
  type DigestAction,
  type DigestActionRecord,
  type DigestItemOutcome,
  type DigestItemView,
  type DigestLineView,
  type DigestSummary,
  type DigestView,
} from "../src/digest.js";
import {
  countsText,
  FATE_NAME,
  groupMoveIndexes,
  groupRows,
  movableCount,
  nextLens,
  type DigestLens,
  type LensGroup,
} from "../src/digest-lens.js";
import { receiptSegments, REOPEN_WINDOW_MS, type DigestReceipt } from "../src/digest-receipt.js";
import { quoteRepeatsDescription, shortPublished } from "../src/page-facts.js";
import {
  clockRange,
  createFocusClaim,
  dayAndClock,
  hostInitial,
  sendMessage,
  type FocusClaim,
} from "./lib.js";
import { mountFateDrag, type FateDrag } from "./fate-drag.js";

export interface DigestPanelHost {
  /** Show a result, with Undo when `undo` is given. */
  toast: (text: string, undo?: () => void) => void;
  /** The list of stored digests changed (the view switch shows or hides on it). */
  onList: (list: DigestSummary[]) => void;
}

/** What each verdict section's button does and what stays open, behind the badge in its head. */
function sectionInfo(fate: DigestFate, view: DigestView | null): string {
  if (fate === "read" && view?.readingService) {
    const { name } = SAVE_SERVICES[view.readingService];
    return `Saves each page to ${name} with its line as the note, then closes the tab. Nothing is saved before you press the button. A tab stays open unless ${name} confirms the save.`;
  }
  const readingApp = view?.readingApp;
  if (fate !== "read" || !readingApp) return SECTION_INFO[fate];
  return `Closes the tabs the agent says it saved to ${readingApp}. Tabglutton has not checked. The others stay open.`;
}

const SECTION_INFO: Record<DigestFate, string> = {
  track:
    "These stay open. The button writes each line to your tracker note, then moves the tabs to the top of their window.",
  read: `Writes each line to your ${READING_NOTE} note, then closes the tab. Nothing is written before you press the button. A tab whose line fails stays open.`,
  note: "Writes each line to its note, then closes the tab. Nothing is written before you press the button. A tab whose line fails stays open.",
  close: "Closes these as one batch. Undo brings them back.",
  "could-not-read": "The agent could not read these, or you moved them here. They stay open.",
};

/** The keys 1-5 (and Shift+1-5 for a whole group), in fate order. */
const FATE_KEYS: Array<{ fate: DigestFate; key: string }> = DIGEST_FATES.map((fate, i) => ({
  fate,
  key: String(i + 1),
}));

const LENS_NAME: Record<DigestLens, string> = { verdict: "Verdict", site: "Site", topic: "Topic" };

const ROUTE_FAILURE: Record<DigestRouteFailure, string> = {
  off: "routes are off in Gullet",
  "no-vault": "Gullet has no vault",
  "outside-folder": "outside the routes folder",
  "write-error": "could not write the file",
  edited: "you changed it in the note",
  "tracker-topic": "that is the tracker note’s name",
  "not-connected": "connect it in Settings",
  "key-rejected": "it refused your token, so connect it again in Settings",
  "app-busy": "it can’t take more right now, so press again in a minute",
  "app-unreachable": "it did not answer",
  "app-refused": "it did not accept the page",
  "bridge-off": "the agent bridge is off",
  offline: "Gullet is not running",
  outdated: "update Gullet first",
  "no-answer": "Gullet did not answer",
};

/**
 * How a status reads. `quiet` is the expected case; `held` is a route or a
 * refusal keeping the row open, which the user may want to act on; `failed` is
 * a line Gullet could not write; `done` is what the latest action did.
 */
export type StatusTone = "quiet" | "held" | "failed" | "done";

export interface StatusPart {
  text: string;
  tone: StatusTone;
  /** The longer sentence, for the tooltip. */
  title?: string;
}

function basename(path: string): string {
  return path.split("/").pop() || path;
}

/**
 * What is known about a row's route, in words, or null when it has none to
 * speak of. The expected case has none: a line still to be written, or a save
 * the agent claims, is explained once in the section's badge. A
 * line is named only when Gullet said it wrote it.
 */
export function routeLabel(row: DigestItemView): StatusPart | null {
  if (row.lineLeftBehind) {
    const problem = row.route?.state === "written" ? row.route.problem : undefined;
    return {
      text: `line still in ${basename(row.lineLeftBehind)}${problem ? `: ${ROUTE_FAILURE[problem]}` : ""}`,
      tone: problem ? "held" : "quiet",
      title: `Gullet wrote a line in ${row.lineLeftBehind} before you moved this row.`,
    };
  }
  const fate = row.effectiveFate;
  if (row.route?.state === "saved") {
    const { name } = SAVE_SERVICES[row.route.service];
    return {
      text: `saved to ${name}`,
      tone: "quiet",
      title: row.route.noted
        ? `${name} confirmed the save. The line is its note there.`
        : `${name} confirmed it has the page. The line was not added: the page was already there, or ${name} did not take the note.`,
    };
  }
  if (row.gate === "not-saved") {
    return {
      text: "not saved",
      tone: "held",
      title: "The agent did not say it saved this, so Close leaves it open.",
    };
  }
  if (!fateHasLine(fate)) return null;
  const route = row.route;
  if (route?.state === "written" && !row.line?.pending) {
    return {
      text: `line in ${basename(route.file)}`,
      tone: "quiet",
      title: `Gullet wrote a line in ${route.file}${route.created ? ", a note it created" : ""}.`,
    };
  }
  const problem = route?.state === "failed" ? route.reason : route?.problem;
  if (problem && row.line?.service) {
    const { name } = SAVE_SERVICES[row.line.service];
    return {
      text: `not saved to ${name}: ${ROUTE_FAILURE[problem]}`,
      tone: "failed",
      title: `Not saved to ${name}: ${ROUTE_FAILURE[problem]}. Its tab stays open.`,
    };
  }
  if (problem) {
    return {
      text: `line failed: ${ROUTE_FAILURE[problem]}`,
      tone: "failed",
      title: `This row's line was not written: ${ROUTE_FAILURE[problem]}.${fate === "track" ? "" : " Its tab stays open."}`,
    };
  }
  // Never written is the expected case, and the section's button says it.
  if (route?.state !== "written") return null;
  return {
    text: "edit not written",
    tone: "quiet",
    title: `${basename(route.file)} still has the line as it was. The ${FATE_NAME[fate]} section's button updates it.`,
  };
}

const UNREADABLE: Record<NonNullable<DigestItemView["unreadable"]>, string> = {
  thin: "too thin to read",
  "login-wall": "login wall",
  "bot-check": "bot check",
  "no-transcript": "no transcript",
  "pdf-viewer": "PDF viewer",
  discarded: "unloaded",
  other: "could not read",
};

/** Why an action left a row alone, as its status says it. */
const OUTCOME_LABEL: Partial<Record<DigestItemOutcome, string>> = {
  pinned: "pinned",
  active: "active tab",
  hidden: "hidden",
  "in-group": "in a tab group",
  ambiguous: "ambiguous",
  changed: "changed",
  failed: "could not be changed",
};

/** A closed row with no tab open on its page: folded after Close. */
/** Whether a verdict-lens row carries the agent's reason itself; a brief row does not. */
export function rowSaysReason(fate: DigestFate): boolean {
  return fateHasLine(fate);
}

function isClosed(row: DigestItemView): boolean {
  return row.outcome === "closed" && row.live === "gone";
}

/**
 * A row's status, at most two short parts: what the latest action did to it or
 * why it was left alone, then its route. Most rows have none. Plain text in every
 * case; only `held` and `failed` stand out.
 */
export function rowStatus(row: DigestItemView): StatusPart[] {
  const parts: StatusPart[] = [];
  if (row.outcome === "moved" && row.live === "open") {
    parts.push({ text: "moved to top", tone: "done" });
  } else if (isClosed(row)) {
    parts.push({ text: "closed", tone: "quiet" });
  } else if (row.outcome && OUTCOME_LABEL[row.outcome]) {
    const text = OUTCOME_LABEL[row.outcome] ?? "";
    parts.push({
      text,
      tone: "held",
      ...(row.outcome === "failed" ? {} : { title: `Left alone: ${text}.` }),
    });
  } else if (row.live === "gone") {
    parts.push({
      text: "not open",
      tone: "quiet",
      title: row.unmatchedAtReport
        ? "The tab had changed by the time the agent reported it."
        : "No tab is open on this page in this window or workspace.",
    });
  } else if (row.live === "ambiguous") {
    parts.push({
      text: "ambiguous",
      tone: "held",
      title: "More than one tab could be this row, so actions leave it alone.",
    });
  } else if (row.pinned) {
    parts.push({ text: "pinned", tone: "quiet", title: "Pinned tabs are left alone." });
  }
  if (isClosed(row)) return parts;
  const route = routeLabel(row);
  if (route) parts.push(route);
  else if (row.effectiveFate === "could-not-read" && row.unreadable) {
    parts.push({ text: UNREADABLE[row.unreadable], tone: "quiet" });
  }
  return parts.slice(0, 2);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * An "i" in a circle whose text shows on hover and on keyboard focus: for what
 * explains the panel rather than reports on it. Anything the user may have to
 * act on (a failure, a row held open) stays in the open instead.
 */
function infoBadge(text: string, key: string): HTMLButtonElement {
  const b = el("button", "info-badge", "i");
  b.type = "button";
  b.dataset.focusKey = `info-${key}`;
  b.setAttribute("aria-label", text);
  const tip = el("span", "info-tip", text);
  tip.setAttribute("aria-hidden", "true");
  b.append(tip);
  return b;
}

/** Who reported the digest, where its note is, and what its verdicts are worth. */
export function provenance(view: Pick<DigestView, "reporter" | "mirror">): string {
  const client = [view.reporter.client, view.reporter.clientVersion].filter(Boolean).join(" ");
  const by = client ? `Reported by ${client} (self-reported)` : "Written by an agent";
  const via = view.reporter.gullet ? ` via Gullet ${view.reporter.gullet}` : "";
  const note =
    view.mirror.state === "written"
      ? ` Saved in ${view.mirror.file}.`
      : view.mirror.state === "off"
        ? " The digest note is off."
        : "";
  return `${by}${via}. An agent’s reading of web pages: check a verdict before trusting it.${note}`;
}

function button(className: string, text: string, title?: string): HTMLButtonElement {
  const b = el("button", className, text);
  b.type = "button";
  if (title) b.title = title;
  return b;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** host + path of an outbound link, in mono — shown, never linked. */
function shortLink(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname === "/" ? "" : u.pathname;
    const text = `${host}${path}`;
    return text.length > 60 ? `${text.slice(0, 59)}…` : text;
  } catch {
    return "";
  }
}

/** A CSS `url()` for an image the extension recorded or the browser reported. */
function cssUrl(url: string): string {
  return `url("${url.replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
}

/**
 * The line a section head carries after an action: what happened, counted by
 * outcome, in the order a reader cares about.
 */
export function actionSummary(action: DigestAction, record: DigestActionRecord): string {
  const counts = new Map<DigestItemOutcome, number>();
  for (const { outcome } of record.outcomes) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  const n = (o: DigestItemOutcome): number => counts.get(o) ?? 0;
  const parts: string[] = [];
  if (record.wrote) parts.push(`Wrote ${plural(record.wrote, "line")}`);
  if (record.saved) parts.push(`Saved ${plural(record.saved, "page")}`);
  const did = n(action === "top" ? "moved" : "closed");
  if (did > 0 || !(record.wrote || record.saved)) {
    parts.push(action === "top" ? `Moved ${did} to the top` : `Closed ${did}`);
  }
  if (n("pinned")) parts.push(`${n("pinned")} pinned, left in place`);
  if (n("active")) parts.push(`${n("active")} active, left open`);
  if (n("hidden")) parts.push(`${n("hidden")} hidden, left out`);
  if (n("in-group")) parts.push(`${n("in-group")} in a tab group, left in it`);
  if (n("gone")) parts.push(`${n("gone")} no longer open`);
  const unsure = n("ambiguous") + n("changed");
  if (unsure) parts.push(`${unsure} changed or ambiguous, left alone`);
  if (n("failed"))
    parts.push(`${n("failed")} could not be ${action === "top" ? "moved" : "closed"}`);
  const held = n("no-line") + n("line-failed") + n("not-saved");
  if (held) parts.push(`${held} held open`);
  return parts.join(" · ");
}

/** What a press could not write, for its toast, or null. */
export function linesProblem(lines: DigestLinesDone | undefined): string | null {
  if (!lines || lines.failed === 0) return null;
  const why = ROUTE_FAILURE[lines.reason ?? "no-answer"];
  return lines.service
    ? `${plural(lines.failed, "page")} not saved to ${SAVE_SERVICES[lines.service].name}: ${why}`
    : `${plural(lines.failed, "line")} not written: ${why}`;
}

/**
 * How many rows stay open when a section's button is pressed as things stand, or
 * nothing. A line not yet written is not one of them: the
 * press writes it.
 */
export function sectionNote(rows: readonly DigestItemView[]): string {
  const held = rows.filter((r) => r.gate === "not-saved" || r.gate === "line-failed").length;
  return held > 0 ? `${held} held open` : "";
}

/** Rows whose line the section's button would write. */
function writable(items: DigestItemView[]): DigestItemView[] {
  return items.filter((i) => i.line?.pending && !i.locked);
}

/** What the section's button says: the lines first, when there are any to write. */
export function actLabel(
  action: DigestAction,
  writes: number,
  acts: number,
  saves = false,
): string {
  const act = action === "top" ? "Move to top" : "Close";
  if (writes === 0) return act;
  const verb = saves ? "Save" : "Write";
  return acts === 0 ? verb : `${verb} and ${act.toLowerCase()}`;
}

/**
 * Rows the section's button would act on right now, by the view's live state —
 * the same exclusions `planDigestAction` applies, so the count on the button is
 * the count the background will attempt. A row waiting only for its line counts,
 * since the same press writes it.
 */
function actionable(items: DigestItemView[], action: DigestAction): DigestItemView[] {
  return items.filter(
    (i) =>
      (i.gate === undefined || i.line?.pending) &&
      i.live === "open" &&
      !i.pinned &&
      !(action === "close" && i.active) &&
      !(action === "top" && (i.hidden || i.grouped)),
  );
}

/** The status parts, as one line of plain text. Each part is text and a tooltip, nothing else. */
function renderStatus(parts: readonly StatusPart[], className = "dk-status"): HTMLElement {
  const line = el("span", className);
  parts.forEach((part, i) => {
    if (i > 0) line.append(el("span", "dk-sep", "·"));
    const span = el("span", `st-${part.tone}`, part.text);
    span.title = part.title ?? part.text;
    line.append(span);
  });
  return line;
}

function renderFavicon(row: DigestItemView, size: "sm" | "md" | "lg" = "sm"): HTMLElement {
  const fav = el("span", `favicon dk-fav is-${size}`);
  fav.setAttribute("aria-hidden", "true");
  if (row.favIconUrl) {
    fav.style.backgroundImage = cssUrl(row.favIconUrl);
  } else {
    fav.classList.add("fallback");
    fav.textContent = hostInitial(row.page?.site ?? row.host);
  }
  return fav;
}

/**
 * The page image, or the favicon tile standing in for it. `tagged` adds the
 * corner label that says the image is the page's own.
 */
function renderArt(row: DigestItemView, tagged = false): HTMLElement {
  const art = el("div", "dk-art");
  const image = row.page?.image;
  if (image) {
    art.classList.add("has-image");
    art.style.backgroundImage = cssUrl(image);
    art.setAttribute("role", "img");
    art.setAttribute("aria-label", "Page image");
    if (tagged) art.append(el("span", "dk-art-tag", "Page image"));
  } else {
    art.classList.add("is-fallback");
    art.setAttribute("aria-hidden", "true");
    const inner = el("div", "dk-art-fallback");
    inner.append(renderFavicon(row, "lg"), el("span", "dk-art-name", row.page?.site ?? row.host));
    art.append(inner);
  }
  return art;
}

/** The page's own site line: favicon, site, author, date, and the cheap extras. */
function renderSiteLine(row: DigestItemView, withFavicon = true): HTMLElement {
  const line = el("div", "dk-site");
  if (withFavicon) line.append(renderFavicon(row));
  const page = row.page;
  const parts: Array<[string, string]> = [["dk-site-name", page?.site ?? row.host]];
  if (page?.author && page.author !== page.site) parts.push(["", page.author]);
  const published = shortPublished(page?.published, Date.now());
  if (published) parts.push(["dk-num", published]);
  if (page?.extras?.duration) parts.push(["dk-num", page.extras.duration]);
  if (page?.extras?.comments !== undefined) {
    parts.push(["dk-num", plural(page.extras.comments, "comment")]);
  }
  parts.forEach(([cls, text], i) => {
    if (i > 0) line.append(el("span", "dk-sep", "·"));
    line.append(el("span", cls || undefined, text));
  });
  return line;
}

/** The words a row carries: the user's for its line where they gave any, else the agent's reason. */
function renderSay(row: DigestItemView): HTMLElement {
  const text = row.line?.text ?? row.reason;
  const say = el("p", row.line?.yours ? "dk-say one is-yours" : "dk-say one", text);
  say.title = text;
  return say;
}

/** The agent's voice: labelled, italic, behind a dashed rule. */
function renderAgent(row: DigestItemView, clamp?: "clamp2", withReason = true): HTMLElement {
  const box = el("div", "dk-agent");
  box.append(el("span", "dk-agent-label", "Agent"));
  if (withReason) {
    box.append(el("p", clamp ? `dk-agent-reason ${clamp}` : "dk-agent-reason", row.reason));
  }
  if (clamp) return box;
  if (row.quote && !quoteRepeatsDescription(row.quote, row.page?.description)) {
    box.append(el("p", "dk-agent-quote", `“${row.quote}”`));
  }
  const tags: string[] = [];
  if (row.unreadable) tags.push(UNREADABLE[row.unreadable]);
  if (row.topic && !row.line?.topic) tags.push(`topic: ${row.topic}`);
  if (row.savedTo) tags.push(`says saved to ${row.savedTo}, not checked`);
  if (row.try) tags.push("to try");
  if (row.due) tags.push(`due ${row.due}`);
  if (row.interest) tags.push(row.interest);
  if (tags.length > 0 || row.link) {
    const meta = el("div", "dk-agent-meta");
    for (const t of tags) meta.append(el("span", "dk-tag", t));
    if (row.link) {
      const link = el("span", "dk-tag");
      link.append("links to ", el("span", "mono", shortLink(row.link)));
      meta.append(link);
    }
    box.append(meta);
  }
  return box;
}

/** The line editor counts characters only once this few are left. */
const COUNT_FROM = 40;

/** What the user has typed into a row's line and has not had kept, with why. */
interface LineDraft {
  index: number;
  text: string;
  topic?: string;
  error?: string;
}

export class DigestPanel {
  private readonly root: HTMLElement;
  private readonly host: DigestPanelHost;
  private list: DigestSummary[] = [];
  private view: DigestView | null = null;
  private selectedId: string | null = null;
  private focusedIndex: number | null = null;
  private lens: DigestLens = "verdict";
  private showClosed = false;
  private busy = false;
  /** Set while an edit is being kept, and after one that was refused. */
  private draft: LineDraft | null = null;
  private editors = 0;
  /** The latest edit's save, which every action waits for. */
  private saving: Promise<void> = Promise.resolve();
  private active = false;
  /** Whether a re-render puts DOM focus back on the focused row (lib.ts `createFocusClaim`). */
  private readonly focusClaim: FocusClaim;
  /** Rows drag between sections; a lifted row holds off every rebuild. */
  private readonly drag: FateDrag;
  private pane: HTMLElement | null = null;
  private tabsTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(root: HTMLElement, host: DigestPanelHost) {
    this.root = root;
    this.host = host;
    this.watchTabs();
    this.focusClaim = createFocusClaim(root);
    this.drag = mountFateDrag(root, {
      row: (index) => {
        const row = this.view?.items[index];
        if (!row || row.locked || this.busy) return null;
        const card = el("div", "fate-card");
        card.setAttribute("aria-hidden", "true");
        card.append(
          renderFavicon(row),
          el("span", undefined, row.page?.title || row.title || row.host),
        );
        return { fate: row.effectiveFate, card };
      },
      count: (fate) => this.view?.items.filter((i) => i.effectiveFate === fate).length ?? 0,
      click: (index) => this.focus(index),
      drop: (index, fate) => this.dropRow(index, fate),
    });
  }

  /**
   * A refresh for changes the panel did not cause (tabs moving, a page read
   * recording its facts): debounced, and never while an action runs or under a
   * pressed pointer (#94). Every row's state is read from the browser, so the
   * panel follows the tabs: a restored tab commits its URL after Undo has
   * answered, and a tab closed elsewhere should read "not open" without a
   * reload. The list is only fetched while the panel shows.
   */
  refreshSoon(): void {
    if (this.tabsTimer !== null) clearTimeout(this.tabsTimer);
    this.tabsTimer = setTimeout(() => {
      this.tabsTimer = null;
      if (this.root.matches(":active") || this.busy) this.refreshSoon();
      else void this.refresh();
    }, 400);
  }

  private watchTabs(): void {
    const soon = (): void => {
      if (this.active) this.refreshSoon();
    };
    browser.tabs.onCreated.addListener(soon);
    browser.tabs.onRemoved.addListener(soon);
    browser.tabs.onAttached.addListener(soon);
    browser.tabs.onDetached.addListener(soon);
    browser.tabs.onUpdated.addListener((_id, change) => {
      if (
        change.url !== undefined ||
        change.status === "complete" ||
        change.pinned !== undefined ||
        change.discarded !== undefined
      ) {
        soon();
      }
    });
  }

  get hasDigests(): boolean {
    return this.list.length > 0;
  }

  /** Digests under a week old that nothing has been closed or moved from, for the view switch's badge. */
  get waiting(): number {
    return waitingDigests(this.list, Date.now());
  }

  /** Show this digest next time the panel renders (Recent's Open). */
  select(digestId: string): void {
    this.draft = null;
    this.selectedId = digestId;
    this.focusedIndex = null;
    this.showClosed = false;
  }

  /** `takeFocus`: the view switch hands DOM focus over to this panel. */
  setActive(active: boolean, takeFocus = false): void {
    this.active = active;
    if (active && takeFocus) this.focusClaim.take();
    if (active) void this.refresh();
  }

  /** Fetch the list, and the selected digest's live view when the panel shows. */
  async refresh(): Promise<void> {
    const res = await sendMessage<GetDigestsResponse>({
      type: "get-digests",
      view: this.active,
      ...(this.selectedId ? { digestId: this.selectedId } : {}),
    });
    if (!res) return;
    if (this.drag.active || this.editing) {
      this.refreshSoon();
      return;
    }
    this.list = res.list;
    this.host.onList(this.list);
    if (!this.active) return;
    this.view = res.view ?? null;
    if (this.view) {
      this.selectedId = this.view.id;
      if (this.view.openedAt === undefined && !document.hidden) {
        // First render: the review starts now. The popup's line keeps
        // announcing the digest until something is closed or moved from it.
        void sendMessage({ type: "digest-seen", digestId: this.view.id }).then(() => {
          const summary = this.list.find((d) => d.id === this.view?.id);
          if (summary) summary.openedAt = Date.now();
          this.host.onList(this.list);
        });
      }
    }
    this.render();
  }

  /** The user is in a row's line. A rebuild would take their words and the caret, so it waits. */
  private get editing(): boolean {
    const at = document.activeElement;
    return at !== null && this.root.contains(at) && at.closest(".dk-note") !== null;
  }

  /** The rows the current lens shows: closed rows fold away in the verdict lens unless shown. */
  private groups(): LensGroup[] {
    const view = this.view;
    if (!view) return [];
    return groupRows(view.items, this.lens);
  }

  private render(): void {
    const view = this.view;
    const hadFocus = this.focusClaim.held();
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.focusKey;
    if (!view) {
      this.pane = null;
      this.root.replaceChildren(this.renderEmpty());
      return;
    }
    const order = this.orderedIndices();
    if (this.focusedIndex === null || !order.includes(this.focusedIndex)) {
      this.focusedIndex = order[0] ?? null;
    }
    const doc = el("article", "digest-doc");
    doc.append(this.renderHead(view));
    const desk = el("div", "desk");
    const list = el("div", "desk-list");
    // A site or topic lens is one column grid down every group (devour.css `.lens-grid`).
    if (this.lens !== "verdict") {
      list.classList.add("lens-grid", ...(this.lens === "site" ? ["no-host"] : []));
    }
    for (const group of this.groups()) list.append(this.renderGroup(view, group));
    const pane = el("aside", "desk-pane");
    pane.setAttribute("aria-label", "Preview");
    this.pane = pane;
    desk.append(list, pane);
    doc.append(desk);
    this.root.replaceChildren(doc);
    this.renderFocus();
    if (hadFocus) this.restoreFocus(focusKey);
  }

  /**
   * Put DOM focus back after a rebuild: on the same control when it has a
   * stable key (the lens buttons), else on the focused row, so Tab and j/k
   * never drift apart and a fate key never drops focus to `<body>`.
   */
  private restoreFocus(focusKey: string | undefined): void {
    const same = focusKey
      ? this.root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`)
      : null;
    if (same && !(same as HTMLButtonElement).disabled) {
      same.focus({ preventScroll: true });
      return;
    }
    const row = this.rowEl(this.focusedIndex);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }

  private rowEl(index: number | null): HTMLElement | null {
    if (index === null) return null;
    return this.root.querySelector<HTMLElement>(`.dk-row[data-index="${index}"]`);
  }

  private renderEmpty(): HTMLElement {
    const box = el("div", "empty digest-empty");
    box.append(
      el("p", undefined, "No digests yet."),
      el("p", "muted", "Run /digest in your agent session; its verdicts land here."),
    );
    return box;
  }

  private renderHead(view: DigestView): HTMLElement {
    const head = el("header", "digest-head");
    const bar = el("div", "digest-titlebar");
    const sources = digestSources(view.sitting.sources);
    bar.append(
      el("h2", "digest-title", view.sitting.label || sources.join(" · ") || "Digest"),
      this.renderTools(view),
    );
    head.append(bar);

    const meta: string[] = [];
    if (view.sitting.label && sources.length > 0) meta.push(sources.join(" · "));
    meta.push(plural(view.items.length, "tab"));
    const { firstAccessed, lastAccessed } = view.sitting;
    if (firstAccessed !== undefined && lastAccessed !== undefined) {
      meta.push(clockRange(firstAccessed, lastAccessed));
    }
    meta.push(dayAndClock(view.receivedAt));
    const line = el("p", "digest-meta", meta.join(" · "));
    line.append(infoBadge(provenance(view), "about"));
    head.append(line);
    if (view.mirror.state === "failed") {
      head.append(el("p", "digest-problem", `Digest note not written: ${view.mirror.reason}`));
    }
    if (view.receipt) head.append(this.renderReceipt(view.receipt));
    head.append(this.renderStrip(view));
    return head;
  }

  /** The lens switch and, with more than one digest, the earlier ones. */
  private renderTools(view: DigestView): HTMLElement {
    const tools = el("div", "digest-tools");
    const seg = el("div", "seg digest-lens");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Group rows by (l)");
    for (const lens of ["verdict", "site", "topic"] as const) {
      const b = button("seg-btn", LENS_NAME[lens], `Group by ${LENS_NAME[lens].toLowerCase()} (l)`);
      b.dataset.lens = lens;
      b.dataset.focusKey = `lens-${lens}`;
      const on = lens === this.lens;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", () => this.setLens(lens));
      seg.append(b);
    }
    tools.append(seg);

    if (this.list.length > 1) {
      const select = el("select", "digest-earlier");
      select.setAttribute("aria-label", "Show an earlier digest");
      select.dataset.focusKey = "earlier";
      for (const d of this.list) {
        const option = el(
          "option",
          undefined,
          `${dayAndClock(d.receivedAt)} · ${d.label} (${d.items})`,
        );
        option.value = d.id;
        option.selected = d.id === view.id;
        select.append(option);
      }
      select.addEventListener("change", () => {
        this.selectedId = select.value;
        this.draft = null;
        this.focusedIndex = null;
        this.showClosed = false;
        void this.refresh();
      });
      tools.append(select);
    }
    return tools;
  }

  /** What the user did with the digest's closes. Counts only; the rows say which. */
  private renderReceipt(receipt: DigestReceipt): HTMLElement {
    const line = el("p", "digest-receipt");
    line.title = `Reopened counts pages this digest closed that you opened again within ${REOPEN_WINDOW_MS / 3_600_000} hours. Undo is counted on its own.`;
    receiptSegments(receipt).forEach((part, i) => {
      if (i > 0) line.append(" · ");
      line.append(part.lead, el("strong", undefined, String(part.n)), part.tail);
    });
    return line;
  }

  /** One bar per fate, proportional, with a legend that jumps to its verdict section. */
  private renderStrip(view: DigestView): HTMLElement {
    const wrap = el("div", "digest-strip-wrap");
    const strip = el("div", "digest-strip");
    strip.setAttribute("aria-hidden", "true");
    const legend = el("div", "digest-strip-legend");
    for (const fate of DIGEST_FATES) {
      const n = view.items.filter((i) => i.effectiveFate === fate).length;
      if (n === 0) continue;
      const seg = el("span", `f-${fate}`);
      seg.style.flexGrow = String(n);
      strip.append(seg);
      const jump = button(`f-${fate}`, "", `Go to ${FATE_NAME[fate]}`);
      jump.append(el("i"), el("b", undefined, String(n)), ` ${FATE_NAME[fate]}`);
      jump.addEventListener("click", () => {
        if (this.lens !== "verdict") this.setLens("verdict");
        this.root
          .querySelector<HTMLElement>(`.digest-section[data-fate="${fate}"]`)
          ?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      legend.append(jump);
    }
    wrap.append(strip, legend);
    return wrap;
  }

  private renderGroup(view: DigestView, group: LensGroup): HTMLElement {
    const section = el("section", "digest-section");
    section.dataset.group = group.key;
    if (group.fate) {
      section.dataset.fate = group.fate;
      section.dataset.drop = `Move to ${FATE_NAME[group.fate]}`;
    }

    const head = el("div", "section-head");
    const title = el("h3", "section-title", group.label);
    title.title = group.label;
    head.append(title, el("span", "section-count", String(group.rows.length)));

    if (group.fate) this.renderVerdictHead(view, group.fate, group.rows, head);
    else {
      head.append(el("span", "section-note", countsText(group.counts)));
      head.append(this.renderGroupMove(group));
    }
    section.append(head);

    const list = el("ul", "digest-rows");
    if (!group.fate) list.classList.add("lens-rows");
    const folding = group.fate !== undefined && sectionAction(group.fate) === "close";
    const closed = folding ? group.rows.filter(isClosed) : [];
    for (const row of group.rows) {
      if (closed.includes(row) && !this.showClosed) continue;
      list.append(group.fate ? this.renderRow(row) : this.renderLensRow(row));
    }
    if (closed.length > 0) list.append(this.renderFold(closed));
    section.append(list);
    return section;
  }

  /** A verdict section's note and its one action, with Undo once it has run. */
  private renderVerdictHead(
    view: DigestView,
    fate: DigestFate,
    rows: DigestItemView[],
    head: HTMLElement,
  ): void {
    const action = sectionAction(fate);
    const record =
      action === "top"
        ? view.top?.undoneAt === undefined
          ? view.top
          : undefined
        : action === "close"
          ? view.sectionCloses[fate]
          : undefined;
    const targets = action ? actionable(rows, action) : [];
    const writes = action ? writable(rows) : [];
    const pressed = new Set([...targets, ...writes]).size;
    const saves = writes.some((r) => r.line?.service);
    let note: string;
    if (action && record) note = actionSummary(action, record);
    else if (action && pressed === 0 && rows.every((r) => r.live !== "open")) {
      note = "none open in this workspace";
    } else note = sectionNote(rows);
    head.append(infoBadge(sectionInfo(fate, view), fate), el("span", "section-note", note));
    if (!action) return;

    const acts = el("span", "section-acts");
    if (action === "top" && view.moveUndo !== null) {
      const undo = button("quiet digest-undo", "Undo", "Put these tabs back where they were");
      undo.disabled = this.busy;
      undo.addEventListener("click", () => void this.undoMove());
      acts.append(undo);
    }
    if (action === "close" && view.undo?.fate === fate) {
      const undo = button(
        "quiet digest-undo",
        "Undo",
        `Reopen the ${plural(view.undo.restorable, "tab")} this close took`,
      );
      undo.disabled = this.busy;
      undo.addEventListener("click", () => void this.undo());
      acts.append(undo);
    }
    // Once an action has run and left nothing to do, its result line and its
    // Undo say what happened; a disabled "Close 0" only adds noise. A move
    // that can still be undone hides its button for the same reason.
    const spent =
      (action === "close" && record !== undefined && pressed === 0) ||
      (action === "top" && view.moveUndo !== null && writes.length === 0);
    if (!spent) {
      const does =
        action === "top"
          ? "Move these tabs to the top of their window, after the pinned tabs. Undo puts them back."
          : "Close these tabs as one batch — Undo brings them back";
      const act = button(
        action === "top" ? "primary digest-act" : "danger digest-act",
        actLabel(action, writes.length, targets.length, saves),
        writes.length > 0
          ? `${saves ? `Save ${plural(writes.length, "page")}` : `Write ${plural(writes.length, "line")} to your vault`} as they read here${targets.length > 0 ? `, then: ${does}` : "."}`
          : does,
      );
      act.append(el("span", "count-badge", String(pressed)));
      act.disabled = this.busy || pressed === 0;
      act.addEventListener("click", () => void this.act(fate, action));
      acts.append(act);
    }
    if (acts.childElementCount > 0) head.append(acts);
  }

  /** "All 8 to" and the five fates: one move for every row in a site or topic group. */
  private renderGroupMove(group: LensGroup): HTMLElement {
    const movable = movableCount(group.rows);
    const box = el("span", "section-acts group-move");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Move all ${movable} in ${group.label}`);
    box.append(el("span", "group-move-lead", `All ${movable} to`));
    for (const { fate, key } of FATE_KEYS) {
      const indexes = groupMoveIndexes(group.rows, fate);
      const b = button(
        "quiet group-move-btn",
        FATE_NAME[fate],
        `Move every row here to ${FATE_NAME[fate]} (⇧${key})`,
      );
      b.disabled = this.busy || indexes.length === 0;
      b.addEventListener("click", () => void this.setFates(indexes, fate, group.label));
      box.append(b);
    }
    return box;
  }

  /** "Show 15 closed", or the line that folds them again. */
  private renderFold(closed: DigestItemView[]): HTMLLIElement {
    const li = el("li", "dk-fold");
    if (!this.showClosed) {
      const favs = el("span", "dk-fold-favs");
      for (const row of closed.slice(0, 8)) favs.append(renderFavicon(row));
      li.append(favs);
    }
    const toggle = button(
      "quiet",
      this.showClosed ? "Hide closed" : `Show ${closed.length} closed`,
    );
    toggle.addEventListener("click", () => {
      this.showClosed = !this.showClosed;
      this.render();
    });
    li.append(toggle);
    return li;
  }

  private rowShell(row: DigestItemView, tier: string): HTMLLIElement {
    const li = el("li", `dk-row ${tier} digest-row`);
    li.dataset.index = String(row.index);
    li.tabIndex = 0;
    if (row.index === this.focusedIndex) li.classList.add("focused");
    if (row.live !== "open") li.classList.add("is-gone");
    if (isClosed(row)) li.classList.add("is-closed");
    if (row.locked) li.classList.add("is-locked");
    li.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      this.focus(row.index);
    });
    return li;
  }

  private titleEl(row: DigestItemView): HTMLElement {
    const title = el("span", "dk-title", row.page?.title || row.title || row.host);
    title.title = row.title;
    return title;
  }

  /** A row in the verdict lens, tiered by its section. */
  private renderRow(row: DigestItemView): HTMLLIElement {
    const fate = row.effectiveFate;
    const routed = fate === "note" || fate === "read";
    const tier = fate === "track" ? "is-rich" : routed ? "is-file" : "is-brief";
    const li = this.rowShell(row, tier);
    const status = rowStatus(row);

    if (fate === "track") {
      const tx = el("div", "dk-tx");
      tx.append(this.titleEl(row), renderSiteLine(row));
      tx.append(row.line?.yours ? renderSay(row) : renderAgent(row, "clamp2"));
      if (status.length > 0) tx.append(renderStatus(status));
      li.append(renderArt(row), tx);
    } else if (routed) {
      const tx = el("div", "dk-tx");
      tx.append(this.titleEl(row), renderSay(row));
      li.append(renderFavicon(row, "md"), tx, renderStatus(status));
    } else {
      const l1 = el("div", "dk-l1");
      l1.append(this.titleEl(row), this.hostEl(row));
      li.append(renderFavicon(row), l1, renderStatus(status));
    }
    // A page Tabglutton has not read has nothing to preview.
    if (fate !== "track" && row.page) li.append(this.renderPeek(row));
    return li;
  }

  /** Parsed from the URL by the extension, never taken from the agent. */
  private hostEl(row: DigestItemView): HTMLElement {
    const host = el("span", "dk-host", row.host);
    host.title = row.host;
    return host;
  }

  /**
   * A row in the site or topic lens: one line, the same in every group, ending
   * in the fate it would leave with, so a group reads as what it will do.
   */
  private renderLensRow(row: DigestItemView): HTMLLIElement {
    const li = this.rowShell(row, "is-lens");
    // One cell each, on the lens's column grid (devour.css `.is-lens`). A site
    // group names its host in its head, so its rows have no host column.
    li.append(renderFavicon(row), this.titleEl(row));
    if (this.lens !== "site") li.append(this.hostEl(row));
    const fate = el("span", `dk-fate f-${row.effectiveFate}`);
    fate.append(el("i"), FATE_NAME[row.effectiveFate]);
    li.append(renderStatus(rowStatus(row)), fate);
    if (row.page) li.append(this.renderPeek(row));
    return li;
  }

  /** The hover card: the page's own image, site line, and description. */
  private renderPeek(row: DigestItemView): HTMLElement {
    const peek = el("div", "dk-peek");
    peek.setAttribute("aria-hidden", "true");
    peek.append(renderArt(row), renderSiteLine(row));
    const description = row.page?.description;
    if (!description) return peek;
    peek.append(el("p", "dk-excerpt", description));
    return peek;
  }

  /**
   * The focused row, whole, in the pane at wide widths. Below ~880px it is an
   * expansion under its row, which already shows the title, site and status, so
   * `inline` leaves those out, and the agent's reason where the row has it.
   */
  private renderDetail(row: DigestItemView, inline: boolean): HTMLElement {
    const body = el("div", inline ? "dk-detail is-inline" : "dk-detail");
    body.append(renderArt(row, true));
    if (!inline) {
      body.append(renderSiteLine(row));
      body.append(el("h3", "dk-detail-title", row.page?.title || row.title || row.host));
    }
    const description = row.page?.description;
    if (description) {
      body.append(el("p", "dk-excerpt", description));
    }
    const onRow = inline && this.lens === "verdict" && rowSaysReason(row.effectiveFate);
    if (row.line) {
      body.append(this.renderLine(row, row.line));
      // The agent's words are in the editor, and on its Reset once changed.
      const agent = renderAgent(row, undefined, false);
      if (agent.childElementCount > 1) body.append(agent);
    } else {
      body.append(renderAgent(row, undefined, !onRow));
    }
    const status = inline ? [] : rowStatus(row);
    if (status.length > 0) body.append(renderStatus(status, "dk-status is-block"));
    if (row.lineLeftBehind) {
      const remove = button(
        "dk-remove-line",
        "Remove the line",
        `Take it out of ${row.lineLeftBehind}`,
      );
      remove.disabled = this.busy;
      remove.addEventListener("click", () => void this.removeLine(row.index));
      body.append(remove);
    }
    if (!inline) body.append(el("p", "dk-url mono", row.url));

    const bar = el("div", "dk-bar");
    const show = button(
      "dk-show",
      "Show",
      row.live === "open" ? "Bring this tab forward (↵)" : "Open this page again (↵)",
    );
    show.addEventListener("click", () => void this.show(row.index));
    const seg = el("div", "seg digest-fate");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Move to");
    for (const { fate, key } of FATE_KEYS) {
      const b = button("seg-btn", FATE_NAME[fate], `${FATE_NAME[fate]} (${key})`);
      const on = fate === row.effectiveFate;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
      b.disabled = row.locked || this.busy;
      b.addEventListener("click", () => void this.setFate(row.index, fate));
      seg.append(b);
    }
    bar.append(seg, show);
    body.append(bar);
    return body;
  }

  /**
   * The row's line, edited in place, and the note it goes to. Leaving the editor
   * keeps the edit; Enter does too, Escape drops it, and both return to the row.
   */
  private renderLine(row: DigestItemView, line: DigestLineView): HTMLElement {
    const draft = this.draft?.index === row.index ? this.draft : null;
    const box = el("div", "dk-note");
    box.classList.toggle("is-agent", !line.yours);

    const text = el("textarea", "field");
    text.rows = 2;
    text.maxLength = DIGEST_LIMITS.reason;
    text.value = draft?.text ?? line.text;
    text.disabled = row.locked;
    text.setAttribute("aria-label", "The line to write");

    const foot = el("div", "dk-note-foot");
    let topic: HTMLInputElement | undefined;
    if (line.topic === undefined) {
      const goes = line.service
        ? `Goes to ${SAVE_SERVICES[line.service].name}, as the page’s note`
        : `Goes to your ${row.effectiveFate === "read" ? READING_NOTE : "tracker"} note`;
      foot.append(el("span", undefined, goes));
    } else {
      const label = el("label", undefined, "Goes to");
      topic = el("input", "field");
      topic.type = "text";
      topic.maxLength = DIGEST_LIMITS.topic;
      topic.value = draft?.topic ?? line.topic;
      topic.disabled = row.locked;
      const topics = el("datalist");
      // The pane and the row's expansion each hold an editor, one of them hidden.
      topics.id = `dk-topics-${(this.editors += 1)}`;
      topic.setAttribute("list", topics.id);
      for (const name of new Set(this.view?.items.map((i) => i.line?.topic ?? i.topic))) {
        if (!name) continue;
        const option = el("option");
        option.value = name;
        topics.append(option);
      }
      label.append(topic);
      foot.append(label, topics);
    }
    const count = el("span", "dk-note-count");
    const recount = (): void => {
      const left = DIGEST_LIMITS.reason - text.value.length;
      count.textContent = left <= COUNT_FROM ? `${left} left` : "";
    };
    recount();
    text.addEventListener("input", recount);
    foot.append(count);
    if ((line.yours || line.topicYours) && !row.locked) {
      const reset = button("quiet", "Reset", `Back to the agent’s words: ${row.reason}`);
      reset.addEventListener("click", () => {
        this.draft = null;
        void this.saveLine(row, { text: null, topic: null });
      });
      foot.append(reset);
    }
    box.append(text, foot);
    if (draft?.error) {
      const problem = el("p", "dk-note-problem", draft.error);
      problem.setAttribute("role", "alert");
      box.append(problem);
    }

    const keep = (): void => {
      const change = {
        ...(text.value !== line.text ? { text: text.value } : {}),
        ...(topic && topic.value !== line.topic ? { topic: topic.value } : {}),
      };
      if (Object.keys(change).length === 0) {
        if (this.draft?.index === row.index) this.draft = null;
        return;
      }
      this.draft = { index: row.index, text: text.value, ...(topic ? { topic: topic.value } : {}) };
      void this.saveLine(row, change);
    };
    box.addEventListener("focusout", (e) => {
      if (!box.contains(e.relatedTarget as Node | null)) keep();
    });
    box.addEventListener("keydown", (e) => {
      if (e.isComposing || (e.target as HTMLElement).tagName === "BUTTON") return;
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        this.draft = null;
        text.value = line.text;
        if (topic) topic.value = line.topic ?? "";
      }
      // Moving focus leaves the editor, which keeps what it holds.
      this.rowEl(row.index)?.focus({ preventScroll: true });
      if (e.key === "Escape") this.renderFocus();
    });
    return box;
  }

  /** Keep an edit. One the background refuses stays in the editor, with the reason. */
  private saveLine(
    row: DigestItemView,
    change: { text?: string | null; topic?: string | null },
  ): Promise<void> {
    const digestId = this.view?.id;
    const draft = this.draft;
    this.saving = this.saving.then(async () => {
      if (!digestId) return;
      const res = await sendMessage<DigestEditLineResponse>({
        type: "digest-edit-line",
        digestId,
        index: row.index,
        ...change,
      });
      if (draft && this.draft === draft) {
        if (res?.ok) this.draft = null;
        else draft.error = res?.error ?? "Not saved — the background page did not answer.";
      }
      // Leaving the editor by pressing a button is a mousedown: a rebuild now
      // would take the button away before the click lands.
      if (this.root.matches(":active")) this.refreshSoon();
      else await this.refresh();
    });
    return this.saving;
  }

  /** `e`: into the focused row's line, wherever this width shows it. */
  private editLine(): boolean {
    const field = [...this.root.querySelectorAll<HTMLTextAreaElement>(".dk-note textarea")].find(
      (t) => t.offsetParent !== null && !t.disabled,
    );
    if (!field) return false;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    return true;
  }

  private async removeLine(index: number): Promise<void> {
    if (!this.view || this.busy) return;
    const digestId = this.view.id;
    const res = await sendMessage<{ ok: boolean }>({ type: "digest-remove-line", digestId, index });
    await this.refresh();
    this.host.toast(res?.ok ? "Line removed" : "The line was not removed");
  }

  /** Show the focused row in the pane and under its row, without rebuilding the list. */
  private renderFocus(): void {
    const view = this.view;
    if (!view) return;
    const row = this.focusedIndex === null ? undefined : view.items[this.focusedIndex];
    for (const li of this.root.querySelectorAll<HTMLElement>(".dk-row")) {
      li.classList.toggle("focused", Number(li.dataset.index) === this.focusedIndex);
    }
    const at = this.rowEl(this.focusedIndex);
    for (const s of this.root.querySelectorAll<HTMLElement>(".digest-section")) {
      s.classList.toggle("is-current", at !== null && s.contains(at));
    }
    this.root.querySelector(".dk-expand")?.remove();
    if (!row) {
      this.pane?.replaceChildren();
      return;
    }
    this.pane?.replaceChildren(this.renderDetail(row, false));
    if (at) {
      const expand = el("li", "dk-expand");
      expand.append(this.renderDetail(row, true));
      at.after(expand);
    }
  }

  private focus(index: number): void {
    this.focusedIndex = index;
    this.renderFocus();
  }

  /** Focus a row for the keyboard: the class, the pane, and real DOM focus together. */
  private moveTo(index: number): void {
    this.focus(index);
    const row = this.rowEl(index);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private setLens(lens: DigestLens): void {
    if (lens === this.lens) return;
    this.lens = lens;
    this.render();
    this.rowEl(this.focusedIndex)?.scrollIntoView({ block: "nearest" });
  }

  /**
   * Move one row. A fate key (1–5) or a fate button works down a list: in the
   * verdict lens a row that changes section leaves the place the user was
   * working through, so focus goes on to the row after it. In a site or topic group the row
   * stays put, and so does focus.
   */
  private async setFate(index: number, fate: DigestFate): Promise<boolean> {
    await this.saving;
    const row = this.view?.items[index];
    if (!this.view || !row || row.locked) return false;
    if (this.lens === "verdict" && fate !== row.effectiveFate && index === this.focusedIndex) {
      const order = this.orderedIndices();
      const at = order.indexOf(index);
      const next = order[at + 1] ?? order[at - 1];
      if (next !== undefined) this.focusedIndex = next;
    }
    const res = await sendMessage<{ ok: boolean; moved: number }>({
      type: "digest-set-fate",
      digestId: this.view.id,
      indexes: [index],
      fate,
    });
    await this.refresh();
    return res?.ok === true;
  }

  /**
   * A dragged row landed on another fate. The list keeps its place, on the row
   * after the one that left, as it does for the keys. Undo names the digest the
   * drop was made in, since another one may be showing by then.
   */
  private async dropRow(index: number, fate: DigestFate): Promise<HTMLElement | null> {
    const digestId = this.view?.id;
    const row = this.view?.items[index];
    if (!digestId || !row) return null;
    const before = row.effectiveFate === row.fate ? null : row.effectiveFate;
    this.focusedIndex = index;
    if (await this.setFate(index, fate)) {
      this.host.toast(`Moved to ${FATE_NAME[fate]}`, () => {
        void sendMessage({
          type: "digest-set-fate",
          digestId,
          indexes: [index],
          fate: before,
        }).then(() => this.refresh());
      });
    } else {
      this.host.toast("Nothing moved — the background page did not answer.");
    }
    return this.rowEl(index);
  }

  /** Move a whole group: one message, one write, then one line saying what moved. */
  private async setFates(indexes: number[], fate: DigestFate, label: string): Promise<void> {
    if (!this.view || indexes.length === 0 || this.busy) return;
    const res = await sendMessage<{ ok: boolean; moved: number }>({
      type: "digest-set-fate",
      digestId: this.view.id,
      indexes,
      fate,
    });
    await this.refresh();
    if (res?.ok) this.host.toast(`${label}: moved ${res.moved} to ${FATE_NAME[fate]}`);
  }

  private async show(index: number): Promise<void> {
    if (!this.view) return;
    await sendMessage({ type: "digest-show", digestId: this.view.id, index });
  }

  private async act(fate: DigestFate, action: DigestAction): Promise<void> {
    // An edit still being kept is part of what is approved, and one that was
    // refused is not what the user thinks they are approving.
    await this.saving;
    if (!this.view || this.busy) return;
    const refused = this.draft?.error ? this.draft : null;
    if (refused && this.view.items[refused.index]?.effectiveFate === fate) {
      this.focus(refused.index);
      this.host.toast(`Nothing written. ${refused.error}`);
      return;
    }
    this.busy = true;
    this.render();
    const id = this.view.id;
    const res = await sendMessage<DigestActResponse>({ type: "digest-act", digestId: id, fate });
    this.busy = false;
    await this.refresh();
    if (!res) {
      this.host.toast("Nothing happened — the background page did not answer.");
      return;
    }
    if (!res.ok) {
      this.host.toast(res.error);
      return;
    }
    const summary = [
      actionSummary(action, {
        startedAt: 0,
        outcomes: res.outcomes,
        ...(res.lines?.written
          ? { [res.lines.service ? "saved" : "wrote"]: res.lines.written }
          : {}),
      }),
      linesProblem(res.lines),
    ]
      .filter(Boolean)
      .join(" · ");
    const undo =
      res.done === 0
        ? undefined
        : action === "close"
          ? () => void this.undo()
          : () => void this.undoMove();
    this.host.toast(summary, undo);
  }

  private async undo(): Promise<void> {
    if (!this.view || this.busy) return;
    this.busy = true;
    const res = await sendMessage<{ ok: boolean; restored: number; failed: number }>({
      type: "digest-undo",
      digestId: this.view.id,
    });
    this.busy = false;
    await this.refresh();
    if (res?.ok) {
      this.host.toast(
        res.failed > 0
          ? `Reopened ${res.restored} · ${res.failed} could not be reopened`
          : `Reopened ${res.restored}`,
      );
    }
  }

  private async undoMove(): Promise<void> {
    if (!this.view || this.busy) return;
    this.busy = true;
    const res = await sendMessage<{ ok: boolean; restored: number; skipped: number }>({
      type: "digest-undo-move",
      digestId: this.view.id,
    });
    this.busy = false;
    await this.refresh();
    if (res?.ok) {
      this.host.toast(
        res.skipped > 0
          ? `Put ${res.restored} back · ${res.skipped} had moved or closed, left where they are`
          : `Put ${res.restored} back where they were`,
      );
    }
  }

  /** Rows in reading order for j/k: the lens's groups in turn, folded closed rows skipped. */
  private orderedIndices(): number[] {
    return this.groups().flatMap((g) =>
      g.rows
        .filter(
          (r) => !g.fate || sectionAction(g.fate) !== "close" || this.showClosed || !isClosed(r),
        )
        .map((r) => r.index),
    );
  }

  /** The group the focused row sits in under the current lens. */
  private focusedGroup(): LensGroup | undefined {
    const index = this.focusedIndex;
    return this.groups().find((g) => g.rows.some((r) => r.index === index));
  }

  /**
   * Digest-mode keys: j/k move, Shift+J/K jump a group, 1-5 move the focused
   * row to a fate and Shift+1-5 its whole group, e edits its line, l switches
   * lens, Enter shows it. `d` and `x` are deliberately not bound, and no key here closes
   * anything. Returns whether the key was handled.
   */
  handleKey(e: Pick<KeyboardEvent, "key" | "code" | "shiftKey">): boolean {
    const key = e.key;
    if (key === "l" || key === "L") {
      this.setLens(nextLens(this.lens));
      return true;
    }
    const order = this.orderedIndices();
    if (order.length === 0) return false;
    if (key === "j" || key === "ArrowDown" || key === "k" || key === "ArrowUp") {
      const step = key === "j" || key === "ArrowDown" ? 1 : -1;
      const at = this.focusedIndex === null ? -1 : order.indexOf(this.focusedIndex);
      const next =
        at === -1 ? (step > 0 ? 0 : order.length - 1) : (at + step + order.length) % order.length;
      const index = order[next];
      if (index === undefined) return false;
      this.moveTo(index);
      return true;
    }
    if (key === "J" || key === "K") {
      const visible = new Set(order);
      const firsts = this.groups()
        .map((g) => g.rows.find((r) => visible.has(r.index))?.index)
        .filter((i): i is number => i !== undefined);
      const current = this.focusedGroup();
      const at = firsts.findIndex((i) => current?.rows.some((r) => r.index === i));
      const step = key === "J" ? 1 : -1;
      const index = firsts[(at + step + firsts.length) % firsts.length];
      if (index === undefined) return false;
      this.moveTo(index);
      return true;
    }
    // A row holding DOM focus is the one the key is for.
    const active = document.activeElement?.closest<HTMLElement>(".dk-row");
    if (
      active &&
      this.root.contains(active) &&
      Number(active.dataset.index) !== this.focusedIndex
    ) {
      this.focus(Number(active.dataset.index));
    }
    if (this.focusedIndex === null || !this.view) return false;
    if (key === "e") return this.editLine();
    const digit = /^(?:Digit|Numpad)([1-5])$/.exec(e.code)?.[1];
    if (e.shiftKey && digit) {
      const fate = FATE_KEYS.find((f) => f.key === digit)?.fate;
      const group = this.focusedGroup();
      if (!fate || !group) return false;
      void this.setFates(groupMoveIndexes(group.rows, fate), fate, group.label);
      return true;
    }
    const fate = e.shiftKey ? undefined : FATE_KEYS.find((f) => f.key === key)?.fate;
    if (fate) {
      void this.setFate(this.focusedIndex, fate);
      return true;
    }
    if (key === "Enter") {
      void this.show(this.focusedIndex);
      return true;
    }
    return false;
  }
}
