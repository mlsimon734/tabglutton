import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseDigestLineResults,
  parseDigestLinesParams,
  type DigestLineChange,
  type DigestLineItem,
} from "../../src/bridge-protocol.js";
import {
  applyApproved,
  applyDigestLines,
  createLineServer,
  editLines,
} from "../src/digest-lines.js";
import type { SavePage } from "../src/save-services.js";
import { DEFAULT_DIGEST_ROUTES, routeLine, routeMarker } from "../src/digest-routes.js";

const ID = "0123456789abcdef0123456789abcdef";
const MARK = routeMarker(ID, 0);

const line = (extra: Partial<DigestLineItem> = {}): DigestLineItem => ({
  fate: "note",
  url: "https://example.com/a",
  title: "A page",
  reason: "Useful.",
  topic: "Evals",
  ...extra,
});
const print = (item: DigestLineItem, index = 0): string => routeLine(item, ID, index);

describe("editLines", () => {
  const edit = (want: string | null, ...was: string[]) => [{ marker: MARK, want, was }];
  const a = print(line());
  const b = print(line({ reason: "Mine." }));

  test("appends, replaces in place, and removes, leaving every other byte alone", () => {
    expect(editLines("# Mine", edit(a)).next).toBe(`# Mine\n${a}\n`);
    expect(editLines(`x\r\n${a}\r\ny`, edit(b, a)).next).toBe(`x\r\n${b}\r\ny`);
    expect(editLines(`x\n${a}\ny\n`, edit(null, a)).next).toBe("x\ny\n");
  });

  test("a line already right, or already gone, changes nothing", () => {
    expect(editLines(`${a}\n`, edit(a))).toEqual({ next: `${a}\n`, verdicts: ["done"] });
    expect(editLines("x\n", edit(null, a))).toEqual({ next: "x\n", verdicts: ["done"] });
  });

  test("a line the user changed is never replaced or removed", () => {
    const ticked = print(line({ try: true })).replace("[ ]", "[x]");
    for (const want of [b, null]) {
      const res = editLines(`${ticked}\n`, edit(want, a, print(line({ try: true }))));
      expect(res).toEqual({ next: `${ticked}\n`, verdicts: ["edited"] });
    }
  });

  test("another item's marker is another line", () => {
    const other = print(line(), 10);
    expect(
      editLines(`${other}\n`, [{ marker: routeMarker(ID, 1), want: null, was: [other] }]).next,
    ).toBe(`${other}\n`);
  });
});

describe("applyDigestLines", () => {
  let vault: string;
  const paths = async () => new Map([["V", vault]]);
  const read = (name: string) => readFile(join(vault, "Routes", `${name}.md`), "utf8");
  const apply = (lines: DigestLineChange[], config = DEFAULT_DIGEST_ROUTES) =>
    applyDigestLines({ digestId: ID, vault: "V", lines }, config, paths);

  beforeEach(async () => {
    vault = await mkdtemp(join(tmpdir(), "tg-lines-"));
  });
  afterEach(async () => {
    await rm(vault, { recursive: true, force: true });
  });

  test("writes each line to its note, and the same request again writes nothing more", async () => {
    const lines: DigestLineChange[] = [
      { index: 0, want: line(), was: [] },
      { index: 1, want: line({ fate: "track", topic: undefined, due: "2027-01-15" }), was: [] },
    ];
    expect(await apply(lines)).toEqual([
      { index: 0, state: "written", file: "Routes/Evals.md", created: true },
      { index: 1, state: "written", file: "Routes/Tracker.md", created: true },
    ]);
    const before = [await read("Evals"), await read("Tracker")];
    expect(before[0]).toBe(`${print(line())}\n`);
    expect((await apply(lines)).map((l) => l.state)).toEqual(["written", "written"]);
    expect([await read("Evals"), await read("Tracker")]).toEqual(before);
    expect((await readdir(join(vault, "Routes"))).sort()).toEqual(["Evals.md", "Tracker.md"]);
  });

  test("a reading line is a checkbox in the reading note, and leaves it with its row", async () => {
    const read1 = line({ fate: "read", topic: undefined });
    expect(await apply([{ index: 0, want: read1, was: [] }])).toMatchObject([
      { state: "written", file: "Routes/Reading.md" },
    ]);
    expect(await read("Reading")).toStartWith("- [ ] [A page](https://example.com/a) — Useful");
    await apply([{ index: 0, want: null, was: [read1] }]);
    expect(await read("Reading")).toBe("");
  });

  test("an edit replaces the line, and a new topic moves it", async () => {
    await apply([{ index: 0, want: line(), was: [] }]);
    const mine = line({ reason: "Mine." });
    await apply([{ index: 0, want: mine, was: [line()] }]);
    expect(await read("Evals")).toBe(`${print(mine)}\n`);
    const moved = line({ reason: "Mine.", topic: "Other" });
    await apply([{ index: 0, want: moved, was: [mine] }]);
    expect(await read("Evals")).toBe("");
    expect(await read("Other")).toBe(`${print(moved)}\n`);
  });

  test("a line whose new note cannot be written stays in the old one", async () => {
    await apply([{ index: 0, want: line(), was: [] }]);
    await mkdir(join(vault, "Routes", "Bad.md"));
    expect(await apply([{ index: 0, want: line({ topic: "Bad" }), was: [line()] }])).toEqual([
      { index: 0, state: "failed", reason: "write-error" },
    ]);
    expect(await read("Evals")).toBe(`${print(line())}\n`);
  });

  test("a topic that only changes case keeps its note, so its line is never taken out", async () => {
    await apply([{ index: 0, want: line(), was: [] }]);
    expect(await apply([{ index: 0, want: line({ topic: "evals" }), was: [line()] }])).toEqual([
      { index: 0, state: "written", file: "Routes/Evals.md" },
    ]);
    expect(await read("Evals")).toBe(`${print(line())}\n`);
    expect(await readdir(join(vault, "Routes"))).toEqual(["Evals.md"]);
  });

  test("a removal takes only our line; one the user edited stays and says so", async () => {
    await mkdir(join(vault, "Routes"));
    const file = join(vault, "Routes", "Evals.md");
    await writeFile(file, `# Evals\n${print(line())}\n- mine\n`);
    expect(await apply([{ index: 0, want: null, was: [line()] }])).toEqual([
      { index: 0, state: "removed" },
    ]);
    expect(await read("Evals")).toBe("# Evals\n- mine\n");
    const edited = print(line()).replace("Useful", "Very useful");
    await writeFile(file, `${edited}\n`);
    expect(await apply([{ index: 0, want: null, was: [line()] }])).toEqual([
      { index: 0, state: "failed", reason: "edited" },
    ]);
    expect(await read("Evals")).toBe(`${edited}\n`);
    // Moving on to the tracker leaves it there and still writes the new line.
    const track = line({ fate: "track", topic: undefined });
    expect(await apply([{ index: 0, want: track, was: [line()] }])).toMatchObject([
      { state: "written", file: "Routes/Tracker.md" },
    ]);
  });

  test("refusals are per line and from the closed set", async () => {
    expect(await apply([{ index: 0, want: line({ topic: "tracker" }), was: [] }])).toEqual([
      { index: 0, state: "failed", reason: "tracker-topic" },
    ]);
    const off = { ...DEFAULT_DIGEST_ROUTES, enabled: false };
    expect(await apply([{ index: 0, want: line(), was: [] }], off)).toEqual([
      { index: 0, state: "failed", reason: "off" },
    ]);
    expect(
      await applyDigestLines(
        { digestId: ID, lines: [{ index: 0, want: line(), was: [] }] },
        DEFAULT_DIGEST_ROUTES,
        paths,
      ),
    ).toEqual([{ index: 0, state: "failed", reason: "no-vault" }]);
    // A directory where the note should be: this line fails, the other lands.
    await mkdir(join(vault, "Routes", "Bad.md"), { recursive: true });
    expect(
      await apply([
        { index: 0, want: line({ topic: "Bad" }), was: [] },
        { index: 1, want: line(), was: [] },
      ]),
    ).toMatchObject([{ state: "failed", reason: "write-error" }, { state: "written" }]);
  });
});

describe("applyApproved", () => {
  let vault: string;
  const paths = async () => new Map([["V", vault]]);
  const read = (extra: Partial<DigestLineItem> = {}): DigestLineItem => {
    const { topic: _none, ...rest } = line({ fate: "read", ...extra });
    return rest;
  };
  const saver = () => {
    const pages: unknown[] = [];
    return {
      pages,
      save: async (service: "readwise", list: ReadonlyArray<{ index: number; page: SavePage }>) => {
        pages.push(...list.map((p) => p.page.url));
        return list.map(({ index }) => ({ index, state: "saved" as const, service, noted: true }));
      },
    };
  };
  const saved = (index: number) => ({
    index,
    state: "saved" as const,
    service: "readwise" as const,
    noted: true,
  });

  beforeEach(async () => {
    vault = await mkdtemp(join(tmpdir(), "tg-apps-"));
  });
  afterEach(async () => {
    await rm(vault, { recursive: true, force: true });
  });

  test("read pages go to the app and need no vault; other lines go to their notes", async () => {
    const services = saver();
    const results = await applyApproved(
      {
        digestId: ID,
        reading: "readwise",
        lines: [
          { index: 0, want: read(), was: [] },
          { index: 1, want: line(), was: [] },
        ],
      },
      DEFAULT_DIGEST_ROUTES,
      paths,
      services,
    );
    expect(results).toEqual([{ index: 1, state: "failed", reason: "no-vault" }, saved(0)]);
    expect(services.pages).toEqual([read().url]);
  });

  test("a line the page had in a note is taken out, and one the user edited does not stop the save", async () => {
    const note = join(vault, "Routes", "Reading.md");
    const change = { index: 0, want: read({ reason: "New." }), was: [read()] };
    const go = () =>
      applyApproved(
        { digestId: ID, vault: "V", reading: "readwise", lines: [change] },
        DEFAULT_DIGEST_ROUTES,
        paths,
        saver(),
      );
    await applyDigestLines(
      { digestId: ID, vault: "V", lines: [{ index: 0, want: read(), was: [] }] },
      DEFAULT_DIGEST_ROUTES,
      paths,
    );
    expect(await go()).toEqual([saved(0)]);
    expect(await readFile(note, "utf8")).toBe("");

    const ticked = `${print(read()).replace("[ ]", "[x]")}\n`;
    await writeFile(note, ticked);
    expect(await go()).toEqual([saved(0)]);
    expect(await readFile(note, "utf8")).toBe(ticked);
  });

  test("a save that fails leaves the page's line in its note", async () => {
    const note = join(vault, "Routes", "Reading.md");
    const base = { digestId: ID, vault: "V" };
    await applyDigestLines(
      { ...base, lines: [{ index: 0, want: read(), was: [] }] },
      DEFAULT_DIGEST_ROUTES,
      paths,
    );
    const failed = { index: 0, state: "failed" as const, reason: "app-busy" as const };
    const change = { index: 0, want: read({ reason: "New." }), was: [read()] };
    expect(
      await applyApproved(
        { ...base, reading: "readwise", lines: [change] },
        DEFAULT_DIGEST_ROUTES,
        paths,
        { save: async () => [failed] },
      ),
    ).toEqual([failed]);
    expect(await readFile(note, "utf8")).toBe(`${print(read())}\n`);
  });

  test("without an app, read lines are written to the note as before", async () => {
    const services = saver();
    const lines = [{ index: 0, want: read(), was: [] }];
    const res = await applyApproved(
      { digestId: ID, vault: "V", lines },
      DEFAULT_DIGEST_ROUTES,
      paths,
      services,
    );
    expect(res[0]).toMatchObject({ state: "written" });
    expect(services.pages).toEqual([]);
  });
});

describe("digest_lines on the wire", () => {
  const good = { digestId: ID, lines: [{ index: 0, want: line(), was: [] }] };

  test("the request is held to the report's own rules", () => {
    expect(parseDigestLinesParams(good)).toEqual(good);
    expect(parseDigestLinesParams({ ...good, files: true })).toEqual({ ...good, files: true });
    expect(parseDigestLinesParams({ ...good, vault: "V", files: "x" })).toEqual({
      ...good,
      vault: "V",
    });
    const bad = (want: unknown) => () =>
      parseDigestLinesParams({ digestId: ID, lines: [{ index: 0, want, was: [] }] });
    expect(bad(line({ topic: "../x" }))).toThrow("topic");
    expect(bad(line({ url: "javascript:alert(1)" }))).toThrow("http");
    expect(bad({ ...line(), fate: "close" })).toThrow("fate");
    expect(bad(line({ reason: "x".repeat(241) }))).toThrow("limit");
    expect(parseDigestLinesParams({ ...good, reading: "readwise" }).reading).toBe("readwise");
    expect(() => parseDigestLinesParams({ ...good, reading: "bear" })).toThrow("reading");
    expect(() => parseDigestLinesParams({ ...good, digestId: "x" })).toThrow("digestId");
    expect(() =>
      parseDigestLinesParams({ digestId: ID, lines: [good.lines[0], good.lines[0]] }),
    ).toThrow("once");
  });

  test("the server refuses any other method", async () => {
    const serve = createLineServer(
      async () => DEFAULT_DIGEST_ROUTES,
      async () => null,
      { manage: async () => ({ connected: true }), save: async () => [] },
    );
    expect(await serve("save_service", { service: "readwise" })).toEqual({ connected: true });
    await expect(serve("save_service", { service: "x" })).rejects.toThrow("service");
    await expect(serve("tabs_list", good)).rejects.toThrow("Unknown method");
    expect(await serve("digest_lines", good)).toEqual({
      lines: [{ index: 0, state: "failed", reason: "no-vault" }],
    });
  });

  test("an answer that does not parse is dropped, so its line reads as unanswered", () => {
    expect(
      parseDigestLineResults({
        lines: [{ index: 0, state: "removed" }, { index: 1, state: "written" }, "x"],
      }),
    ).toEqual([{ index: 0, state: "removed" }]);
    expect(parseDigestLineResults(null)).toEqual([]);
  });
});
