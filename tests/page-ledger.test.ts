import { describe, expect, test } from "bun:test";
import {
  applyProvenance,
  chainsOf,
  emptyProvenance,
  GRACE_PERIOD_MS,
  inGrace,
  isFreshOpen,
  lastTouched,
  lookupPage,
  PAGE_RECORD_MAX_AGE_MS,
  parsePageLedger,
  parsePendingOpens,
  PENDING_OPEN_TTL_MS,
  pruneDue,
  RESTORE_SLACK_MS,
  pruneLedger,
  STARTUP_QUIET_MS,
  usedBeforeCreated,
  type PageLedger,
  type ProvenanceEvent,
  type ProvenanceState,
} from "../src/page-ledger.js";

const DAY = 24 * 60 * 60_000;
const FEED = "https://x.com/home";
const POST = "https://example.com/post?utm_source=x";

/** A session that began long before these events, so no open reads as a restore. */
function started(): ProvenanceState {
  return { ...emptyProvenance(), pending: { sessionStart: -STARTUP_QUIET_MS, tabs: {} } };
}

function run(events: Array<[ProvenanceEvent, number]>, from = started()): ProvenanceState {
  return events.reduce((state, [event, now]) => applyProvenance(state, event, {}, now), from);
}

describe("the pending open's lifecycle", () => {
  test("a tab opened from a feed commits at its first web URL, with the opener", () => {
    const state = run([
      [{ type: "created", tabId: 5, openerUrl: FEED }, 1_000],
      [{ type: "committed", tabId: 5, url: "about:blank" }, 1_100],
      [{ type: "committed", tabId: 5, url: POST }, 1_200],
    ]);
    expect(lookupPage(state.ledger, POST, {})).toEqual({
      firstSeen: 1_000,
      openedFrom: "https://x.com/home",
      openerHost: "x.com",
    });
    expect(state.pending.tabs).toEqual({});
  });

  test("a later navigation of the same tab records nothing more", () => {
    const state = run([
      [{ type: "created", tabId: 5 }, 1_000],
      [{ type: "committed", tabId: 5, url: POST }, 1_200],
      [{ type: "committed", tabId: 5, url: "https://other.com/" }, 1_300],
    ]);
    expect(Object.keys(state.ledger.pages)).toEqual(["example.com/post"]);
  });

  test("first write wins: reopening a recorded page keeps its first sighting", () => {
    const state = run([
      [{ type: "created", tabId: 1, openerUrl: FEED }, 1_000],
      [{ type: "committed", tabId: 1, url: POST }, 1_100],
      [{ type: "created", tabId: 2 }, 9_000],
      [{ type: "committed", tabId: 2, url: "https://example.com/post" }, 9_100],
    ]);
    expect(lookupPage(state.ledger, POST, {})?.firstSeen).toBe(1_000);
    expect(state.pending.tabs).toEqual({});
  });

  test("an opener that is not a web page is not recorded", () => {
    const state = run([
      [{ type: "created", tabId: 5, openerUrl: "about:newtab" }, 1_000],
      [{ type: "committed", tabId: 5, url: POST }, 1_100],
    ]);
    expect(lookupPage(state.ledger, POST, {})).toEqual({ firstSeen: 1_000 });
  });

  test("onReplaced carries the open to the new id", () => {
    const state = run([
      [{ type: "created", tabId: 5, openerUrl: FEED }, 1_000],
      [{ type: "replaced", added: 9, removed: 5 }, 1_050],
      [{ type: "committed", tabId: 9, url: POST }, 1_100],
    ]);
    expect(lookupPage(state.ledger, POST, {})?.openedFrom).toBe("https://x.com/home");
  });

  test("a removed tab's open is dropped, and so is one that outlived the TTL", () => {
    const removed = run([
      [{ type: "created", tabId: 5 }, 1_000],
      [{ type: "removed", tabId: 5 }, 1_100],
      [{ type: "committed", tabId: 5, url: POST }, 1_200],
    ]);
    expect(removed.ledger.pages).toEqual({});
    const expired = run([
      [{ type: "created", tabId: 5 }, 1_000],
      [{ type: "committed", tabId: 5, url: POST }, 1_000 + PENDING_OPEN_TTL_MS + 1],
    ]);
    expect(expired.ledger.pages).toEqual({});
    expect(expired.pending.tabs).toEqual({});
  });

  test("a tab never seen created writes nothing: unknown stays unknown", () => {
    const state = run([[{ type: "committed", tabId: 5, url: POST }, 1_000]]);
    expect(state).toEqual(started());
  });

  test("an event that changes nothing returns the same state, so nothing is written", () => {
    const state = started();
    expect(applyProvenance(state, { type: "removed", tabId: 1 }, {}, 0)).toBe(state);
  });
});

describe("the startup guard", () => {
  test("tabs created in a session's first moments are not stamped as opened", () => {
    const state = run(
      [
        [{ type: "wake" }, 50_000],
        [{ type: "created", tabId: 1 }, 50_000 + STARTUP_QUIET_MS - 1],
        [{ type: "created", tabId: 2, discarded: true }, 50_000 + STARTUP_QUIET_MS],
        [{ type: "created", tabId: 3 }, 50_000 + STARTUP_QUIET_MS],
      ],
      emptyProvenance(),
    );
    expect(state.pending.sessionStart).toBe(50_000);
    expect(Object.keys(state.pending.tabs)).toEqual(["3"]);
  });
});

describe("isFreshOpen", () => {
  test("a tab created discarded, or in a session's first moments, is a restore", () => {
    expect(isFreshOpen({}, 100_000, 0)).toBe(true);
    expect(isFreshOpen({ discarded: true }, 100_000, 0)).toBe(false);
    expect(isFreshOpen({}, STARTUP_QUIET_MS - 1, 0)).toBe(false);
  });

  test("a tab that arrives already used is a restore, whenever in the session", () => {
    const now = 100 * DAY;
    expect(isFreshOpen({ lastAccessed: now - 40 * DAY }, now, 0)).toBe(false);
    expect(isFreshOpen({ lastAccessed: now - 5 }, now, 0)).toBe(true);
    expect(isFreshOpen({ lastAccessed: now - RESTORE_SLACK_MS }, now, 0)).toBe(true);
  });
});

describe("usedBeforeCreated", () => {
  test("only a use older than the slack counts; an unknown one says nothing", () => {
    expect(usedBeforeCreated(1_000, 1_000 + RESTORE_SLACK_MS + 1)).toBe(true);
    expect(usedBeforeCreated(1_000, 1_000 + RESTORE_SLACK_MS)).toBe(false);
    expect(usedBeforeCreated(5_000, 1_000)).toBe(false);
    expect(usedBeforeCreated(undefined, 100 * DAY)).toBe(false);
    expect(usedBeforeCreated(0, 100 * DAY)).toBe(false);
  });
});

describe("restored mid-session", () => {
  const now = 100 * DAY;

  test("a tab created carrying a 40-day-old use is not stamped", () => {
    const state = run([
      [{ type: "created", tabId: 7, lastAccessed: now - 40 * DAY }, now],
      [{ type: "committed", tabId: 7, url: POST, lastAccessed: now - 40 * DAY }, now + 100],
    ]);
    expect(state.ledger.pages).toEqual({});
    expect(state.pending.tabs).toEqual({});
  });

  test("a tab restored into after its creation is caught when its URL commits", () => {
    const state = run([
      [{ type: "created", tabId: 7, lastAccessed: now }, now],
      [{ type: "committed", tabId: 7, url: POST, lastAccessed: now - 40 * DAY }, now + 100],
    ]);
    expect(state.ledger.pages).toEqual({});
    expect(state.pending.tabs).toEqual({});
  });

  test("a new background tab, never focused, is stamped at its creation", () => {
    const state = run([
      [{ type: "created", tabId: 7, lastAccessed: now + 6 }, now + 50],
      [{ type: "committed", tabId: 7, url: POST, lastAccessed: now + 6 }, now + 900],
    ]);
    expect(lookupPage(state.ledger, POST, {})).toEqual({ firstSeen: now + 50 });
  });
});

describe("pruneLedger", () => {
  const ledger: PageLedger = {
    pages: {
      "old.com/open": { firstSeen: 0 },
      "old.com/closed": { firstSeen: 0 },
      "new.com/closed": { firstSeen: PAGE_RECORD_MAX_AGE_MS },
    },
  };

  test("drops only records that are old and match no open tab", () => {
    const pruned = pruneLedger(ledger, new Set(["old.com/open"]), PAGE_RECORD_MAX_AGE_MS + 1);
    expect(Object.keys(pruned.pages).sort()).toEqual(["new.com/closed", "old.com/open"]);
    expect(pruned.prunedAt).toBe(PAGE_RECORD_MAX_AGE_MS + 1);
  });

  test("runs at most once a day", () => {
    expect(pruneDue({ pages: {} }, 0)).toBe(true);
    expect(pruneDue({ pages: {}, prunedAt: 0 }, 1_000)).toBe(false);
    expect(pruneDue({ pages: {}, prunedAt: 0 }, GRACE_PERIOD_MS)).toBe(true);
  });
});

describe("parsing what storage holds", () => {
  test("keeps valid records, drops junk, and re-clips an opener", () => {
    const long = `https://x.com/${"a".repeat(400)}`;
    const ledger = parsePageLedger({
      pages: {
        "a.com/": { firstSeen: 5, openedFrom: long, openerHost: "x.com" },
        "b.com/": { firstSeen: "yesterday" },
        "c.com/": null,
      },
      prunedAt: Number.NaN,
    });
    expect(Object.keys(ledger.pages)).toEqual(["a.com/"]);
    expect(ledger.pages["a.com/"]?.openedFrom?.length).toBeLessThanOrEqual(200);
    expect(ledger).not.toHaveProperty("prunedAt");
    expect(parsePageLedger("nonsense")).toEqual({ pages: {} });
  });

  test("pending opens keep only a finite time and a web opener", () => {
    expect(
      parsePendingOpens({
        sessionStart: 7,
        tabs: { "1": { createdAt: 3, openerUrl: "javascript:alert(1)" }, "2": { createdAt: "x" } },
      }),
    ).toEqual({ sessionStart: 7, tabs: { "1": { createdAt: 3 } } });
  });
});

describe("lastTouched and inGrace", () => {
  const now = 100 * GRACE_PERIOD_MS;
  test("the browser's last use wins; the ledger's opening only fills its absence", () => {
    expect(lastTouched({ lastAccessed: now - 40 * DAY, openedAt: now })).toBe(now - 40 * DAY);
    expect(lastTouched({ lastAccessed: now, openedAt: now - 40 * DAY })).toBe(now);
    expect(lastTouched({ openedAt: now - DAY })).toBe(now - DAY);
    expect(lastTouched({ lastAccessed: 0, openedAt: now - DAY })).toBe(now - DAY);
    expect(lastTouched({})).toBeUndefined();
  });

  test("a tab touched within the day is in grace; an old use is not rescued by openedAt", () => {
    expect(inGrace({ lastAccessed: now - 1_000 }, now)).toBe(true);
    expect(inGrace({ openedAt: now - 60_000 }, now)).toBe(true);
    expect(inGrace({ lastAccessed: now - 2 * GRACE_PERIOD_MS, openedAt: now - 60_000 }, now)).toBe(
      false,
    );
    expect(inGrace({ lastAccessed: now - GRACE_PERIOD_MS }, now)).toBe(false);
    expect(inGrace({}, now)).toBe(false);
  });
});

describe("chainsOf", () => {
  const ledger: PageLedger = {
    pages: {
      "example.com/a": { firstSeen: 1, openedFrom: "https://x.com/home" },
      "example.com/b": { firstSeen: 2, openedFrom: "https://x.com/home" },
      "example.com/c": { firstSeen: 3, openedFrom: "https://example.com/a" },
      "example.com/d": { firstSeen: 4, openedFrom: "https://closed.com/" },
    },
  };

  test("a feed and everything opened from it, transitively, is one chain", () => {
    const tabs = [
      { id: 1, url: "https://x.com/home" },
      { id: 2, url: "https://example.com/a" },
      { id: 3, url: "https://example.com/b" },
      { id: 4, url: "https://example.com/c" },
      { id: 5, url: "https://example.com/d" },
    ];
    expect(chainsOf(tabs, ledger, {})).toEqual([{ root: 1, tabs: [1, 2, 3, 4] }]);
  });

  test("a tab whose opener is closed stands alone", () => {
    expect(chainsOf([{ id: 2, url: "https://example.com/a" }], ledger, {})).toEqual([]);
  });

  test("two pages recorded as each other's opener make one chain, not a loop", () => {
    const loop: PageLedger = {
      pages: {
        "a.com/": { firstSeen: 1, openedFrom: "https://b.com/" },
        "b.com/": { firstSeen: 2, openedFrom: "https://a.com/" },
      },
    };
    const chains = chainsOf(
      [
        { id: 1, url: "https://a.com/" },
        { id: 2, url: "https://b.com/" },
      ],
      loop,
      {},
    );
    expect(chains).toHaveLength(1);
    expect(chains[0]?.tabs.sort()).toEqual([1, 2]);
  });
});
