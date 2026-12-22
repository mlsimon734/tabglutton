import { describe, expect, test } from "bun:test";
import { browserName, browserVersionLabel } from "../src/browser-info.js";

// What Zen 1.23.3b and Firefox 154 answer to getBrowserInfo (#123).
const ZEN = { name: "Firefox", version: "158.0", zen: { version: "1.23.3b" } };
const FIREFOX = { name: "Firefox", version: "154.0" };

describe("browserName", () => {
  test("Zen answers Firefox, and its zen field is what names it", () => {
    expect(browserName(ZEN)).toBe("Zen");
    expect(browserName(FIREFOX)).toBe("Firefox");
    expect(browserName(undefined)).toBeUndefined();
  });
});

describe("browserVersionLabel", () => {
  test("Zen's version leads, with the Firefox it is built on", () => {
    expect(browserVersionLabel(ZEN)).toBe("Zen 1.23.3b (Firefox 158.0)");
    expect(browserVersionLabel({ name: "Firefox", zen: {} })).toBe("Zen");
    expect(browserVersionLabel(FIREFOX)).toBe("Firefox 154.0");
    expect(browserVersionLabel(undefined)).toBeUndefined();
  });
});
