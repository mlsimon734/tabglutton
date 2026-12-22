import { describe, expect, test } from "bun:test";
import { planClose, tabUrl } from "../src/tab-close.js";

function tab(id: number, url: string, extra: Partial<browser.tabs.Tab> = {}): browser.tabs.Tab {
  return {
    id,
    url,
    title: `T${id}`,
    index: id,
    windowId: 1,
    pinned: false,
    incognito: false,
    highlighted: false,
    active: false,
    ...extra,
  };
}

describe("planClose()", () => {
  test("pairs every closable tab with the entry its undo needs", () => {
    const plan = planClose(
      [1, 2],
      [tab(1, "https://a.test/"), tab(2, "https://b.test/")],
      new Set(),
    );
    expect(plan.closable.map((c) => [c.id, c.entry.url])).toEqual([
      [1, "https://a.test/"],
      [2, "https://b.test/"],
    ]);
    expect(plan.closable[0]?.entry).toMatchObject({ title: "T1", windowId: 1, index: 1 });
    expect(plan.missing).toEqual([]);
    expect(plan.skipped).toEqual([]);
  });

  test("an id that no longer resolves is missing, and nothing is done about it", () => {
    const plan = planClose([1, 9], [tab(1, "https://a.test/")], new Set());
    expect(plan.closable.map((c) => c.id)).toEqual([1]);
    expect(plan.missing).toEqual([9]);
  });

  test("a tab with no committed URL stays open rather than closing off the end of the log", () => {
    const plan = planClose([1], [tab(1, "")], new Set());
    expect(plan.closable).toEqual([]);
    expect(plan.skipped).toEqual([1]);
  });

  test("Chrome's pending URL is recorded for a tab caught mid-load", () => {
    const pending = { ...tab(1, ""), pendingUrl: "https://next.test/" } as browser.tabs.Tab;
    expect(tabUrl(pending)).toBe("https://next.test/");
    expect(planClose([1], [pending], new Set()).closable[0]?.entry.url).toBe("https://next.test/");
  });

  test("a Zen stand-in is left standing and named", () => {
    const plan = planClose(
      [1, 2],
      [tab(1, "about:blank"), tab(2, "https://b.test/")],
      new Set([1]),
    );
    expect(plan.closable.map((c) => c.id)).toEqual([2]);
    expect(plan.skipped).toEqual([1]);
    expect(plan.standIns).toEqual([1]);
  });

  test("a repeated id is planned once — Chrome rejects a whole batch over a duplicate", () => {
    const plan = planClose([1, 1, 1], [tab(1, "https://a.test/")], new Set());
    expect(plan.closable.map((c) => c.id)).toEqual([1]);
  });

  test("private tabs carry their context into the entry", () => {
    const plan = planClose([1], [tab(1, "https://a.test/", { incognito: true })], new Set());
    expect(plan.closable[0]?.entry.incognito).toBe(true);
  });
});
