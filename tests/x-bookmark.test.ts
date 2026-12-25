import { describe, expect, test } from "bun:test";
import { outcomeFromPage, xBookmarkFailureText, xPostId } from "../src/x-bookmark.js";

describe("xPostId", () => {
  test.each([
    ["https://x.com/edels0n/status/2127799683632513145", "2127799683632513145"],
    ["https://www.x.com/a_b/status/123?s=20", "123"],
    ["https://mobile.twitter.com/jack/status/20", "20"],
    ["https://twitter.com/jack/statuses/20", "20"],
    ["https://x.com/i/status/42", "42"],
    ["https://x.com/i/web/status/42", "42"],
    ["https://x.com/user/status/42/photo/1", "42"],
    ["http://x.com/user/status/42#reply", "42"],
  ])("%s → %s", (url, id) => {
    expect(xPostId(url)).toBe(id);
  });

  test.each([
    undefined,
    "",
    "not a url",
    "https://x.com/home",
    "https://x.com/user",
    "https://x.com/user/status/",
    "https://x.com/user/status/12abc",
    "https://evilx.com/user/status/42",
    "https://x.com.evil.test/user/status/42",
    "https://nitter.net/user/status/42",
    "ftp://x.com/user/status/42",
    "https://x.com/user/status/12345678901234567890",
  ])("refuses %p", (url) => {
    expect(xPostId(url)).toBeNull();
  });
});

describe("outcomeFromPage", () => {
  test("a click X confirmed and a post already bookmarked both succeed", () => {
    expect(outcomeFromPage("bookmarked")).toEqual({ ok: true });
    expect(outcomeFromPage("already")).toEqual({ ok: true });
  });

  test("anything X did not confirm is a failure, an unreadable answer included", () => {
    expect(outcomeFromPage("signed-out")).toEqual({ ok: false, reason: "signed-out" });
    expect(outcomeFromPage("no-button")).toEqual({ ok: false, reason: "no-button" });
    expect(outcomeFromPage("unconfirmed")).toEqual({ ok: false, reason: "unconfirmed" });
    for (const raw of ["yes", { state: "bookmarked" }, null, undefined]) {
      expect(outcomeFromPage(raw)).toEqual({ ok: false, reason: "unconfirmed" });
    }
  });
});

describe("xBookmarkFailureText", () => {
  test("names the likely cause and keeps the engine's detail", () => {
    expect(xBookmarkFailureText({ ok: false, reason: "signed-out" })).toContain("Sign in to X");
    expect(xBookmarkFailureText({ ok: false, reason: "not-loaded", detail: "timed out" })).toBe(
      "The post did not finish loading. (timed out)",
    );
  });
});
