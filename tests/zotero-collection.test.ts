import { describe, expect, test } from "bun:test";
import {
  COLLECTION_NAMES_LISTED,
  collectionPathRefusal,
  resolveCollectionPath,
  type ZoteroCollectionEntry,
} from "../src/zotero-collection.js";

const top = (key: string, name: string): ZoteroCollectionEntry => ({ key, name, parent: null });
const under = (parent: string, key: string, name: string): ZoteroCollectionEntry => ({
  key,
  name,
  parent,
});

// The shape measured on a real library: a top-level name containing a slash,
// beside a top-level collection with children.
const library = [
  top("AB", "Read/Later"),
  top("V", "Vision"),
  under("V", "VD", "Diffusion"),
  under("V", "VG", "GANs"),
  under("VD", "VDS", "Score models"),
  top("VI", "Visionary"),
];

describe("resolveCollectionPath()", () => {
  test("a top-level name resolves", () => {
    expect(resolveCollectionPath(library, "Vision")).toEqual({
      kind: "found",
      key: "V",
      names: ["Vision"],
    });
  });

  test("a path resolves level by level, with or without spaces around the separator", () => {
    for (const path of ["Vision/Diffusion/Score models", " Vision / Diffusion /Score models "]) {
      expect(resolveCollectionPath(library, path)).toEqual({
        kind: "found",
        key: "VDS",
        names: ["Vision", "Diffusion", "Score models"],
      });
    }
  });

  test("a name containing a slash is one level, not two", () => {
    expect(resolveCollectionPath(library, "Read/Later")).toEqual({
      kind: "found",
      key: "AB",
      names: ["Read/Later"],
    });
  });

  test("a prefix counts only at a separator, so Vision is not the start of Visionary", () => {
    // `VX` would match if the separator were optional, making the path ambiguous.
    const withPrefix = [...library, under("V", "VX", "ary")];
    expect(resolveCollectionPath(withPrefix, "Visionary")).toMatchObject({
      kind: "found",
      key: "VI",
    });
  });

  test("A/B at the top level beside A with a child B is ambiguous, naming both", () => {
    const clash = [top("X1", "A/B"), top("X2", "A"), under("X2", "X3", "B")];
    expect(resolveCollectionPath(clash, "A/B")).toEqual({
      kind: "ambiguous",
      candidates: [["A/B"], ["A", "B"]],
    });
  });

  test("matching is exact and case-sensitive", () => {
    expect(resolveCollectionPath(library, "vision").kind).toBe("missing");
    expect(resolveCollectionPath(library, "Vision/Diff").kind).toBe("missing");
  });

  // Zotero stores names NFC-normalized; a path may arrive decomposed.
  test("a decomposed accent matches the composed name Zotero stores", () => {
    const accented = [top("E", "Caf\u00e9")];
    expect(resolveCollectionPath(accented, "Cafe\u0301")).toMatchObject({
      kind: "found",
      key: "E",
    });
  });

  test("a miss says how far the path got and what exists there", () => {
    expect(resolveCollectionPath(library, "Vision/Transformers")).toEqual({
      kind: "missing",
      reached: [{ matched: ["Vision"], available: ["Diffusion", "GANs"] }],
    });
    expect(resolveCollectionPath(library, "Audio")).toEqual({
      kind: "missing",
      reached: [{ matched: [], available: ["Read/Later", "Vision", "Visionary"] }],
    });
  });

  test("progress is counted in characters, so a literal A/B outruns A on A/B/C", () => {
    const clash = [top("X1", "A/B"), top("X2", "A"), under("X1", "X4", "D")];
    expect(resolveCollectionPath(clash, "A/B/C")).toEqual({
      kind: "missing",
      reached: [{ matched: ["A/B"], available: ["D"] }],
    });
  });

  test("every branch tied for furthest is reported", () => {
    const twins = [top("T1", "A"), top("T2", "A"), under("T1", "T3", "X"), under("T2", "T4", "Y")];
    expect(resolveCollectionPath(twins, "A/Z")).toEqual({
      kind: "missing",
      reached: [
        { matched: ["A"], available: ["X"] },
        { matched: ["A"], available: ["Y"] },
      ],
    });
  });
});

describe("collectionPathRefusal()", () => {
  test("names the collections that exist where the path stops", () => {
    const message = collectionPathRefusal("Vision/Transformers", {
      kind: "missing",
      reached: [{ matched: ["Vision"], available: ["Diffusion", "GANs"] }],
    });
    expect(message).toContain('"Diffusion", "GANs"');
  });

  test("caps the names it lists", () => {
    const names = Array.from({ length: COLLECTION_NAMES_LISTED + 5 }, (_, i) => `C${i}`);
    const message = collectionPathRefusal("Nope", {
      kind: "missing",
      reached: [{ matched: [], available: names }],
    });
    expect(message).toContain("and 5 more");
    expect(message).not.toContain(`"C${COLLECTION_NAMES_LISTED}"`);
  });

  test("an ambiguous path shows each candidate's levels apart, and a shared name once", () => {
    const message = collectionPathRefusal("A/B", {
      kind: "ambiguous",
      candidates: [["A/B"], ["A", "B"], ["A", "B"]],
    });
    expect(message).toContain('"A/B"; "A" › "B".');
  });
});
