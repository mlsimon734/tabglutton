import { describe, expect, test } from "bun:test";
import { DIGEST_FATES } from "../src/bridge-protocol.js";
import { bucketFates, railLeft, railTop, showsEnough } from "../popup/fate-drag.js";

describe("which fates wait in the rail", () => {
  test("the ones off screen, in section order", () => {
    expect(bucketFates("close", new Set(["note", "close"]))).toEqual([
      "track",
      "readwise",
      "could-not-read",
    ]);
  });

  test("never the row's own fate, on screen or not", () => {
    for (const own of DIGEST_FATES) {
      expect(bucketFates(own, new Set())).toEqual(DIGEST_FATES.filter((f) => f !== own));
    }
  });

  test("nothing when every section shows", () => {
    expect(bucketFates("note", new Set(DIGEST_FATES))).toEqual([]);
  });
});

describe("where the rail opens", () => {
  const list = { left: 20, right: 800 };
  const pane = { left: 820, right: 1240 };
  test("beside the list, at the start of the pane", () => {
    expect(railLeft(300, 240, list, pane)).toBe(820);
  });
  test("further across when the row was taken by its right end", () => {
    expect(railLeft(790, 240, list, pane)).toBe(854);
  });
  test("never past the pane", () => {
    expect(railLeft(790, 400, list, pane)).toBe(840);
  });
  test("over the right of the list when there is no pane", () => {
    expect(railLeft(300, 160, list, null)).toBe(640);
  });
  test("over the left when the press was too near the right", () => {
    expect(railLeft(600, 160, list, null)).toBe(20);
  });
  test("over whichever side is further when neither is clear", () => {
    const tight = { left: 0, right: 400 };
    expect(railLeft(190, 160, tight, null)).toBe(240);
    expect(railLeft(210, 160, tight, null)).toBe(0);
  });
});

describe("how high the rail opens", () => {
  const view = { top: 80, bottom: 700 };
  test("level with the press", () => {
    expect(railTop(400, 160, view)).toBe(320);
  });
  test("kept clear of the bars", () => {
    expect(railTop(90, 160, view)).toBe(88);
    expect(railTop(690, 160, view)).toBe(532);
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
