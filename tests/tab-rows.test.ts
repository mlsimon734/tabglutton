import { describe, expect, test } from "bun:test";
import type { PopupTab } from "../src/background.js";
import {
  ageTitle,
  focusAfterClose,
  focusSurvivor,
  rowLabel,
  stepFocus,
  stepGroup,
  tabTitle,
} from "../popup/tab-rows.js";

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function tab(overrides: Partial<PopupTab> = {}): PopupTab {
  return {
    id: 1,
    title: "A page",
    url: "https://a.test/x",
    favIconUrl: undefined,
    lastAccessed: 0,
    active: false,
    pinned: false,
    discarded: false,
    windowId: 1,
    index: 0,
    ...overrides,
  };
}

describe("stepFocus", () => {
  const ids = [1, 2, 3];
  test("starts at the first row going down and the last going up", () => {
    expect(stepFocus(ids, null, 1)).toBe(1);
    expect(stepFocus(ids, null, -1)).toBe(3);
  });
  test("wraps at both ends, as the Digest does", () => {
    expect(stepFocus(ids, 3, 1)).toBe(1);
    expect(stepFocus(ids, 1, -1)).toBe(3);
  });
  test("restarts when the focused row is gone, and is null on an empty list", () => {
    expect(stepFocus(ids, 9, 1)).toBe(1);
    expect(stepFocus([], null, 1)).toBeNull();
  });
});

describe("stepGroup", () => {
  const groups = [[1, 2], [3], [4, 5]];
  test("jumps to the first row of the next or previous group, wrapping", () => {
    expect(stepGroup(groups, 2, 1)).toBe(3);
    expect(stepGroup(groups, 5, 1)).toBe(1);
    expect(stepGroup(groups, 1, -1)).toBe(4);
    expect(stepGroup(groups, null, 1)).toBe(1);
  });
});

describe("focusAfterClose", () => {
  const ids = [1, 2, 3, 4];
  test("moves to the next row that stays, else the previous", () => {
    expect(focusAfterClose(ids, 2, [2, 3])).toBe(4);
    expect(focusAfterClose(ids, 4, [4])).toBe(3);
    expect(focusAfterClose(ids, 1, [1, 2, 3, 4])).toBeNull();
  });
  test("leaves focus alone when the focused row is not closing", () => {
    expect(focusAfterClose(ids, 1, [3])).toBe(1);
    expect(focusAfterClose(ids, null, [3])).toBeNull();
  });
});

describe("focusSurvivor", () => {
  const before = [1, 2, 3, 4, 5];
  test("a row still listed keeps focus", () => {
    expect(focusSurvivor(before, [1, 3, 5], 3, true)).toBe(3);
    expect(focusSurvivor(before, [1, 3, 5], 3, false)).toBe(3);
  });

  test("a gone row hands focus to its next surviving neighbour, else the previous", () => {
    expect(focusSurvivor(before, [1, 4, 5], 2, true)).toBe(4);
    expect(focusSurvivor(before, [1, 2], 4, true)).toBe(2);
    expect(focusSurvivor(before, [], 4, true)).toBeNull();
  });

  test("a list holding focus with no row marked, or an unknown one, marks its first", () => {
    expect(focusSurvivor(before, [2, 3], null, true)).toBe(2);
    expect(focusSurvivor([], [7, 8], 4, true)).toBe(7);
  });

  test("without focus, a gone row clears the mark and nothing is marked anew", () => {
    expect(focusSurvivor(before, [1, 3], 2, false)).toBeNull();
    expect(focusSurvivor(before, [1, 3], null, false)).toBeNull();
  });

  test("works for any key, as Recent's event keys", () => {
    expect(focusSurvivor(["a", "b", "c"], ["a", "c"], "b", true)).toBe("c");
  });
});

describe("row text", () => {
  test("tabTitle falls back to the URL", () => {
    expect(tabTitle(tab({ title: "  " }))).toBe("https://a.test/x");
  });

  test("rowLabel says the states the row shows only as marks", () => {
    const t = tab({ pinned: true, discarded: true, lastAccessed: NOW - 3 * HOUR });
    expect(rowLabel(t, { now: NOW, selected: true, keeper: true })).toBe(
      "A page, a.test, selected, the copy Dedup keeps, pinned, unloaded, used 3 hours ago",
    );
    expect(rowLabel(tab(), { now: NOW, selected: false, keeper: false })).toBe("A page, a.test");
  });

  test("ageTitle names last use, opening, and the opener", () => {
    const t = tab({ lastAccessed: NOW - 2 * HOUR, openedAt: NOW - 5 * HOUR, openerHost: "b.test" });
    expect(ageTitle(t, NOW)).toBe("Last used 2 hours ago.\nOpened 5 hours ago from b.test.");
  });
});
