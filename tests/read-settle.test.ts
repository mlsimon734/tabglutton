import { describe, expect, test } from "bun:test";
import { matchesNoScriptNotice } from "../src/clip-guard.js";
import type { ClipPayload } from "../src/clip-format.js";
import {
  readWhenSettled,
  SETTLE_DELAYS_MS,
  SETTLED_DOCUMENT_AGE_MS,
  type SettleReading,
} from "../src/read-settle.js";

const NOTICE = "JavaScript is not available. Please enable JavaScript to continue.";

function thin(markdown: string, documentAgeMs = 0): SettleReading {
  const payload = { title: "t", markdown } as ClipPayload;
  return { ok: false, documentAgeMs, guarded: { chars: markdown.length, payload } };
}
const article: SettleReading = { ok: true };

/** Reads the script in order, repeating its last entry, on a fake clock. */
async function run(script: SettleReading[], deadline = Number.POSITIVE_INFINITY) {
  let clock = 0;
  let reads = 0;
  const result = await readWhenSettled(
    async () => script[Math.min(reads++, script.length - 1)],
    deadline,
    async (ms) => void (clock += ms),
    () => clock,
  );
  return { result, reads, waited: clock };
}

const FULL_SCHEDULE = SETTLE_DELAYS_MS.reduce((a, b) => a + b, 0);

describe("readWhenSettled()", () => {
  test("waits past a no-JavaScript placeholder for the page behind it", async () => {
    const { result, reads } = await run([thin(NOTICE), thin(NOTICE), thin(NOTICE), article]);
    expect(result).toBe(article);
    expect(reads).toBe(4);
  });

  test("waits past a blank page for its content", async () => {
    expect((await run([thin(""), article])).result).toBe(article);
  });

  test("a full page, or a failure, costs one read", async () => {
    const failed: SettleReading = { ok: false, error: "Missing host permission" };
    expect(await run([article])).toMatchObject({ reads: 1, waited: 0 });
    expect(await run([failed])).toEqual({ result: failed, reads: 1, waited: 0 });
  });

  test("a page that never renders is given up on, still marked as thin", async () => {
    const { result, waited } = await run([thin(NOTICE)]);
    expect(result.guarded).toBeDefined();
    expect(waited).toBe(FULL_SCHEDULE);
  });

  test("short text that stays the same is accepted early", async () => {
    const { result, waited } = await run([thin("A short post.")]);
    expect(result.guarded?.payload.markdown).toBe("A short post.");
    expect(waited).toBeLessThan(FULL_SCHEDULE);
  });

  test("a document that has had its time is read once", async () => {
    expect((await run([thin("", SETTLED_DOCUMENT_AGE_MS)])).reads).toBe(1);
  });

  test("a failure mid-settle is not the answer while there is time left", async () => {
    const swapping: SettleReading = { ok: false, error: "Missing host permission" };
    expect((await run([thin(""), swapping, article])).result).toBe(article);
  });

  test("never waits past the deadline", async () => {
    expect((await run([thin("")], 2_000)).waited).toBeLessThan(2_000);
  });
});

describe("matchesNoScriptNotice()", () => {
  test("recognizes the family, not one site's sentence", () => {
    for (const text of [
      NOTICE,
      "You need to enable JavaScript to run this app.",
      "This site requires JavaScript.",
      "JavaScript is disabled in your browser.",
      "Please turn on JavaScript and reload the page.",
    ]) {
      expect(matchesNoScriptNotice(text)).toBe(true);
    }
  });

  test("leaves short text that merely mentions JavaScript alone", () => {
    expect(matchesNoScriptNotice("Shipped the JavaScript rewrite today.")).toBe(false);
    expect(matchesNoScriptNotice("TypeScript compiles to JavaScript.")).toBe(false);
  });
});
