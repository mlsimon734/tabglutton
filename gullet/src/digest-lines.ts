// The user's side of a digest's lines: write, replace or take out exactly the
// ones the full view asks for, once the user has approved them there
// (`digest_lines`). A page that goes to an app instead is saved by
// `save-services.ts`; `createLineServer` is where both start.
//
// A line is found by its `^tg-` marker (`digest-routes.ts`) and changed only
// while it still reads as Tabglutton wrote it. One the user has edited, ticked
// off or moved a word in is theirs: it is left as it is and reported `edited`.

import { randomBytes } from "node:crypto";
import { readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  BridgeRequestError,
  digestTopicProblem,
  parseDigestLinesParams,
  parseSaveServiceParams,
  type BridgeHubMethod,
  type DigestLineChange,
  type DigestLineItem,
  type DigestLineResult,
  type DigestLinesParams,
  type DigestRouteFailure,
} from "../../src/bridge-protocol.js";
import { createTaskQueue } from "../../src/serialize.js";
import { createExclusive, isInside, vaultFolder } from "./digest-mirror.js";
import {
  hasMarker,
  nodeRoutesFs,
  routeLine,
  routeMarker,
  routeNoteName,
  sameNoteName,
  type DigestRoutesConfig,
  type DigestRoutesFs,
} from "./digest-routes.js";
import type { BrowserServer } from "./hub.js";
import type { ObsidianVaultPaths } from "./obsidian-vaults.js";
import type { SaveServices } from "./save-services.js";

export interface DigestLinesFs extends DigestRoutesFs {
  /** Replace the file's content with `next` in one step, or answer false when it no longer holds `was`. */
  swap: (path: string, was: string, next: string) => Promise<boolean>;
}

const nodeLinesFs: DigestLinesFs = {
  ...nodeRoutesFs,
  swap: async (path, was, next) => {
    // Through a symlink, so a linked note stays a link.
    const real = await realpath(path);
    const temp = join(dirname(real), `.${basename(real)}.${randomBytes(6).toString("hex")}.tmp`);
    const { mode } = await stat(real);
    try {
      await writeFile(temp, next, { encoding: "utf8", flag: "wx", mode });
      // The last look: Obsidian may have saved while the copy was written.
      if ((await readFile(real, "utf8")) !== was) return false;
      await rename(temp, real);
      return true;
    } finally {
      await unlink(temp).catch(() => {});
    }
  },
};

/** One line of one note: what it should read, and what it may read now. */
export interface LineEdit {
  marker: string;
  /** null takes the line out. */
  want: string | null;
  was: readonly string[];
}

export type LineVerdict = "done" | "edited";

/**
 * Apply `edits` to a note's text. Pure. `next` is `content` itself when nothing
 * changed; every line that is not ours keeps its bytes, line endings included.
 */
export function editLines(
  content: string,
  edits: readonly LineEdit[],
): { next: string; verdicts: LineVerdict[] } {
  let lines = content.split("\n");
  const append: string[] = [];
  const verdicts = edits.map(({ marker, want, was }): LineVerdict => {
    const ours = (line: string): boolean => hasMarker(line, marker);
    if (!lines.some(ours)) {
      if (want !== null) append.push(want);
      return "done";
    }
    const known = new Set(want === null ? was : [want, ...was]);
    if (lines.some((line) => ours(line) && !known.has(line.trimEnd()))) return "edited";
    let placed = want === null;
    lines = lines.flatMap((line) => {
      if (!ours(line)) return [line];
      if (placed) return [];
      placed = true;
      return [line.trimEnd() === want ? line : `${want}${line.endsWith("\r") ? "\r" : ""}`];
    });
    return "done";
  });
  let next = lines.join("\n");
  if (append.length > 0) {
    if (next !== "" && !next.endsWith("\n")) next += "\n";
    next += append.map((line) => `${line}\n`).join("");
  }
  return { next, verdicts };
}

/** Read, edit, write, and start over when the note changed in between. */
async function editNote(
  dir: string,
  file: string,
  edits: readonly LineEdit[],
  fs: DigestLinesFs,
): Promise<{ verdicts: LineVerdict[]; created: boolean }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const content = await fs.read(file);
    const { next, verdicts } = editLines(content ?? "", edits);
    if (next === (content ?? "")) return { verdicts, created: false };
    if (content === null) {
      await fs.mkdir(dir);
      try {
        await createExclusive(dir, file, next, fs);
        return { verdicts, created: true };
      } catch (err) {
        if ((err as { code?: unknown }).code !== "EEXIST") throw err;
        continue;
      }
    }
    // A plain append touches nothing already there, so it needs no swap.
    if (next.startsWith(content)) {
      await fs.append(file, next.slice(content.length));
      return { verdicts, created: false };
    }
    if (await fs.swap(file, content, next)) return { verdicts, created: false };
  }
  throw Object.assign(new Error("note kept changing"), { code: "EAGAIN" });
}

/**
 * Bring each item's line to what was approved. The wanted lines are written
 * first, and only then do older ones leave the notes they no longer belong in,
 * so a write that fails never costs the user the line they had. A line the user
 * edited in a note it is leaving stays there, and does not stop the new one.
 */
export async function applyDigestLines(
  { digestId, vault, files, lines }: DigestLinesParams,
  config: DigestRoutesConfig,
  vaultPaths: ObsidianVaultPaths,
  fs: DigestLinesFs = nodeLinesFs,
): Promise<DigestLineResult[]> {
  const results = new Map<number, DigestLineResult>();
  const fail = (index: number, reason: DigestRouteFailure): void => {
    results.set(index, { index, state: "failed", reason });
  };
  const answer = (): DigestLineResult[] =>
    lines.flatMap((l) => {
      const result = results.get(l.index);
      return result ? [result] : [];
    });

  if (!config.enabled) {
    for (const l of lines) fail(l.index, "off");
    return answer();
  }
  const target = await vaultFolder(config.folder, "routes.folder", { vault, files }, vaultPaths);
  if ("reason" in target) {
    for (const l of lines) fail(l.index, target.failure);
    return answer();
  }
  const { dir, root } = target;
  const noteOf = (item: DigestLineItem): string => routeNoteName(item, config) ?? "";
  const fileOf = (name: string): string | null => {
    const file = resolve(dir, `${name}.md`);
    return digestTopicProblem(name) === null && isInside(resolve(dir), file) ? file : null;
  };

  type Job = { index: number; edit: LineEdit };
  const run = async (
    jobs: ReadonlyMap<string, Job[]>,
    done: (index: number, verdict: LineVerdict, file: string, created: boolean) => void,
  ): Promise<void> => {
    for (const [name, list] of jobs) {
      const file = fileOf(name);
      if (file === null) {
        for (const j of list) fail(j.index, "outside-folder");
        continue;
      }
      try {
        const { verdicts, created } = await editNote(
          dir,
          file,
          list.map((j) => j.edit),
          fs,
        );
        list.forEach((j, i) => done(j.index, verdicts[i] ?? "edited", file, created));
      } catch {
        // The code is not kept: the outcome is a closed set, and a caught
        // error can carry whatever the OS put there.
        for (const j of list) fail(j.index, "write-error");
      }
    }
  };
  const add = (jobs: Map<string, Job[]>, name: string, job: Job): void => {
    const list = jobs.get(name);
    if (list) list.push(job);
    else jobs.set(name, [job]);
  };

  const leaving = new Map<string, Job[]>();
  const arriving = new Map<string, Job[]>();
  for (const { index, want, was } of lines) {
    const marker = routeMarker(digestId, index);
    const print = (item: DigestLineItem): string => routeLine(item, digestId, index);
    if (want?.fate === "note" && sameNoteName(want.topic ?? "", config.tracker)) {
      fail(index, "tracker-topic");
      continue;
    }
    const old = [...new Set(was.map(noteOf))];
    // `evals` and `Evals` are one file on macOS and Windows, where taking the
    // old line out second would take out the new one: stay in the note it has.
    const wanted = want ? noteOf(want) : null;
    const home = wanted && (old.find((name) => sameNoteName(name, wanted)) ?? wanted);
    for (const name of old) {
      if (home !== null && sameNoteName(name, home)) continue;
      const edit = { marker, want: null, was: was.map(print) };
      add(leaving, name, { index, edit });
    }
    if (want && home !== null) {
      add(arriving, home, { index, edit: { marker, want: print(want), was: was.map(print) } });
    }
  }

  const staying = new Set(lines.filter((l) => l.want).map((l) => l.index));
  await run(arriving, (index, verdict, file, created) => {
    if (verdict === "edited") return fail(index, "edited");
    results.set(index, {
      index,
      state: "written",
      file: root ? relative(root, file) : file,
      ...(created ? { created: true } : {}),
    });
  });
  // A new line that was not written keeps its old one where it is.
  for (const [name, list] of leaving) {
    leaving.set(
      name,
      list.filter((j) => results.get(j.index)?.state !== "failed"),
    );
  }
  await run(leaving, (index, verdict) => {
    if (verdict === "edited" && !staying.has(index)) fail(index, "edited");
  });
  for (const { index, want } of lines) {
    if (want === null && !results.has(index)) results.set(index, { index, state: "removed" });
  }
  return answer();
}

/**
 * Save the pages that go to an app, and bring the other lines to their notes.
 * A page's older line leaves its note only once the app has the page, so a
 * failed save keeps it; one that cannot leave (edited, or its vault is gone)
 * does not undo the save.
 */
export async function applyApproved(
  params: DigestLinesParams,
  config: DigestRoutesConfig,
  vaultPaths: ObsidianVaultPaths,
  services: Pick<SaveServices, "save">,
  fs: DigestLinesFs = nodeLinesFs,
): Promise<DigestLineResult[]> {
  const { reading, ...rest } = params;
  const toApp = reading ? params.lines.filter((l) => l.want?.fate === "read") : [];
  if (!reading || toApp.length === 0) {
    return applyDigestLines(rest, config, vaultPaths, fs);
  }
  const saving = new Set(toApp.map((l) => l.index));
  const saved = await services.save(
    reading,
    toApp.flatMap(({ index, want }) => (want ? [{ index, page: want }] : [])),
  );
  const held = new Set(saved.flatMap((r) => (r.state === "saved" ? [r.index] : [])));
  const lines = params.lines.flatMap((l): DigestLineChange[] =>
    !saving.has(l.index)
      ? [l]
      : held.has(l.index) && l.was.length > 0
        ? [{ ...l, want: null }]
        : [],
  );
  const written =
    lines.length > 0 ? await applyDigestLines({ ...rest, lines }, config, vaultPaths, fs) : [];
  return [...written.filter((r) => !saving.has(r.index)), ...saved];
}

/** The hub's answers to a browser. `digest_lines` runs one request at a time. */
export function createLineServer(
  routes: () => Promise<DigestRoutesConfig>,
  vaultPaths: ObsidianVaultPaths,
  services: SaveServices,
  fs: DigestLinesFs = nodeLinesFs,
): BrowserServer {
  const queue = createTaskQueue();
  return async (method, params) => {
    switch (method as BridgeHubMethod) {
      case "digest_lines": {
        const parsed = parseDigestLinesParams(params);
        return queue(async () => ({
          lines: await applyApproved(parsed, await routes(), vaultPaths, services, fs),
        }));
      }
      case "save_service":
        return services.manage(parseSaveServiceParams(params));
      default:
        throw new BridgeRequestError("bad-request", "Unknown method.");
    }
  };
}
