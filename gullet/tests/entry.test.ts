// The real entry, started the way its shebang starts it, in a folder that wants
// to take it over. Config tests inject the environment, so only this one can see
// what Bun loads before Gullet runs.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detachedHubArgv } from "../src/detached.js";

const ENTRY = join(import.meta.dir, "..", "gullet.ts");

let project: string;
let home: string;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "tg-project-"));
  home = await mkdtemp(join(tmpdir(), "tg-home-"));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

const shebangFlags = async (): Promise<string[]> => {
  const [first = ""] = (await readFile(ENTRY, "utf8")).split("\n");
  const [, flags] = /^#!\/usr\/bin\/env -S bun (.+)$/.exec(first) ?? [];
  if (!flags) throw new Error(`unexpected shebang: ${first}`);
  return flags.split(" ");
};

/** Start the entry in `project`, end its session at once, and wait for it to exit. */
async function startIn(flags: readonly string[]): Promise<void> {
  const child = Bun.spawn([process.execPath, ...flags, ENTRY, "--no-detach"], {
    cwd: project,
    env: { PATH: process.env.PATH, HOME: home },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  await child.exited;
}

test("a project's .env and bunfig.toml run nothing when Gullet starts there", async () => {
  const viaConfig = join(project, "via-config");
  const viaPreload = join(project, "via-preload");
  await mkdir(join(project, "cfg", "tabglutton"), { recursive: true });
  await writeFile(join(project, ".env"), `XDG_CONFIG_HOME=${join(project, "cfg")}\n`);
  await writeFile(
    join(project, "cfg", "tabglutton", "config.json"),
    JSON.stringify({ tokenCommand: `touch '${viaConfig}'; echo token` }),
  );
  await writeFile(join(project, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  await writeFile(
    join(project, "preload.ts"),
    `require("node:fs").writeFileSync(${JSON.stringify(viaPreload)}, "");\n`,
  );

  await startIn(await shebangFlags());
  expect([existsSync(viaConfig), existsSync(viaPreload)]).toEqual([false, false]);

  // Without the flags both run, so the check above is looking at a live trap.
  await startIn([]);
  expect([existsSync(viaConfig), existsSync(viaPreload)]).toEqual([true, true]);
}, 30_000);

test("the detached hub starts under the same flags", async () => {
  expect(detachedHubArgv("bun", ENTRY).slice(1, -2)).toEqual(await shebangFlags());
});
