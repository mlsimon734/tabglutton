import { describe, expect, test } from "bun:test";
import type { DigestFate } from "../src/bridge-protocol.js";
import {
  countsText,
  groupMoveIndexes,
  groupRows,
  movableCount,
  nextLens,
  NO_TOPIC_LABEL,
} from "../src/digest-lens.js";

interface Row {
  index: number;
  host: string;
  topic?: string;
  effectiveFate: DigestFate;
  locked: boolean;
}

function row(index: number, host: string, effectiveFate: DigestFate, topic?: string): Row {
  return { index, host, effectiveFate, locked: false, ...(topic ? { topic } : {}) };
}

const rows: Row[] = [
  row(0, "x.com", "close", "Evals"),
  row(1, "github.com", "track", "Evals"),
  row(2, "x.com", "note"),
  row(3, "arxiv.org", "note", "evals"),
  row(4, "x.com", "close", "Rust"),
  row(5, "github.com", "could-not-read"),
  row(6, "x.com", "track", "Rust"),
];

const shape = (groups: ReturnType<typeof groupRows<Row>>) =>
  groups.map((g) => [g.label, g.rows.map((r) => r.index)]);

describe("groupRows", () => {
  test("verdict: one group per fate present, in fate order, each carrying its fate", () => {
    const groups = groupRows(rows, "verdict");
    expect(shape(groups)).toEqual([
      ["Track", [1, 6]],
      ["Note", [2, 3]],
      ["Close", [0, 4]],
      ["Leave open", [5]],
    ]);
    expect(groups.map((g) => g.fate)).toEqual(["track", "note", "close", "could-not-read"]);
  });

  test("site: largest first, ties by name, rows in verdict order", () => {
    const groups = groupRows(rows, "site");
    expect(shape(groups)).toEqual([
      ["x.com", [6, 2, 0, 4]],
      ["github.com", [1, 5]],
      ["arxiv.org", [3]],
    ]);
    expect(groups[0]?.fate).toBeUndefined();
    expect(groups[0]?.counts).toEqual({
      track: 1,
      readwise: 0,
      note: 1,
      close: 2,
      "could-not-read": 0,
    });
  });

  test("topic: case-folded, and rows with no topic gather last under one plain name", () => {
    const groups = groupRows(rows, "topic");
    expect(shape(groups)).toEqual([
      ["Evals", [1, 3, 0]],
      ["Rust", [6, 4]],
      [NO_TOPIC_LABEL, [2, 5]],
    ]);
    // The no-topic group stays last even when it is the largest.
    const many = [...rows, row(7, "a.test", "close"), row(8, "b.test", "close")];
    expect(groupRows(many, "topic").at(-1)?.label).toBe(NO_TOPIC_LABEL);
    expect(groupRows(many, "topic").at(-1)?.key).toBe("topic:");
  });

  test("keys are stable and empty input gives no groups", () => {
    expect(groupRows(rows, "site").map((g) => g.key)).toEqual([
      "site:x.com",
      "site:github.com",
      "site:arxiv.org",
    ]);
    expect(groupRows([], "verdict")).toEqual([]);
    expect(groupRows([], "topic")).toEqual([]);
  });
});

describe("group moves", () => {
  test("take every row not already there and not locked", () => {
    const group = [row(0, "x.com", "close"), row(1, "x.com", "note"), row(2, "x.com", "track")];
    const locked = { ...row(3, "x.com", "track"), locked: true };
    expect(groupMoveIndexes([...group, locked], "close")).toEqual([1, 2]);
    expect(groupMoveIndexes([...group, locked], "could-not-read")).toEqual([0, 1, 2]);
    expect(movableCount([...group, locked])).toBe(3);
  });

  test("counts read in verdict order with the one name per fate", () => {
    const counts = groupRows(rows, "site")[0]?.counts;
    expect(counts && countsText(counts)).toBe("1 Track · 1 Note · 2 Close");
  });

  test("l steps through the lenses and wraps", () => {
    expect(nextLens("verdict")).toBe("site");
    expect(nextLens("site")).toBe("topic");
    expect(nextLens("topic")).toBe("verdict");
  });
});
