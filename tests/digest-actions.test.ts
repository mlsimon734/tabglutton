import { beforeEach, describe, expect, test } from "bun:test";
import type { DigestLineChange } from "../src/bridge-protocol.js";
import type { CloseOutcome } from "../src/tab-close.js";
import {
  digestEnding,
  digestForecast,
  DIGESTS_KEY,
  type DigestItemRecord,
  type DigestRecord,
  type DigestView,
  type LiveTab,
} from "../src/digest.js";
import { DigestActions, isDigestMutation, type DigestActionDeps } from "../src/digest-actions.js";
import { digestReceipt } from "../src/digest-receipt.js";
import type { TabPosition } from "../src/move-to-top.js";
import type { UndoBatch } from "../src/undo-log.js";
import { digestItem, digestRecord, liveTab as tab } from "./fixtures.js";

// The actions reach storage and runtime messaging through the `browser`
// global; everything else is injected. An in-memory stand-in is enough.
let store: Record<string, unknown> = {};
let writes = 0;
(globalThis as unknown as { browser: unknown }).browser = {
  storage: {
    local: {
      get: async (key: string) => ({ [key]: store[key] }),
      set: async (items: Record<string, unknown>) => {
        writes += 1;
        store = { ...store, ...structuredClone(items) };
      },
    },
  },
  runtime: { sendMessage: async () => undefined },
};

const ID = "f".repeat(32);

const item = (tabIdHint: number, url: string, fate: DigestItemRecord["fate"]): DigestItemRecord =>
  digestItem(url, { tabIdHint, fate });

function seed(items: DigestItemRecord[]): void {
  const record = digestRecord(items, { id: ID, receivedAt: 1 });
  store = { [DIGESTS_KEY]: { v: 3, digests: [record] } };
}

function stored(): DigestRecord {
  const raw = store[DIGESTS_KEY] as { digests: DigestRecord[] };
  const record = raw.digests[0];
  if (!record) throw new Error("no digest stored");
  return record;
}

interface Harness {
  deps: DigestActionDeps;
  live: LiveTab[];
  log: UndoBatch[];
  closed: number[][];
  /** Requests for lines, as Gullet got them. */
  asked: DigestLineChange[][];
  moves: Array<[number, number[]]>;
  restored: TabPosition[][];
}

function harness(live: LiveTab[], overrides: Partial<DigestActionDeps> = {}): Harness {
  const h: Harness = {
    live,
    log: [],
    closed: [],
    asked: [],
    moves: [],
    restored: [],
    deps: undefined as never,
  };
  h.deps = {
    opts: () => ({}),
    readingApp: () => "",
    readingService: () => "",
    liveTabs: async () => h.live,
    getTab: async (id) => h.live.find((t) => t.id === id) ?? null,
    readUndoLog: async () => h.log,
    closeTabs: async (tabIds, digestId): Promise<CloseOutcome> => {
      h.closed.push(tabIds);
      const batchId = `batch-${h.closed.length}`;
      h.log = [
        {
          id: batchId,
          closedAt: Date.now(),
          by: "digest",
          digestId,
          entries: tabIds.map((id) => ({
            url: h.live.find((t) => t.id === id)?.url ?? "",
            title: "",
            pinned: false,
            windowId: 1,
            index: 0,
          })),
        },
        ...h.log,
      ];
      h.live = h.live.filter((t) => !tabIds.includes(t.id));
      return {
        closed: tabIds.length,
        batchId,
        entries: [],
        missing: [],
        skipped: [],
        standIns: [],
        refused: [],
      };
    },
    undoClose: async (batchId) => {
      h.log = h.log.filter((b) => b.id !== batchId);
      return { batchId, restored: 1, failed: 0 };
    },
    moveToTop: async (windowId, tabIds) => {
      h.moves.push([windowId, tabIds]);
      return {
        from: tabIds.map((tabId, i) => ({ tabId, windowId, index: 10 + i })),
        landed: tabIds,
      };
    },
    restoreOrder: async (from) => {
      h.restored.push(from);
      return { restored: from.length, skipped: 0 };
    },
    writeLines: async ({ lines }) => {
      h.asked.push(lines);
      return {
        ok: true,
        lines: lines.map(({ index, want }) =>
          want
            ? { index, state: "written", file: `Routes/${want.topic ?? "Tracker"}.md` }
            : { index, state: "removed" },
        ),
      };
    },
    pageFacts: async () => [],
    focusTab: async () => {},
    openUrl: async () => {},
    ...overrides,
  };
  return h;
}

beforeEach(() => {
  store = {};
});

describe("digest actions", () => {
  test("mutation vs read", () => {
    expect(isDigestMutation("get-digests")).toBe(false);
    expect(isDigestMutation("digest-act")).toBe(true);
    expect(isDigestMutation("digest-seen")).toBe(true);
  });

  test("close acts as one batch, records it, and undo state follows the undo log", async () => {
    seed([
      item(1, "https://a.test/", "close"),
      item(2, "https://b.test/", "close"),
      item(3, "https://c.test/", "close"),
      item(4, "https://d.test/", "track"),
    ]);
    const h = harness([
      tab(1, "https://a.test/"),
      tab(2, "https://b.test/", { pinned: true }),
      tab(4, "https://d.test/"),
    ]);
    const actions = new DigestActions(h.deps);
    const res = await actions.act(ID, "close");
    expect(res).toEqual({
      ok: true,
      done: 1,
      outcomes: [
        { index: 0, outcome: "closed" },
        { index: 1, outcome: "pinned" },
        { index: 2, outcome: "gone" },
      ],
    });
    expect(h.closed).toEqual([[1]]);
    expect(stored().closes[0]?.batchId).toBe("batch-1");

    const got = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { undo: { batchId: string } | null; items: Array<{ locked: boolean }> };
    };
    expect(got.view.undo?.batchId).toBe("batch-1");
    expect(got.view.items[0]?.locked).toBe(true);

    expect(await actions.handle({ type: "digest-undo", digestId: ID })).toMatchObject({ ok: true });
    const after = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { undo: unknown };
    };
    expect(after.view.undo).toBeNull();
    // A second undo finds nothing left to reopen.
    expect(await actions.handle({ type: "digest-undo", digestId: ID })).toMatchObject({
      ok: false,
    });
  });

  test("a tab that navigated between plan and act is left alone as changed", async () => {
    seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")]);
    h.deps.getTab = async (id) =>
      id === 2 ? tab(2, "https://elsewhere.test/") : (h.live.find((t) => t.id === id) ?? null);
    const res = await new DigestActions(h.deps).act(ID, "close");
    expect(res.ok && res.outcomes).toEqual([
      { index: 0, outcome: "closed" },
      { index: 1, outcome: "changed" },
    ]);
    expect(h.closed).toEqual([[1]]);
  });

  test("a close that closed nothing writes no batch; the outcome says which are gone", async () => {
    seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")], {
      closeTabs: async () => ({
        closed: 0,
        batchId: null,
        entries: [],
        missing: [1],
        skipped: [2],
        standIns: [],
        refused: [],
      }),
    });
    const res = await new DigestActions(h.deps).act(ID, "close");
    expect(res.ok && res.outcomes).toEqual([
      { index: 0, outcome: "gone" },
      { index: 1, outcome: "failed" },
    ]);
    // The intent was written first, and the batch-less record stands.
    expect(stored().closes[0]?.batchId).toBeUndefined();
  });

  test("partial close: missing and skipped ids map back to their items", async () => {
    seed([
      item(1, "https://a.test/", "close"),
      item(2, "https://b.test/", "close"),
      item(3, "https://c.test/", "close"),
    ]);
    const h = harness(
      [tab(1, "https://a.test/"), tab(2, "https://b.test/"), tab(3, "https://c.test/")],
      {
        closeTabs: async () => ({
          closed: 1,
          batchId: "b",
          entries: [],
          missing: [2],
          skipped: [],
          standIns: [],
          refused: [3],
        }),
      },
    );
    const res = await new DigestActions(h.deps).act(ID, "close");
    expect(res.ok && res.outcomes).toEqual([
      { index: 0, outcome: "closed" },
      { index: 1, outcome: "gone" },
      { index: 2, outcome: "failed" },
    ]);
  });

  test("move to top moves per window in digest order, excluding pinned and hidden", async () => {
    seed([
      item(1, "https://a.test/", "track"),
      item(2, "https://b.test/", "track"),
      item(3, "https://c.test/", "track"),
      item(4, "https://d.test/", "track"),
      item(5, "https://e.test/", "track"),
    ]);
    const live = [
      tab(1, "https://a.test/"),
      tab(2, "https://b.test/", { pinned: true }),
      tab(3, "https://c.test/", { hidden: true }),
      tab(4, "https://d.test/", { windowId: 2 }),
      tab(5, "https://e.test/"),
    ];
    const items = stored().items;
    items[3] = { ...items[3]!, anchor: { windowId: 2, incognito: false } };
    const h = harness(live);
    const res = await new DigestActions(h.deps).act(ID, "track");
    expect(res.ok && res.outcomes).toEqual([
      { index: 0, outcome: "moved" },
      { index: 1, outcome: "pinned" },
      { index: 2, outcome: "hidden" },
      { index: 3, outcome: "moved" },
      { index: 4, outcome: "moved" },
    ]);
    expect(h.moves).toEqual([
      [1, [1, 5]],
      [2, [4]],
    ]);
    expect(stored().top?.from).toEqual([
      { tabId: 1, windowId: 1, index: 10 },
      { tabId: 5, windowId: 1, index: 11 },
      { tabId: 4, windowId: 2, index: 10 },
    ]);
  });

  test("a tab the engine did not put at the top is failed and not recorded for undo", async () => {
    seed([item(1, "https://a.test/", "track"), item(2, "https://b.test/", "track")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")], {
      moveToTop: async (windowId) => ({ from: [{ tabId: 1, windowId, index: 7 }], landed: [1] }),
    });
    const res = await new DigestActions(h.deps).act(ID, "track");
    expect(res.ok && res.outcomes).toEqual([
      { index: 0, outcome: "moved" },
      { index: 1, outcome: "failed" },
    ]);
    expect(res.ok && res.done).toBe(1);
    expect(stored().top?.from).toEqual([{ tabId: 1, windowId: 1, index: 7 }]);
  });

  test("a window whose move throws leaves its tabs alone, reported failed", async () => {
    seed([item(1, "https://a.test/", "track")]);
    const h = harness([tab(1, "https://a.test/")], {
      moveToTop: async () => {
        throw new Error("no");
      },
    });
    const res = await new DigestActions(h.deps).act(ID, "track");
    expect(res.ok && res.outcomes).toEqual([{ index: 0, outcome: "failed" }]);
    expect(stored().top?.from).toEqual([]);
  });

  test("undo of a move puts the recorded positions back, once", async () => {
    seed([item(1, "https://a.test/", "track")]);
    const h = harness([tab(1, "https://a.test/")]);
    const actions = new DigestActions(h.deps);
    await actions.act(ID, "track");
    const view = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { moveUndo: number | null };
    };
    expect(view.view.moveUndo).toBe(1);
    const [first, second] = await Promise.all([
      actions.handle({ type: "digest-undo-move", digestId: ID }),
      actions.handle({ type: "digest-undo-move", digestId: ID }),
    ]);
    expect([first, second]).toContainEqual({ ok: true, restored: 1, skipped: 0 });
    expect([first, second]).toContainEqual({ ok: false, restored: 0, skipped: 0 });
    expect(h.restored).toEqual([[{ tabId: 1, windowId: 1, index: 10 }]]);
    expect(stored().top?.undoneAt).toEqual(expect.any(Number));
    const after = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { moveUndo: number | null };
    };
    expect(after.view.moveUndo).toBeNull();
  });

  test("moving a row writes userFate; a locked row cannot move", async () => {
    seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")]);
    const actions = new DigestActions(h.deps);
    expect(
      await actions.handle({
        type: "digest-set-fate",
        digestId: ID,
        indexes: [1],
        fate: "could-not-read",
      }),
    ).toEqual({ ok: true, moved: 1 });
    expect(stored().items[1]?.userFate).toBe("could-not-read");
    // Back to the agent's own fate clears the override.
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [1], fate: "close" });
    expect(stored().items[1]?.userFate).toBeUndefined();

    await actions.act(ID, "close");
    expect(
      await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [0], fate: "track" }),
    ).toEqual({ ok: false, moved: 0 });
    expect(
      await actions.handle({
        type: "digest-set-fate",
        digestId: ID,
        indexes: [0],
        fate: "explode" as never,
      }),
    ).toEqual({ ok: false, moved: 0 });
  });

  test("a group move is one write, skips locked rows, and the receipt counts each item once", async () => {
    seed([
      item(1, "https://a.test/", "close"),
      item(2, "https://b.test/", "close"),
      item(3, "https://c.test/", "note"),
      item(4, "https://d.test/", "track"),
    ]);
    const h = harness([
      tab(1, "https://a.test/"),
      tab(2, "https://b.test/"),
      tab(3, "https://c.test/"),
      tab(4, "https://d.test/"),
    ]);
    const actions = new DigestActions(h.deps);
    // Close row 0 alone first, so its row is locked (closed, tab gone).
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [1], fate: "track" });
    await actions.act(ID, "close");
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [1], fate: null });
    expect(stored().items[1]?.userFate).toBeUndefined();
    expect(h.closed.at(-1)).toEqual([1]);

    writes = 0;
    const res = await actions.handle({
      type: "digest-set-fate",
      digestId: ID,
      indexes: [0, 1, 2, 3],
      fate: "note",
    });
    // Row 2 was already a Note: named, but not moved.
    expect(res).toEqual({ ok: true, moved: 2 });
    expect(writes).toBe(1);
    expect(stored().items.map((i) => i.userFate)).toEqual([undefined, "note", undefined, "note"]);
    expect(digestReceipt(stored(), Date.now())?.moved).toBe(2);
  });

  test("a group move refuses a malformed list and writes nothing", async () => {
    seed([item(1, "https://a.test/", "close")]);
    const actions = new DigestActions(harness([tab(1, "https://a.test/")]).deps);
    writes = 0;
    for (const indexes of [[], [0.5], [7]] as number[][]) {
      expect(
        await actions.handle({ type: "digest-set-fate", digestId: ID, indexes, fate: "note" }),
      ).toEqual({ ok: false, moved: 0 });
    }
    expect(writes).toBe(0);
  });

  const note = (id: number, url: string, extra: Partial<DigestItemRecord> = {}) => ({
    ...item(id, url, "note"),
    topic: "T",
    ...extra,
  });
  const abc = () => ["a", "b", "c"].map((n, i) => tab(i + 1, `https://${n}.test/`));

  test("the Note press writes its rows' lines, then closes the ones it wrote", async () => {
    seed([
      note(1, "https://a.test/", { userLine: { text: "my words" } }),
      // Moved in, with no topic of its own.
      { ...item(2, "https://b.test/", "close"), userFate: "note" },
      // Moved out before anything was written.
      note(3, "https://c.test/", { userFate: "could-not-read" }),
    ]);
    const h = harness(abc());
    const actions = new DigestActions(h.deps);
    const res = await actions.act(ID, "note");
    expect(res).toMatchObject({ ok: true, done: 2, lines: { written: 2, failed: 0 } });
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.map((c) => [c.index, c.want?.reason, c.want?.topic])).toEqual([
      [0, "my words", "T"],
      // "r" is why the agent would close it, so the line is the link alone.
      [1, "", "Inbox"],
    ]);
    expect(h.closed).toEqual([[1, 2]]);
    expect(stored().closes[0]).toMatchObject({ fate: "note", wrote: 2 });
    const got = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { undo: { fates: string[] } | null };
    };
    expect(got.view.undo?.fates).toEqual(["note"]);
  });

  test("a row whose line failed keeps its tab, and the next press asks again", async () => {
    seed([note(1, "https://a.test/"), note(2, "https://b.test/")]);
    const h = harness(abc(), {
      writeLines: async () => ({
        ok: true,
        lines: [
          { index: 0, state: "written", file: "Routes/T.md" },
          { index: 1, state: "failed", reason: "write-error" },
        ],
      }),
    });
    const res = await new DigestActions(h.deps).act(ID, "note");
    expect(res).toMatchObject({
      done: 1,
      lines: { written: 1, failed: 1, reason: "write-error" },
      outcomes: [
        { index: 0, outcome: "closed" },
        { index: 1, outcome: "line-failed" },
      ],
    });
    expect(h.closed).toEqual([[1]]);
    const again = harness(h.live);
    await new DigestActions(again.deps).act(ID, "note");
    expect(again.asked[0]?.map((c) => c.index)).toEqual([1]);
    expect(again.closed).toEqual([[2]]);
  });

  test("with Gullet away or too old, nothing closes and every row says why", async () => {
    for (const reason of ["offline", "outdated", "bridge-off", "no-answer"] as const) {
      seed([note(1, "https://a.test/")]);
      const h = harness(abc(), { writeLines: async () => ({ ok: false, reason }) });
      const res = await new DigestActions(h.deps).act(ID, "note");
      expect(res).toMatchObject({ ok: true, done: 0, lines: { written: 0, failed: 1, reason } });
      expect(h.closed).toEqual([]);
      expect(stored().items[0]?.route).toMatchObject({ state: "failed", reason });
    }
  });

  test("a row edited while its line was being written is not closed on the old words", async () => {
    seed([note(1, "https://a.test/")]);
    const h = harness(abc());
    const write = h.deps.writeLines;
    const actions = new DigestActions({
      ...h.deps,
      writeLines: async (req) => {
        await actions.handle({ type: "digest-edit-line", digestId: ID, index: 0, text: "later" });
        return write(req);
      },
    });
    expect(await actions.act(ID, "note")).toMatchObject({ done: 0 });
    expect(h.closed).toEqual([]);
  });

  test("Track writes its lines and moves its tabs whether or not they landed", async () => {
    seed([item(1, "https://a.test/", "track")]);
    const h = harness(abc(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
    const res = await new DigestActions(h.deps).act(ID, "track");
    expect(res).toMatchObject({ done: 1, lines: { failed: 1, reason: "offline" } });
    expect(h.moves).toEqual([[1, [1]]]);
  });

  test("moving a row out takes its written line out, and leaves an unwritten one unasked", async () => {
    const route = { state: "written" as const, file: "Routes/T.md", at: 1 };
    seed([note(1, "https://a.test/", { route }), note(2, "https://b.test/")]);
    const h = harness(abc());
    const actions = new DigestActions(h.deps);
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [0, 1], fate: "close" });
    await Bun.sleep(5);
    expect(h.asked).toMatchObject([[{ index: 0, want: null, was: [{ topic: "T", reason: "r" }] }]]);
    expect(stored().items[0]?.route).toBeUndefined();
  });

  test("a line that would not leave stays named, and can be tried again", async () => {
    const route = { state: "written" as const, file: "Routes/T.md", at: 1 };
    seed([note(1, "https://a.test/", { route, userFate: "close" })]);
    const h = harness(abc(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
    const remove = { type: "digest-remove-line" as const, digestId: ID, index: 0 };
    expect(await new DigestActions(h.deps).handle(remove)).toEqual({ ok: false });
    expect(stored().items[0]?.route).toMatchObject({ state: "written", problem: "offline" });
    expect(await new DigestActions(harness(abc()).deps).handle(remove)).toEqual({ ok: true });
    expect(stored().items[0]?.route).toBeUndefined();
  });

  test("editing keeps the user's words, writes nothing, and refuses a bad name", async () => {
    seed([note(1, "https://a.test/"), item(2, "https://b.test/", "close")]);
    const h = harness(abc());
    const actions = new DigestActions(h.deps);
    const edit = (index: number, change: { text?: string | null; topic?: string | null }) =>
      actions.handle({ type: "digest-edit-line", digestId: ID, index, ...change });
    expect(await edit(0, { text: " two\nlines ", topic: "Mine" })).toEqual({ ok: true });
    expect(stored().items[0]?.userLine).toEqual({ text: "two lines", topic: "Mine" });
    expect(await edit(0, { topic: "a/b" })).toMatchObject({ ok: false });
    expect(await edit(0, { text: "x".repeat(241) })).toMatchObject({ ok: false });
    expect(await edit(1, { text: "no line here" })).toMatchObject({ ok: false });
    expect(stored().items[0]?.userLine).toEqual({ text: "two lines", topic: "Mine" });
    // The agent's own words, or none, are not an edit.
    expect(await edit(0, { text: "r", topic: null })).toEqual({ ok: true });
    expect(stored().items[0]?.userLine).toBeUndefined();
    expect(h.asked).toEqual([]);
  });

  test("a Read row closes once its app confirms, and one it refused stays open", async () => {
    seed([item(1, "https://a.test/", "read"), item(2, "https://b.test/", "read")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")], {
      readingService: () => "readwise",
      writeLines: async ({ lines }) => {
        // On the record before the answer, a line would read as maybe on disk.
        expect(stored().items.some((i) => i.lineTried)).toBe(false);
        return {
          ok: true,
          lines: lines.map(({ index }) =>
            index === 0
              ? { index, state: "saved", service: "readwise", noted: true }
              : { index, state: "failed", reason: "app-refused" },
          ),
        };
      },
    });
    const res = await new DigestActions(h.deps).handle({
      type: "digest-act",
      digestId: ID,
      fate: "read",
    });
    expect(res).toMatchObject({
      ok: true,
      done: 1,
      lines: { written: 1, failed: 1, reason: "app-refused", service: "readwise" },
    });
    expect(h.closed).toEqual([[1]]);
    expect(stored().items[0]?.route).toMatchObject({ state: "saved", service: "readwise" });
    expect(stored().items[1]?.route).toMatchObject({ state: "failed", reason: "app-refused" });
    expect(stored().closes[0]).toMatchObject({ saved: 1 });
    expect(stored().closes[0]?.wrote).toBeUndefined();
  });

  test("words given to a row taken out of Close are the user's, even the agent's own", async () => {
    seed([{ ...item(1, "https://a.test/", "close"), userFate: "read" }]);
    const actions = new DigestActions(harness(abc()).deps);
    const edit = (text: string | null) =>
      actions.handle({ type: "digest-edit-line", digestId: ID, index: 0, text });
    expect(await edit("r")).toEqual({ ok: true });
    expect(stored().items[0]?.userLine).toEqual({ text: "r" });
    expect(await edit("")).toEqual({ ok: true });
    expect(stored().items[0]?.userLine).toBeUndefined();
  });

  test("a line the user emptied is written empty; only Reset brings the agent's words back", async () => {
    seed([note(1, "https://a.test/")]);
    const h = harness(abc());
    const actions = new DigestActions(h.deps);
    const edit = (text: string | null) =>
      actions.handle({ type: "digest-edit-line", digestId: ID, index: 0, text });
    await edit("");
    await edit(null);
    expect(stored().items[0]?.userLine).toBeUndefined();
    await edit("");
    await actions.act(ID, "note");
    expect(h.asked[0]?.[0]?.want?.reason).toBe("");
  });

  describe("Approve", () => {
    const four = (): DigestItemRecord[] => [
      item(1, "https://a.test/", "track"),
      note(2, "https://b.test/"),
      item(3, "https://c.test/", "close"),
      item(4, "https://d.test/", "could-not-read"),
    ];
    const tabs = (): LiveTab[] => [...abc(), tab(4, "https://d.test/")];
    const view = async (actions: DigestActions): Promise<DigestView> => {
      const res = (await actions.handle({ type: "get-digests", view: true })) as {
        view: DigestView;
      };
      return res.view;
    };

    test("writes every line in one request, closes as one batch, then moves Track", async () => {
      seed(four());
      const h = harness(tabs());
      const order: string[] = [];
      const { closeTabs, moveToTop } = h.deps;
      h.deps.closeTabs = (...args) => (order.push("close"), closeTabs(...args));
      h.deps.moveToTop = (...args) => (order.push("move"), moveToTop(...args));
      const actions = new DigestActions(h.deps);
      expect(await actions.handle({ type: "digest-approve", digestId: ID })).toMatchObject({
        ok: true,
        done: 3,
      });
      expect(h.asked.map((lines) => lines.map((c) => c.index))).toEqual([[0, 1]]);
      expect(h.closed).toEqual([[2, 3]]);
      expect(h.moves).toEqual([[1, [1]]]);
      expect(order).toEqual(["close", "move"]);
      // One record per section, sharing the batch, so each head says its own result.
      expect(stored().closes).toMatchObject([
        { fate: "close", batchId: "batch-1", outcomes: [{ index: 2, outcome: "closed" }] },
        { fate: "note", batchId: "batch-1", wrote: 1, outcomes: [{ index: 1 }] },
      ]);
      expect(stored().top).toMatchObject({ wrote: 1, outcomes: [{ index: 0, outcome: "moved" }] });
      const after = await view(actions);
      expect(after.finished).toBe(true);
      expect(after.undo?.fates).toEqual(["close", "note"]);
      expect(digestReceipt(stored(), Date.now())?.closed).toBe(2);
    });

    test("one Undo takes it all back, moves first, and opens the digest again", async () => {
      seed(four());
      const h = harness(tabs());
      const order: string[] = [];
      const { undoClose, restoreOrder } = h.deps;
      h.deps.undoClose = (...args) => (order.push("close"), undoClose(...args));
      h.deps.restoreOrder = (...args) => (order.push("move"), restoreOrder(...args));
      const actions = new DigestActions(h.deps);
      await actions.approve(ID);
      const undo = { type: "digest-undo-all" as const, digestId: ID };
      expect(await actions.handle(undo)).toMatchObject({ ok: true, restored: 1, moved: 1 });
      expect(order).toEqual(["move", "close"]);
      expect(stored().finishedAt).toBeUndefined();
      expect((await view(actions)).undo).toBeNull();
      expect(await actions.handle(undo)).toMatchObject({ ok: false });
    });

    test("with Gullet away the closes still run, the rest says why, and a second press finishes", async () => {
      seed(four());
      const h = harness(tabs(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
      const actions = new DigestActions(h.deps);
      await actions.approve(ID);
      expect(h.closed).toEqual([[3]]);
      const ending = digestEnding((await view(actions)).items);
      expect(ending).toMatchObject({ closed: 1, open: 3, notes: [] });
      expect(ending.held.map((i) => i.index)).toEqual([0, 1]);

      const again = harness(h.live);
      const retry = new DigestActions(again.deps);
      await retry.approve(ID);
      expect(again.closed).toEqual([[2]]);
      // Track's tab is at the top already, and keeps the place Undo knows.
      expect(again.moves).toEqual([]);
      expect(stored().top).toMatchObject({ outcomes: [{ index: 0, outcome: "moved" }] });
      expect(stored().top?.from).toHaveLength(1);
      expect(digestEnding((await view(retry)).items)).toMatchObject({
        closed: 2,
        open: 2,
        held: [],
      });
    });

    test("a press that could do nothing does not end the digest", async () => {
      seed([note(1, "https://a.test/")]);
      const h = harness(abc(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
      await new DigestActions(h.deps).approve(ID);
      expect(stored().finishedAt).toBeUndefined();
    });

    test("Try again leaves alone a page the user opened again after its close", async () => {
      seed([item(1, "https://a.test/", "close"), note(2, "https://b.test/")]);
      const h = harness(abc(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
      const actions = new DigestActions(h.deps);
      await actions.approve(ID);
      expect(h.closed).toEqual([[1]]);
      h.live = [...h.live, tab(9, "https://a.test/")];
      const open = await view(actions);
      expect(digestForecast(open.items)).toMatchObject({ closes: 1, presses: 1, stays: 0 });
      expect(digestEnding(open.items)).toMatchObject({ closed: 1, open: 1 });
      await actions.approve(ID);
      expect(h.closed).toEqual([[1]]);
      // Sent somewhere else since, it is a new decision about the page.
      await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [0], fate: "track" });
      await actions.approve(ID);
      expect(h.moves).toEqual([[1, [9]]]);
    });

    test("two presses at once close each tab once", async () => {
      seed(four());
      const h = harness(tabs());
      const actions = new DigestActions(h.deps);
      await Promise.all([actions.approve(ID), actions.approve(ID)]);
      expect(h.closed).toEqual([[2, 3]]);
      expect(h.log).toHaveLength(1);
      expect(stored().finishedAt).toBeNumber();
    });

    test("a row moved out of Close while its tab is checked is not closed", async () => {
      seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
      const h = harness(abc());
      const actions = new DigestActions(h.deps);
      const { getTab } = h.deps;
      h.deps.getTab = async (id) => {
        const move = { type: "digest-set-fate" as const, digestId: ID, fate: "track" as const };
        if (id === 2) await actions.handle({ ...move, indexes: [0] });
        return getTab(id);
      };
      await actions.act(ID, "close");
      expect(h.closed).toEqual([[2]]);
    });

    test("a line that failed is held even when its tab is gone", async () => {
      seed([note(8, "https://gone.test/"), item(1, "https://a.test/", "close")]);
      const h = harness(abc(), { writeLines: async () => ({ ok: false, reason: "offline" }) });
      const actions = new DigestActions(h.deps);
      expect(await actions.approve(ID)).toMatchObject({ ok: true, lines: { failed: 1 } });
      const { held } = digestEnding((await view(actions)).items);
      expect(held.map((i) => i.index)).toEqual([0]);
    });

    test("a Track tab the browser would not move is held", async () => {
      seed([item(1, "https://a.test/", "track"), item(2, "https://b.test/", "close")]);
      const h = harness(abc(), { moveToTop: async () => ({ from: [], landed: [] }) });
      const actions = new DigestActions(h.deps);
      await actions.approve(ID);
      const { held } = digestEnding((await view(actions)).items);
      expect(held.map((i) => [i.index, i.outcome])).toEqual([[0, "failed"]]);
    });

    test("Undo goes back in the order things happened", async () => {
      seed(four());
      const h = harness(tabs());
      const order: string[] = [];
      const { undoClose, restoreOrder } = h.deps;
      h.deps.undoClose = (id) => (order.push(id), undoClose(id));
      h.deps.restoreOrder = (from) => (order.push("move"), restoreOrder(from));
      const actions = new DigestActions(h.deps);
      for (const fate of ["note", "track", "close"] as const) {
        await actions.act(ID, fate);
        await Bun.sleep(2);
      }
      await actions.handle({ type: "digest-undo-all", digestId: ID });
      expect(order).toEqual(["batch-2", "move", "batch-1"]);
    });

    test("an Undo that could reopen nothing says so, and the digest stays ended", async () => {
      seed([item(1, "https://a.test/", "close")]);
      const h = harness(abc());
      const actions = new DigestActions(h.deps);
      await actions.approve(ID);
      h.deps.undoClose = async (batchId) => ({ batchId, restored: 0, failed: 1 });
      expect(await actions.handle({ type: "digest-undo-all", digestId: ID })).toEqual({
        ok: true,
        restored: 0,
        failed: 1,
        moved: 0,
      });
      expect(stored().finishedAt).toBeNumber();
    });

    test("settling the last section on its own ends the digest too; moving a row reopens it", async () => {
      seed(four());
      const h = harness(tabs());
      const actions = new DigestActions(h.deps);
      await actions.act(ID, "track");
      await actions.act(ID, "note");
      expect(stored().finishedAt).toBeUndefined();
      await actions.act(ID, "close");
      expect(stored().finishedAt).toBeNumber();
      await actions.handle({
        type: "digest-set-fate",
        digestId: ID,
        indexes: [3],
        fate: "close",
      });
      expect(stored().finishedAt).toBeUndefined();
    });
  });

  test("Could not read has no action", async () => {
    seed([item(1, "https://a.test/", "could-not-read")]);
    const res = await new DigestActions(harness([tab(1, "https://a.test/")]).deps).act(
      ID,
      "could-not-read",
    );
    expect(res).toEqual({ ok: false, error: "That section has no action." });
  });

  test("seen is written once", async () => {
    seed([item(1, "https://a.test/", "close")]);
    const actions = new DigestActions(harness([]).deps);
    await actions.handle({ type: "digest-seen", digestId: ID });
    const first = stored().openedAt;
    expect(typeof first).toBe("number");
    await actions.handle({ type: "digest-seen", digestId: ID });
    expect(stored().openedAt).toBe(first);
  });

  test("show focuses a resolved tab, or reopens a gone page's http(s) URL", async () => {
    seed([item(1, "https://a.test/", "could-not-read"), item(2, "https://b.test/", "close")]);
    const focused: number[] = [];
    const opened: string[] = [];
    const h = harness([tab(1, "https://a.test/")], {
      focusTab: async (id) => {
        focused.push(id);
      },
      openUrl: async (url) => {
        opened.push(url);
      },
    });
    const actions = new DigestActions(h.deps);
    await actions.handle({ type: "digest-show", digestId: ID, index: 0 });
    await actions.handle({ type: "digest-show", digestId: ID, index: 1 });
    expect(focused).toEqual([1]);
    expect(opened).toEqual(["https://b.test/"]);
  });
});
