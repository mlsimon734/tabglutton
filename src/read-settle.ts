// Waiting for a page to have something to read. A tab reports "complete" when
// its document has loaded, which on a page that renders itself with JavaScript
// comes before there is any text: a read at that moment gets nothing, or the
// placeholder the page ships for the meantime. Pure, so the schedule is
// unit-testable. docs/ENGINEERING.md §Reading tabs.

import { matchesChallengeSignature, matchesNoScriptNotice } from "./clip-guard.js";
import type { ClipPayload } from "./clip-format.js";

/**
 * Pauses between attempts, about ten seconds in all. Widening, because some
 * extractors fetch (`parseAsync`), and a page that needs five seconds should not
 * cost a site ten requests.
 */
export const SETTLE_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 3_000, 4_000];

/** A document this old has had its chance to render; it is read once. */
export const SETTLED_DOCUMENT_AGE_MS = 15_000;

/**
 * How many readings in a row must agree before short text is believed to be the
 * whole page, so a post or a stub costs 3.5s once rather than the full schedule.
 */
const SETTLED_READINGS = 4;

export interface SettleReading {
  ok: boolean;
  error?: string;
  documentAgeMs?: number;
  /** Set when the extraction was too thin to be a clip. */
  guarded?: { chars: number; payload: ClipPayload };
}

/** Whether a thin reading is no content at all: empty, or a stand-in for it. */
export function isPlaceholderReading(guarded: { chars: number; payload: ClipPayload }): boolean {
  return guarded.chars === 0 || matchesNoScriptNotice(guarded.payload.markdown);
}

/**
 * Read, and read again while the page is young and its text is too thin to be
 * trusted. Returns the last reading, whatever it was. A first reading that is
 * not thin, a failure included, is returned untouched.
 */
export async function readWhenSettled<R extends SettleReading>(
  read: () => Promise<R>,
  deadline: number,
  wait: (ms: number) => Promise<void>,
  now: () => number = Date.now,
): Promise<R> {
  let reading = await read();
  if (!reading.guarded) return reading;

  let agreeing = 1;
  for (const pause of SETTLE_DELAYS_MS) {
    const guarded = reading.guarded;
    if (guarded) {
      if ((reading.documentAgeMs ?? 0) >= SETTLED_DOCUMENT_AGE_MS) break;
      const suspect =
        isPlaceholderReading(guarded) ||
        matchesChallengeSignature(guarded.payload.title) ||
        matchesChallengeSignature(guarded.payload.markdown);
      if (!suspect && agreeing >= SETTLED_READINGS) break;
    }
    if (now() + pause >= deadline) break;
    await wait(pause);
    const next = await read();
    // A reading that failed mid-settle (the page swapping documents) says less
    // than the one before it unless it is the last word.
    if (next.ok) return next;
    agreeing =
      guarded && next.guarded && next.guarded.payload.markdown === guarded.payload.markdown
        ? agreeing + 1
        : 1;
    reading = next;
  }
  return reading;
}
