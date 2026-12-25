// A digest's routes on disk: one line per `note` item in the running note its
// `topic` names, one per `track` item in the tracker note, and one per `read`
// item in the reading note when the user's reading goes there.
//
// Since 0.6.0 the user approves each line first, and `digest-lines.ts` writes
// it. This file holds what a line looks like and where it goes, and the append
// that follows a report from an older extension, which still asks for one.
//
// The digest mirror is the pattern (`digest-mirror.ts`): the lines are
// generated from the parsed, sanitized fields the extension stored, never from
// markdown an agent wrote. Every string is a single line already (the parser
// collapsed whitespace) and is escaped with the mirror's own escapers, so a
// title cannot open a wikilink, heading, tag, embed or HTML. A note's name is a
// `topic` the parser held to the filename rules, re-checked here and confined
// to the routes folder. Each line ends with a block id derived from the digest
// id and the item's index, so a re-sent report finds its own line and appends
// nothing. One note per topic, appended: never one note per tab.

import { appendFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  digestTopicProblem,
  fateHasLine,
  READING_NOTE,
  type DigestLineOutcome,
  type DigestNoteItem,
  type DigestNoteSource,
  type DigestRouteFailure,
} from "../../src/bridge-protocol.js";
import { createTaskQueue } from "../../src/serialize.js";
import {
  createExclusive,
  escapeMarkdownInline,
  isInside,
  markdownLinkUrl,
  nodeFs,
  vaultFolder,
  type DigestMirrorFs,
} from "./digest-mirror.js";
import type { ObsidianVaultPaths } from "./obsidian-vaults.js";

export interface DigestRoutesConfig {
  enabled: boolean;
  /**
   * Relative: a folder in the user's configured Obsidian vault, beside the
   * mirror's `Digests`. Absolute: that directory itself.
   */
  folder: string;
  /** The note `track` lines go to, by name, in `folder`. */
  tracker: string;
}

export const DEFAULT_DIGEST_ROUTES: DigestRoutesConfig = {
  enabled: true,
  folder: "Routes",
  tracker: "Tracker",
};

/** Write the lines for these item indices of one digest. `vault` as for the mirror. */
export type DigestRouter = (
  note: DigestNoteSource,
  due: readonly number[],
  vault: string | undefined,
) => Promise<DigestLineOutcome[]>;

export interface DigestRoutesFs extends DigestMirrorFs {
  /** Append `text` to an existing file in one write. */
  append: (path: string, text: string) => Promise<void>;
}

export const nodeRoutesFs: DigestRoutesFs = {
  ...nodeFs,
  append: (path, text) => appendFile(path, text, "utf8"),
};

/**
 * The line's block id: `^tg-` and the first twelve hex digits of the digest
 * id, then the item's index. Obsidian reads it as a block reference, so the
 * line can be linked to; here it is the idempotency key.
 */
export function routeMarker(digestId: string, index: number): string {
  return `^tg-${digestId.slice(0, 12)}-${index}`;
}

/**
 * One line, from the item's fields only. A `track` line, a `read` line and a
 * `note` line with `try` are unchecked tasks; `due` follows the reason. The marker comes last,
 * where Obsidian looks for a block id.
 */
export function routeLine(item: DigestNoteItem, digestId: string, index: number): string {
  const box = item.fate === "track" || item.fate === "read" || item.try ? "[ ] " : "";
  const title = escapeMarkdownInline(item.title || item.url);
  const due = item.fate === "track" && item.due ? ` · due ${item.due}` : "";
  return `- ${box}[${title}](${markdownLinkUrl(item.url)}) — ${escapeMarkdownInline(item.reason)}${due} ${routeMarker(digestId, index)}`;
}

/**
 * Whether two note names are one file. The default file systems on macOS and
 * Windows ignore case, so `tracker` and `Tracker` are the same note there.
 */
export function sameNoteName(a: string, b: string): boolean {
  return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
}

/**
 * Why a report's `note` item would land its line in the tracker note, or null.
 * Checked on the raw report before it is sent, because a topic is a file name
 * and this one is taken: the line would sit among the track lines and read as
 * a task. Refused like any other bad field, so the agent renames the topic and
 * nothing is stored.
 */
export function trackerTopicProblem(items: unknown, tracker: string): string | null {
  if (!Array.isArray(items)) return null;
  for (const [index, raw] of items.entries()) {
    const item = raw as { fate?: unknown; topic?: unknown } | null;
    if (
      item?.fate === "note" &&
      typeof item.topic === "string" &&
      sameNoteName(item.topic, tracker)
    )
      return `items[${index}].topic "${item.topic}" is the tracker note, where track lines go; name the topic's note something else`;
  }
  return null;
}

/** Whether `content` already holds the line this marker ends. */
export function hasMarker(content: string, marker: string): boolean {
  return content.split(/\r?\n/).some((line) => line.trimEnd().endsWith(` ${marker}`));
}

/** The note an item's line goes to, by name, or null for a fate with no line. */
export function routeNoteName(item: DigestNoteItem, config: DigestRoutesConfig): string | null {
  if (!fateHasLine(item.fate)) return null;
  if (item.fate === "read") return READING_NOTE;
  return item.fate === "track" ? config.tracker : (item.topic ?? null);
}

/**
 * Append the lines `content` does not already hold to `<dir>/<name>.md`,
 * creating the note when there is none. Answers whether this call created it.
 * Re-reads after losing a race to create, so a concurrent writer's note is
 * appended to rather than replaced.
 */
export async function appendRouteLines(
  dir: string,
  name: string,
  lines: ReadonlyArray<{ marker: string; text: string }>,
  fs: DigestRoutesFs = nodeRoutesFs,
): Promise<{ file: string; created: boolean }> {
  const file = join(dir, `${name}.md`);
  await fs.mkdir(dir);
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await fs.read(file);
    const missing = lines.filter((l) => existing === null || !hasMarker(existing, l.marker));
    if (missing.length === 0) return { file, created: false };
    const text = missing.map((l) => `${l.text}\n`).join("");
    if (existing !== null) {
      const sep = existing === "" || existing.endsWith("\n") ? "" : "\n";
      await fs.append(file, sep + text);
      return { file, created: false };
    }
    try {
      await createExclusive(dir, file, text, fs);
      return { file, created: true };
    } catch (err) {
      if ((err as { code?: unknown }).code !== "EEXIST") throw err;
    }
  }
  throw Object.assign(new Error("note kept changing"), { code: "EAGAIN" });
}

export function createDigestRouter(
  config: DigestRoutesConfig,
  vaultPaths: ObsidianVaultPaths,
  fs: DigestRoutesFs = nodeRoutesFs,
): DigestRouter {
  // One writer per process: two copies of one report racing each other read
  // the same note before either appends. Peers are separate processes, but
  // they retry the same report only after this one answered.
  const queue = createTaskQueue();
  return (note, due, vault) =>
    queue(async () => {
      const wanted = [...new Set(due)]
        .sort((a, b) => a - b)
        .flatMap((index) => {
          const item = note.items[index];
          const name = item ? routeNoteName(item, config) : null;
          return item && name !== null ? [{ index, item, name }] : [];
        });
      if (wanted.length === 0) return [];
      const fail = (reason: DigestRouteFailure, indices: readonly number[]): DigestLineOutcome[] =>
        indices.map((index) => ({ index, state: "failed", reason }));
      if (!config.enabled)
        return fail(
          "off",
          wanted.map((w) => w.index),
        );
      const target = await vaultFolder(config.folder, "routes.folder", { vault }, vaultPaths);
      if ("reason" in target)
        return fail(
          target.failure,
          wanted.map((w) => w.index),
        );

      const byNote = new Map<string, typeof wanted>();
      for (const w of wanted) {
        const list = byNote.get(w.name);
        if (list) list.push(w);
        else byNote.set(w.name, [w]);
      }
      const outcomes: DigestLineOutcome[] = [];
      for (const [name, items] of byNote) {
        const indices = items.map((w) => w.index);
        const file = resolve(target.dir, `${name}.md`);
        if (digestTopicProblem(name) !== null || !isInside(resolve(target.dir), file)) {
          outcomes.push(...fail("outside-folder", indices));
          continue;
        }
        try {
          const written = await appendRouteLines(
            target.dir,
            name,
            items.map((w) => ({
              marker: routeMarker(note.id, w.index),
              text: routeLine(w.item, note.id, w.index),
            })),
            fs,
          );
          const shown = target.root ? relative(target.root, written.file) : written.file;
          for (const index of indices) {
            outcomes.push({
              index,
              state: "written",
              file: shown,
              ...(written.created ? { created: true } : {}),
            });
          }
        } catch {
          // The code is not kept: the outcome is a closed set, and a caught
          // error can carry whatever the OS put there.
          outcomes.push(...fail("write-error", indices));
        }
      }
      return outcomes.sort((a, b) => a.index - b.index);
    });
}
