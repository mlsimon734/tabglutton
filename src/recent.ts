// The full view's Recent: what happened to the user's tabs over the last week,
// by day, newest first — what closed and who closed it, what was clipped and
// how well that is known, and what came of each digest.
//
// Pure, over the three records that already hold the answer: the undo log (every
// close since 0.5.5), clip memory, and the stored digests. Nothing here is a new
// record. Titles and URLs are page-written and reach the view as data only; the
// panel renders them through `textContent`.
//
// A close appears while its batch is in the undo log, which is also what makes
// it undoable: a batch fully undone leaves the log and so leaves Recent, which
// is the honest answer — nothing of it is closed any more.

import {
  clipMarkFor,
  type ClipMemory,
  type ClipMemoryEntry,
  type ClipTarget,
} from "./clip-memory.js";
import { digestReceipt, type DigestReceipt } from "./digest-receipt.js";
import { digestLabel, type DigestRecord } from "./digest.js";
import { normalizeUrl, type NormalizeOpts } from "./normalize.js";
import type { CloseOrigin, UndoBatch } from "./undo-log.js";

/** Calendar days shown, today included. */
export const RECENT_DAYS = 7;

/** Clips this close together read as one run, the way a Devour run files them. */
export const CLIP_RUN_GAP_MS = 10 * 60_000;

export interface RecentPage {
  url: string;
  /** Empty when nothing Tabglutton holds knows it. */
  title: string;
}

export interface RecentClose {
  kind: "close";
  at: number;
  batchId: string;
  by: CloseOrigin;
  /** The digest whose Close this was, by its feeds, when it is still stored. */
  digest?: string;
  pages: RecentPage[];
}

/**
 * Clip memory is keyed by the normalized page (`a.test/x`, no scheme), not by a
 * URL, so that is all a clipped page has to show besides a title.
 */
export interface RecentClippedPage {
  key: string;
  /** Empty when nothing Tabglutton holds knows it. */
  title: string;
  entry: ClipMemoryEntry;
}

export interface RecentClips {
  kind: "clip";
  /** The run's newest clip. */
  at: number;
  /** Per destination, how many, and how many of those a note was seen for. */
  counts: Array<{ destination: ClipTarget; n: number; verified: number }>;
  pages: RecentClippedPage[];
}

export interface RecentDigest {
  kind: "digest";
  at: number;
  digestId: string;
  label: string;
  items: number;
  /** Null until a Close has taken something. */
  receipt: DigestReceipt | null;
}

export type RecentEvent = RecentClose | RecentClips | RecentDigest;

export interface RecentDay {
  /** Local midnight. */
  start: number;
  events: RecentEvent[];
}

export interface RecentSources {
  undoLog: readonly UndoBatch[];
  clipMemory: ClipMemory;
  digests: readonly DigestRecord[];
}

export function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The day `days` calendar days before the one `at` falls in (DST-safe). */
function daysBefore(at: number, days: number): number {
  const d = new Date(startOfDay(at));
  d.setDate(d.getDate() - days);
  return d.getTime();
}

/** How the view names who closed a batch. Shown to the user. */
export function closedByText(by: CloseOrigin): string {
  switch (by) {
    case "agent":
      return "by an agent";
    case "digest":
      return "from a digest";
    case "dedup":
      return "by Dedup";
    case "devour":
      return "by Devour";
    case "rule":
      return "by a site rule";
    case "you":
      return "by you";
  }
}

/** "Today", "Yesterday", else the weekday and date. */
export function dayLabel(start: number, now: number): string {
  if (start === startOfDay(now)) return "Today";
  if (start === daysBefore(now, 1)) return "Yesterday";
  return new Date(start).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}

/** Group clipped pages into runs: a gap longer than `CLIP_RUN_GAP_MS` starts a new one. */
function clipRuns(pages: RecentClippedPage[]): RecentClips[] {
  const sorted = [...pages].sort((a, b) => b.entry.at - a.entry.at);
  const runs: RecentClippedPage[][] = [];
  for (const page of sorted) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    // Never across midnight either: a run belongs to one day's list.
    if (
      run &&
      last &&
      last.entry.at - page.entry.at <= CLIP_RUN_GAP_MS &&
      startOfDay(last.entry.at) === startOfDay(page.entry.at)
    ) {
      run.push(page);
    } else {
      runs.push([page]);
    }
  }
  return runs.map((run) => {
    const counts = new Map<ClipTarget, { destination: ClipTarget; n: number; verified: number }>();
    for (const { entry } of run) {
      const c = counts.get(entry.destination) ?? {
        destination: entry.destination,
        n: 0,
        verified: 0,
      };
      c.n += 1;
      if (clipMarkFor(entry) === "verified") c.verified += 1;
      counts.set(entry.destination, c);
    }
    return {
      kind: "clip" as const,
      at: run[0]?.entry.at ?? 0,
      counts: [...counts.values()].sort((a, b) => b.n - a.n),
      pages: run,
    };
  });
}

/**
 * The last `RECENT_DAYS` calendar days, newest first, each day's events newest
 * first. A day with nothing in it is left out.
 */
export function recentDays(sources: RecentSources, now: number, opts: NormalizeOpts): RecentDay[] {
  const since = daysBefore(now, RECENT_DAYS - 1);
  const inWindow = (at: number): boolean => at >= since && at <= now;

  // Clip memory keeps no titles; the undo log and the digests often know them.
  const titles = new Map<string, string>();
  const learn = (url: string, title: string): void => {
    const key = normalizeUrl(url, opts);
    if (title && key !== null && !titles.has(key)) titles.set(key, title);
  };
  for (const batch of sources.undoLog) for (const e of batch.entries) learn(e.url, e.title);
  for (const d of sources.digests) for (const item of d.items) learn(item.url, item.title);

  const digestsById = new Map(sources.digests.map((d) => [d.id, d]));
  const events: RecentEvent[] = [];

  for (const batch of sources.undoLog) {
    if (!inWindow(batch.closedAt) || batch.entries.length === 0) continue;
    const digest = batch.digestId !== undefined ? digestsById.get(batch.digestId) : undefined;
    events.push({
      kind: "close",
      at: batch.closedAt,
      batchId: batch.id,
      by: batch.by,
      ...(digest ? { digest: digestLabel(digest) } : {}),
      pages: batch.entries.map((e) => ({ url: e.url, title: e.title })),
    });
  }

  const clipped: RecentClippedPage[] = [];
  for (const [key, entry] of Object.entries(sources.clipMemory)) {
    if (inWindow(entry.at)) clipped.push({ key, title: titles.get(key) ?? "", entry });
  }
  events.push(...clipRuns(clipped));

  for (const d of sources.digests) {
    if (!inWindow(d.receivedAt)) continue;
    events.push({
      kind: "digest",
      at: d.receivedAt,
      digestId: d.id,
      label: digestLabel(d),
      items: d.items.length,
      receipt: digestReceipt(d, now),
    });
  }

  const days = new Map<number, RecentEvent[]>();
  for (const event of events.sort((a, b) => b.at - a.at)) {
    const start = startOfDay(event.at);
    const list = days.get(start);
    if (list) list.push(event);
    else days.set(start, [event]);
  }
  return [...days].map(([start, list]) => ({ start, events: list }));
}

const CLIP_TARGET: Record<ClipTarget, string> = {
  obsidian: "Obsidian",
  file: "files",
  zotero: "Zotero",
};

/**
 * "9 to Obsidian, 3 to Zotero ✓": where a run went, with the tick `clipMarkLabel`
 * uses for a note something saw land — all of a destination's (✓) or some of
 * them ("(2 ✓)"). Never "in your vault": a tick is a sighting at the time.
 */
export function clipRunText(counts: RecentClips["counts"]): string {
  return counts
    .map(({ destination, n, verified }) => {
      const tick = verified === 0 ? "" : verified === n ? " ✓" : ` (${verified} ✓)`;
      return `${n} to ${CLIP_TARGET[destination]}${tick}`;
    })
    .join(", ");
}

/** The event's headline: "Closed 32", "Clipped 12", "Digest of 40 tabs". */
export function eventHeadline(event: RecentEvent): string {
  switch (event.kind) {
    case "close":
      return `Closed ${event.pages.length}`;
    case "clip":
      return `Clipped ${event.pages.length}`;
    case "digest":
      return `Digest of ${event.items} ${event.items === 1 ? "tab" : "tabs"}`;
  }
}

/** A stable handle for an event across refreshes, for focus and expansion. */
export function eventKey(event: RecentEvent): string {
  switch (event.kind) {
    case "close":
      return `close:${event.batchId}`;
    case "clip":
      return `clip:${event.at}`;
    case "digest":
      return `digest:${event.digestId}`;
  }
}
