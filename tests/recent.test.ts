import { describe, expect, test } from "bun:test";
import type { ClosedTabEntry } from "../src/bridge-protocol.js";
import type { ClipMemoryEntry } from "../src/clip-memory.js";
import type { DigestRecord } from "../src/digest.js";
import {
  CLIP_RUN_GAP_MS,
  clipRunText,
  dayLabel,
  eventHeadline,
  recentDays,
  startOfDay,
  type RecentClips,
  type RecentClose,
  type RecentDigest,
} from "../src/recent.js";
import type { CloseOrigin, UndoBatch } from "../src/undo-log.js";
import { digestItem, digestRecord, pageKey as key } from "./fixtures.js";

const opts = {};
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Noon local time, so a few hours either way stays on the same day.
const NOW = new Date(2026, 11, 12, 12).getTime();

function entry(url: string, title = `Title of ${url}`): ClosedTabEntry {
  return { url, title, pinned: false, windowId: 1, index: 0 };
}

function batch(
  id: string,
  closedAt: number,
  by: CloseOrigin,
  urls: string[],
  digestId?: string,
): UndoBatch {
  return {
    id,
    closedAt,
    by,
    ...(digestId ? { digestId } : {}),
    entries: urls.map((u) => entry(u)),
  };
}

function clip(
  at: number,
  destination: ClipMemoryEntry["destination"],
  verified = false,
): ClipMemoryEntry {
  return { at, destination, ...(verified ? { verifiedAt: at } : {}) };
}

function digest(id: string, receivedAt: number, extra: Partial<DigestRecord> = {}): DigestRecord {
  const items = [
    digestItem("https://x.com/1", { title: "Post one" }),
    digestItem("https://x.com/2", { title: "Post two" }),
  ];
  return digestRecord(items, { id, receivedAt, sitting: { sources: ["x.com"] }, ...extra });
}

describe("recentDays()", () => {
  test("nothing in, nothing out", () => {
    expect(recentDays({ undoLog: [], clipMemory: {}, digests: [] }, NOW, opts)).toEqual([]);
  });

  test("groups by local day, newest day and newest event first, and drops what is older than a week", () => {
    const days = recentDays(
      {
        undoLog: [
          batch("today-late", NOW - 1 * MIN, "you", ["https://a.test/"]),
          batch("today-early", NOW - 3 * 60 * MIN, "dedup", ["https://b.test/", "https://c.test/"]),
          batch("yesterday", NOW - DAY, "agent", ["https://d.test/"]),
          batch("six-days", NOW - 6 * DAY, "rule", ["https://e.test/"]),
          batch("too-old", NOW - 7 * DAY, "devour", ["https://f.test/"]),
        ],
        clipMemory: {},
        digests: [],
      },
      NOW,
      opts,
    );
    expect(days.map((d) => d.start)).toEqual([
      startOfDay(NOW),
      startOfDay(NOW - DAY),
      startOfDay(NOW - 6 * DAY),
    ]);
    expect(days[0]?.events.map((e) => (e as RecentClose).batchId)).toEqual([
      "today-late",
      "today-early",
    ]);
    expect(
      days.flatMap((d) => d.events).some((e) => (e as RecentClose).batchId === "too-old"),
    ).toBe(false);
  });

  test("a close says who closed it, which digest, and lists its pages", () => {
    const d = digest("d1", NOW - 2 * DAY);
    const [day] = recentDays(
      {
        undoLog: [batch("b", NOW - MIN, "digest", ["https://x.com/1", "https://x.com/2"], "d1")],
        clipMemory: {},
        digests: [d],
      },
      NOW,
      opts,
    );
    const close = day?.events[0] as RecentClose;
    expect(close).toMatchObject({ kind: "close", batchId: "b", by: "digest", digest: "x.com" });
    expect(close.pages.map((p) => p.url)).toEqual(["https://x.com/1", "https://x.com/2"]);
  });

  test("an emptied batch is not shown", () => {
    const days = recentDays(
      { undoLog: [batch("b", NOW - MIN, "you", [])], clipMemory: {}, digests: [] },
      NOW,
      opts,
    );
    expect(days).toEqual([]);
  });

  test("clips close together are one run, counted by destination and by what was seen", () => {
    const [day] = recentDays(
      {
        undoLog: [batch("devour", NOW - MIN, "devour", ["https://a.test/"])],
        clipMemory: {
          [key("https://a.test/")]: clip(NOW - 2 * MIN, "obsidian"),
          [key("https://b.test/")]: clip(NOW - 4 * MIN, "obsidian"),
          [key("https://c.test/")]: clip(NOW - 5 * MIN, "zotero", true),
          // Far enough back to be its own run.
          [key("https://d.test/")]: clip(NOW - 5 * MIN - CLIP_RUN_GAP_MS - 1, "file", true),
        },
        digests: [],
      },
      NOW,
      opts,
    );
    const clips = day?.events.filter((e): e is RecentClips => e.kind === "clip") ?? [];
    expect(clips).toHaveLength(2);
    expect(clips[0]?.counts).toEqual([
      { destination: "obsidian", n: 2, verified: 0 },
      { destination: "zotero", n: 1, verified: 1 },
    ]);
    expect(clips[0]?.at).toBe(NOW - 2 * MIN);
    // Clip memory keeps no titles; the close that took the tab knew it.
    expect(clips[0]?.pages.find((p) => p.key === key("https://a.test/"))?.title).toBe(
      "Title of https://a.test/",
    );
    expect(clips[0]?.pages.find((p) => p.key === key("https://b.test/"))?.title).toBe("");
    expect(clips[1]?.counts).toEqual([{ destination: "file", n: 1, verified: 1 }]);
  });

  test("a run never spans midnight", () => {
    const midnight = startOfDay(NOW);
    const days = recentDays(
      {
        undoLog: [],
        clipMemory: {
          [key("https://a.test/")]: clip(midnight + MIN, "obsidian"),
          [key("https://b.test/")]: clip(midnight - MIN, "obsidian"),
        },
        digests: [],
      },
      NOW,
      opts,
    );
    expect(days.map((d) => d.events.length)).toEqual([1, 1]);
  });

  test("a digest carries its receipt once a Close has taken something", () => {
    const fresh = digest("d1", NOW - 60 * MIN);
    const acted = digest("d2", NOW - 30 * MIN, {
      openedAt: NOW - 29 * MIN,
      closes: [
        {
          startedAt: NOW - 25 * MIN,
          at: NOW - 25 * MIN,
          batchId: "b",
          outcomes: [{ index: 0, outcome: "closed" }],
        },
      ],
    });
    const [day] = recentDays({ undoLog: [], clipMemory: {}, digests: [fresh, acted] }, NOW, opts);
    const digests = day?.events.filter((e): e is RecentDigest => e.kind === "digest") ?? [];
    expect(digests.map((d) => [d.digestId, d.label, d.items])).toEqual([
      ["d2", "x.com", 2],
      ["d1", "x.com", 2],
    ]);
    expect(digests[0]?.receipt).toMatchObject({ closed: 1, reopened: 0, reviewMs: 4 * MIN });
    expect(digests[1]?.receipt).toBeNull();
  });
});

describe("dayLabel()", () => {
  test("today, yesterday, then the date", () => {
    expect(dayLabel(startOfDay(NOW), NOW)).toBe("Today");
    expect(dayLabel(startOfDay(NOW - DAY), NOW)).toBe("Yesterday");
    expect(dayLabel(startOfDay(NOW - 3 * DAY), NOW)).not.toMatch(/Today|Yesterday/);
  });
});

describe("clipRunText()", () => {
  test("names each destination, with a tick only for what was seen", () => {
    expect(
      clipRunText([
        { destination: "obsidian", n: 9, verified: 0 },
        { destination: "zotero", n: 3, verified: 3 },
        { destination: "file", n: 4, verified: 1 },
      ]),
    ).toBe("9 to Obsidian, 3 to Zotero ✓, 4 to files (1 ✓)");
  });

  test("never claims the vault", () => {
    expect(clipRunText([{ destination: "obsidian", n: 1, verified: 1 }])).not.toMatch(/vault/i);
  });
});

describe("eventHeadline()", () => {
  test("counts what the event is about", () => {
    const close: RecentClose = { kind: "close", at: 0, batchId: "b", by: "you", pages: [] };
    expect(eventHeadline(close)).toBe("Closed 0");
    const d: RecentDigest = {
      kind: "digest",
      at: 0,
      digestId: "d",
      label: "x",
      items: 1,
      receipt: null,
    };
    expect(eventHeadline(d)).toBe("Digest of 1 tab");
  });
});
