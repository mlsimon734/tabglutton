import { describe, expect, test } from "bun:test";
import { BridgeRequestError } from "../../src/bridge-protocol.js";
import {
  limitMarkdown,
  parseMaxChars,
  TAB_READ_DEFAULT_MAX_CHARS,
  TAB_READ_MIN_MAX_CHARS,
} from "../src/read-limit.js";

describe("limitMarkdown", () => {
  test("leaves a read that fits untouched and unmarked", () => {
    expect(limitMarkdown("# Title\n\nBody.", 100)).toEqual({ markdown: "# Title\n\nBody." });
  });

  test("cuts at the last paragraph break and says how long the whole was", () => {
    const text = `${"a".repeat(60)}\n\n${"b".repeat(30)}\n\n${"c".repeat(40)}`;
    const out = limitMarkdown(text, 100);
    expect(out).toEqual({
      markdown: `${"a".repeat(60)}\n\n${"b".repeat(30)}`,
      truncated: true,
      totalChars: text.length,
    });
  });

  test("falls back to a line break, then a space, then a hard cut", () => {
    expect(limitMarkdown(`${"a".repeat(70)}\n${"b".repeat(60)}`, 100).markdown).toBe(
      "a".repeat(70),
    );
    expect(limitMarkdown(`${"a".repeat(70)} ${"b".repeat(60)}`, 100).markdown).toBe("a".repeat(70));
    expect(limitMarkdown("a".repeat(150), 100).markdown).toBe("a".repeat(100));
  });

  test("ignores a boundary so early that most of the budget would go unused", () => {
    const text = `${"a".repeat(10)}\n\n${"b".repeat(200)}`;
    expect(limitMarkdown(text, 100).markdown).toBe(text.slice(0, 100));
  });

  test("closes a code fence the cut left open", () => {
    const text = `Intro\n\n\`\`\`ts\n${"const x = 1;\n".repeat(20)}\`\`\`\n\nAfter`;
    const out = limitMarkdown(text, 120);
    expect(out.truncated).toBe(true);
    expect(out.markdown.endsWith("\n```")).toBe(true);
    expect(out.markdown.match(/^```/gm)?.length).toBe(2);
  });
});

describe("parseMaxChars", () => {
  test("defaults when absent", () => {
    expect(parseMaxChars(undefined)).toBe(TAB_READ_DEFAULT_MAX_CHARS);
  });

  test("refuses anything but a whole number in range", () => {
    for (const bad of ["20000", 1.5, TAB_READ_MIN_MAX_CHARS - 1, 10_000_000, null]) {
      expect(() => parseMaxChars(bad)).toThrow(BridgeRequestError);
    }
    expect(parseMaxChars(TAB_READ_MIN_MAX_CHARS)).toBe(TAB_READ_MIN_MAX_CHARS);
  });
});
