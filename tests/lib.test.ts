import { describe, expect, test } from "bun:test";
import type { ClipSelectedTabsResponse, PopupTab } from "../src/background.js";
import {
  breakableSegments,
  clipMarkLabel,
  clipMarkTitle,
  clipSummary,
  clockRange,
  clockTime,
  computeDedupCount,
  createCoalescer,
  createPressGate,
  devourTitle,
  listCommand,
  reasonLabel,
  extraTabIds,
  reopenedText,
  selectTabRange,
  RAIL_MIN_THUMB,
  railScrollTop,
  railThumb,
  WHEEL_LINE_HEIGHT,
  wheelPixels,
  visibleGroups,
  type RailMetrics,
} from "../popup/lib.js";
import type { ClipMemoryEntry } from "../src/clip-memory.js";
import { defaults, type Settings } from "../src/storage.js";

function tab(id: number, host: string, overrides: Partial<PopupTab> = {}): PopupTab {
  return {
    id,
    title: `tab-${id}`,
    url: `https://${host}/${id}`,
    favIconUrl: undefined,
    lastAccessed: 0,
    active: false,
    pinned: false,
    discarded: false,
    windowId: 1,
    index: id,
    ...overrides,
  };
}

/** A duplicate of `url`, so the grouping key is shared but the tab is not. */
function copy(id: number, url: string, overrides: Partial<PopupTab> = {}): PopupTab {
  return tab(id, "unused", { url, ...overrides });
}

const settings: Settings = defaults();

describe("selectTabRange", () => {
  test("ordinary clicks toggle one tab and establish a new anchor", () => {
    const selected = new Set([9]);
    expect(selectTabRange(selected, [3, 1, 2], null, 1, true)).toBe(1);
    expect([...selected]).toEqual([9, 1]);
    expect(selectTabRange(selected, [3, 1, 2], null, 1, false)).toBe(1);
    expect([...selected]).toEqual([9]);
  });

  test("ranges cross groups in displayed order and preserve other selections", () => {
    const groups = visibleGroups(
      [tab(1, "a.com"), tab(2, "b.com"), tab(3, "a.com"), tab(4, "b.com")],
      "",
      settings,
    );
    const selected = new Set([9]);
    const ids = groups.flatMap((g) => g.tabs.map((t) => t.id));
    expect(ids).toEqual([1, 3, 2, 4]);
    expect(selectTabRange(selected, ids, 3, 4, true)).toBe(3);
    expect([...selected]).toEqual([9, 3, 2, 4]);
  });

  test("reverse ranges can deselect, keeping the anchor for another Shift-click", () => {
    const selected = new Set([9, 3, 1, 2, 4]);
    const anchor = selectTabRange(selected, [3, 1, 2, 4], 2, 3, false);
    expect(anchor).toBe(2);
    expect([...selected]).toEqual([9, 4]);
    selectTabRange(selected, [3, 1, 2, 4], anchor, 4, true);
    expect([...selected].sort()).toEqual([2, 4, 9]);
  });

  test("ranges skip filtered-out rows without changing their selection", () => {
    const selected = new Set([1, 2]);
    selectTabRange(selected, [1, 3, 5], 1, 5, true);
    expect([...selected].sort()).toEqual([1, 2, 3, 5]);
    selectTabRange(selected, [1, 3, 5], 1, 5, false);
    expect([...selected]).toEqual([2]);
  });

  test("a missing or hidden anchor falls back to the clicked tab", () => {
    const selected = new Set([9]);
    expect(selectTabRange(selected, [3, 1, 2], 9, 2, true)).toBe(2);
    expect([...selected]).toEqual([9, 2]);
  });
});

describe("visibleGroups", () => {
  test("without sticky order, sorts by count descending then host A-Z", () => {
    const tabs = [
      tab(1, "x.com"),
      tab(2, "x.com"),
      tab(3, "x.com"),
      tab(4, "reddit.com"),
      tab(5, "reddit.com"),
      tab(6, "reddit.com"),
      tab(7, "reddit.com"),
      tab(8, "youtube.com"),
    ];
    const groups = visibleGroups(tabs, "", settings);
    expect(groups.map((g) => g.host)).toEqual(["reddit.com", "x.com", "youtube.com"]);
  });

  test("with sticky order, ranked groups appear in given order regardless of count", () => {
    const tabs = [
      tab(1, "x.com"),
      tab(2, "x.com"),
      tab(3, "x.com"),
      tab(4, "reddit.com"),
      tab(5, "reddit.com"),
    ];
    const groups = visibleGroups(tabs, "", settings, ["host:reddit.com", "host:x.com"]);
    expect(groups.map((g) => g.host)).toEqual(["reddit.com", "x.com"]);
  });

  test("hosts not in sticky order are appended in count-desc tiebreaker", () => {
    const tabs = [
      tab(1, "reddit.com"),
      tab(2, "x.com"),
      tab(3, "x.com"),
      tab(4, "x.com"),
      tab(5, "newsite.com"),
      tab(6, "newsite.com"),
    ];
    const groups = visibleGroups(tabs, "", settings, ["host:reddit.com"]);
    expect(groups.map((g) => g.host)).toEqual(["reddit.com", "x.com", "newsite.com"]);
  });

  test("sticky hosts with no remaining tabs are omitted", () => {
    const tabs = [tab(1, "x.com"), tab(2, "x.com")];
    const groups = visibleGroups(tabs, "", settings, ["host:reddit.com", "host:x.com"]);
    expect(groups.map((g) => g.host)).toEqual(["x.com"]);
  });

  test("empty sticky order falls back to default sort", () => {
    const tabs = [tab(1, "a.com"), tab(2, "b.com"), tab(3, "b.com")];
    const groups = visibleGroups(tabs, "", settings, []);
    expect(groups.map((g) => g.host)).toEqual(["b.com", "a.com"]);
  });

  test("null settings means no duplicate detection at all", () => {
    const tabs = [copy(1, "https://a.com/x"), copy(2, "https://a.com/x")];
    const groups = visibleGroups(tabs, "", null);
    expect(groups.map((g) => g.kind)).toEqual(["domain"]);
    expect(groups[0]!.tabs.length).toBe(2);
  });
});

describe("visibleGroups duplicates", () => {
  test("duplicate sets lead the list, ahead of a larger domain group", () => {
    const tabs = [
      tab(1, "big.com"),
      tab(2, "big.com"),
      tab(3, "big.com"),
      copy(4, "https://dup.com/a"),
      copy(5, "https://dup.com/a"),
    ];
    const groups = visibleGroups(tabs, "", settings);
    expect(groups.map((g) => g.kind)).toEqual(["duplicate", "domain"]);
    expect(groups[0]!.label).toBe("dup.com/a");
    expect(groups[0]!.tabs.map((t) => t.id).sort()).toEqual([4, 5]);
  });

  test("a duplicated tab is not also rendered in its domain group", () => {
    const tabs = [
      copy(1, "https://a.com/one"),
      copy(2, "https://a.com/one"),
      copy(3, "https://a.com/two"),
    ];
    const groups = visibleGroups(tabs, "", settings);
    expect(groups.map((g) => g.kind)).toEqual(["duplicate", "domain"]);
    expect(groups[1]!.tabs.map((t) => t.id)).toEqual([3]);
    const rendered = groups.flatMap((g) => g.tabs.map((t) => t.id));
    expect(rendered.sort()).toEqual([1, 2, 3]);
  });

  test("the keeper is the most recently used copy and leads its set", () => {
    const tabs = [
      copy(1, "https://a.com/x", { lastAccessed: 10 }),
      copy(2, "https://a.com/x", { lastAccessed: 99 }),
      copy(3, "https://a.com/x", { lastAccessed: 50 }),
    ];
    const [set] = visibleGroups(tabs, "", settings);
    expect(set!.keeperId).toBe(2);
    expect(set!.tabs.map((t) => t.id)).toEqual([2, 1, 3]);
    expect(extraTabIds([set!])).toEqual([1, 3]);
  });

  test("canonicalisation decides duplicates, not the raw URL", () => {
    const tabs = [
      copy(1, "https://www.a.com/x/"),
      copy(2, "https://a.com/x?utm_source=newsletter"),
    ];
    const groups = visibleGroups(tabs, "", settings);
    expect(groups.map((g) => g.kind)).toEqual(["duplicate"]);
    expect(groups[0]!.label).toBe("a.com/x");
  });

  test("a filter hides the sets nothing in it matches", () => {
    const tabs = [
      copy(1, "https://a.com/keep", { title: "keep me" }),
      copy(2, "https://a.com/keep", { title: "keep me" }),
      copy(3, "https://b.com/other", { title: "other" }),
      copy(4, "https://b.com/other", { title: "other" }),
    ];
    const groups = visibleGroups(tabs, "keep", settings);
    expect(groups.map((g) => g.label)).toEqual(["a.com/keep"]);
  });

  test("a matched set is shown whole, so `keep` never names a copy Dedup closes", () => {
    // Same URL, different titles, and the newest — the real keeper — does not
    // match the filter. Dedup is not filtered, so the set must not be either.
    const tabs = [
      copy(1, "https://a.com/x", { title: "alpha", lastAccessed: 10 }),
      copy(2, "https://a.com/x", { title: "alpha", lastAccessed: 20 }),
      copy(3, "https://a.com/x", { title: "beta", lastAccessed: 99 }),
    ];
    const [set] = visibleGroups(tabs, "alpha", settings);
    expect(set!.kind).toBe("duplicate");
    expect(set!.tabs.map((t) => t.id)).toEqual([3, 1, 2]);
    expect(set!.keeperId).toBe(3);
    expect(extraTabIds([set!])).toEqual([1, 2]);
  });

  test("a single tab matching a filter is still just a tab", () => {
    const tabs = [copy(1, "https://a.com/x", { title: "alpha" }), tab(2, "b.com")];
    const groups = visibleGroups(tabs, "alpha", settings);
    expect(groups.map((g) => g.kind)).toEqual(["domain"]);
  });

  test("extraTabIds counts every copy but the keeper, across sets", () => {
    const tabs = [
      copy(1, "https://a.com/x"),
      copy(2, "https://a.com/x"),
      copy(3, "https://b.com/y"),
      copy(4, "https://b.com/y"),
      copy(5, "https://b.com/y"),
    ];
    const groups = visibleGroups(tabs, "", settings);
    expect(extraTabIds(groups).length).toBe(3);
    // The section and the Dedup button have to agree on the number.
    expect(extraTabIds(groups).length).toBe(computeDedupCount(tabs, settings));
  });
});

function summary(partial: Partial<ClipSelectedTabsResponse> = {}): ClipSelectedTabsResponse {
  return {
    failed: 0,
    obsidianSaved: 0,
    fileSaved: 0,
    zoteroSaved: 0,
    zoteroPdfMissing: 0,
    zoteroExisting: 0,
    ruleClosed: 0,
    closedBatchIds: [],
    failures: [],
    ...partial,
  };
}

function neverDevourFailure(tabId: number) {
  return {
    tabId,
    title: "t",
    url: "https://example.com",
    reason: "never-devour" as const,
  };
}

describe("reopenedText", () => {
  test("says what an Undo put back, and what it could not", () => {
    expect(reopenedText({ restored: 3, failed: 0 })).toBe("Reopened 3");
    expect(reopenedText({ restored: 2, failed: 1 })).toBe("Reopened 2 · 1 could not be reopened");
  });

  test("an Undo of a batch already gone says so rather than 'Reopened 0'", () => {
    expect(reopenedText({ restored: 0, failed: 0 })).toBe("Nothing to reopen — already undone");
  });
});

describe("clipSummary", () => {
  // Pins the wording the Obsidian and Zotero destinations had before the file
  // destination existed: adding a third destination must not restate the first.
  test("Obsidian alone stays a bare count", () => {
    expect(clipSummary(summary({ obsidianSaved: 3 }))).toBe("Clipped 3");
    expect(clipSummary(summary({ obsidianSaved: 3, failed: 2 }))).toBe("Clipped 3, 2 failed");
  });

  test("Zotero is named, alone or alongside Obsidian", () => {
    expect(clipSummary(summary({ zoteroSaved: 3 }))).toBe("Clipped 3 to Zotero");
    expect(clipSummary(summary({ zoteroSaved: 3, obsidianSaved: 1 }))).toBe(
      "Clipped 3 to Zotero, 1 to Obsidian",
    );
  });

  test("an item filed without its PDF is said, since its tab is already closed", () => {
    expect(clipSummary(summary({ zoteroSaved: 3, zoteroPdfMissing: 1, obsidianSaved: 1 }))).toBe(
      "Clipped 3 to Zotero (1 without its PDF), 1 to Obsidian",
    );
  });

  test("a paper already in the library is counted as saved, and said", () => {
    expect(clipSummary(summary({ zoteroSaved: 3, zoteroExisting: 2, zoteroPdfMissing: 1 }))).toBe(
      "Clipped 3 to Zotero (2 already there, 1 without its PDF)",
    );
  });

  test("nothing saved still reads as a count", () => {
    expect(clipSummary(summary())).toBe("Clipped 0");
  });

  test("the file destination is named", () => {
    expect(clipSummary(summary({ fileSaved: 4 }))).toBe("Clipped 4 to files");
    expect(clipSummary(summary({ fileSaved: 4, zoteroSaved: 1 }))).toBe(
      "Clipped 1 to Zotero, 4 to files",
    );
  });

  test("rule-driven outcomes are named apart from failures", () => {
    expect(clipSummary(summary({ obsidianSaved: 2, ruleClosed: 3 }))).toBe(
      "Clipped 2, closed 3 by rule",
    );
    expect(
      clipSummary(summary({ obsidianSaved: 2, failed: 1, failures: [neverDevourFailure(1)] })),
    ).toBe("Clipped 2, 1 kept by rule");
    expect(
      clipSummary(
        summary({
          obsidianSaved: 2,
          ruleClosed: 1,
          failed: 2,
          failures: [
            neverDevourFailure(1),
            { tabId: 2, title: "t", url: "u", reason: "extract-failed" as const },
          ],
        }),
      ),
    ).toBe("Clipped 2, closed 1 by rule, 1 kept by rule, 1 failed");
  });
});

describe("the clip filter", () => {
  const clipped = (id: number, host: string): PopupTab =>
    tab(id, host, { clipped: { at: 1, destination: "obsidian" } });

  test("narrows to remembered pages, or to the ones with no record", () => {
    const tabs = [clipped(1, "a.com"), tab(2, "b.com")];
    expect(
      visibleGroups(tabs, "", settings, null, "all").flatMap((g) => g.tabs.map((t) => t.id)),
    ).toEqual([1, 2]);
    expect(
      visibleGroups(tabs, "", settings, null, "clipped").flatMap((g) => g.tabs.map((t) => t.id)),
    ).toEqual([1]);
    expect(
      visibleGroups(tabs, "", settings, null, "unclipped").flatMap((g) => g.tabs.map((t) => t.id)),
    ).toEqual([2]);
  });

  // Same rule the text filter follows: a duplicate set is found across the whole
  // scope and shown whole, so the `keep` pill never lands on a copy Dedup would
  // close. A set with one clipped copy would otherwise split in half.
  test("shows a duplicate set whole when one copy matches", () => {
    const tabs = [
      copy(1, "https://a.com/x", { clipped: { at: 1, destination: "file", verifiedAt: 1 } }),
      copy(2, "https://a.com/x"),
    ];
    const groups = visibleGroups(tabs, "", settings, null, "clipped");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe("duplicate");
    expect(groups[0]?.tabs.map((t) => t.id).sort()).toEqual([1, 2]);
  });

  test("combines with the text filter rather than replacing it", () => {
    const tabs = [clipped(1, "a.com"), clipped(2, "b.com"), tab(3, "a.com")];
    const groups = visibleGroups(tabs, "a.com", settings, null, "clipped");
    expect(groups.flatMap((g) => g.tabs.map((t) => t.id))).toEqual([1]);
  });

  test("Look keeps a duplicate set whole, so `keep` is still the copy Dedup keeps", () => {
    const tabs = [
      tab(1, "a.com", { url: "https://a.com/x", lastAccessed: 1 }),
      tab(2, "a.com", { url: "https://a.com/x", lastAccessed: 2 }),
      tab(3, "a.com", { url: "https://a.com/x", lastAccessed: 3, pinned: true }),
      tab(4, "a.com"),
    ];
    const groups = visibleGroups(tabs, "", settings, null, "all", undefined, new Set([1, 2]));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.tabs.map((t) => t.id).sort()).toEqual([1, 2, 3]);
    expect(groups[0]?.keeperId).toBe(3);
  });
});

describe("the clip mark", () => {
  const CLIPPED_AT = Date.parse("2026-03-12T10:00:00Z");
  const entry = (state: "launched" | "verified"): ClipMemoryEntry => ({
    at: CLIPPED_AT,
    destination: "obsidian",
    ...(state === "verified" ? { verifiedAt: CLIPPED_AT } : {}),
  });

  // The whole naming constraint in one assertion: the extension can say a page
  // was clipped and never that it is in the vault, because a refused
  // obsidian:// launch is indistinguishable from a taken one.
  test("says clipped, never vault", () => {
    for (const state of ["launched", "verified"] as const) {
      expect(clipMarkLabel(entry(state))).toStartWith("clipped");
      expect(clipMarkTitle(entry(state)).toLowerCase()).not.toInclude("vault");
    }
  });

  test("distinguishes the two states in the pill and in the hover text", () => {
    expect(clipMarkLabel(entry("launched"))).not.toBe(clipMarkLabel(entry("verified")));
    expect(clipMarkTitle(entry("launched"))).toInclude("nothing could confirm");
    expect(clipMarkTitle(entry("verified"))).toInclude("seen on disk");
  });

  // The failure this shape exists to prevent: a page verified as a file in
  // March, re-clipped to Obsidian today, must not report that an Obsidian note
  // was seen today. Nothing looked today, and nothing ever looked in Obsidian.
  test("never attributes an old sighting to a newer clip", () => {
    const title = clipMarkTitle({
      at: Date.parse("2026-08-20T10:00:00Z"),
      destination: "obsidian",
      verifiedAt: Date.parse("2026-03-12T10:00:00Z"),
    });
    expect(title).toInclude("Clipped to Obsidian on Aug 20, 2026");
    expect(title).toInclude("seen on disk on Mar 12, 2026");
    expect(title).not.toInclude("seen on disk then");
  });

  // Neither state is a claim about disk *now*: notes get moved and deleted.
  test("both states disclaim the present", () => {
    for (const state of ["launched", "verified"] as const) {
      expect(clipMarkTitle(entry(state))).toInclude("moved or deleted since");
    }
  });
});

describe("railThumb", () => {
  /** A 600px band over a list four screens tall. */
  function metrics(overrides: Partial<RailMetrics> = {}): RailMetrics {
    return { track: 600, clientHeight: 800, scrollHeight: 3200, scrollTop: 0, ...overrides };
  }

  test("thumb is proportional to how much of the list is on screen", () => {
    expect(railThumb(metrics())).toEqual({ height: 150, offset: 0 });
  });

  test("offset runs the thumb's own travel, not the track", () => {
    const range = 3200 - 800;
    expect(railThumb(metrics({ scrollTop: range }))?.offset).toBe(600 - 150);
    expect(railThumb(metrics({ scrollTop: range / 2 }))?.offset).toBe(Math.round((600 - 150) / 2));
  });

  // A thumb sized honestly on a 5000-tab list is a couple of pixels tall.
  test("a very long list still gets a grabbable thumb", () => {
    const thumb = railThumb(metrics({ scrollHeight: 400_000 }));
    expect(thumb?.height).toBe(RAIL_MIN_THUMB);
    expect(railThumb(metrics({ scrollHeight: 400_000, scrollTop: 399_200 }))?.offset).toBe(
      600 - RAIL_MIN_THUMB,
    );
  });

  // Nothing to scroll means no rail at all: a full-length thumb reads as stuck.
  test("nothing to scroll answers null", () => {
    expect(railThumb(metrics({ scrollHeight: 800 }))).toBeNull();
    expect(railThumb(metrics({ scrollHeight: 801 }))).toBeNull();
    expect(railThumb(metrics({ track: 0 }))).toBeNull();
  });

  // Gecko's elastic overscroll reports a scrollTop past the end mid-bounce.
  test("overscroll cannot push the thumb off either end", () => {
    expect(railThumb(metrics({ scrollTop: -120 }))?.offset).toBe(0);
    expect(railThumb(metrics({ scrollTop: 99_999 }))?.offset).toBe(600 - 150);
  });
});

describe("railScrollTop", () => {
  function metrics(overrides: Partial<RailMetrics> = {}): RailMetrics {
    return { track: 600, clientHeight: 800, scrollHeight: 3200, scrollTop: 0, ...overrides };
  }

  test("dragging the thumb the length of its travel reaches the end", () => {
    expect(railScrollTop(metrics(), 150, 600 - 150)).toBe(2400);
    expect(railScrollTop(metrics(), 150, 0)).toBe(0);
  });

  // The clamp to RAIL_MIN_THUMB makes the mapping non-proportional, so a drag
  // has to divide by the thumb's real travel or it undershoots the end.
  test("a clamped thumb still reaches the end of a long list", () => {
    const m = metrics({ scrollHeight: 400_000 });
    expect(railScrollTop(m, RAIL_MIN_THUMB, 600 - RAIL_MIN_THUMB)).toBe(399_200);
  });

  test("a drag past either end of the track clamps", () => {
    expect(railScrollTop(metrics(), 150, -500)).toBe(0);
    expect(railScrollTop(metrics(), 150, 9999)).toBe(2400);
  });

  test("an unscrollable list stays at the top", () => {
    expect(railScrollTop(metrics({ scrollHeight: 800 }), 600, 300)).toBe(0);
  });
});

describe("wheelPixels", () => {
  test("a pixel delta passes through", () => {
    expect(wheelPixels(120, 0, 800)).toBe(120);
    expect(wheelPixels(-40.5, 0, 800)).toBe(-40.5);
  });

  // Gecko reports a mouse wheel in lines; forwarding the raw number there
  // scrolls three pixels a notch and reads as a broken scrollbar.
  test("a line delta becomes pixels", () => {
    expect(wheelPixels(3, 1, 800)).toBe(3 * WHEEL_LINE_HEIGHT);
    expect(wheelPixels(-1, 1, 800)).toBe(-WHEEL_LINE_HEIGHT);
  });

  test("a page delta is a viewport each", () => {
    expect(wheelPixels(1, 2, 800)).toBe(800);
    expect(wheelPixels(-2, 2, 640)).toBe(-1280);
  });
});

describe("createCoalescer", () => {
  function clock() {
    let now = 0;
    let timers: { at: number; fn: () => void }[] = [];
    const schedule = (fn: () => void, ms: number) => {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    };
    const advance = (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        timers = timers.filter((t) => t !== next);
        next.fn();
      }
      now = end;
    };
    return { schedule, advance };
  }
  const opts = { quietMs: 250, ceilingMs: 1000 };

  test("a burst runs once, a quiet period after its last poke", () => {
    const { schedule, advance } = clock();
    let runs = 0;
    const { poke } = createCoalescer(() => runs++, opts, schedule);
    for (let i = 0; i < 180; i++) poke();
    advance(249);
    expect(runs).toBe(0);
    advance(1);
    expect(runs).toBe(1);
    advance(5000);
    expect(runs).toBe(1);
  });

  test("a burst that never goes quiet still runs at the ceiling", () => {
    const { schedule, advance } = clock();
    let runs = 0;
    const { poke } = createCoalescer(() => runs++, opts, schedule);
    for (let t = 0; t < 2500; t += 100) {
      poke();
      advance(100);
    }
    expect(runs).toBe(2);
  });

  test("a poke after a run starts a new burst", () => {
    const { schedule, advance } = clock();
    let runs = 0;
    const { poke } = createCoalescer(() => runs++, opts, schedule);
    poke();
    advance(250);
    poke();
    advance(250);
    expect(runs).toBe(2);
  });
});

describe("createPressGate", () => {
  function manual() {
    const tasks: (() => void)[] = [];
    const gate = createPressGate((fn) => tasks.push(fn));
    const flush = () => {
      for (const fn of tasks.splice(0)) fn();
    };
    return { gate, flush, tasks };
  }

  test("runs at once when no pointer is down", () => {
    const { gate, tasks } = manual();
    const ran: string[] = [];
    gate.run(() => ran.push("a"));
    expect(ran).toEqual(["a"]);
    expect(tasks).toHaveLength(0);
  });

  test("holds work during a press and runs it in order a task after the release", () => {
    const { gate, flush } = manual();
    const ran: string[] = [];
    gate.press();
    gate.run(() => ran.push("drop row"));
    gate.run(() => ran.push("rebuild"));
    expect(ran).toEqual([]);
    gate.release();
    // Not inside the release itself: the release's click must dispatch first.
    expect(ran).toEqual([]);
    flush();
    expect(ran).toEqual(["drop row", "rebuild"]);
  });

  test("a press that beats the scheduled task holds the work again", () => {
    const { gate, flush } = manual();
    const ran: string[] = [];
    gate.press();
    gate.run(() => ran.push("a"));
    gate.release();
    gate.press();
    gate.run(() => ran.push("b"));
    flush();
    expect(ran).toEqual([]);
    gate.release();
    flush();
    expect(ran).toEqual(["a", "b"]);
  });

  test("a release with nothing held schedules nothing", () => {
    const { gate, tasks } = manual();
    gate.press();
    gate.release();
    expect(tasks).toHaveLength(0);
  });
});

describe("clock times", () => {
  // Local wall-clock times, so the expected strings do not depend on the zone.
  const at = (h: number, m: number) => new Date(2026, 11, 12, h, m).getTime();

  test("no leading zero on the hour", () => {
    expect(clockTime(at(9, 16), "en-US")).toMatch(/^9:16\sAM$/u);
    expect(clockTime(at(21, 5), "en-US")).toMatch(/^9:05\sPM$/u);
  });

  test("a range says its day-half once when both ends share it", () => {
    const plain = (s: string) => s.replace(/\s/gu, " ");
    expect(plain(clockRange(at(16, 46), at(20, 53), "en-US"))).toBe("4:46–8:53 PM");
    expect(plain(clockRange(at(11, 30), at(13, 0), "en-US"))).toBe("11:30 AM–1:00 PM");
    expect(plain(clockRange(at(9, 0), at(9, 0), "en-US"))).toBe("9:00 AM");
    expect(clockRange(at(9, 0), at(17, 30), "en-GB")).toBe("9:00–17:30");
  });
});

describe("listCommand", () => {
  const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey", boolean>> = {}) =>
    listCommand({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });

  test("maps the keys both tab lists share", () => {
    expect(key("j")).toBe("next");
    expect(key("ArrowUp")).toBe("prev");
    expect(key("J")).toBe("next-group");
    expect(key(" ")).toBe("toggle");
    expect(key("Enter")).toBe("show");
    expect(key("d")).toBe("devour");
    expect(key("D")).toBe("dedup");
    expect(key("x")).toBe("close");
    expect(key("Escape")).toBe("clear");
    expect(key("/")).toBe("filter");
  });

  test("leaves modified keys and unbound keys to the browser", () => {
    expect(key("d", { metaKey: true })).toBeNull();
    expect(key("x", { ctrlKey: true })).toBeNull();
    expect(key("q")).toBeNull();
  });
});

describe("devourTitle", () => {
  test("names the destination the setting chose", () => {
    expect(devourTitle({ ...settings, obsidianVault: "Notes" })).toBe(
      "Clip the selected tabs to Obsidian (Notes) and close them (d).",
    );
    expect(devourTitle({ ...settings, clipDestination: "file" })).toContain(
      "markdown files in your download folder",
    );
  });

  test("asks for a destination when there is none", () => {
    expect(devourTitle({ ...settings, obsidianVault: "" })).toBe(
      "Set a vault in Settings to Devour",
    );
    expect(devourTitle(null)).toBe("Set a vault in Settings to Devour");
  });

  test("never claims the clip reached the vault", () => {
    expect(devourTitle({ ...settings, obsidianVault: "Notes" })).not.toContain("in your vault");
  });
});

describe("reasonLabel", () => {
  test("every failure names something the user can do", () => {
    expect(reasonLabel("vault-missing")).toBe("No vault — set one in Settings");
    expect(reasonLabel("thin-content")).toContain("Retry");
    expect(reasonLabel("trigger-failed")).toContain("running");
  });
});

describe("breakableSegments", () => {
  test("cuts after separators and joins back to the input", () => {
    const text = "Vault / Inbox / Confluence.md";
    expect(breakableSegments(text).join("")).toBe(text);
    expect(breakableSegments("a/b.c")).toEqual(["a/", "b.", "c"]);
    expect(breakableSegments("")).toEqual([]);
  });
});
