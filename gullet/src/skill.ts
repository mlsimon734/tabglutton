// `tabglutton-gullet skill`: print the /digest skill, or install it where an
// agent looks for personal skills. The package ships `skills/`, but an
// unpacked bunx cache is nowhere a user would look, so without this the agent
// half of the product never reaches the agent.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Each agent's personal skills folder, under the home directory: Claude Code
 * reads `~/.claude/skills/<name>/SKILL.md`, Codex `~/.agents/skills/<name>/SKILL.md`.
 */
export const SKILL_HOMES = {
  claude: [".claude", "skills"],
  codex: [".agents", "skills"],
} as const;
export type SkillAgent = keyof typeof SKILL_HOMES;

export const SKILL_USAGE = `tabglutton-gullet skill — the /digest skill that ships with Gullet

  bunx tabglutton-gullet skill                    print it
  bunx tabglutton-gullet skill install claude     write ~/.claude/skills/digest/SKILL.md
  bunx tabglutton-gullet skill install codex      write ~/.agents/skills/digest/SKILL.md

Installing replaces an older copy. Run it again after updating Gullet.`;

/**
 * The skill beside this module in both layouts: `src/` in a checkout and
 * `dist/` in the package are each one folder below `skills/`.
 */
export function bundledSkillPath(): string {
  return join(import.meta.dir, "..", "skills", "digest", "SKILL.md");
}

export function skillInstallPath(agent: SkillAgent, home: string): string {
  return join(home, ...SKILL_HOMES[agent], "digest", "SKILL.md");
}

function isSkillAgent(value: string | undefined): value is SkillAgent {
  return value === "claude" || value === "codex";
}

export interface SkillCommandIo {
  /** The skill's text, for redirecting. */
  out: (text: string) => void;
  /** Everything else. */
  err: (text: string) => void;
}

export async function runSkillCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: SkillCommandIo,
  source: string = bundledSkillPath(),
): Promise<number> {
  const [verb, agent, ...rest] = args;
  if (verb === "--help" || verb === "-h") {
    io.err(SKILL_USAGE);
    return 0;
  }
  if (verb === undefined) {
    io.out(await readFile(source, "utf8"));
    return 0;
  }
  if (verb !== "install" || !isSkillAgent(agent) || rest.length > 0) {
    io.err(SKILL_USAGE);
    return 1;
  }
  const home = env.HOME;
  if (!home) {
    io.err("[gullet] HOME is not set, so there is no skills folder to install into.");
    return 1;
  }
  const text = await readFile(source, "utf8");
  const target = skillInstallPath(agent, home);
  const previous = await readFile(target, "utf8").catch(() => null);
  if (previous === text) {
    io.err(`The digest skill at ${target} is already current.`);
    return 0;
  }
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, text, "utf8");
  io.err(`${previous === null ? "Installed" : "Updated"} the digest skill at ${target}.`);
  return 0;
}
