import { describe, expect, test } from "bun:test";
import { createTabExtractor, type ExtractReply, type TabExtractor } from "../src/tab-extract.js";
import { delay } from "../src/serialize.js";

const never = new Promise<never>(() => {});
const LIMITS = { injectableMs: 60, extractMs: 60, concurrency: 3 };
const page: ExtractReply = { ok: true, documentAgeMs: 1 };

/** An extractor over fake tabs: how long each takes to load, then to parse. */
function fakeTabs(
  tab: (tabId: number) => { load?: Promise<unknown>; parseMs?: number },
  limits = LIMITS,
) {
  const started: number[] = [];
  let running = 0;
  let peak = 0;
  // The page global the request id travels through, one per tab.
  const pageGlobal = new Map<number, string>();
  const extractor: TabExtractor = createTabExtractor(
    {
      whenInjectable: (tabId) => tab(tabId).load ?? Promise.resolve(),
      start: async (tabId, requestId) => {
        started.push(tabId);
        pageGlobal.set(tabId, requestId);
        await delay(1);
        const seen = pageGlobal.get(tabId) as string;
        running += 1;
        peak = Math.max(peak, running);
        void delay(tab(tabId).parseMs ?? 1).then(() => {
          running -= 1;
          extractor.deliver(seen, page);
        });
      },
    },
    limits,
  );
  return { extractor, started, peak: () => peak };
}

describe("createTabExtractor()", () => {
  test("two stuck pages among nine fail on their own clock and hold nobody up", async () => {
    // Four stuck pages would fill the pool if waiting for a load took a slot.
    const stuck = new Set([1, 2, 3, 6]);
    const { extractor, started } = fakeTabs((id) => (stuck.has(id) ? { load: never } : {}));
    const settled: number[] = [];
    const replies = await Promise.all(
      Array.from({ length: 9 }, (_, id) =>
        extractor.extract(id).then((reply) => {
          settled.push(id);
          return reply;
        }),
      ),
    );
    expect(replies.map((r) => r.ok)).toEqual(Array.from({ length: 9 }, (_, id) => !stuck.has(id)));
    expect(replies[3].error).toContain("still loading");
    expect(settled.slice(0, 5).some((id) => stuck.has(id))).toBe(false);
    expect(started).not.toContain(3);
  });

  test("the extraction clock starts when the extraction does", async () => {
    // Each parse is well inside its limit; the last waits for two rounds of them.
    const { extractor, peak } = fakeTabs(() => ({ parseMs: 40 }), { ...LIMITS, extractMs: 80 });
    const replies = await Promise.all(Array.from({ length: 9 }, (_, id) => extractor.extract(id)));
    expect(replies.every((r) => r.ok)).toBe(true);
    expect(peak()).toBe(3);
  });

  test("time a page spends loading is not charged to its extraction", async () => {
    const { extractor } = fakeTabs(() => ({ load: delay(50), parseMs: 30 }));
    expect((await extractor.extract(1)).ok).toBe(true);
  });

  test("an extraction that never answers frees its slot", async () => {
    const { extractor } = fakeTabs((id) => ({ parseMs: id === 1 ? 10_000 : 1 }), {
      ...LIMITS,
      concurrency: 1,
    });
    const [hung, next] = await Promise.all([extractor.extract(1), extractor.extract(2)]);
    expect(hung.error).toContain("did not finish being read");
    expect(next.ok).toBe(true);
  });

  test("the caller's deadline covers the wait for a slot, and the abandoned read never runs", async () => {
    const { extractor, started } = fakeTabs(() => ({ parseMs: 50 }), {
      ...LIMITS,
      concurrency: 1,
    });
    const first = extractor.extract(1);
    const second = await extractor.extract(2, Date.now() + 20);
    expect(second.error).toContain("Other tabs were still being read");
    expect((await first).ok).toBe(true);
    await delay(10);
    expect(started).toEqual([1]);
  });

  test("overlapping reads of one tab share an extraction, and a later one is fresh", async () => {
    const { extractor, started } = fakeTabs(() => ({}));
    const replies = await Promise.all([extractor.extract(1), extractor.extract(1)]);
    expect(replies.map((r) => r.ok)).toEqual([true, true]);
    expect(started).toEqual([1]);
    await extractor.extract(1);
    expect(started).toEqual([1, 1]);
  });

  test("joining another caller's extraction keeps this caller's deadline", async () => {
    const { extractor } = fakeTabs(() => ({ parseMs: 40 }));
    const devour = extractor.extract(1);
    expect((await extractor.extract(1, Date.now() + 10)).ok).toBe(false);
    expect((await devour).ok).toBe(true);
  });

  test("a refused injection is the browser's own words", async () => {
    const extractor = createTabExtractor(
      {
        whenInjectable: () => Promise.reject(new Error("Missing host permission")),
        start: () => never,
      },
      LIMITS,
    );
    expect(await extractor.extract(1)).toEqual({ ok: false, error: "Missing host permission" });
    expect(extractor.deliver("nobody", page)).toBe(false);
  });
});
