// How much of one `tab_read` reaches a model's context. Applied here rather
// than in the extension so it holds against any extension version: the
// extension returns the whole page, and only what is handed to the model is cut.

import { BridgeRequestError } from "../../src/bridge-protocol.js";

/**
 * Default ceiling on a read's markdown, in characters: about 12k tokens. #79
 * measured reads at about 7k tokens a tab (roughly 28k characters), so the
 * typical page arrives whole and only the outliers are cut, where a 15k-word
 * YouTube transcript (#86) used to land in an agent's context whole. An agent
 * that decides such a page deserves a full read raises `maxChars` for that
 * one call.
 */
export const TAB_READ_DEFAULT_MAX_CHARS = 50_000;

/** Below this a read is a title and a sentence, which no triage can use. */
export const TAB_READ_MIN_MAX_CHARS = 1_000;

/** Above this an agent is asking for the whole page, which `tab_read` is not for. */
export const TAB_READ_MAX_MAX_CHARS = 200_000;

export interface LimitedMarkdown {
  markdown: string;
  /** Present only when the markdown was cut. */
  truncated?: true;
  /** The uncut length, present only when the markdown was cut. */
  totalChars?: number;
}

/**
 * Cut markdown to at most `maxChars` characters on a boundary that keeps it
 * usable: the last paragraph break in the back half of the budget, else the
 * last line break there, else the last space, else a hard cut. A cut inside a
 * fenced code block closes the fence, so what follows is not read as code; the
 * closing fence may take the result a few characters past `maxChars`.
 */
export function limitMarkdown(markdown: string, maxChars: number): LimitedMarkdown {
  if (markdown.length <= maxChars) return { markdown };
  const head = markdown.slice(0, maxChars);
  const floor = Math.floor(maxChars / 2);
  const cutAt = [head.lastIndexOf("\n\n"), head.lastIndexOf("\n"), head.lastIndexOf(" ")].find(
    (i) => i >= floor,
  );
  let cut = head.slice(0, cutAt ?? maxChars).trimEnd();
  const fences = cut.match(/^(```|~~~)/gm) ?? [];
  if (fences.length % 2 === 1) cut += `\n${fences[fences.length - 1]}`;
  return { markdown: cut, truncated: true, totalChars: markdown.length };
}

/** `maxChars` as an agent may send it: absent, or a whole number in range. */
export function parseMaxChars(raw: unknown): number {
  if (raw === undefined) return TAB_READ_DEFAULT_MAX_CHARS;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < TAB_READ_MIN_MAX_CHARS ||
    raw > TAB_READ_MAX_MAX_CHARS
  ) {
    throw new BridgeRequestError(
      "bad-request",
      `maxChars must be a whole number from ${TAB_READ_MIN_MAX_CHARS} to ${TAB_READ_MAX_MAX_CHARS}`,
    );
  }
  return raw;
}
