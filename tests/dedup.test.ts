import { describe, test, expect } from "bun:test";
import {
  duplicateKeepers,
  groupDuplicates,
  pickKeeper,
  zenMirrorCopies,
  zenStandIns,
  type Tab,
} from "../src/dedup.js";

function makeTab(partial: Partial<Tab>): Tab {
  return partial as Tab;
}

describe("groupDuplicates", () => {
  test("returns [] for empty input", () => {
    expect(groupDuplicates([], {})).toEqual([]);
  });

  test("returns [] when no duplicates exist", () => {
    const tabs = [
      makeTab({ id: 1, url: "https://example.com/a" }),
      makeTab({ id: 2, url: "https://example.com/b" }),
    ];
    expect(groupDuplicates(tabs, {})).toEqual([]);
  });

  test("returns [] for a single tab", () => {
    const tabs = [makeTab({ id: 1, url: "https://example.com/a" })];
    expect(groupDuplicates(tabs, {})).toEqual([]);
  });

  test("skips tabs whose URL normalizes to null", () => {
    const tabs = [
      makeTab({ id: 1, url: undefined }),
      makeTab({ id: 2, url: "not a url" }),
      makeTab({ id: 3, url: "https://example.com/a" }),
    ];
    expect(groupDuplicates(tabs, {})).toEqual([]);
  });

  test("never groups non-web URLs, such as Zen's synced-window stand-ins", () => {
    const tabs = [
      makeTab({ id: 1, url: "about:blank", discarded: true }),
      makeTab({ id: 2, url: "about:blank", discarded: true }),
      makeTab({ id: 3, url: "about:newtab" }),
      makeTab({ id: 4, url: "about:newtab" }),
      makeTab({ id: 5, url: "file:///tmp/a.pdf" }),
      makeTab({ id: 6, url: "file:///tmp/a.pdf" }),
    ];
    expect(groupDuplicates(tabs, {})).toEqual([]);
  });

  test("groups two tabs with the same canonical URL", () => {
    const t1 = makeTab({ id: 1, url: "https://example.com/a" });
    const t2 = makeTab({ id: 2, url: "https://www.example.com/a/" });
    const groups = groupDuplicates([t1, t2], {});
    expect(groups.length).toBe(1);
    expect(groups[0]!.key).toBe("example.com/a");
    expect(groups[0]!.tabs.map((t) => t.id)).toEqual([1, 2]);
  });

  test("groups tabs even when differing tracking params are present", () => {
    const t1 = makeTab({ id: 1, url: "https://example.com/p?utm_source=hn" });
    const t2 = makeTab({ id: 2, url: "https://example.com/p?fbclid=xyz" });
    const groups = groupDuplicates([t1, t2], {});
    expect(groups.length).toBe(1);
    expect(groups[0]!.tabs.length).toBe(2);
  });

  test("groups across reordered query parameters", () => {
    const t1 = makeTab({ id: 1, url: "https://example.com/p?a=1&b=2" });
    const t2 = makeTab({ id: 2, url: "https://example.com/p?b=2&a=1" });
    const groups = groupDuplicates([t1, t2], {});
    expect(groups.length).toBe(1);
  });

  test("respects stripFragment: false to split otherwise-equal URLs", () => {
    const t1 = makeTab({ id: 1, url: "https://example.com/p#one" });
    const t2 = makeTab({ id: 2, url: "https://example.com/p#two" });
    expect(groupDuplicates([t1, t2], {})).toHaveLength(1);
    expect(groupDuplicates([t1, t2], { stripFragment: false })).toEqual([]);
  });

  test("returns multiple disjoint groups", () => {
    const tabs = [
      makeTab({ id: 1, url: "https://example.com/a" }),
      makeTab({ id: 2, url: "https://example.com/a" }),
      makeTab({ id: 3, url: "https://example.com/b" }),
      makeTab({ id: 4, url: "https://example.com/b" }),
      makeTab({ id: 5, url: "https://example.com/c" }),
    ];
    const groups = groupDuplicates(tabs, {});
    expect(groups.length).toBe(2);
    const keys = groups.map((g) => g.key).sort();
    expect(keys).toEqual(["example.com/a", "example.com/b"]);
  });

  test("does not include groups of size 1 alongside duplicates", () => {
    const tabs = [
      makeTab({ id: 1, url: "https://example.com/a" }),
      makeTab({ id: 2, url: "https://example.com/a" }),
      makeTab({ id: 3, url: "https://example.com/unique" }),
    ];
    const groups = groupDuplicates(tabs, {});
    expect(groups.length).toBe(1);
    expect(groups[0]!.tabs.map((t) => t.id)).toEqual([1, 2]);
  });
});

/**
 * One measured tab: `name` is the `?zcopy=` page a copy reports (`blank` for
 * `about:blank`, `ext` for the options page), and `title` is its tab title.
 */
function zen(
  id: number,
  windowId: number,
  index: number,
  name: string,
  title: string,
  lastAccessed: number,
  discarded: boolean,
  { pinned = false, groupId = -1, active = false } = {},
): Tab {
  const url =
    name === "blank"
      ? "about:blank"
      : name === "ext"
        ? "moz-extension://uuid/options/options.html"
        : `https://example.com/?zcopy=${name}`;
  return {
    id,
    windowId,
    index,
    url,
    title,
    lastAccessed,
    discarded,
    pinned,
    groupId,
    active,
  } as Tab;
}

const G = { groupId: 1792573549272089 };

/**
 * Zen 1.23.3b, two synced windows, as `browser.tabs.query({ hidden: false })`
 * listed them (#117, 2026-10-21 run 3, fields as measured; the local test
 * server's origin is spelled example.com here). Window 17 holds most pages;
 * window 65 holds P2N, P6, P7 and D3. Copies of a page share an index and
 * nothing else reliably: ESS, PIN, P5 and D2 were navigated in window 17 and
 * their window-65 copies still report the old address (ids 14, 15, 17, 16), and
 * P2 moved to window 65 and then navigated, leaving id 4 on P2 with P2N's title.
 * Id 30 is P2 opened again. The only real duplicate is D (id 11) and D3 (id 28).
 */
const ZEN_SYNCED: Tab[] = [
  zen(10, 17, 0, "ESSN", "Page ESSN", 1792573544920, false, { pinned: true }),
  zen(9, 17, 1, "PINN", "Page PINN", 1792573544910, false, { pinned: true }),
  zen(30, 17, 3, "P2", "Page P2", 1792573597462, false),
  zen(29, 17, 4, "blank", "about:blank", 1792573580848, true),
  zen(27, 17, 5, "blank", "about:blank", 1792573580832, true),
  zen(12, 17, 6, "D2N", "Page D2N", 1792573544958, false),
  zen(4, 17, 7, "P2", "Page P2N", 1792573544832, false),
  zen(2, 17, 8, "ext", "Tabglutton — Settings", 1792573601483, false, { active: true }),
  zen(1, 17, 9, "blank", "New Tab", 1792573535396, false),
  zen(5, 17, 10, "P3", "Page P3", 1792573544838, false),
  zen(11, 17, 11, "D", "Page D", 1792573544932, false),
  zen(7, 17, 12, "P5N", "Page P5N", 1792573544890, false, G),
  zen(8, 17, 13, "blank", "Page P6", 1792573544899, false, G),
  zen(3, 17, 14, "P1", "Page P1", 1792573544819, true, G),
  zen(6, 17, 15, "P4", "Page P4", 1792573544850, true, G),
  zen(14, 65, 0, "ESS", "Page ESS", 1792573544920, true, { pinned: true }),
  zen(15, 65, 1, "PIN", "Page PIN", 1792573544910, true, { pinned: true }),
  zen(31, 65, 3, "blank", "about:blank", 1792573597467, true),
  zen(28, 65, 4, "D", "Page D", 1792573580843, false),
  zen(26, 65, 5, "P7", "Page P7", 1792573580827, false),
  zen(16, 65, 6, "D", "Page D", 1792573544958, true),
  zen(20, 65, 7, "P2N", "Page P2N", 1792573575800, false),
  zen(21, 65, 8, "ext", "Tabglutton — Settings", 1792573551532, true),
  zen(22, 65, 9, "blank", "about:blank", 1792573535396, true),
  zen(24, 65, 10, "blank", "Page P3", 1792573544838, true),
  zen(23, 65, 11, "blank", "Page D", 1792573544932, true),
  zen(17, 65, 12, "P5", "Page P5", 1792573544890, true, G),
  zen(18, 65, 13, "P6", "Page P6", 1792573601483, false, { ...G, active: true }),
  zen(25, 65, 14, "blank", "Page P1", 1792573544819, true, G),
  zen(19, 65, 15, "P4", "Page P4", 1792573544850, false, G),
];

/** What Dedup would close: every tab of a set but its keeper. */
function closes<T extends Tab>(groups: { tabs: T[] }[]): number[] {
  return groups
    .flatMap((g) => g.tabs.filter((t) => t.id !== pickKeeper(g.tabs, {}).id).map((t) => t.id!))
    .sort((a, b) => a - b);
}

describe("groupDuplicates with Zen's synced windows", () => {
  test("without the synced listing, the measured copies make duplicates of pages that have none", () => {
    // The pre-fix behaviour, kept for Firefox. Beside D's extra (11) it closes
    // P2N, D2N and P4 through their copies (4, 16, 19): the three pages lost in
    // the measured press.
    expect(closes(groupDuplicates(ZEN_SYNCED, {}))).toEqual([4, 11, 16, 19]);
  });

  test("closes only the real duplicate, one tab for the page", () => {
    const groups = groupDuplicates(ZEN_SYNCED, {}, ZEN_SYNCED);
    expect(groups.map((g) => g.key)).toEqual(["example.com/?zcopy=D"]);
    expect(groups[0]!.tabs.map((t) => t.id)).toEqual([11, 28]);
    expect(closes(groups)).toEqual([11]);
  });

  test("a current-window scope still sees the stale copies through the other window", () => {
    const window17 = ZEN_SYNCED.filter((t) => t.windowId === 17);
    // Window 17 alone holds P2 (id 30) and P2N's copy still saying P2 (id 4).
    expect(closes(groupDuplicates(window17, {}))).toEqual([4]);
    expect(groupDuplicates(window17, {}, ZEN_SYNCED)).toEqual([]);
  });

  test("after a session restore every copy reports its page, and only RD's extra page closes", () => {
    // Measured: both windows restored with every copy discarded on its real
    // address and equal lastAccessed. RD is open twice in each window.
    const page = (index: number, name: string, lastAccessed: number, pinned = false) => [
      zen(100 + index, 3, index, name, `Page ${name}`, lastAccessed, true, { pinned }),
      zen(200 + index, 9, index, name, `Page ${name}`, lastAccessed, true, { pinned }),
    ];
    const restored = [
      ...page(0, "RP", 1792574234762, true),
      ...page(4, "RD", 1792574216581),
      ...page(5, "RD", 1792574216571),
      ...page(6, "R4", 1792574216524),
      ...page(7, "R3", 1792574230058),
      ...page(8, "R2", 1792574216509),
      ...page(9, "R1", 1792574216499),
    ];
    // Pre-fix: one copy of every page, and a copy of RD's keeper with its extra.
    expect(closes(groupDuplicates(restored, {}))).toEqual([105, 200, 204, 205, 206, 207, 208, 209]);
    expect(closes(groupDuplicates(restored, {}, restored))).toEqual([105]);
  });

  test("of a real duplicate's four synced tabs, any single one is a correct close", () => {
    // Measured (3 runs each): closing any one leaves one D page; closing a copy
    // of each page (293 and 296) leaves none. Pre-fix Dedup closes three
    // tabs, 295 among them, a copy of its own keeper; now it names one.
    const four = [
      zen(293, 17, 1, "D", "Page D", 1792575541454, true),
      zen(292, 17, 2, "D", "Page D", 1792575541449, true),
      zen(295, 891, 1, "D", "Page D", 1792575541454, true),
      zen(296, 891, 2, "D", "Page D", 1792575541449, true),
    ];
    expect(closes(groupDuplicates(four, {}))).toEqual([292, 295, 296]);
    expect(closes(groupDuplicates(four, {}, four))).toEqual([292]);
  });

  test("a page that left the web disagrees with its stale copy, so it is never closed", () => {
    // Window 1's tab navigated from P1 to an about: page; window 2's copy of it
    // still says P1, and P1 is open again at index 3. Only an about:blank
    // stand-in is ignored, so the about: address leaves index 2 out.
    const tabs = [
      makeTab({ id: 1, windowId: 1, index: 2, url: "about:addons", lastAccessed: 9 }),
      makeTab({
        id: 2,
        windowId: 2,
        index: 2,
        url: "https://example.com/?zcopy=P1",
        lastAccessed: 9,
      }),
      makeTab({
        id: 3,
        windowId: 1,
        index: 3,
        url: "https://example.com/?zcopy=P1",
        lastAccessed: 5,
      }),
      makeTab({ id: 4, windowId: 2, index: 3, url: "about:blank", lastAccessed: 5 }),
    ];
    expect(closes(groupDuplicates(tabs, {}))).toEqual([3]);
    expect(groupDuplicates(tabs, {}, tabs)).toEqual([]);
  });

  test("an unsynced window paired by position only hides duplicates", () => {
    // Zen opens a link sent to a new window unsynced, so its tabs are not
    // copies; pairing them by index is the mistake the rule allows.
    const tabs = [
      makeTab({ id: 1, windowId: 1, index: 0, url: "https://example.com/a" }),
      makeTab({ id: 2, windowId: 1, index: 1, url: "https://example.com/a" }),
      makeTab({ id: 3, windowId: 2, index: 0, url: "https://example.com/b" }),
      makeTab({ id: 4, windowId: 2, index: 5, url: "https://example.com/c" }),
      makeTab({ id: 5, windowId: 1, index: 5, url: "https://example.com/c" }),
    ];
    // Index 0 now holds a and b, so a's first tab is left out; index 5's two
    // c tabs read as one page. Nothing closes, and nothing closes wrongly.
    expect(groupDuplicates(tabs, {})).toHaveLength(2);
    expect(groupDuplicates(tabs, {}, tabs)).toEqual([]);
  });
});

describe("pickKeeper", () => {
  test("returns the only tab when given one", () => {
    const only = makeTab({ id: 1, url: "https://example.com/a" });
    expect(pickKeeper([only], {})).toBe(only);
  });

  test("picks the tab with the highest lastAccessed", () => {
    const a = makeTab({ id: 1, lastAccessed: 100 });
    const b = makeTab({ id: 2, lastAccessed: 500 });
    const c = makeTab({ id: 3, lastAccessed: 300 });
    expect(pickKeeper([a, b, c], {})).toBe(b);
  });

  test("treats missing lastAccessed as 0", () => {
    const a = makeTab({ id: 1 });
    const b = makeTab({ id: 2, lastAccessed: 1 });
    expect(pickKeeper([a, b], {})).toBe(b);
  });

  test("a pinned copy survives a loose copy used since (#92)", () => {
    const pinned = makeTab({
      id: 1,
      url: "https://mail.example.com/",
      lastAccessed: 1000,
      pinned: true,
    });
    const loose = makeTab({ id: 2, url: "https://mail.example.com/", lastAccessed: 2000 });
    const [set] = groupDuplicates([pinned, loose], {});
    expect(pickKeeper(set!.tabs, {})).toBe(pinned);
  });

  test("the active copy survives one used more recently", () => {
    const active = makeTab({ id: 1, lastAccessed: 100, active: true });
    const fresh = makeTab({ id: 2, lastAccessed: 999 });
    expect(pickKeeper([fresh, active], {})).toBe(active);
  });

  test("pinned outranks active", () => {
    const active = makeTab({ id: 1, lastAccessed: 999, active: true });
    const pinned = makeTab({ id: 2, lastAccessed: 1, pinned: true });
    expect(pickKeeper([active, pinned], {})).toBe(pinned);
  });

  test("the clean copy survives a tracked copy used since (#92)", () => {
    const clean = makeTab({ id: 1, url: "https://a.example.com/post", lastAccessed: 1000 });
    const tracked = makeTab({
      id: 2,
      url: "https://a.example.com/post?utm_source=x",
      lastAccessed: 2000,
    });
    const [set] = groupDuplicates([clean, tracked], {});
    expect(pickKeeper(set!.tabs, {})).toBe(clean);
  });

  test("a user's own strip params count as tracking", () => {
    const clean = makeTab({ id: 1, url: "https://a.com/x", lastAccessed: 1 });
    const tagged = makeTab({ id: 2, url: "https://a.com/x?from=feed", lastAccessed: 9 });
    expect(pickKeeper([clean, tagged], {})).toBe(tagged);
    expect(pickKeeper([clean, tagged], { extraStripParams: ["from"] })).toBe(clean);
  });

  test("an active tracked copy still outranks a clean background one", () => {
    const clean = makeTab({ id: 1, url: "https://a.com/x", lastAccessed: 1 });
    const tracked = makeTab({ id: 2, url: "https://a.com/x?utm_medium=e", active: true });
    expect(pickKeeper([clean, tracked], {})).toBe(tracked);
  });

  test("deterministic across input order for identical inputs", () => {
    const a = makeTab({ id: 1, lastAccessed: 100 });
    const b = makeTab({ id: 2, lastAccessed: 100 });
    const c = makeTab({ id: 3, lastAccessed: 100 });
    expect(pickKeeper([a, b, c], {})).toBe(a);
    expect(pickKeeper([c, b, a], {})).toBe(c);
  });
});

describe("zenStandIns", () => {
  test("finds every blank copy whose page another window shows, in the measured windows", () => {
    // 8, 23, 24, 25, 27, 29 and 31 read about:blank while window 17 or 65
    // shows their page at the same index; 8 is not even discarded. The new
    // tab at index 9 is blank in both windows, so neither copy is flagged.
    expect([...zenStandIns(ZEN_SYNCED)].sort((a, b) => a - b)).toEqual([8, 23, 24, 25, 27, 29, 31]);
  });

  test("a blank tab alone at its index is the user's own", () => {
    const tabs = [
      makeTab({ id: 1, windowId: 1, index: 0, url: "about:blank", discarded: true }),
      makeTab({ id: 2, windowId: 1, index: 1, url: "https://a.com/" }),
      makeTab({ id: 3, windowId: 2, index: 1, url: "about:blank" }),
    ];
    expect([...zenStandIns(tabs)]).toEqual([3]);
  });

  test("a page in the same window does not make a blank tab a stand-in", () => {
    const tabs = [
      makeTab({ id: 1, windowId: 1, index: 0, url: "about:blank" }),
      makeTab({ id: 2, windowId: 1, index: 0, url: "https://a.com/" }),
    ];
    expect(zenStandIns(tabs).size).toBe(0);
  });
});

describe("zenMirrorCopies", () => {
  test("lists a page once when its copies agree, and leaves every disagreeing index whole", () => {
    // Only P4 (index 15) has two copies on one address: 6 discarded in window
    // 17, 19 loaded in window 65, so 19 is listed. ESS, PIN, D2, P2 and P5 have
    // a copy on an old address, so both copies stay; the settings page is not
    // a web page; blank copies are stand-ins, not mirrors.
    expect([...zenMirrorCopies(ZEN_SYNCED, {})]).toEqual([6]);
  });

  test("after a session restore every page is listed once", () => {
    const restored = [0, 4, 5, 6].flatMap((index) => [
      zen(100 + index, 3, index, `R${index}`, `Page ${index}`, 1792574216581, true),
      zen(200 + index, 9, index, `R${index}`, `Page ${index}`, 1792574216581, true),
    ]);
    // Every copy discarded with equal lastAccessed: the first window's stays.
    expect([...zenMirrorCopies(restored, {})].sort((a, b) => a - b)).toEqual([200, 204, 205, 206]);
  });

  test("keeps the active copy, then a loaded one, then the most recent", () => {
    const at = (id: number, windowId: number, extra: Partial<Tab>) =>
      makeTab({ id, windowId, index: 0, url: "https://a.com/x", ...extra });
    expect([
      ...zenMirrorCopies([at(1, 1, { lastAccessed: 9 }), at(2, 2, { active: true })], {}),
    ]).toEqual([1]);
    expect([
      ...zenMirrorCopies([at(1, 1, { lastAccessed: 9, discarded: true }), at(2, 2, {})], {}),
    ]).toEqual([1]);
    expect([
      ...zenMirrorCopies([at(1, 1, { lastAccessed: 9 }), at(2, 2, { lastAccessed: 3 })], {}),
    ]).toEqual([2]);
  });

  // The kept copy is what an agent closes, and its URL is what the undo log
  // records: collapsing only agreeing copies is what makes that the page's own.
  test("the copy kept carries the page's address, never a stale one", () => {
    const tabs = [
      makeTab({ id: 1, windowId: 1, index: 2, url: "https://a.com/old", lastAccessed: 9 }),
      makeTab({ id: 2, windowId: 2, index: 2, url: "https://a.com/new", lastAccessed: 1 }),
    ];
    expect(zenMirrorCopies(tabs, {}).size).toBe(0);
  });
});

describe("duplicateKeepers", () => {
  test("maps every duplicate to the copy Dedup keeps, and leaves keepers and singles out", () => {
    const tabs = [
      makeTab({ id: 1, index: 0, url: "https://a.com/x?utm_source=feed", lastAccessed: 9 }),
      makeTab({ id: 2, index: 1, url: "https://a.com/x", lastAccessed: 1 }),
      makeTab({ id: 3, index: 2, url: "https://a.com/x", lastAccessed: 5, pinned: true }),
      makeTab({ id: 4, index: 3, url: "https://b.com/" }),
    ];
    // Pinned outranks the clean address and recency.
    expect([...duplicateKeepers(tabs, {})]).toEqual([
      [1, 3],
      [2, 3],
    ]);
  });

  test("on Zen, names only the real duplicate across the measured windows", () => {
    // Without the synced windows, copies would point at each other.
    expect([...duplicateKeepers(ZEN_SYNCED, {}, ZEN_SYNCED)]).toEqual([[11, 28]]);
  });
});
