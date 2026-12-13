// The Digest panel's lenses: the same rows grouped by verdict, by site, or by
// topic (ROADMAP §"The triage model": two lenses for review, one decision
// unit). Pure, so the grouping and what a group-wide move takes are
// unit-testable; the panel only draws the groups.
//
// A lens changes how rows are gathered, never what an action does to a tab.
// Moving a group is a fate change on each of its rows, one message and one
// store write; Close and Move to top still run per verdict, behind the route
// gate, from the verdict lens's sections.

import { DIGEST_FATES, type DigestFate } from "./bridge-protocol.js";
import type { DigestItemView } from "./digest.js";

export const DIGEST_LENSES = ["verdict", "site", "topic"] as const;
export type DigestLens = (typeof DIGEST_LENSES)[number];

/** The one name each fate has, everywhere the panel shows it. */
export const FATE_NAME: Record<DigestFate, string> = {
  track: "Track",
  readwise: "Readwise",
  note: "Note",
  close: "Close",
  "could-not-read": "Leave open",
};

/** The group the topic lens puts rows the agent gave no topic. */
export const NO_TOPIC_LABEL = "No topic";

type LensRow = Pick<DigestItemView, "index" | "host" | "topic" | "effectiveFate" | "locked">;

export interface LensGroup<R extends LensRow = DigestItemView> {
  /** Stable across renders: `fate:track`, `site:x.com`, `topic:llm evals`, `topic:`. */
  key: string;
  label: string;
  /** Set in the verdict lens only: the fate every row in the group has. */
  fate?: DigestFate;
  rows: R[];
  /** Rows per fate, every fate present (zero when none). */
  counts: Record<DigestFate, number>;
}

function fateCounts(rows: readonly LensRow[]): Record<DigestFate, number> {
  const counts = Object.fromEntries(DIGEST_FATES.map((f) => [f, 0])) as Record<DigestFate, number>;
  for (const r of rows) counts[r.effectiveFate] += 1;
  return counts;
}

const fateOrder = (f: DigestFate): number => DIGEST_FATES.indexOf(f);

/** Verdict order, then the agent's order: a group reads the same in every lens. */
function byFate<R extends LensRow>(a: R, b: R): number {
  return fateOrder(a.effectiveFate) - fateOrder(b.effectiveFate) || a.index - b.index;
}

/**
 * Gather rows under a lens. Verdict groups follow the fates' order and carry
 * their fate; site and topic groups run largest first (ties by name), with
 * their rows in verdict order. Rows with no topic share one group, last.
 * Empty groups are never returned.
 */
export function groupRows<R extends LensRow>(rows: readonly R[], lens: DigestLens): LensGroup<R>[] {
  if (lens === "verdict") {
    return DIGEST_FATES.flatMap((fate) => {
      const inFate = rows.filter((r) => r.effectiveFate === fate);
      return inFate.length === 0
        ? []
        : [
            {
              key: `fate:${fate}`,
              label: FATE_NAME[fate],
              fate,
              rows: inFate,
              counts: fateCounts(inFate),
            },
          ];
    });
  }
  const groups = new Map<string, { label: string; rows: R[] }>();
  for (const row of rows) {
    const raw = lens === "site" ? row.host : (row.topic?.trim() ?? "");
    // Topics are the agent's words: "LLM evals" and "llm evals" are one topic.
    const id = lens === "site" ? raw : raw.toLowerCase();
    const key = `${lens}:${id}`;
    const label = raw || (lens === "site" ? "(no host)" : NO_TOPIC_LABEL);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { label, rows: [row] });
  }
  const isRest = (key: string): boolean => lens === "topic" && key === "topic:";
  return [...groups.entries()]
    .sort(
      ([ka, a], [kb, b]) =>
        Number(isRest(ka)) - Number(isRest(kb)) ||
        b.rows.length - a.rows.length ||
        a.label.localeCompare(b.label),
    )
    .map(([key, g]) => {
      const sorted = [...g.rows].sort(byFate);
      return { key, label: g.label, rows: sorted, counts: fateCounts(sorted) };
    });
}

/**
 * The rows a group-wide move to `fate` would change: not already there, and
 * not locked (a close already took it and its tab is gone, so moving it would
 * describe the past as undecided).
 */
export function groupMoveIndexes(rows: readonly LensRow[], fate: DigestFate): number[] {
  return rows.filter((r) => !r.locked && r.effectiveFate !== fate).map((r) => r.index);
}

/** The rows a group-wide move could take at all, whatever the fate. */
export function movableCount(rows: readonly LensRow[]): number {
  return rows.filter((r) => !r.locked).length;
}

/** `l`: the next lens along, wrapping. */
export function nextLens(lens: DigestLens): DigestLens {
  return DIGEST_LENSES[(DIGEST_LENSES.indexOf(lens) + 1) % DIGEST_LENSES.length] ?? "verdict";
}

/** "5 Close · 2 Note", in verdict order, fates with no rows left out. */
export function countsText(counts: Record<DigestFate, number>): string {
  return DIGEST_FATES.filter((f) => counts[f] > 0)
    .map((f) => `${counts[f]} ${FATE_NAME[f]}`)
    .join(" · ");
}
