import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DigestNoteItem, DigestNoteSource } from "../../src/bridge-protocol.js";
import {
  appendRouteLines,
  createDigestRouter,
  DEFAULT_DIGEST_ROUTES,
  hasMarker,
  routeLine,
  routeMarker,
  trackerTopicProblem,
  type DigestRoutesFs,
} from "../src/digest-routes.js";

const ID = "0123456789abcdef0123456789abcdef";

function item(overrides: Partial<DigestNoteItem> = {}): DigestNoteItem {
  return {
    url: "https://example.com/a",
    title: "A page",
    fate: "note",
    reason: "Useful for the eval harness.",
    topic: "LLM evals",
    ...overrides,
  };
}

function digest(items: DigestNoteItem[], id = ID): DigestNoteSource {
  return { id, receivedAt: 1, reporter: {}, sitting: { sources: [] }, items };
}

describe("trackerTopicProblem", () => {
  test("only a note's topic, in any case, collides with the tracker", () => {
    expect(trackerTopicProblem([{ fate: "note", topic: "LLM evals" }], "Tracker")).toBeNull();
    expect(trackerTopicProblem([{ fate: "track", topic: "Tracker" }], "Tracker")).toBeNull();
    expect(trackerTopicProblem([{ fate: "close", topic: "tracker" }], "Tracker")).toBeNull();
    expect(
      trackerTopicProblem(
        [
          { fate: "note", topic: "a" },
          { fate: "note", topic: "TRACKER" },
        ],
        "Tracker",
      ),
    ).toContain("items[1].topic");
    expect(trackerTopicProblem("not a list", "Tracker")).toBeNull();
  });
});

describe("routeLine", () => {
  test("a row with no words is its link alone", () => {
    const line = routeLine({ ...item(), reason: "" }, ID, 0);
    expect(line).toEndWith(`) ${routeMarker(ID, 0)}`);
    expect(line).not.toContain("—");
  });

  test("a note line, a to-try checkbox, and a track task with its due date", () => {
    expect(routeMarker(ID, 3)).toBe("^tg-0123456789ab-3");
    expect(routeLine(item(), ID, 0)).toBe(
      "- [A page](https://example.com/a) — Useful for the eval harness. ^tg-0123456789ab-0",
    );
    expect(routeLine(item({ try: true }), ID, 1)).toBe(
      "- [ ] [A page](https://example.com/a) — Useful for the eval harness. ^tg-0123456789ab-1",
    );
    expect(routeLine(item({ fate: "track", topic: undefined, due: "2026-12-20" }), ID, 2)).toBe(
      "- [ ] [A page](https://example.com/a) — Useful for the eval harness. · due 2026-12-20 ^tg-0123456789ab-2",
    );
  });

  test("agent text stays inert, and cannot forge a marker", () => {
    const line = routeLine(
      item({
        title: "[[Secrets]] ![[embed]] <img src=x> #tag",
        url: "https://evil.test/a)(javascript:alert(1)",
        reason: "## heading `$= dv.x` ^tg-0123456789ab-9",
      }),
      ID,
      0,
    );
    expect(line).not.toMatch(/(^|[^\\])\[\[/);
    expect(line).not.toMatch(/(^|[^\\])<img/);
    expect(line).not.toMatch(/(^|[^\\])`/);
    expect(line).not.toContain("](javascript:");
    expect(line).toContain("\\#\\# heading");
    expect(hasMarker(line, routeMarker(ID, 9))).toBe(false);
    expect(hasMarker(line, routeMarker(ID, 0))).toBe(true);
  });
});

/** An in-memory file system with the same contract as the node one. */
function memoryFs(): DigestRoutesFs & { files: Map<string, string> } {
  const files = new Map<string, string>();
  const exists = () => Object.assign(new Error("exists"), { code: "EEXIST" });
  return {
    files,
    mkdir: async () => {},
    read: async (path) => files.get(path) ?? null,
    write: async (path, content) => {
      if (files.has(path)) throw exists();
      files.set(path, content);
    },
    link: async (from, to) => {
      if (files.has(to)) throw exists();
      files.set(to, files.get(from) ?? "");
    },
    unlink: async (path) => {
      files.delete(path);
    },
    append: async (path, text) => {
      files.set(path, (files.get(path) ?? "") + text);
    },
  };
}

describe("appendRouteLines", () => {
  test("creates the note, then appends only what it does not hold", async () => {
    const fs = memoryFs();
    const a = { marker: "^tg-x-0", text: "- a ^tg-x-0" };
    const b = { marker: "^tg-x-1", text: "- b ^tg-x-1" };
    expect(await appendRouteLines("/v/Routes", "T", [a], fs)).toEqual({
      file: "/v/Routes/T.md",
      created: true,
    });
    expect(await appendRouteLines("/v/Routes", "T", [a, b], fs)).toEqual({
      file: "/v/Routes/T.md",
      created: false,
    });
    expect(await appendRouteLines("/v/Routes", "T", [a, b], fs)).toMatchObject({ created: false });
    expect(fs.files.get("/v/Routes/T.md")).toBe("- a ^tg-x-0\n- b ^tg-x-1\n");
    expect([...fs.files.keys()]).toEqual(["/v/Routes/T.md"]);
  });

  test("a hand-written note without a final newline is appended to on a new line", async () => {
    const fs = memoryFs();
    fs.files.set("/v/T.md", "# My topic\n\n- my own line");
    await appendRouteLines("/v", "T", [{ marker: "^tg-x-0", text: "- a ^tg-x-0" }], fs);
    expect(fs.files.get("/v/T.md")).toBe("# My topic\n\n- my own line\n- a ^tg-x-0\n");
  });
});

describe("createDigestRouter", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "digest-routes-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const vaults = () => async () => new Map([["test", dir]]);

  test("one note per topic, the tracker for track, idempotent across a re-send", async () => {
    const route = createDigestRouter(DEFAULT_DIGEST_ROUTES, vaults());
    const note = digest([
      item(),
      item({ fate: "close", topic: "LLM evals" }),
      item({ url: "https://b.test/", title: "B", try: true }),
      item({ fate: "track", topic: undefined, due: "2026-12-20", title: "Form" }),
      item({ url: "https://c.test/", title: "C", topic: "Zen" }),
    ]);
    const first = await route(note, [0, 2, 3, 4], "test");
    expect(first).toEqual([
      { index: 0, state: "written", file: join("Routes", "LLM evals.md"), created: true },
      { index: 2, state: "written", file: join("Routes", "LLM evals.md"), created: true },
      { index: 3, state: "written", file: join("Routes", "Tracker.md"), created: true },
      { index: 4, state: "written", file: join("Routes", "Zen.md"), created: true },
    ]);
    const again = await route(note, [0, 2, 3, 4], "test");
    expect(again.every((o) => o.state === "written" && !("created" in o))).toBe(true);

    const evals = await readFile(join(dir, "Routes", "LLM evals.md"), "utf8");
    expect(evals.trimEnd().split("\n")).toEqual([
      "- [A page](https://example.com/a) — Useful for the eval harness. ^tg-0123456789ab-0",
      "- [ ] [B](https://b.test/) — Useful for the eval harness. ^tg-0123456789ab-2",
    ]);
    expect((await readdir(join(dir, "Routes"))).sort()).toEqual([
      "LLM evals.md",
      "Tracker.md",
      "Zen.md",
    ]);
  });

  test("a second digest appends to an existing topic note, never replacing it", async () => {
    await mkdir(join(dir, "Routes"), { recursive: true });
    await writeFile(join(dir, "Routes", "LLM evals.md"), "my notes\n");
    const route = createDigestRouter(DEFAULT_DIGEST_ROUTES, vaults());
    const out = await route(digest([item()], "fedcba9876543210fedcba9876543210"), [0], "test");
    expect(out).toEqual([{ index: 0, state: "written", file: join("Routes", "LLM evals.md") }]);
    expect(await readFile(join(dir, "Routes", "LLM evals.md"), "utf8")).toBe(
      "my notes\n- [A page](https://example.com/a) — Useful for the eval harness. ^tg-fedcba987654-0\n",
    );
  });

  test("off, no vault, a folder outside the vault, and a write error are closed-set failures", async () => {
    const note = digest([item()]);
    expect(
      await createDigestRouter({ ...DEFAULT_DIGEST_ROUTES, enabled: false }, vaults())(
        note,
        [0],
        "test",
      ),
    ).toEqual([{ index: 0, state: "failed", reason: "off" }]);
    expect(await createDigestRouter(DEFAULT_DIGEST_ROUTES, vaults())(note, [0], undefined)).toEqual(
      [{ index: 0, state: "failed", reason: "no-vault" }],
    );
    expect(
      await createDigestRouter({ ...DEFAULT_DIGEST_ROUTES, folder: "../out" }, vaults())(
        note,
        [0],
        "test",
      ),
    ).toEqual([{ index: 0, state: "failed", reason: "outside-folder" }]);
    const broken = {
      ...memoryFs(),
      mkdir: async () => {
        throw Object.assign(new Error("EACCES: /secret"), { code: "EACCES" });
      },
    };
    expect(
      await createDigestRouter({ ...DEFAULT_DIGEST_ROUTES, folder: "/abs" }, vaults(), broken)(
        note,
        [0],
        undefined,
      ),
    ).toEqual([{ index: 0, state: "failed", reason: "write-error" }]);
  });

  test("a topic that is not a bare note name is refused, never written", async () => {
    const fs = memoryFs();
    const route = createDigestRouter({ ...DEFAULT_DIGEST_ROUTES, folder: "/abs" }, vaults(), fs);
    const out = await route(digest([item({ topic: "../../etc/passwd" })]), [0], undefined);
    expect(out).toEqual([{ index: 0, state: "failed", reason: "outside-folder" }]);
    expect(fs.files.size).toBe(0);
  });

  test("an absolute folder reports absolute paths; items with no line are ignored", async () => {
    const fs = memoryFs();
    const route = createDigestRouter({ ...DEFAULT_DIGEST_ROUTES, folder: "/abs" }, vaults(), fs);
    const out = await route(digest([item(), item({ fate: "close" })]), [0, 1, 7], undefined);
    expect(out).toEqual([{ index: 0, state: "written", file: "/abs/LLM evals.md", created: true }]);
  });

  test("concurrent copies of one report append each line once", async () => {
    const route = createDigestRouter(DEFAULT_DIGEST_ROUTES, vaults());
    const note = digest([item(), item({ url: "https://b.test/", title: "B" })]);
    await Promise.all(Array.from({ length: 5 }, () => route(note, [0, 1], "test")));
    const text = await readFile(join(dir, "Routes", "LLM evals.md"), "utf8");
    expect(text.trimEnd().split("\n")).toHaveLength(2);
  });
});
