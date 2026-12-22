import { beforeEach, describe, expect, test } from "bun:test";
import type { CloseOutcome } from "../src/tab-close.js";
import {
  DIGESTS_KEY,
  type DigestItemRecord,
  type DigestRecord,
  type LiveTab,
} from "../src/digest.js";
import { DigestActions, isDigestMutation, type DigestActionDeps } from "../src/digest-actions.js";
import { digestReceipt } from "../src/digest-receipt.js";
import type { TabPosition } from "../src/move-to-top.js";
import type { UndoBatch } from "../src/undo-log.js";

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

function tab(id: number, url: string, extra: Partial<LiveTab> = {}): LiveTab {
  return {
    id,
    url,
    windowId: 1,
    index: 0,
    incognito: false,
    pinned: false,
    active: false,
    hidden: false,
    discarded: false,
    ...extra,
  };
}

function item(tabIdHint: number, url: string, fate: DigestItemRecord["fate"]): DigestItemRecord {
  return {
    url,
    title: url,
    fate,
    reason: "r",
    tabIdHint,
    anchor: { windowId: 1, incognito: false },
    observed: { open: true },
  };
}

function seed(items: DigestItemRecord[]): void {
  const record: DigestRecord = {
    id: ID,
    receivedAt: 1,
    reporter: {},
    sitting: { sources: [] },
    items,
    closes: [],
    mirror: { state: "pending" },
  };
  store = { [DIGESTS_KEY]: { v: 2, digests: [record] } };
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
  moves: Array<[number, number[]]>;
  restored: TabPosition[][];
}

function harness(live: LiveTab[], overrides: Partial<DigestActionDeps> = {}): Harness {
  const h: Harness = {
    live,
    log: [],
    closed: [],
    moves: [],
    restored: [],
    deps: undefined as never,
  };
  h.deps = {
    opts: () => ({}),
    liveTabs: async () => h.live,
    getTab: async (id) => h.live.find((t) => t.id === id) ?? null,
    readUndoLog: async () => h.log,
    closeTabs: async (tabIds, digestId): Promise<CloseOutcome> => {
      h.closed.push(tabIds);
      const batchId = "batch-1";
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
      fate: "close",
      action: "close",
      done: 1,
      outcomes: [
        { index: 0, outcome: "closed" },
        { index: 1, outcome: "pinned" },
        { index: 2, outcome: "gone" },
      ],
      batchId: "batch-1",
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

  test("unticking a close row moves it to could-not-read; ticking returns it", async () => {
    seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")]);
    const actions = new DigestActions(h.deps);
    await actions.handle({
      type: "digest-set-fate",
      digestId: ID,
      indexes: [1],
      fate: "could-not-read",
    });
    expect(stored().items[1]?.userFate).toBe("could-not-read");
    const res = await actions.act(ID, "close");
    expect(res.ok && res.outcomes).toEqual([{ index: 0, outcome: "closed" }]);
    expect(h.closed).toEqual([[1]]);
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [1], fate: null });
    expect(stored().items[1]?.userFate).toBeUndefined();
  });

  test("moving a row writes userFate; a locked row cannot move", async () => {
    seed([item(1, "https://a.test/", "close"), item(2, "https://b.test/", "close")]);
    const h = harness([tab(1, "https://a.test/"), tab(2, "https://b.test/")]);
    const actions = new DigestActions(h.deps);
    expect(
      await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [1], fate: "track" }),
    ).toEqual({ ok: true, moved: 1 });
    expect(stored().items[1]?.userFate).toBe("track");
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
    // Close row 1 alone first, so its row is locked (closed, tab gone).
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [0], fate: "track" });
    await actions.act(ID, "close");
    await actions.handle({ type: "digest-set-fate", digestId: ID, indexes: [0], fate: null });
    expect(stored().items[0]?.userFate).toBeUndefined();
    await actions.act(ID, "close");
    expect(h.closed.at(-1)).toEqual([1]);

    writes = 0;
    const res = await actions.handle({
      type: "digest-set-fate",
      digestId: ID,
      indexes: [0, 1, 2, 3],
      fate: "note",
    });
    // Row 3 was already a Note: named, but not moved.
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

  test("a Note close takes only rows whose line Gullet wrote, and is its section's own", async () => {
    const line = { state: "written" as const, file: "Routes/T.md", at: 1 };
    seed([
      { ...item(1, "https://a.test/", "note"), topic: "T", route: line },
      { ...item(2, "https://b.test/", "note"), topic: "T" },
      item(3, "https://c.test/", "close"),
    ]);
    const h = harness([
      tab(1, "https://a.test/"),
      tab(2, "https://b.test/"),
      tab(3, "https://c.test/"),
    ]);
    const actions = new DigestActions(h.deps);
    const res = await actions.act(ID, "note");
    expect(res).toMatchObject({
      ok: true,
      fate: "note",
      action: "close",
      done: 1,
      outcomes: [
        { index: 0, outcome: "closed" },
        { index: 1, outcome: "no-line" },
      ],
    });
    expect(h.closed).toEqual([[1]]);
    expect(stored().closes[0]?.fate).toBe("note");
    const got = (await actions.handle({ type: "get-digests", view: true })) as {
      view: { undo: { fate: string } | null };
    };
    expect(got.view.undo?.fate).toBe("note");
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
