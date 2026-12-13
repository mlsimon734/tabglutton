import { describe, expect, test } from "bun:test";
import type { DigestItemView } from "../src/digest.js";
import { actionSummary, routeLabel, sectionNote } from "../popup/digest-panel.js";

function row(extra: Partial<DigestItemView>): DigestItemView {
  return {
    index: 0,
    title: "T",
    url: "https://a.test/",
    host: "a.test",
    fate: "note",
    effectiveFate: "note",
    reason: "r",
    live: "open",
    pinned: false,
    active: false,
    hidden: false,
    discarded: false,
    grouped: false,
    unmatchedAtReport: false,
    locked: false,
    ...extra,
  };
}

describe("routeLabel says exactly what is known", () => {
  const written = { state: "written" as const, file: "Routes/LLM evals.md", at: 1 };

  test("a written line names its file, and a new topic says so", () => {
    expect(routeLabel(row({ route: written }))).toEqual({
      text: "line in Routes/LLM evals.md",
      held: false,
    });
    expect(routeLabel(row({ route: { ...written, created: true } }))?.text).toBe(
      "line in Routes/LLM evals.md · new topic",
    );
  });

  test("no line, a failed line, and a row moved in are held open, never called written", () => {
    expect(routeLabel(row({ gate: "no-line" }))).toEqual({
      text: "line not written yet",
      held: true,
    });
    expect(
      routeLabel(row({ gate: "line-failed", route: { state: "failed", reason: "off", at: 1 } })),
    ).toEqual({ text: "line not written: routes are off in Gullet’s config", held: true });
    expect(routeLabel(row({ fate: "close", gate: "no-line" }))).toEqual({
      text: "no line — moved here by you",
      held: true,
    });
    // A track line is not a note line.
    expect(routeLabel(row({ fate: "track", route: written, gate: "no-line" }))?.text).toBe(
      "no line — moved here by you",
    );
  });

  test("Readwise is always the agent's word", () => {
    expect(
      routeLabel(row({ fate: "readwise", effectiveFate: "readwise", readwise: "saved" })),
    ).toEqual({ text: "agent says saved — not checked", held: false });
    expect(
      routeLabel(row({ fate: "readwise", effectiveFate: "readwise", gate: "not-saved" })),
    ).toEqual({ text: "not saved to Readwise — stays open", held: true });
  });

  test("a row moved out of Note keeps its line, and says where", () => {
    expect(
      routeLabel(row({ effectiveFate: "close", route: written, lineLeftBehind: written.file })),
    ).toEqual({ text: "line kept in Routes/LLM evals.md", held: false });
    expect(routeLabel(row({ fate: "close", effectiveFate: "close" }))).toBeNull();
  });
});

describe("section notes count what the gate holds open", () => {
  test("standing note", () => {
    expect(
      sectionNote("closes once Gullet has written its line", [
        row({ gate: "no-line" }),
        row({ gate: "no-line" }),
        row({ gate: "line-failed" }),
        row({}),
      ]),
    ).toBe(
      "closes once Gullet has written its line · 2 without a line stay open · 1 whose line failed stays open",
    );
  });

  test("after a close", () => {
    expect(
      actionSummary("close", {
        startedAt: 0,
        outcomes: [
          { index: 0, outcome: "closed" },
          { index: 1, outcome: "not-saved" },
        ],
      }),
    ).toBe("Closed 1 · 1 not saved by the agent stays open");
  });
});
