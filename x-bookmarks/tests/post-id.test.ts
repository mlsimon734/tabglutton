import { describe, expect, test } from "bun:test";
import { parsePostId, postUrl } from "../src/post-id.js";

describe("parsePostId", () => {
  test.each([
    ["1895000000000000000", "1895000000000000000"],
    ["  1895000000000000000 ", "1895000000000000000"],
    ["https://x.com/jack/status/20", "20"],
    ["https://x.com/jack/status/20?s=46&t=abc", "20"],
    ["https://x.com/jack/status/20#reply", "20"],
    ["https://x.com/jack/status/20/photo/1", "20"],
    ["https://x.com/jack/status/20/analytics", "20"],
    ["https://twitter.com/jack/status/20", "20"],
    ["https://mobile.twitter.com/jack/status/20", "20"],
    ["https://www.x.com/jack/status/20", "20"],
    ["https://X.com/jack/status/20", "20"],
    ["https://x.com/i/status/20", "20"],
    ["https://x.com/i/web/status/20", "20"],
    ["http://x.com/jack/status/20", "20"],
  ])("%s -> %s", (input, expected) => {
    expect(parsePostId(input)).toBe(expected);
  });

  test.each([
    "",
    "jack",
    "https://x.com/jack",
    "https://x.com/home",
    "https://x.com/status/20",
    "https://x.com/jack/status/",
    "https://x.com/jack/status/abc",
    "https://x.com/jack/status/12345678901234567890",
    "https://notx.com/jack/status/20",
    "https://x.com.evil.example/jack/status/20",
    "https://example.com/?u=https://x.com/jack/status/20",
    "javascript:alert(1)",
    "12345678901234567890",
    "-20",
  ])("refuses %p", (input) => {
    expect(parsePostId(input)).toBeNull();
  });
});

describe("postUrl", () => {
  test("uses the handle when known and /i/ otherwise", () => {
    expect(postUrl("20", "jack")).toBe("https://x.com/jack/status/20");
    expect(postUrl("20")).toBe("https://x.com/i/status/20");
  });
});
