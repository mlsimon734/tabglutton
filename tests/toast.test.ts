import { describe, expect, test } from "bun:test";
import { isUndoKey } from "../popup/toast.js";

function key(k: string, mods: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  } as KeyboardEvent;
}

describe("isUndoKey()", () => {
  test("u, and ⌘Z or Ctrl+Z", () => {
    expect(isUndoKey(key("u"))).toBe(true);
    expect(isUndoKey(key("z", { metaKey: true }))).toBe(true);
    expect(isUndoKey(key("z", { ctrlKey: true }))).toBe(true);
  });

  test("not redo, not a bare z, not U with Shift or another modifier", () => {
    expect(isUndoKey(key("z", { metaKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoKey(key("z"))).toBe(false);
    expect(isUndoKey(key("U", { shiftKey: true }))).toBe(false);
    expect(isUndoKey(key("u", { altKey: true }))).toBe(false);
  });
});
