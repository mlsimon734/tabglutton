import { describe, expect, test } from "bun:test";
import { displayUrl } from "../src/normalize.js";
import {
  buildDigestView,
  digestEnding,
  digestId,
  digestUndoState,
  exclusionFor,
  findCloseBatch,
  digestLabel,
  freshDigest,
  isSenderPage,
  lineIsCurrent,
  lineLeftBehind,
  lineToRemove,
  lineToWrite,
  migrateV1Fate,
  noteSourceFor,
  observeReport,
  parseDigestStore,
  planDigestAction,
  recheckTarget,
  resolveDigestItems,
  retainDigests,
  routeGate,
  summarizeDigest,
  takenRows,
  waitingDigests,
  moveUndoState,
  withClose,
  wantedLine,
  withLineResults,
  withLinesTried,
  withoutLineFailure,
  withRoutes,
  DIGEST_FRESH_MS,
  DIGEST_STORE_VERSION,
  type DigestItemRecord,
  type DigestRecord,
} from "../src/digest.js";
import type { DigestLineResult, DigestReportParams } from "../src/bridge-protocol.js";
import type { UndoBatch } from "../src/undo-log.js";
import { digestItem, digestRecord as record, liveTab as tab } from "./fixtures.js";

const opts = {};

const rec = (
  tabIdHint: number,
  url: string,
  extra: Partial<DigestItemRecord> = {},
): DigestItemRecord => digestItem(url, { tabIdHint, ...extra });
describe("resolveDigestItems", () => {
  test("hint hit: id and URL agree", () => {
    const [r] = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [tab(5, "https://a.test/x")],
      opts,
    );
    expect(r).toEqual({ kind: "exact", tab: tab(5, "https://a.test/x") });
  });

  test("normalized match: the agent saw Gullet's shortened URL", () => {
    const [r] = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [tab(5, "https://www.a.test/x/?utm_source=feed")],
      opts,
    );
    expect(r?.kind).toBe("exact");
  });

  test("stale hint falls back to the one tab on that URL in the same window (Chrome discard)", () => {
    const [r] = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [tab(99, "https://a.test/x"), tab(5, "https://other.test/")],
      opts,
    );
    expect(r?.kind).toBe("fallback");
    expect(r && "tab" in r ? r.tab.id : null).toBe(99);
  });

  test("hint pointing at a navigated tab, with no other candidate, is gone", () => {
    const [r] = resolveDigestItems([rec(5, "https://a.test/x")], [tab(5, "https://b.test/")], opts);
    expect(r).toEqual({ kind: "gone" });
  });

  test("two candidates are ambiguous — never picked by recency", () => {
    const [r] = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [
        tab(7, "https://a.test/x", { lastAccessed: 10 }),
        tab(8, "https://a.test/x", { lastAccessed: 99 }),
      ],
      opts,
    );
    expect(r).toEqual({ kind: "ambiguous" });
  });

  test("a candidate in another window or privacy context does not count", () => {
    const other = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [tab(7, "https://a.test/x", { windowId: 2 })],
      opts,
    );
    expect(other[0]).toEqual({ kind: "ambiguous" });
    const privateTab = resolveDigestItems(
      [rec(5, "https://a.test/x")],
      [tab(7, "https://a.test/x", { incognito: true })],
      opts,
    );
    expect(privateTab[0]).toEqual({ kind: "ambiguous" });
  });

  test("no anchor means no fallback", () => {
    const [r] = resolveDigestItems(
      [rec(5, "https://a.test/x", { anchor: undefined })],
      [tab(7, "https://a.test/x")],
      opts,
    );
    expect(r).toEqual({ kind: "ambiguous" });
  });

  test("an uncommitted tab (empty url: Chrome pendingUrl, Gecko about:blank) matches nothing", () => {
    const [chrome] = resolveDigestItems([rec(5, "https://a.test/x")], [tab(5, "")], opts);
    expect(chrome).toEqual({ kind: "gone" });
    const [gecko] = resolveDigestItems([rec(5, "https://a.test/x")], [tab(5, "about:blank")], opts);
    expect(gecko).toEqual({ kind: "gone" });
  });

  test("two items on one page each keep their own tab", () => {
    const rs = resolveDigestItems(
      [rec(1, "https://a.test/x"), rec(2, "https://a.test/x")],
      [tab(1, "https://a.test/x"), tab(2, "https://a.test/x")],
      opts,
    );
    expect(rs.map((r) => ("tab" in r ? r.tab.id : r.kind))).toEqual([1, 2]);
  });

  test("a fallback cannot take a tab another item already holds exactly", () => {
    const rs = resolveDigestItems(
      [rec(1, "https://a.test/x"), rec(50, "https://a.test/x")],
      [tab(1, "https://a.test/x")],
      opts,
    );
    expect(rs.map((r) => r.kind)).toEqual(["exact", "ambiguous"]);
  });

  test("copies reopened under new ids pair off with their rows, one each", () => {
    const items = [rec(1, "https://a.test/x"), rec(2, "https://a.test/x")];
    const ids = (live: ReturnType<typeof tab>[]) =>
      resolveDigestItems(items, live, opts).map((r) => ("tab" in r ? r.tab.id : r.kind));
    expect(ids([tab(8, "https://a.test/x"), tab(9, "https://a.test/x")])).toEqual([8, 9]);
    // One row still has its own tab, so the other copy can only be the second row's.
    expect(ids([tab(8, "https://a.test/x"), tab(2, "https://a.test/x")])).toEqual([8, 2]);
    // One copy for two rows, or three for two, is still a guess.
    expect(ids([tab(8, "https://a.test/x")])).toEqual(["ambiguous", "ambiguous"]);
    expect(ids([7, 8, 9].map((id) => tab(id, "https://a.test/x")))).toEqual([
      "ambiguous",
      "ambiguous",
    ]);
  });
});

describe("observeReport", () => {
  const items: DigestReportParams["items"] = [
    { tabId: 1, url: "https://a.test/", title: "A", fate: "close", reason: "r" },
    { tabId: 2, url: "https://b.test/", title: "B", fate: "track", reason: "r" },
    { tabId: 3, url: "https://c.test/", title: "C", fate: "close", reason: "r" },
  ];
  test("records exact matches, their anchor, and the sitting's span", () => {
    const observed = observeReport(
      items,
      [
        tab(1, "https://a.test/", { lastAccessed: 500 }),
        tab(2, "https://b.test/", { lastAccessed: 200, windowId: 4 }),
        tab(3, "https://elsewhere.test/"),
      ],
      opts,
    );
    expect(observed.unmatched).toEqual([2]);
    expect(observed.firstAccessed).toBe(200);
    expect(observed.lastAccessed).toBe(500);
    expect(observed.items[0]).toMatchObject({
      tabIdHint: 1,
      anchor: { windowId: 1, incognito: false },
      observed: { open: true },
    });
    expect(observed.items[1]?.observed).toEqual({ open: true });
    expect(observed.items[2]).toMatchObject({ tabIdHint: 3, observed: { open: false } });
    expect(observed.items[2]?.anchor).toBeUndefined();
    expect("tabId" in (observed.items[0] ?? {})).toBe(false);
  });

  test("a listing-clipped URL matches the tab it names, and only that one", () => {
    const long = `https://www.search.test/q?${"x".repeat(300)}`;
    const shown = displayUrl(long);
    expect(shown.endsWith("…")).toBe(true);
    const item = { tabId: 7, url: shown, title: "Q", fate: "close" as const, reason: "r" };
    const observed = observeReport([item], [tab(7, long)], opts);
    expect(observed.unmatched).toEqual([]);
    expect(observed.items[0]).toMatchObject({ url: long, anchor: { windowId: 1 } });
    // Same clipped form, but the agent named a different tab: not a match.
    const wrongId = observeReport([{ ...item, tabId: 8 }], [tab(7, long)], opts);
    expect(wrongId.unmatched).toEqual([0]);
    expect(wrongId.items[0]?.url).toBe(shown);
  });
});

describe("planDigestAction and recheck", () => {
  test("close excludes pinned and active; move to top excludes pinned and hidden", () => {
    expect(exclusionFor(tab(1, "u", { pinned: true }), "top")).toBe("pinned");
    expect(exclusionFor(tab(1, "u", { active: true }), "close")).toBe("active");
    expect(exclusionFor(tab(1, "u", { active: true }), "top")).toBeNull();
    expect(exclusionFor(tab(1, "u", { hidden: true }), "top")).toBe("hidden");
    expect(exclusionFor(tab(1, "u", { hidden: true }), "close")).toBeNull();
    // Moving a grouped tab out of its group's span would ungroup it.
    expect(exclusionFor(tab(1, "u", { grouped: true }), "top")).toBe("in-group");
    expect(exclusionFor(tab(1, "u", { grouped: true }), "close")).toBeNull();
  });

  test("plans only the section's rows, counting moved rows in their new section", () => {
    const r = record([
      rec(1, "https://a.test/"),
      rec(2, "https://b.test/", { fate: "track", userFate: "close" }),
      rec(3, "https://c.test/", { userFate: "track" }),
      rec(4, "https://d.test/"),
      rec(5, "https://e.test/"),
      rec(6, "https://f.test/"),
    ]);
    const live = [
      tab(1, "https://a.test/"),
      tab(2, "https://b.test/"),
      tab(3, "https://c.test/"),
      tab(4, "https://d.test/", { pinned: true }),
      tab(5, "https://e.test/", { active: true }),
    ];
    const plan = planDigestAction(r, "close", live, opts, "Readwise");
    expect(plan.targets.map((t) => t.index)).toEqual([0, 1]);
    expect(plan.skipped).toEqual([
      { index: 3, outcome: "pinned" },
      { index: 4, outcome: "active" },
      { index: 5, outcome: "gone" },
    ]);
    const top = planDigestAction(r, "track", live, opts, "Readwise");
    expect(top.targets.map((t) => t.index)).toEqual([2]);
  });

  test("recheck refuses a tab that navigated or got pinned since planning", () => {
    const target = { index: 0, tabId: 1, windowId: 1, url: "https://a.test/" };
    expect(recheckTarget(target, tab(1, "https://a.test/"), "close", opts)).toBeNull();
    expect(recheckTarget(target, tab(1, "https://b.test/"), "close", opts)).toBe("changed");
    expect(recheckTarget(target, tab(1, ""), "close", opts)).toBe("changed");
    expect(recheckTarget(target, tab(1, "https://a.test/", { pinned: true }), "top", opts)).toBe(
      "pinned",
    );
    expect(recheckTarget(target, null, "close", opts)).toBe("gone");
  });
});

describe("close and undo state come from the undo log", () => {
  const items = [rec(1, "https://a.test/"), rec(2, "https://b.test/")];
  const batch = (
    id: string,
    urls: string[],
    closedAt = 2000,
    digestId = "0".repeat(32),
  ): UndoBatch => ({
    id,
    closedAt,
    by: "digest",
    digestId,
    entries: urls.map((url) => ({ url, title: url, pinned: false, windowId: 1, index: 0 })),
  });

  test("by batch id", () => {
    const r = withClose(record(items), {
      startedAt: 1500,
      batchId: "b1",
      outcomes: [],
    });
    const log = [batch("b1", ["https://a.test/", "https://b.test/"])];
    expect(digestUndoState(r, log)).toEqual({
      batchId: "b1",
      fates: ["close"],
      restorable: 2,
    });
    // Undone (or evicted): the batch has left the log, so Undo goes away.
    expect(digestUndoState(r, [])).toBeNull();
  });

  test("a lost batch-id write is recovered from the batch's digest id", () => {
    const r = record(items, { closes: [{ startedAt: 1500, outcomes: [] }] });
    const log = [
      batch("later-ours", ["https://b.test/"], 3000),
      batch("another-digest", ["https://a.test/"], 1550, "d2"),
      batch("ours", ["https://a.test/"], 1600),
      batch("before", ["https://a.test/"], 1000),
    ];
    const close = r.closes[0];
    expect(close && findCloseBatch(r, close, log)?.id).toBe("ours");
    expect(digestUndoState(r, log)?.batchId).toBe("ours");
  });

  test("a finished close that closed nothing never claims a later batch", () => {
    const r = record(items, { closes: [{ startedAt: 1500, at: 1510, outcomes: [] }] });
    const log = [batch("an-agent-close", ["https://a.test/"], 1600)];
    const close = r.closes[0];
    expect(close && findCloseBatch(r, close, log)).toBeNull();
    expect(digestUndoState(r, log)).toBeNull();
  });

  test("the newest restorable close wins, and history is capped", () => {
    let r = record(items);
    for (let i = 0; i < 11; i++) {
      r = withClose(r, { startedAt: i, batchId: `b${i}`, outcomes: [] });
    }
    expect(r.closes.map((c) => c.batchId)).toEqual(
      [10, 9, 8, 7, 6, 5, 4, 3, 2].map((i) => `b${i}`),
    );
    const log = [batch("b4", ["https://a.test/"]), batch("b2", ["https://b.test/"])];
    expect(digestUndoState(r, log)?.batchId).toBe("b4");
  });

  test("presses that closed nothing never push out a close Undo still needs", () => {
    let r = withClose(record(items), { startedAt: 1, at: 2, batchId: "real", outcomes: [] });
    for (let i = 10; i < 30; i++) {
      r = withClose(r, { startedAt: i, at: i + 1, fate: "note", outcomes: [] });
    }
    expect(r.closes).toHaveLength(9);
    expect(r.closes[0]?.startedAt).toBe(29);
    expect(digestUndoState(r, [batch("real", ["https://a.test/"])])?.batchId).toBe("real");
  });
});

describe("digestId", () => {
  test("stable across key order and reporter, sensitive to content", async () => {
    const a: DigestReportParams = {
      sitting: { label: "L", sources: ["x.com"] },
      items: [{ tabId: 1, url: "https://a.test/", title: "A", fate: "close", reason: "r" }],
      reporter: { client: "one" },
    };
    const b = {
      items: [{ reason: "r", fate: "close", title: "A", url: "https://a.test/", tabId: 1 }],
      sitting: { sources: ["x.com"], label: "L" },
      reporter: { client: "two" },
    } as DigestReportParams;
    const id = await digestId(a);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await digestId(b)).toBe(id);
    expect(await digestId({ ...a, items: [{ ...a.items[0]!, reason: "different" }] })).not.toBe(id);
  });
});

describe("store parsing and retention", () => {
  test("round-trips a valid store, newest first", () => {
    const older = record([rec(1, "https://a.test/")], { id: "a".repeat(32), receivedAt: 1 });
    const newer = record([rec(1, "https://a.test/")], { id: "b".repeat(32), receivedAt: 2 });
    const parsed = parseDigestStore({ v: DIGEST_STORE_VERSION, digests: [older, newer] });
    expect(parsed.digests.map((d) => d.id)).toEqual(["b".repeat(32), "a".repeat(32)]);
  });

  test("drops malformed records whole", () => {
    const good = record([rec(1, "https://a.test/")]);
    const bad = { ...good, id: 5 };
    const badItem = record([{ ...rec(1, "https://a.test/"), fate: "explode" } as never]);
    const badMirror = { ...good, mirror: { state: "written" } };
    expect(
      parseDigestStore({ v: 1, digests: [good, bad, badItem, badMirror] }).digests,
    ).toHaveLength(1);
  });

  test("an unknown version yields nothing and names the version", () => {
    expect(parseDigestStore({ v: 4, digests: [] })).toEqual({ digests: [], unknownVersion: 4 });
    expect(parseDigestStore("junk")).toEqual({ digests: [], unknownVersion: "string" });
    expect(parseDigestStore(undefined)).toEqual({ digests: [] });
  });

  test("retainDigests keeps the newest N", () => {
    const list = Array.from({ length: 12 }, (_, i) =>
      record([rec(1, "https://a.test/")], { receivedAt: i }),
    );
    expect(retainDigests(list).map((d) => d.receivedAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(retainDigests(list, 3)).toHaveLength(3);
  });
});

describe("views", () => {
  test("buildDigestView merges live state, outcomes, and undo", () => {
    const r: DigestRecord = {
      ...record([
        rec(1, "https://www.a.test/x", { fate: "track" }),
        rec(2, "https://b.test/"),
        rec(3, "https://c.test/", { observed: { open: false }, anchor: undefined }),
      ]),
      top: {
        startedAt: 1,
        at: 2,
        outcomes: [{ index: 0, outcome: "moved" }],
        from: [{ tabId: 1, windowId: 1, index: 4 }],
      },
    };
    const view = buildDigestView(
      r,
      [tab(1, "https://a.test/x", { favIconUrl: "https://a.test/f.ico", pinned: true })],
      [],
      opts,
    );
    expect(view.items[0]).toMatchObject({
      host: "a.test",
      live: "open",
      tabId: 1,
      pinned: true,
      favIconUrl: "https://a.test/f.ico",
      outcome: "moved",
      unmatchedAtReport: false,
    });
    expect(view.items[1]).toMatchObject({ live: "gone" });
    expect(view.items[1]?.tabId).toBeUndefined();
    expect(view.items[2]?.unmatchedAtReport).toBe(true);
    expect(view.undo).toBeNull();
    // A moved row stays movable: its tab is open where it was put.
    expect(view.items[0]?.locked).toBe(false);
    expect(view.moveUndo).toBe(1);
    expect(moveUndoState({ top: { ...r.top!, undoneAt: 3 } })).toBeNull();
    // Once undone, the rows no longer claim to be at the top.
    const undone = buildDigestView({ ...r, top: { ...r.top!, undoneAt: 3 } }, [], [], opts);
    expect(undone.items[0]?.outcome).toBeUndefined();
  });

  test("page facts join by the named tab and URL, never by URL alone", () => {
    const r = record([
      rec(1, "https://a.test/x", { fate: "track" }),
      rec(2, "https://b.test/"),
      rec(3, "https://c.test/"),
    ]);
    const facts = [
      { tabId: 1, url: "https://www.a.test/x", description: "A's own words" },
      // The right page, read in a different tab: not this item's read.
      { tabId: 9, url: "https://b.test/", description: "someone else's tab" },
      // The right tab, since navigated: not this page.
      { tabId: 3, url: "https://c.test/other", description: "another page" },
      { tabId: 2, url: "https://b.test/", favicon: "https://b.test/f.ico" },
    ];
    const view = buildDigestView(r, [tab(1, "https://a.test/x")], [], opts, { facts });
    expect(view.items[0]?.page).toEqual({ description: "A's own words" });
    expect(view.items[1]?.page?.description).toBeUndefined();
    // A gone tab keeps the favicon it had when it was read.
    expect(view.items[1]?.favIconUrl).toBe("https://b.test/f.ico");
    expect(view.items[2]?.page).toBeUndefined();
  });

  test("a close is done with its row until an Undo or another section", () => {
    const closed = withClose(record([rec(1, "https://a.test/"), rec(2, "https://a.test/")]), {
      startedAt: 10,
      at: 11,
      batchId: "b",
      fate: "close",
      outcomes: [{ index: 0, outcome: "closed" }],
    });
    expect([...takenRows(closed)]).toEqual([0]);
    const undone = { ...closed, use: { reopened: [], undone: [{ at: 20, indexes: [0] }] } };
    expect(takenRows(undone).size).toBe(0);
    const again = withClose(undone, { ...closed.closes[0]!, startedAt: 30, at: 31, batchId: "c" });
    expect([...takenRows(again)]).toEqual([0]);
    const [first, second] = again.items;
    const moved = { ...again, items: [{ ...first!, userFate: "note" as const }, second!] };
    expect(takenRows(moved).size).toBe(0);
    // Its copy is still open, under a row that keeps it: one page, one tab.
    const view = buildDigestView(closed, [tab(2, "https://a.test/")], [], opts);
    expect(digestEnding(view.items)).toMatchObject({ closed: 1, open: 1 });
  });

  test("a line approved before 0.6.2 with the agent's words is left as it is", () => {
    const row = rec(1, "https://a.test/", { fate: "close", userFate: "track" });
    const wrote = { ...wantedLine(row)!, reason: row.reason };
    const route = { state: "written" as const, file: "Tracker.md", at: 1, wrote };
    expect(lineIsCurrent({ ...row, route })).toBe(true);
    expect(lineIsCurrent({ ...row, route, userLine: { text: "" } })).toBe(false);
  });

  test("a closed row locks while its page is gone, and not once copies reopen", () => {
    const r = withClose(record([rec(1, "https://a.test/"), rec(2, "https://a.test/")]), {
      startedAt: 1,
      at: 2,
      batchId: "b",
      outcomes: [
        { index: 0, outcome: "closed" },
        { index: 1, outcome: "closed" },
      ],
    });
    const gone = buildDigestView(r, [], [], opts);
    expect(gone.items.map((i) => [i.live, i.locked])).toEqual([
      ["gone", true],
      ["gone", true],
    ]);
    // An Undo reopened both under new ids.
    const reopened = buildDigestView(
      r,
      [tab(7, "https://a.test/"), tab(8, "https://a.test/")],
      [],
      opts,
    );
    expect(reopened.items.map((i) => [i.tabId, i.locked])).toEqual([
      [7, false],
      [8, false],
    ]);
    // Only one came back: whose it is cannot be told, but neither page is gone.
    const one = buildDigestView(r, [tab(7, "https://a.test/")], [], opts);
    expect(one.items.map((i) => [i.live, i.locked])).toEqual([
      ["ambiguous", false],
      ["ambiguous", false],
    ]);
  });

  test("summary and the popup's freshness rule", () => {
    const r = record([rec(1, "https://a.test/", { fate: "track" }), rec(2, "https://b.test/")], {
      sitting: { sources: ["x.com", "www.reddit.com"] },
      receivedAt: 10,
    });
    const summary = summarizeDigest(r);
    expect(summary).toMatchObject({
      label: "x.com · reddit.com",
      items: 2,
      track: 1,
      acted: false,
    });
    expect(freshDigest([summary], 20)).toEqual(summary);
    // Opened and left: still announced, until something is closed or moved.
    expect(freshDigest([{ ...summary, openedAt: 15 }], 20)).not.toBeNull();
    expect(freshDigest([summary], 10 + DIGEST_FRESH_MS)).toBeNull();
    expect(freshDigest([], 0)).toBeNull();
  });

  test("a digest is acted on once a Close took a tab or a Move to top moved one, not when it is opened", () => {
    const base = record([rec(1, "https://a.test/")], { receivedAt: 10, openedAt: 12 });
    expect(summarizeDigest(base).acted).toBe(false);
    // Presses that did nothing (every row held, gone or pinned) leave it announced.
    const heldClose = {
      ...base,
      closes: [{ startedAt: 13, at: 14, outcomes: [{ index: 0, outcome: "no-line" as const }] }],
    };
    expect(summarizeDigest(heldClose).acted).toBe(false);
    const failedMove = {
      ...base,
      top: { startedAt: 13, outcomes: [{ index: 0, outcome: "failed" as const }], from: [] },
    };
    expect(summarizeDigest(failedMove).acted).toBe(false);
    const closed = {
      ...base,
      closes: [{ startedAt: 13, outcomes: [{ index: 0, outcome: "closed" as const }] }],
    };
    expect(summarizeDigest(closed).acted).toBe(true);
    const moved = {
      ...base,
      top: { startedAt: 13, outcomes: [{ index: 0, outcome: "moved" as const }], from: [] },
    };
    expect(summarizeDigest(moved).acted).toBe(true);
    const list = [summarizeDigest(closed), summarizeDigest(base), summarizeDigest(moved)];
    expect(freshDigest(list, 20)).toBeNull();
    expect(waitingDigests(list, 20)).toBe(1);
    expect(waitingDigests(list, 10 + DIGEST_FRESH_MS)).toBe(0);
  });

  test("the label is the agent's name for the sitting, else its feeds", () => {
    expect(digestLabel({ sitting: { label: "Morning feed", sources: ["x.com"] } })).toBe(
      "Morning feed",
    );
    expect(digestLabel({ sitting: { sources: ["www.x.com", "github.com"] } })).toBe(
      "x.com · github.com",
    );
    expect(digestLabel({ sitting: { sources: [] } })).toBe("tabs");
  });
});

describe("isSenderPage", () => {
  const page = "moz-extension://abc/popup/devour.html";
  test("exact page only, hash and query ignored", () => {
    expect(isSenderPage("moz-extension://abc/popup/devour.html#digest", page)).toBe(true);
    expect(isSenderPage("moz-extension://abc/popup/devour.html?x=1", page)).toBe(true);
  });
  test("refuses other pages, other extensions, and web pages", () => {
    expect(isSenderPage("moz-extension://abc/notice/dup-notice.html", page)).toBe(false);
    expect(isSenderPage("moz-extension://abc/popup/popup.html", page)).toBe(false);
    expect(isSenderPage("moz-extension://evil/popup/devour.html", page)).toBe(false);
    expect(isSenderPage("https://abc/popup/devour.html", page)).toBe(false);
    expect(isSenderPage("moz-extension://abc/popup/devour.html/../x", page)).toBe(false);
    expect(isSenderPage(undefined, page)).toBe(false);
    expect(isSenderPage("::", page)).toBe(false);
  });
});

describe("routes", () => {
  const written = { state: "written" as const, file: "Routes/LLM evals.md", at: 5 };

  const gate = (extra: Partial<DigestItemRecord>) =>
    routeGate(rec(1, "https://a.test/", extra), "Readwise");

  test("the gate: a note row needs its own current line, a read row the agent's claim", () => {
    expect(gate({ fate: "note", topic: "T", route: written })).toBeNull();
    expect(gate({ fate: "note" })).toBe("no-line");
    expect(gate({ fate: "note", route: { state: "failed", reason: "off", at: 5 } })).toBe(
      "line-failed",
    );
    // A tracker line does not vouch for a row moved into Note.
    expect(gate({ fate: "track", userFate: "note", route: written })).toBe("no-line");
    expect(gate({ fate: "close", userFate: "note" })).toBe("no-line");
    // Nor does a line that says something else than the row does now.
    expect(gate({ fate: "note", topic: "T", route: written, userLine: { text: "mine" } })).toBe(
      "no-line",
    );
    expect(gate({ fate: "note", userFate: "close" })).toBeNull();
    expect(gate({ fate: "track" })).toBeNull();
  });

  test("a moved-in row gets a line in the user's words, and closes on it", () => {
    const moved = rec(1, "https://a.test/", { userFate: "note", userLine: { text: "mine" } });
    expect(wantedLine(moved)).toMatchObject({ fate: "note", reason: "mine", topic: "Inbox" });
    const change = lineToWrite(moved, 0);
    expect(change?.was).toEqual([]);
    const done = withLineResults(
      record([moved]),
      [change!],
      [{ index: 0, state: "written", file: "Routes/Inbox.md" }],
      9,
    );
    expect(routeGate(done.items[0]!, "Readwise")).toBeNull();
    expect(lineToWrite(done.items[0]!, 0)).toBeNull();
    // Out again: the line it wrote is what is taken out.
    expect(lineToRemove({ ...done.items[0]!, userFate: "close" }, 0)).toEqual({
      index: 0,
      want: null,
      was: [change!.want!],
    });
  });

  test("a line asked for and never answered is known of afterwards", () => {
    const r = record([rec(1, "https://a.test/", { fate: "note", topic: "T" })]);
    const change = lineToWrite(r.items[0]!, 0)!;
    const asked = withLinesTried(r, [change]);
    const lost = withLineResults(asked, [change], [], 9).items[0]!;
    expect(lost.route).toEqual({ state: "failed", reason: "no-answer", at: 9 });
    const edited = { ...lost, userLine: { text: "mine" } };
    expect(lineToWrite(edited, 0)?.was).toEqual([change.want!]);
    expect(lineToRemove({ ...lost, userFate: "close" }, 0)?.was).toEqual([change.want!]);
    // A request that never left cannot have written anything.
    const offline = withLineResults(
      asked,
      [change],
      [{ index: 0, state: "failed", reason: "offline" }],
      9,
    ).items[0]!;
    expect(offline.lineTried).toBeUndefined();
    expect(lineToRemove({ ...offline, userFate: "close" }, 0)).toBeNull();
  });

  test("a failed change keeps the line that is on disk, and says why", () => {
    const item = rec(1, "https://a.test/", {
      fate: "note",
      topic: "T",
      route: written,
      userLine: { text: "mine" },
    });
    const change = lineToWrite(item, 0)!;
    // Written before 0.6.0: the agent's own line is what is on disk.
    expect(change.was).toMatchObject([{ fate: "note", topic: "T", reason: item.reason }]);
    const kept = withLineResults(
      record([item]),
      [change],
      [{ index: 0, state: "failed", reason: "edited" }],
      9,
    ).items[0]!;
    expect(kept.route).toEqual({ ...written, problem: "edited" });
    expect(routeGate(kept, "Readwise")).toBe("line-failed");
    expect(withoutLineFailure(kept).route).toEqual(written);
  });

  test("the user's line and Gullet's bookkeeping survive the store and never reach the report", () => {
    const item = rec(1, "https://a.test/", {
      fate: "note",
      topic: "T",
      userLine: { text: "mine", topic: "Mine" },
    });
    const change = lineToWrite(item, 0)!;
    const r = withLinesTried(record([item]), [change]);
    const done = withLineResults(
      r,
      [change],
      [{ index: 0, state: "written", file: "Routes/Mine.md" }],
      9,
    );
    for (const stored of [r, done]) {
      expect(
        parseDigestStore(JSON.parse(JSON.stringify({ v: 3, digests: [stored] }))).digests,
      ).toEqual([stored]);
    }
    expect(noteSourceFor(r).items[0]).not.toHaveProperty("userLine");
    expect(noteSourceFor(r).items[0]).not.toHaveProperty("lineTried");
    const bad = { ...r, items: [{ ...r.items[0]!, userLine: { topic: "a/b" } }] };
    expect(parseDigestStore({ v: 3, digests: [bad] }).digests).toEqual([]);
  });

  test("each section plans its own action behind the gate; track never closes", () => {
    const r = record([
      rec(1, "https://a.test/", { fate: "note", topic: "T", route: written }),
      rec(2, "https://b.test/", { fate: "note", topic: "T" }),
      rec(3, "https://c.test/", { fate: "read", savedTo: "Readwise" }),
      rec(4, "https://d.test/", { fate: "read" }),
      rec(5, "https://e.test/", { fate: "track" }),
      rec(6, "https://f.test/", { fate: "could-not-read", unreadable: "thin" }),
    ]);
    const live = [1, 2, 3, 4, 5, 6].map((i) => tab(i, `https://${"abcdef"[i - 1]}.test/`));
    const note = planDigestAction(r, "note", live, opts, "Readwise");
    expect(note.targets.map((t) => t.index)).toEqual([0]);
    expect(note.skipped).toEqual([{ index: 1, outcome: "no-line" }]);
    const read = planDigestAction(r, "read", live, opts, "Readwise");
    expect(read.targets.map((t) => t.index)).toEqual([2]);
    expect(read.skipped).toEqual([{ index: 3, outcome: "not-saved" }]);
    expect(
      planDigestAction(r, "track", live, opts, "Readwise").targets.map((t) => t.index),
    ).toEqual([4]);
    expect(planDigestAction(r, "could-not-read", live, opts, "Readwise")).toEqual({
      targets: [],
      skipped: [],
    });
  });

  test("lines are recorded per item, only for routed fates, and a failure never unwrites", () => {
    const r = record([
      rec(1, "https://a.test/", { fate: "note", topic: "T" }),
      rec(2, "https://b.test/", { fate: "track" }),
      rec(3, "https://c.test/"),
    ]);
    const next = withRoutes(
      r,
      [
        { index: 0, state: "written", file: "Routes/T.md", created: true },
        { index: 1, state: "failed", reason: "no-vault" },
        { index: 2, state: "written", file: "Routes/X.md" },
        { index: 9, state: "written", file: "Routes/X.md" },
      ],
      7,
    );
    expect(next.items[0]?.route).toEqual({
      state: "written",
      file: "Routes/T.md",
      created: true,
      at: 7,
    });
    expect(next.items[1]?.route).toEqual({ state: "failed", reason: "no-vault", at: 7 });
    expect(next.items[2]?.route).toBeUndefined();
    const kept = withRoutes(next, [{ index: 0, state: "failed", reason: "write-error" }], 8);
    expect(kept.items[0]?.route?.state).toBe("written");
  });

  test("a row moved out of its routed fate reports the line it left behind", () => {
    const left = (extra: Partial<DigestItemRecord>) =>
      lineLeftBehind(rec(1, "https://a.test/", { fate: "note", ...extra }));
    expect(left({ userFate: "close", route: written })).toBe("Routes/LLM evals.md");
    expect(left({ route: written })).toBeNull();
    expect(left({ userFate: "close" })).toBeNull();
  });

  test("the view carries the gate, the route, and each section's own latest close", () => {
    const r = record(
      [
        rec(1, "https://a.test/", { fate: "note", topic: "T", route: written }),
        rec(2, "https://b.test/", { fate: "note", topic: "T", userFate: "close", route: written }),
        rec(3, "https://c.test/", { fate: "read" }),
      ],
      {
        closes: [
          { startedAt: 30, at: 31, fate: "close", outcomes: [{ index: 1, outcome: "closed" }] },
          { startedAt: 20, at: 21, fate: "note", outcomes: [{ index: 0, outcome: "closed" }] },
          { startedAt: 10, at: 11, outcomes: [] },
        ],
      },
    );
    const view = buildDigestView(r, [tab(3, "https://c.test/")], [], opts, {
      readingApp: "Readwise",
    });
    expect(view.items[0]).toMatchObject({ route: written, outcome: "closed", locked: true });
    expect(view.items[0]?.gate).toBeUndefined();
    expect(view.items[1]).toMatchObject({ lineLeftBehind: "Routes/LLM evals.md" });
    expect(view.items[2]).toMatchObject({ gate: "not-saved" });
    expect(view.sectionCloses.close?.startedAt).toBe(30);
    expect(view.sectionCloses.note?.startedAt).toBe(20);
    expect(noteSourceFor(r).items[0]).not.toHaveProperty("route");
  });
});

describe("store migration", () => {
  test("a version 1 store is read in today's words: worth-it is track, file is note", () => {
    const v1 = {
      v: 1,
      digests: [
        record([
          rec(1, "https://a.test/", { fate: "worth-it" as never }),
          rec(2, "https://b.test/", { fate: "file" as never, userFate: "worth-it" as never }),
          rec(3, "https://c.test/", { userFate: "file" as never }),
        ]),
      ],
    };
    const { digests, unknownVersion } = parseDigestStore(v1);
    expect(unknownVersion).toBeUndefined();
    const items = digests[0]?.items ?? [];
    expect(items.map((i) => [i.fate, i.userFate])).toEqual([
      ["track", undefined],
      ["note", "track"],
      ["close", "note"],
    ]);
    // A migrated note has no line, so it stays open.
    expect(routeGate(items[2]!, "Readwise")).toBe("no-line");
    expect(migrateV1Fate("close")).toBe("close");
  });

  test("version 2 refuses the old names rather than migrating them", () => {
    const v2 = { v: 2, digests: [record([rec(1, "https://a.test/", { fate: "file" as never })])] };
    expect(parseDigestStore(v2).digests).toEqual([]);
  });

  test("a version 2 store: readwise becomes read, in rows, moves, claims and closes", () => {
    const v2 = {
      v: 2,
      digests: [
        record(
          [
            { ...rec(1, "https://a.test/"), fate: "readwise", readwise: "saved" } as never,
            { ...rec(2, "https://b.test/"), fate: "readwise", userFate: "note" } as never,
            rec(3, "https://c.test/", { userFate: "readwise" as never }),
          ],
          {
            closes: [
              {
                startedAt: 1,
                fate: "readwise" as never,
                outcomes: [{ index: 0, outcome: "closed" }],
              },
            ],
          },
        ),
      ],
    };
    const [digest] = parseDigestStore(v2).digests;
    expect(digest?.id).toBe(v2.digests[0]!.id);
    expect(digest?.items.map((i) => [i.fate, i.userFate, i.savedTo])).toEqual([
      ["read", undefined, "Readwise"],
      ["read", "note", undefined],
      ["close", "read", undefined],
    ]);
    expect(digest?.items[0]).not.toHaveProperty("readwise");
    expect(digest?.closes[0]?.fate).toBe("read");
    expect(parseDigestStore({ v: 3, digests: v2.digests }).digests).toEqual([]);
  });
});

describe("where reading goes", () => {
  const written = { state: "written" as const, file: "Routes/Reading.md" };
  const read = (extra: Partial<DigestItemRecord> = {}) =>
    rec(1, "https://a.test/", { fate: "read", topic: "T", ...extra });
  const wrote = (item: DigestItemRecord) =>
    withLineResults(record([item]), [lineToWrite(item, 0)!], [{ index: 0, ...written }], 9)
      .items[0]!;

  test("to a note: the row gets a line and closes on it, with no app needed", () => {
    expect(routeGate(read(), "")).toBe("no-line");
    expect(wantedLine(read())).toEqual({
      fate: "read",
      url: "https://a.test/",
      title: read().title,
      reason: read().reason,
    });
    expect(routeGate(wrote(read()), "")).toBeNull();
    const failed = read({ route: { state: "failed", reason: "offline", at: 1 } });
    expect(routeGate(failed, "")).toBe("line-failed");
  });

  test("to an app: only the agent's claim closes the row, and it is offered no line", () => {
    const view = (item: DigestItemRecord, readingApp: string) =>
      buildDigestView(record([item]), [tab(1, "https://a.test/")], [], opts, { readingApp })
        .items[0]!;
    expect(view(read(), "Bear")).toMatchObject({ gate: "not-saved" });
    expect(view(read(), "Bear").line).toBeUndefined();
    expect(view(read(), "").line?.pending).toBe(true);
    expect(routeGate(read({ savedTo: "Bear" }), "Bear")).toBeNull();
    expect(routeGate(rec(1, "https://a.test/", { userFate: "read" }), "Bear")).toBe("not-saved");
  });

  test("to an app Gullet saves to: the row holds until the app confirms, then needs nothing", () => {
    const save = (result: DigestLineResult) =>
      withLineResults(record([read()]), [lineToWrite(read(), 0)!], [result], 9).items[0]!;
    const saved = save({ index: 0, state: "saved", service: "readwise", noted: false });
    const view = (item: DigestItemRecord) =>
      buildDigestView(record([item]), [tab(1, "https://a.test/")], [], opts, {
        readingService: "readwise",
      }).items[0]!;
    expect(view(read())).toMatchObject({
      gate: "no-line",
      line: { service: "readwise", pending: true },
    });
    expect(view(save({ index: 0, state: "failed", reason: "app-busy" })).gate).toBe("line-failed");

    expect(saved.route).toEqual({ state: "saved", service: "readwise", noted: false, at: 9 });
    expect(view(saved).gate).toBeUndefined();
    expect(view(saved).line).toBeUndefined();
    // Whatever the setting says later, the page is there.
    expect(routeGate(saved, "Bear")).toBeNull();
    // Nothing is on disk to take out, and a Note still gets its own line.
    const moved = { ...saved, userFate: "note" as const };
    expect(lineToRemove({ ...saved, userFate: "close" }, 0)).toBeNull();
    expect(lineToWrite(moved, 0)).toMatchObject({ want: { fate: "note" }, was: [] });
    const store = { v: 3, digests: [record([saved])] };
    expect(parseDigestStore(store).digests).toHaveLength(1);
  });

  test("a saved page gets no second copy, and a written line outlives the setting", () => {
    expect(wantedLine(read({ savedTo: "Bear" }))).toBeNull();
    expect(routeGate(read({ savedTo: "Bear" }), "")).toBeNull();
    expect(routeGate(wrote(read()), "Bear")).toBeNull();
    expect(lineToRemove({ ...wrote(read()), userFate: "close" }, 0)?.was).toMatchObject([
      { fate: "read" },
    ]);
  });
});
