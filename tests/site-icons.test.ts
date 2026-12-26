import { describe, expect, test } from "bun:test";
import {
  iconHost,
  parseSiteIcons,
  rememberIcons,
  SITE_ICONS_MAX_AGE_MS,
  storableIcon,
} from "../src/site-icons.js";

const NOW = 1_800_000_000_000;
const PNG = "data:image/png;base64,AAAA";

describe("iconHost", () => {
  test("a URL and its clip memory key share one host", () => {
    expect(iconHost("https://www.Example.com/a?b#c")).toBe("example.com");
    expect(iconHost("example.com/a")).toBe("example.com");
    expect(iconHost("https://example.com?x=1")).toBe("example.com");
  });
});

describe("storableIcon", () => {
  test("takes images and web addresses, SVG included", () => {
    expect(storableIcon(PNG)).toBe(true);
    expect(storableIcon("data:image/svg+xml;base64,AAAA")).toBe(true);
    expect(storableIcon("https://a.test/favicon.ico")).toBe(true);
  });

  test("refuses anything else", () => {
    for (const bad of [
      undefined,
      "",
      "data:text/html,<p>",
      "javascript:alert(1)",
      "chrome://favicon/a",
      `data:image/png;base64,${"A".repeat(30_000)}`,
    ]) {
      expect(storableIcon(bad)).toBe(false);
    }
  });
});

describe("rememberIcons", () => {
  test("keeps one per host, the newest close's", () => {
    const first = rememberIcons({}, [{ url: "https://www.a.test/1", favIconUrl: PNG }], NOW - 5);
    const next = rememberIcons(
      first,
      [{ url: "https://a.test/2", favIconUrl: "https://a.test/i.png" }],
      NOW,
    );
    expect(next).toEqual({ "a.test": { icon: "https://a.test/i.png", at: NOW } });
  });

  test("a close with no icon leaves the one it has", () => {
    const had = { "a.test": { icon: PNG, at: NOW - 5 } };
    expect(rememberIcons(had, [{ url: "https://a.test/" }], NOW)).toEqual(had);
  });

  test("never records a private tab or a page that is not on the web", () => {
    const tabs = [
      { url: "https://a.test/", favIconUrl: PNG, incognito: true },
      { url: "about:addons", favIconUrl: PNG },
    ];
    expect(rememberIcons({}, tabs, NOW)).toEqual({});
  });

  test("forgets what is older than Recent shows, and the oldest past the budget", () => {
    const icons = {
      "gone.test": { icon: PNG, at: NOW - SITE_ICONS_MAX_AGE_MS - 1 },
      "old.test": { icon: PNG, at: NOW - 2 },
      "new.test": { icon: PNG, at: NOW - 1 },
    };
    expect(Object.keys(rememberIcons(icons, [], NOW))).toEqual(["new.test", "old.test"]);
    expect(Object.keys(rememberIcons(icons, [], NOW, PNG.length + 10))).toEqual(["new.test"]);
  });
});

test("parseSiteIcons drops what storage should not hold", () => {
  const good = { icon: PNG, at: NOW };
  expect(
    parseSiteIcons({
      "a.test": good,
      b: null,
      c: { icon: "javascript:1", at: 1 },
      d: { icon: PNG },
    }),
  ).toEqual({ "a.test": good });
  expect(parseSiteIcons([good])).toEqual({});
});
