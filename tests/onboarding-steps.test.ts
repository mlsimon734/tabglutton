import { describe, expect, test } from "bun:test";
import {
  landingStep,
  shortcutsFrom,
  STEP_KEYS,
  stepMark,
  visibleSteps,
} from "../src/onboarding-steps.js";

describe("visibleSteps", () => {
  test("a vault walkthrough asks for the Obsidian prompt", () => {
    expect(visibleSteps("obsidian")).toEqual([...STEP_KEYS]);
  });

  test("a walkthrough that files to disk never shows it", () => {
    expect(visibleSteps("file")).toEqual(["welcome", "destination", "start"]);
  });
});

describe("landingStep", () => {
  test("keeps a step that is still in the sequence", () => {
    expect(landingStep("start", visibleSteps("file"))).toBe("start");
  });

  test("goes back to the destination when the step left the sequence", () => {
    expect(landingStep("obsidian", visibleSteps("file"))).toBe("destination");
  });
});

describe("stepMark", () => {
  const steps = visibleSteps("obsidian");

  test("marks the steps before, at and after the current one", () => {
    expect(stepMark("welcome", "obsidian", steps)).toBe("done");
    expect(stepMark("obsidian", "obsidian", steps)).toBe("current");
    expect(stepMark("start", "obsidian", steps)).toBe("upcoming");
  });

  test("a step outside the sequence has no mark", () => {
    expect(stepMark("obsidian", "start", visibleSteps("file"))).toBeNull();
  });
});

describe("shortcutsFrom", () => {
  test("reads both commands' live bindings", () => {
    expect(
      shortcutsFrom([
        { name: "_execute_action", shortcut: "Alt+Shift+G" },
        { name: "open-cockpit", shortcut: "Ctrl+Shift+F" },
      ]),
    ).toEqual({ popup: "Alt+Shift+G", fullView: "Ctrl+Shift+F" });
  });

  test("an unbound or missing command is null, not the manifest's suggestion", () => {
    expect(shortcutsFrom([{ name: "_execute_action", shortcut: "" }])).toEqual({
      popup: null,
      fullView: null,
    });
  });
});
