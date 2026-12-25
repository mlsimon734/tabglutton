import { describe, expect, test } from "bun:test";
import { jawsFor, TAB, type LetterBox } from "../src/wordmark.js";

const LETTERS: LetterBox[] = [
  { char: "T", left: 0, right: 66 },
  { char: "a", left: 66, right: 123 },
  { char: "l", left: 123, right: 154 },
];

const xs = (shape: string): number[] => shape.split(" ").map((p) => Number(p.split(",")[0]));

describe("wordmark jaws", () => {
  const jaws = jawsFor(LETTERS);

  test("every tooth stays inside one letter, so the gaps between letters survive", () => {
    for (const shape of [...jaws.upperTeeth, ...jaws.lowerTeeth.map((t) => t.points)]) {
      const lo = Math.min(...xs(shape));
      const hi = Math.max(...xs(shape));
      expect(LETTERS.some((l) => lo > l.left && hi < l.right)).toBe(true);
    }
  });

  test("the two jaws are cut along the same seam, so they close without a gap", () => {
    const seam = (clip: string): string[] => clip.split(" ").slice(2);
    expect(seam(jaws.upperClip)).toEqual(seam(jaws.lowerClip));
  });

  test("a narrow letter still gets a tooth, and the T only under its stem", () => {
    const within = ({ left, right }: LetterBox): string[] =>
      jaws.upperTeeth.filter((t) => Math.min(...xs(t)) > left && Math.max(...xs(t)) < right);
    expect(within(LETTERS[2]!)).toHaveLength(1);
    expect(within(LETTERS[0]!)).toHaveLength(1);
    expect(within(LETTERS[1]!)).toHaveLength(2);
  });

  test("the tab it eats is the logo's own", async () => {
    expect(await Bun.file("icons/logo-mark.svg").text()).toContain(`d="${TAB}"`);
  });
});
