import { describe, expect, test } from "bun:test";
import { fangsFor, SEAM, STROKES, TAB, type LetterBox } from "../src/wordmark.js";

const LETTERS: LetterBox[] = [
  { char: "T", left: 0, right: 66 },
  { char: "a", left: 66, right: 123 },
  { char: "l", left: 123, right: 154 },
];

const corners = (fang: string): number[][] => fang.split(" ").map((p) => p.split(",").map(Number));

describe("wordmark jaws", () => {
  test("every letter of the name has a stroke for a fang to stand on", () => {
    for (const char of "Tabglutton") expect(STROKES[char]?.length).toBeGreaterThan(0);
  });

  test("a fang is as wide as its stroke and sits where the letter does", () => {
    const upper = fangsFor(LETTERS, "upper").map(corners);
    expect(upper.map(([from, to]) => [from![0], to![0]])).toEqual([
      [30.8, 46.8],
      [69.1, 82],
      [105.3, 119.4],
      [133.4, 147.2],
    ]);
  });

  test("the jaws bite towards each other from the same seam", () => {
    const upper = fangsFor(LETTERS, "upper").map(corners);
    const lower = fangsFor(LETTERS, "lower").map(corners);
    for (const [from, to, tip] of upper) {
      expect([from![1], to![1]]).toEqual([SEAM - 1, SEAM - 1]);
      expect(tip![1]).toBeGreaterThan(SEAM);
    }
    for (const [from, to, tip] of lower) {
      expect([from![1], to![1]]).toEqual([SEAM + 1, SEAM + 1]);
      expect(tip![1]).toBeLessThan(SEAM);
    }
  });

  test("the tab it eats is the logo's own", async () => {
    expect(await Bun.file("icons/logo-mark.svg").text()).toContain(`d="${TAB}"`);
  });
});
