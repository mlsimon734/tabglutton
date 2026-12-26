import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Agent-written digest text reaches these pages. They render it through
// `textContent` and `createElement` only; an HTML sink in any of them would be
// one refactor away from executing a hostile page's markup. Comments are
// stripped first so the reason for the rule can be written down beside it.
const SINKS =
  /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment)\b/;
const FILES = [
  "popup/dom.ts",
  "popup/digest-panel.ts",
  "popup/fate-drag.ts",
  "popup/recent-panel.ts",
  "popup/devour.ts",
  "popup/popup.ts",
  // The panel's group-move line carries an agent's topic; rows carry page titles.
  "popup/toast.ts",
  "popup/tab-rows.ts",
];

function code(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("pages that render digests use no HTML sinks", () => {
  for (const file of FILES) {
    test(file, () => {
      expect(code(file)).not.toMatch(SINKS);
    });
  }

  // The Desk layout shows page images and favicons. They go through one
  // helper as a CSS background, from values the background has already
  // checked (`src/page-facts.ts`): no <img>, no src, nothing a page URL could
  // be loaded through from this page.
  test("images are backgrounds set through cssUrl, never <img> or src", () => {
    const panel = code("popup/digest-panel.ts") + code("popup/recent-panel.ts");
    expect(panel).not.toMatch(
      /createElement\(\s*"img"|el\(\s*"img"|\.src\s*=|setAttribute\(\s*"(src|href|style)"/,
    );
    const backgrounds = panel.match(/backgroundImage\s*=\s*[^;]+;/g) ?? [];
    expect(backgrounds.length).toBeGreaterThan(0);
    for (const b of backgrounds) expect(b).toMatch(/=\s*cssUrl\(/);
    expect(panel).not.toMatch(/\.style\.cssText|\.style\s*=/);
  });

  // A written line's file is Gullet's report of a path built from an agent's
  // topic: shown as the status's text and tooltip, never a link or a markup.
  test("a row status is text and a tooltip, nothing else", () => {
    const panel = code("popup/digest-panel.ts");
    const body = /function renderStatus\([\s\S]*?\n\}/.exec(panel)?.[0] ?? "";
    expect(body).toContain('el("span"');
    const assigned = [...body.matchAll(/\.(\w+)\s*=(?!=)/g)].map((m) => m[1]);
    expect(assigned).toEqual(["title"]);
  });

  test("no link is built from agent text", () => {
    expect(code("popup/digest-panel.ts")).not.toMatch(
      /\.href\s*=|createElement\(\s*"a"|el\(\s*"a"/,
    );
  });
});
