import { expect, test } from "bun:test";

/**
 * One release version exists in four places. `release.yml` checks the tag against
 * `package.json` alone, so a `manifest.json` left behind ships a store package whose
 * version disagrees with its release, and an undated CHANGELOG heading publishes
 * notes that still say `(unreleased)`. The fourth version part belongs to
 * `bun run sign:dev` and is never committed: docs/ENGINEERING.md §Versioning and
 * releases.
 */

const root = new URL("..", import.meta.url).pathname;

async function versionOf(path: string): Promise<string> {
  const { version } = (await Bun.file(`${root}${path}`).json()) as { version?: unknown };
  if (typeof version !== "string") throw new Error(`${path} has no version string`);
  return version;
}

test("the three package manifests carry one version", async () => {
  const [pkg, manifest, gullet] = await Promise.all([
    versionOf("package.json"),
    versionOf("manifest.json"),
    versionOf("gullet/package.json"),
  ]);
  expect(manifest).toBe(pkg);
  expect(gullet).toBe(pkg);
});

test("the release version is three parts, never the sign:dev build counter", async () => {
  expect(await versionOf("package.json")).toMatch(/^\d+\.\d+\.\d+$/);
});

/**
 * The top heading is either this version, dated — the released state — or a
 * later one still marked `(unreleased)`, which is the state every merge into
 * `main` between releases leaves behind. What it may never be is a dated
 * heading that disagrees with `package.json`: that is a release whose notes
 * describe a different version.
 */
test("the top CHANGELOG heading agrees with package.json", async () => {
  const pkg = await versionOf("package.json");
  const changelog = await Bun.file(`${root}CHANGELOG.md`).text();
  const heading = changelog.match(/^## \[?(\d+\.\d+\.\d+)\]?.*$/m);
  expect(heading).not.toBeNull();
  const [line, version] = heading as RegExpMatchArray;

  if (line.includes("(unreleased)")) {
    expect(Bun.semver.order(version, pkg)).toBe(1);
  } else {
    expect(version).toBe(pkg);
    expect(line).toMatch(/\(\d{4}-\d{2}-\d{2}\)/);
  }
});
