import { describe, expect, test } from "bun:test";
import { DIGEST_FATES } from "../src/bridge-protocol.js";
import { bucketFates, showsEnough } from "../popup/fate-drag.js";

describe("which fates wait at an edge", () => {
  test("the ones off screen, above or below as their sections are", () => {
    expect(bucketFates("close", new Set(["note", "close"]))).toEqual({
      top: ["track", "readwise"],
      bottom: ["could-not-read"],
    });
  });

  test("never the row's own fate, on screen or not", () => {
    for (const own of DIGEST_FATES) {
      const { top, bottom } = bucketFates(own, new Set());
      expect([...top, ...bottom]).toEqual(DIGEST_FATES.filter((f) => f !== own));
    }
  });

  test("nothing when every section shows", () => {
    expect(bucketFates("note", new Set(DIGEST_FATES))).toEqual({ top: [], bottom: [] });
  });
});

describe("whether a section shows enough to be dropped on", () => {
  const view = { top: 80, bottom: 700 };
  test("a sliver under a bar does not", () => {
    expect(showsEnough({ top: -200, bottom: 100 }, view)).toBe(false);
    expect(showsEnough({ top: 690, bottom: 1200 }, view)).toBe(false);
  });
  test("a section taller than the view does", () => {
    expect(showsEnough({ top: -500, bottom: 2000 }, view)).toBe(true);
  });
  test("a section shorter than the floor needs to show whole", () => {
    expect(showsEnough({ top: 100, bottom: 140 }, view)).toBe(true);
    expect(showsEnough({ top: 60, bottom: 100 }, view)).toBe(false);
  });
});
