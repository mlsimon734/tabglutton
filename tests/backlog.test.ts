import { describe, expect, test } from "bun:test";
import type { PopupTab } from "../src/background.js";
import type { DigestSummary } from "../src/digest.js";
import type { RecentDay } from "../src/recent.js";
import {
  UNDO_OFFER_MS,
  UNTOUCHED_MS,
  ageLabel,
  ageWords,
  backlogHeadline,
  dedupInSection,
  lastCloseFrom,
  tabIdleMs,
  type LastClose,
} from "../popup/backlog.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

function tab(id: number, overrides: Partial<PopupTab> = {}): PopupTab {
  return {
    id,
    title: `tab-${id}`,
    url: `https://a.test/${id}`,
    favIconUrl: undefined,
    lastAccessed: NOW - HOUR,
    active: false,
    pinned: false,
    discarded: false,
    windowId: 1,
    index: id,
    ...overrides,
  };
}

const digest = (overrides: Partial<DigestSummary> = {}): DigestSummary => ({
  id: "d1",
  receivedAt: NOW - HOUR,
  label: "Morning",
  items: 13,
  track: 2,
  acted: false,
  ...overrides,
});

const close = (overrides: Partial<LastClose> = {}): LastClose => ({
  batchId: "b1",
  at: NOW - 60_000,
  closed: 4,
  by: "you",
  ...overrides,
});

describe("tabIdleMs", () => {
  test("is the time since the browser's last use, which the ledger never makes younger", () => {
    expect(tabIdleMs({ lastAccessed: NOW - 40 * DAY, openedAt: NOW }, NOW)).toBe(40 * DAY);
    expect(tabIdleMs({ lastAccessed: NOW - DAY, openedAt: NOW - 5 * DAY }, NOW)).toBe(DAY);
  });

  test("falls back to the opening only when the browser reports no use", () => {
    expect(tabIdleMs({ lastAccessed: 0, openedAt: NOW - DAY }, NOW)).toBe(DAY);
  });

  test("is null when neither is known", () => {
    expect(tabIdleMs({ lastAccessed: 0 }, NOW)).toBeNull();
  });

  test("never goes negative on clock skew", () => {
    expect(tabIdleMs({ lastAccessed: NOW + HOUR }, NOW)).toBe(0);
  });
});

describe("ageLabel / ageWords", () => {
  test.each([
    [10 * 60_000, "now", "just now"],
    [5 * HOUR, "5h", "5 hours ago"],
    [DAY, "1d", "1 day ago"],
    [15 * DAY, "2w", "2 weeks ago"],
    [95 * DAY, "3mo", "3 months ago"],
    [800 * DAY, "2y", "2 years ago"],
  ])("%p ms", (ms, label, words) => {
    expect(ageLabel(ms)).toBe(label);
    expect(ageWords(ms)).toBe(words);
  });
});

describe("lastCloseFrom", () => {
  test("picks the newest close across days and skips other events", () => {
    const days: RecentDay[] = [
      {
        start: 0,
        events: [
          { kind: "close", at: 10, batchId: "old", by: "you", pages: [] },
          { kind: "close", at: 30, batchId: "new", by: "agent", pages: [] },
        ],
      },
      { start: 1, events: [{ kind: "close", at: 20, batchId: "mid", by: "you", pages: [] }] },
    ];
    expect(lastCloseFrom(days)).toEqual({ batchId: "new", at: 30, closed: 0, by: "agent" });
  });

  test("is null with no closes", () => {
    expect(lastCloseFrom([])).toBeNull();
  });
});

describe("backlogHeadline", () => {
  test("counts tabs, unloaded ones, and those untouched for a month, omitting zeroes", () => {
    const tabs = [
      tab(1),
      tab(2, { discarded: true }),
      tab(3, { discarded: true, lastAccessed: NOW - UNTOUCHED_MS }),
    ];
    expect(backlogHeadline(tabs, null, 0, null, NOW).counts).toBe(
      "3 tabs · 2 unloaded · 1 untouched in a month",
    );
    expect(backlogHeadline([tab(1)], null, 0, null, NOW).counts).toBe("1 tab");
  });

  test("a recently opened page is not untouched for lack of a recorded use", () => {
    const t = tab(1, { lastAccessed: 0, openedAt: NOW - DAY });
    expect(backlogHeadline([t], null, 0, null, NOW).counts).toBe("1 tab");
  });

  test("a tab the browser last saw used 90 days ago stays untouched whatever the ledger says", () => {
    const t = tab(1, { lastAccessed: NOW - 90 * DAY, openedAt: NOW - DAY });
    expect(backlogHeadline([t], null, 0, null, NOW).counts).toBe("1 tab · 1 untouched in a month");
  });

  test("a waiting digest outranks duplicates and an undo", () => {
    const { next } = backlogHeadline([], digest(), 5, close(), NOW);
    expect(next).toMatchObject({ kind: "digest", label: "Review digest", count: 13 });
    expect(next.title).toContain("2 to track");
  });

  test("an opened digest asks to be finished", () => {
    const { next } = backlogHeadline([], digest({ openedAt: NOW }), 0, null, NOW);
    expect(next.label).toBe("Finish digest");
  });

  test("duplicates come next", () => {
    const { next } = backlogHeadline([], null, 5, close(), NOW);
    expect(next).toMatchObject({ kind: "dedup", count: 5 });
    expect(next.title).toBe("Close 5 duplicate tabs, keeping one copy of each");
  });

  test("then the last close, while it is recent", () => {
    expect(backlogHeadline([], null, 0, close(), NOW).next).toMatchObject({
      kind: "undo",
      batchId: "b1",
      count: 4,
    });
    const stale = close({ at: NOW - UNDO_OFFER_MS });
    expect(backlogHeadline([], null, 0, stale, NOW).next.kind).toBe("full-view");
  });

  test("otherwise the full view", () => {
    expect(backlogHeadline([], null, 0, null, NOW).next).toMatchObject({
      kind: "full-view",
      label: "Open full view",
    });
  });
});

describe("dedupInSection", () => {
  test("the Duplicates head offers Dedup when something else leads the headline", () => {
    const behindDigest = backlogHeadline([], digest(), 4, null, NOW).next;
    expect(dedupInSection(4, behindDigest)).toBe(true);
    expect(dedupInSection(4, null)).toBe(true);
  });

  test("but not twice, and not with nothing to close", () => {
    const leading = backlogHeadline([], null, 4, null, NOW).next;
    expect(dedupInSection(4, leading)).toBe(false);
    expect(dedupInSection(0, backlogHeadline([], digest(), 0, null, NOW).next)).toBe(false);
  });
});
