// What the popup says about the backlog before it lists a single tab: one line
// of counts and the one thing worth doing next. Pure, beside the list model in
// lib.ts and independent of it — the headline reads the scope's tabs, never the
// groups, so `visibleGroups` and its invariants stay exactly as they were.

import type { PopupTab } from "../src/background.js";
import type { DigestSummary } from "../src/digest.js";
import { lastTouched } from "../src/page-ledger.js";
import type { RecentDay } from "../src/recent.js";
import { closedByText } from "../src/recent.js";
import type { CloseOrigin } from "../src/undo-log.js";

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A tab nobody has touched (`lastTouched`) for this long counts as untouched. */
export const UNTOUCHED_MS = 30 * DAY;
/** How long after a close the popup still offers its Undo. */
export const UNDO_OFFER_MS = 10 * MINUTE;

/**
 * How long a tab has sat since it was last touched (`lastTouched`, the same
 * time the grace period reads), or null when the browser and the ledger know
 * neither. The ledger never makes a tab younger than the browser says.
 */
export function tabIdleMs(
  tab: Pick<PopupTab, "lastAccessed" | "openedAt">,
  now: number,
): number | null {
  const touched = lastTouched(tab);
  return touched !== undefined && touched > 0 ? Math.max(0, now - touched) : null;
}

/** "now", "5h", "3d", "2w", "4mo", "1y": short enough for a fixed column. */
export function ageLabel(ms: number): string {
  if (ms < HOUR) return "now";
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  if (ms < 7 * DAY) return `${Math.floor(ms / DAY)}d`;
  if (ms < 30 * DAY) return `${Math.floor(ms / (7 * DAY))}w`;
  if (ms < 365 * DAY) return `${Math.floor(ms / (30 * DAY))}mo`;
  return `${Math.floor(ms / (365 * DAY))}y`;
}

/** The same span in words, for tooltips and screen readers. */
export function ageWords(ms: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (ms < HOUR) return "just now";
  if (ms < DAY) return unit(Math.floor(ms / HOUR), "hour");
  if (ms < 7 * DAY) return unit(Math.floor(ms / DAY), "day");
  if (ms < 30 * DAY) return unit(Math.floor(ms / (7 * DAY)), "week");
  if (ms < 365 * DAY) return unit(Math.floor(ms / (30 * DAY)), "month");
  return unit(Math.floor(ms / (365 * DAY)), "year");
}

/** The most recent close the user could still want back. */
export interface LastClose {
  batchId: string;
  at: number;
  closed: number;
  by: CloseOrigin;
}

/** The newest close in Recent's days, or null when there is none. */
export function lastCloseFrom(days: readonly RecentDay[]): LastClose | null {
  const ev = days.flatMap((d) => d.events).find((e) => e.kind === "close");
  return ev ? { batchId: ev.batchId, at: ev.at, closed: ev.pages.length, by: ev.by } : null;
}

/**
 * Whether the Duplicates section's head carries its own Dedup button: whenever
 * there are duplicates and the headline is not already offering Dedup, so a
 * waiting digest (which can sit for days) never puts Dedup out of reach.
 */
export function dedupInSection(dupCount: number, next: NextAction | null): boolean {
  return dupCount > 0 && next?.kind !== "dedup";
}

export type NextAction =
  | { kind: "digest"; label: string; count: number; title: string }
  | { kind: "dedup"; label: string; count: number; title: string }
  | { kind: "undo"; label: string; count: number; title: string; batchId: string }
  | { kind: "full-view"; label: string; title: string };

export interface BacklogHeadline {
  /** "805 tabs · 767 unloaded · 412 untouched in a month", or what a waiting digest says. */
  counts: string;
  next: NextAction;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The popup's announcement. The counts are the three that describe a backlog
 * rather than a window — how big, how much of it is not even loaded, how much
 * nobody has touched in a month — and the action is the single next step, in
 * the order that costs the user least: a digest an agent already read for
 * them, then copies nothing is lost by closing, then taking back the last
 * close, and otherwise the full view, where the triage happens.
 */
export function backlogHeadline(
  tabs: readonly PopupTab[],
  digest: DigestSummary | null,
  dupCount: number,
  lastClose: LastClose | null,
  now: number,
): BacklogHeadline {
  let unloaded = 0;
  let untouched = 0;
  for (const tab of tabs) {
    if (tab.discarded) unloaded++;
    const idle = tabIdleMs(tab, now);
    if (idle !== null && idle >= UNTOUCHED_MS) untouched++;
  }
  if (digest) {
    // The button beside it only has to say Review: this says what of.
    const counts = `${plural(tabs.length, "tab")}. An agent has sorted ${digest.items}.`;
    return { counts, next: nextAction(digest, dupCount, lastClose, now) };
  }
  const parts = [plural(tabs.length, "tab")];
  if (unloaded > 0) parts.push(`${unloaded} unloaded`);
  if (untouched > 0) parts.push(`${untouched} untouched in a month`);
  return { counts: parts.join(" · "), next: nextAction(digest, dupCount, lastClose, now) };
}

function nextAction(
  digest: DigestSummary | null,
  dupCount: number,
  lastClose: LastClose | null,
  now: number,
): NextAction {
  if (digest) {
    const track = digest.track > 0 ? `, ${digest.track} to track` : "";
    return {
      kind: "digest",
      label: digest.openedAt === undefined ? "Review" : "Finish reviewing",
      count: digest.items,
      title:
        digest.openedAt === undefined
          ? `An agent's verdicts on ${plural(digest.items, "tab")}${track}`
          : `Opened, but nothing closed or moved yet: ${plural(digest.items, "tab")}${track}`,
    };
  }
  if (dupCount > 0) {
    return {
      kind: "dedup",
      label: "Dedup",
      count: dupCount,
      title: `Close ${plural(dupCount, "duplicate tab")}, keeping one copy of each`,
    };
  }
  if (lastClose && now - lastClose.at < UNDO_OFFER_MS) {
    return {
      kind: "undo",
      label: "Undo close",
      count: lastClose.closed,
      batchId: lastClose.batchId,
      title: `Reopen the ${plural(lastClose.closed, "tab")} closed ${closedByText(lastClose.by)}`,
    };
  }
  return { kind: "full-view", label: "Open full view", title: "Triage the whole backlog" };
}
