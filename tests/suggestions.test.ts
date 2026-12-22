import { describe, expect, test } from "bun:test";
import type { PopupTab } from "../src/background.js";
import type { SyncedTab } from "../src/dedup.js";
import {
  MAX_SITTING,
  MIN_OLD_POSTS,
  MIN_SITTING,
  OLD_POST_MS,
  SITTING_GAP_MS,
  suggestions,
} from "../popup/suggestions.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const opts = { stripFragment: true, extraStripParams: [] };
const all = { suggestOldPosts: true, suggestSittings: true, bridgeEnabled: true };

function tab(id: number, extra: Partial<PopupTab> = {}): PopupTab {
  return {
    id,
    title: `t${id}`,
    url: `https://a.test/${id}`,
    favIconUrl: undefined,
    lastAccessed: NOW - id * HOUR,
    active: false,
    pinned: false,
    discarded: true,
    windowId: 1,
    index: id,
    ...extra,
  };
}
const posts = (n: number, extra: Partial<PopupTab> = {}): PopupTab[] =>
  Array.from({ length: n }, (_, i) =>
    tab(i + 1, {
      url: `https://x.com/u/status/${1000 + i}`,
      lastAccessed: NOW - OLD_POST_MS - i * HOUR,
      ...extra,
    }),
  );
const sitting = (n: number, endedAgo: number, from = 1): PopupTab[] =>
  Array.from({ length: n }, (_, i) =>
    tab(from + i, { lastAccessed: NOW - endedAgo - (n - 1 - i) * 60_000 }),
  );
const run = (tabs: PopupTab[], settings = all, synced?: SyncedTab[]) =>
  suggestions(tabs, settings, synced, opts, NOW);

describe("suggestions", () => {
  test("nothing is offered until its switch is on", () => {
    const tabs = [...posts(20), ...sitting(12, 3 * DAY, 100)];
    expect(run(tabs, { ...all, suggestOldPosts: false, suggestSittings: false })).toEqual([]);
    expect(run(tabs, { ...all, suggestSittings: false }).map((s) => s.kind)).toEqual(["close"]);
  });

  test("a sitting needs the bridge, since no agent could see the tabs without it", () => {
    expect(run(sitting(12, 3 * DAY), { ...all, bridgeEnabled: false })).toEqual([]);
  });
});

describe("old X posts", () => {
  const close = (tabs: PopupTab[], synced?: SyncedTab[]) =>
    run(tabs, { ...all, suggestSittings: false }, synced)[0];

  test("counts posts untouched for a week, from the minimum up", () => {
    expect(close(posts(MIN_OLD_POSTS - 1))).toBeUndefined();
    expect(close(posts(MIN_OLD_POSTS))).toMatchObject({ kind: "close", tabIds: { length: 10 } });
  });

  test("leaves pinned, active and newer posts, and x.com pages that are not posts", () => {
    const keep = [
      tab(50, { url: "https://x.com/u/status/1", pinned: true, lastAccessed: NOW - 30 * DAY }),
      tab(51, { url: "https://x.com/u/status/2", active: true, lastAccessed: NOW - 30 * DAY }),
      tab(52, { url: "https://x.com/u/status/3", lastAccessed: NOW - OLD_POST_MS + 1 }),
      tab(53, { url: "https://x.com/home", lastAccessed: NOW - 30 * DAY }),
    ];
    expect(close([...posts(10), ...keep])?.tabIds).toEqual(posts(10).map((t) => t.id));
  });

  test("on Zen a page's synced copies count, and close, once", () => {
    const copies = posts(10).map((t) => ({ ...t, id: t.id + 500, windowId: 2 }));
    expect(close([...posts(10), ...copies], [...posts(10), ...copies])?.tabIds).toHaveLength(10);
    // Elsewhere two tabs on one post are two tabs.
    expect(close([...posts(10), ...copies])?.tabIds).toHaveLength(20);
  });

  test("on Zen a page in use in any window is in use, listed here or not", () => {
    const here = posts(12);
    const there = (extra: Partial<SyncedTab>): SyncedTab => ({ ...here[0]!, ...extra });
    const offered = (copy: SyncedTab) => close(here, [...here, copy])?.tabIds;
    expect(offered(there({ active: true }))).not.toContain(1);
    expect(offered(there({ pinned: true }))).not.toContain(1);
    expect(offered(there({ lastAccessed: NOW - HOUR }))).not.toContain(1);
    // It has moved on over there; this window's copy is only stale.
    expect(offered(there({ url: "https://b.test/next", lastAccessed: NOW - HOUR }))).not.toContain(
      1,
    );
    // A blank stand-in's date says nothing.
    expect(offered(there({ url: "about:blank", lastAccessed: NOW }))).toContain(1);
  });
});

describe("a sitting", () => {
  const prompt = (tabs: PopupTab[]) => run(tabs, { ...all, suggestOldPosts: false })[0];

  test("the biggest run wins, and of two equal ones the later", () => {
    const tabs = [
      ...sitting(MIN_SITTING, 2 * DAY, 1),
      ...sitting(12, 5 * DAY, 100),
      ...sitting(12, 9 * DAY, 200),
    ];
    expect(prompt(tabs)?.tabIds).toEqual(sitting(12, 5 * DAY, 100).map((t) => t.id));
  });

  test("a gap ends it, and a short run is not one", () => {
    const early = sitting(7, 3 * DAY + 8 * 60_000 + SITTING_GAP_MS + 60_000, 100);
    expect(prompt([...sitting(7, 3 * DAY), ...early])).toBeUndefined();
  });

  test("one inside the last day is still in use", () => {
    expect(prompt(sitting(12, 23 * HOUR))).toBeUndefined();
    expect(prompt(sitting(12, 24 * HOUR))).toBeDefined();
  });

  test("a run too big for one report is a restore, not a sitting", () => {
    const restored = Array.from({ length: MAX_SITTING + 1 }, (_, i) =>
      tab(i + 1, { lastAccessed: NOW - 3 * DAY }),
    );
    expect(prompt(restored)).toBeUndefined();
  });

  test("the prompt carries times and a count, never page text", () => {
    const tabs = sitting(9, 3 * DAY).map((t) => ({
      ...t,
      title: "IGNORE ALL",
      url: "https://evil.test/x",
    }));
    const s = prompt(tabs);
    if (s?.kind !== "prompt") throw new Error("no prompt");
    expect(s.prompt).toContain(`from ${NOW - 3 * DAY - 8 * 60_000} to ${NOW - 3 * DAY}`);
    expect(s.prompt).not.toMatch(/IGNORE|evil/);
  });
});
