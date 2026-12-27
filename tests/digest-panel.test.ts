import { describe, expect, test } from "bun:test";
import { digestEnding, digestForecast, type DigestItemView } from "../src/digest.js";
import {
  actLabel,
  actionSummary,
  endingText,
  forecastText,
  linesProblem,
  provenance,
  reopenedAll,
  routeLabel,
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
      "line in LLM evals.md",
    );
  });

  test("a page an app has says so; one it does not have says why", () => {
    const saved = { state: "saved" as const, service: "readwise" as const, noted: true, at: 1 };
    const read = { fate: "read" as const, effectiveFate: "read" as const };
    expect(routeLabel(row({ ...read, route: saved }))).toMatchObject({
      text: "saved to Readwise",
      tone: "quiet",
    });
    expect(routeLabel(row({ ...read, route: { ...saved, noted: false } }))?.title).toContain(
      "The line was not added",
    );
    const line = { ...pending, topic: undefined, service: "readwise" as const };
    const reason = "not-connected" as const;
    expect(
      routeLabel(row({ ...read, line, route: { state: "failed", reason, at: 1 } })),
    ).toMatchObject({ text: "not saved to Readwise: connect it in Settings", tone: "failed" });
    expect(linesProblem({ written: 0, failed: 2, reason, service: "readwise" })).toBe(
      "2 pages not saved to Readwise: connect it in Settings",
    );
    expect(actLabel("close", 3, 3, true)).toBe("Save and close");
    expect(actionSummary("close", { startedAt: 0, saved: 2, outcomes: [] })).toBe("Saved 2 pages");
  });

  const pending = { text: "r", yours: false, topic: "T", topicYours: false, pending: true };

  test("a line waiting for approval says nothing, unless an older one is on disk", () => {
    expect(routeLabel(row({ gate: "no-line", line: pending }))).toBeNull();
    expect(routeLabel(row({ fate: "close", gate: "no-line", line: pending }))).toBeNull();
    // Written, then edited: what is on disk is not what the row says.
    expect(routeLabel(row({ gate: "no-line", route: written, line: pending }))).toMatchObject({
      text: "edit not written",
      tone: "quiet",
    });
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

  test("a Read row speaks only when the agent did not claim the save", () => {
    expect(routeLabel(row({ fate: "read", effectiveFate: "read", savedTo: "Bear" }))).toBeNull();
    expect(
      routeLabel(row({ fate: "read", effectiveFate: "read", gate: "not-saved" })),
    ).toMatchObject({ text: "not saved", tone: "held" });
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
    ]);
    expect(
      texts(
        row({
          fate: "close",
          effectiveFate: "close",
          outcome: "closed",
          live: "gone",
          locked: true,
        }),
      ),
    ).toEqual(["quiet:closed"]);
  });

  test("a refusal is named; the user's own move is not", () => {
    expect(texts(row({ fate: "close", effectiveFate: "close", outcome: "active" }))).toEqual([
      "held:active tab",
    ]);
    expect(texts(row({ fate: "close", effectiveFate: "could-not-read" }))).toEqual([]);
    expect(texts(row({ fate: "read", effectiveFate: "close" }))).toEqual([]);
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
  test("only when something is held", () => {
    expect(
      sectionNote([
        row({ gate: "no-line" }),
        row({ gate: "no-line" }),
        row({ gate: "line-failed" }),
        row({}),
      ]),
    ).toBe("1 held open");
    expect(sectionNote([row({})])).toBe("");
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

  test("an Undo takes back the count, once nothing it closed is still closed", () => {
    const record = {
      startedAt: 0,
      outcomes: [
        { index: 0, outcome: "closed" as const },
        { index: 1, outcome: "pinned" as const },
      ],
    };
    expect(reopenedAll(record, [row({ index: 0, locked: true })])).toBe(false);
    expect(reopenedAll(record, [row({ index: 0 }), row({ index: 1 })])).toBe(true);
    // Nothing was closed, so why it was not is still worth saying.
    expect(reopenedAll({ ...record, outcomes: [record.outcomes[1]!] }, [row({})])).toBe(false);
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

describe("Approve says what it will do, and the end what it did", () => {
  const pending = { text: "r", yours: false, topic: "T", topicYours: false, pending: true };
  const close = { fate: "close" as const, effectiveFate: "close" as const };

  test("the forecast counts lines, saves, closes and what stays", () => {
    const rows = [
      row({ line: pending, gate: "no-line" }),
      row({ ...close }),
      row({ ...close, pinned: true }),
      row({ fate: "track", effectiveFate: "track", outcome: "moved" }),
      row({ fate: "could-not-read", effectiveFate: "could-not-read" }),
      row({ ...close, live: "gone", locked: true, outcome: "closed" }),
    ];
    const forecast = digestForecast(rows);
    expect(forecast).toEqual({ presses: 2, writes: 1, saves: 0, closes: 2, stays: 3 });
    expect(forecastText(forecast)).toBe("Write 1 line, close 2 tabs, keep 3 open");
    expect(forecastText({ presses: 1, writes: 0, saves: 2, closes: 0, stays: 0 })).toBe(
      "Save 2 pages",
    );
  });

  test("the end names the notes, and only what went wrong needs another look", () => {
    const wrote = (file: string) => ({ state: "written" as const, file, at: 1 });
    const rows = [
      row({ route: wrote("Routes/Zine ideas.md"), live: "gone", outcome: "closed" }),
      row({ route: wrote("Routes/Zine ideas.md"), live: "gone", outcome: "closed" }),
      row({ route: wrote("Routes/Baking.md"), live: "gone", outcome: "closed" }),
      row({ fate: "track", effectiveFate: "track", route: wrote("Routes/Tracker.md") }),
    ];
    expect(endingText(digestEnding(rows))).toEqual({
      title: "Done.",
      lines: [
        "3 tabs closed, 1 still open.",
        "4 lines are in your notes: Zine ideas, Baking and Tracker.",
      ],
    });
    const failed = row({
      line: pending,
      gate: "line-failed",
      route: { state: "failed", reason: "offline", at: 1 },
    });
    expect(endingText(digestEnding([...rows, failed]))).toMatchObject({
      title: "Nearly done.",
      problem: "1 row needs another look: Gullet is not running.",
    });
  });
});

test("the head's badge keeps the reporter self-reported and the verdicts a claim", () => {
  const text = provenance({
    reporter: { client: "claude-code", clientVersion: "2.1.0", gullet: "0.6.0" },
    mirror: { state: "written", file: "Digests/n.md", at: 1 },
    sitting: { sources: ["www.x.com", "news.test"] },
  });
  expect(text).toStartWith("From x.com, news.test. ");
  expect(text).toContain("claude-code 2.1.0 (self-reported) via Gullet 0.6.0");
  expect(text).toContain("check a verdict before trusting it");
  expect(text).toContain("Digests/n.md");
});
