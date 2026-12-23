import { describe, expect, test } from "bun:test";
import type { DigestItemView } from "../src/digest.js";
import {
  actionSummary,
  routeLabel,
  rowSaysReason,
  rowStatus,
  sectionNote,
} from "../popup/digest-panel.js";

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

  test("a written line names its note, quietly, and only when Gullet wrote it", () => {
    expect(routeLabel(row({ route: written }))).toMatchObject({
      text: "line in LLM evals.md",
      tone: "quiet",
      title: "Gullet wrote a line in Routes/LLM evals.md.",
    });
    expect(routeLabel(row({ route: { ...written, created: true } }))?.text).toBe(
      "line in LLM evals.md · new",
    );
  });

  test("no line, a failed line, and a row moved in stand out, and are never called written", () => {
    expect(routeLabel(row({ gate: "no-line" }))).toMatchObject({
      text: "no line yet — stays open",
      tone: "held",
    });
    expect(
      routeLabel(row({ gate: "line-failed", route: { state: "failed", reason: "off", at: 1 } })),
    ).toMatchObject({ text: "line failed: routes are off in Gullet", tone: "failed" });
    expect(routeLabel(row({ fate: "close", gate: "no-line" }))).toMatchObject({
      text: "no line — you moved it",
      tone: "held",
    });
    // A track line is not a note line.
    expect(routeLabel(row({ fate: "track", route: written, gate: "no-line" }))?.text).toBe(
      "no line — you moved it",
    );
    // Track stays open whatever its line did, so a missing one is not held.
    expect(routeLabel(row({ fate: "track", effectiveFate: "track" }))).toMatchObject({
      text: "no line yet",
      tone: "quiet",
    });
  });

  test("Readwise is always the agent's word", () => {
    const saved = routeLabel(
      row({ fate: "readwise", effectiveFate: "readwise", readwise: "saved" }),
    );
    expect(saved).toMatchObject({ text: "agent says saved", tone: "quiet" });
    expect(saved?.title).toContain("has not checked");
    expect(
      routeLabel(row({ fate: "readwise", effectiveFate: "readwise", gate: "not-saved" })),
    ).toMatchObject({ text: "not saved — stays open", tone: "held" });
  });

  test("a row moved out of Note keeps its line, and says where", () => {
    expect(
      routeLabel(row({ effectiveFate: "close", route: written, lineLeftBehind: written.file })),
    ).toMatchObject({ text: "line stays in LLM evals.md", tone: "quiet" });
    expect(routeLabel(row({ fate: "close", effectiveFate: "close" }))).toBeNull();
  });
});

describe("rowStatus: at most two plain parts, the outcome first", () => {
  const texts = (r: DigestItemView) => rowStatus(r).map((p) => `${p.tone}:${p.text}`);

  test("the expected case is quiet", () => {
    const written = { state: "written" as const, file: "Routes/T.md", at: 1 };
    expect(texts(row({ route: written }))).toEqual(["quiet:line in T.md"]);
    expect(texts(row({ fate: "close", effectiveFate: "close" }))).toEqual([]);
  });

  test("a move to the top reads as done beside the route; a closed row says only closed", () => {
    expect(texts(row({ fate: "track", effectiveFate: "track", outcome: "moved" }))).toEqual([
      "done:moved to top",
      "quiet:no line yet",
    ]);
    expect(
      texts(row({ fate: "close", effectiveFate: "close", outcome: "closed", live: "gone" })),
    ).toEqual(["quiet:closed"]);
  });

  test("refusals and moves by the user", () => {
    expect(texts(row({ fate: "close", effectiveFate: "close", outcome: "active" }))).toEqual([
      "held:active tab — left open",
    ]);
    expect(texts(row({ fate: "close", effectiveFate: "could-not-read" }))).toEqual([
      "quiet:you moved it",
    ]);
    expect(texts(row({ fate: "readwise", effectiveFate: "close" }))).toEqual([
      "quiet:you moved it",
    ]);
    expect(
      texts(
        row({ fate: "could-not-read", effectiveFate: "could-not-read", unreadable: "login-wall" }),
      ),
    ).toEqual(["quiet:login wall"]);
    expect(texts(row({ fate: "close", effectiveFate: "close", live: "gone" }))).toEqual([
      "quiet:not open",
    ]);
  });
});

describe("section notes count what the gate holds open", () => {
  test("standing note", () => {
    expect(
      sectionNote("note", [
        row({ gate: "no-line" }),
        row({ gate: "no-line" }),
        row({ gate: "line-failed" }),
        row({}),
      ]),
    ).toBe("close once Gullet writes their line · 3 held open");
    expect(sectionNote("close", [row({})])).toBe("close as one batch you can undo");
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
    ).toBe("Closed 1 · 1 held open");
  });
});

test("a Close row leaves its reason to the detail, so the narrow detail must show it", () => {
  expect(rowSaysReason("close")).toBe(false);
  expect(rowSaysReason("could-not-read")).toBe(false);
  expect(rowSaysReason("note")).toBe(true);
});
