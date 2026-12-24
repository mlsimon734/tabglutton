import { describe, expect, test } from "bun:test";
import type { DigestItemView } from "../src/digest.js";
import {
  actLabel,
  actionSummary,
  linesProblem,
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

  const pending = { text: "r", yours: false, topic: "T", topicYours: false, pending: true };

  test("a line waiting for approval is quiet, whoever put the row there", () => {
    const waiting = { text: "not written yet", tone: "quiet" };
    expect(routeLabel(row({ gate: "no-line", line: pending }))).toMatchObject(waiting);
    expect(routeLabel(row({ fate: "close", gate: "no-line", line: pending }))).toMatchObject(
      waiting,
    );
    // Written, then edited: what is on disk is not what the row says.
    expect(routeLabel(row({ gate: "no-line", route: written, line: pending }))).toMatchObject(
      waiting,
    );
  });

  test("a failed line says why, and is never called written", () => {
    const failed = (reason: "offline" | "outdated") =>
      routeLabel(
        row({ gate: "line-failed", line: pending, route: { state: "failed", reason, at: 1 } }),
      );
    expect(failed("offline")).toMatchObject({
      text: "line failed: Gullet is not running",
      tone: "failed",
    });
    expect(failed("outdated")?.text).toBe("line failed: update Gullet first");
    expect(
      routeLabel(row({ route: { ...written, problem: "edited" }, line: pending })),
    ).toMatchObject({ text: "line failed: you changed it in the note", tone: "failed" });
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
    ).toMatchObject({ text: "line still in LLM evals.md", tone: "quiet" });
    expect(
      routeLabel(
        row({
          effectiveFate: "close",
          route: { ...written, problem: "edited" },
          lineLeftBehind: written.file,
        }),
      ),
    ).toMatchObject({
      text: "line still in LLM evals.md: you changed it in the note",
      tone: "held",
    });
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
      "quiet:not written yet",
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
    ).toBe("write their lines, then close · 1 held open");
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
    const outcomes = [{ index: 0, outcome: "pinned" as const }];
    expect(actionSummary("close", { startedAt: 0, wrote: 1, outcomes })).toBe(
      "Wrote 1 line · 1 pinned, left in place",
    );
  });

  test("the button says what the press does, and the toast what it could not write", () => {
    expect(actLabel("close", 3, 3)).toBe("Write and close");
    expect(actLabel("top", 2, 1)).toBe("Write and move to top");
    expect(actLabel("close", 2, 0)).toBe("Write");
    expect(actLabel("close", 0, 2)).toBe("Close");
    expect(linesProblem({ written: 2, failed: 0 })).toBeNull();
    expect(linesProblem(undefined)).toBeNull();
    expect(linesProblem({ written: 0, failed: 2, reason: "offline" })).toBe(
      "2 lines not written: Gullet is not running",
    );
  });
});

test("a Close row leaves its reason to the detail, so the narrow detail must show it", () => {
  expect(rowSaysReason("close")).toBe(false);
  expect(rowSaysReason("could-not-read")).toBe(false);
  expect(rowSaysReason("note")).toBe(true);
});
