import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledSkillPath, runSkillCommand, skillInstallPath } from "../src/skill.js";

let home: string;
let out: string[];
let err: string[];
const io = {
  out: (text: string) => void out.push(text),
  err: (text: string) => void err.push(text),
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gullet-skill-"));
  out = [];
  err = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("skill command", () => {
  test("the bundled skill is the one in the package's skills folder", async () => {
    const text = await readFile(bundledSkillPath(), "utf8");
    expect(text.startsWith("---\nname: digest\n")).toBe(true);
  });

  test("with no verb it prints the skill and writes nothing", async () => {
    expect(await runSkillCommand([], { HOME: home }, io)).toBe(0);
    expect(out.join("")).toBe(await readFile(bundledSkillPath(), "utf8"));
  });

  test("install puts it where each agent looks, under HOME", async () => {
    expect(skillInstallPath("claude", home)).toBe(join(home, ".claude/skills/digest/SKILL.md"));
    expect(skillInstallPath("codex", home)).toBe(join(home, ".agents/skills/digest/SKILL.md"));
    const skill = await readFile(bundledSkillPath(), "utf8");
    for (const agent of ["claude", "codex"] as const) {
      expect(await runSkillCommand(["install", agent], { HOME: home }, io)).toBe(0);
      expect(await readFile(skillInstallPath(agent, home), "utf8")).toBe(skill);
    }
    expect(err.every((line) => line.startsWith("Installed"))).toBe(true);
    expect(out).toEqual([]);
  });

  test("an older copy is replaced, and a current one left alone", async () => {
    const target = skillInstallPath("claude", home);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, "old");
    await runSkillCommand(["install", "claude"], { HOME: home }, io);
    await runSkillCommand(["install", "claude"], { HOME: home }, io);
    expect(err[0]).toStartWith("Updated");
    expect(err[1]).toContain("already current");
  });

  test("an unknown agent, a stray argument or no HOME fails without writing", async () => {
    expect(await runSkillCommand(["install", "cursor"], { HOME: home }, io)).toBe(1);
    expect(await runSkillCommand(["install", "claude", "extra"], { HOME: home }, io)).toBe(1);
    expect(await runSkillCommand(["install", "claude"], {}, io)).toBe(1);
    expect(await readFile(skillInstallPath("claude", home), "utf8").catch(() => null)).toBeNull();
  });
});
