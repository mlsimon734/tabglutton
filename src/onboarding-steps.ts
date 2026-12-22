// The walkthrough's sequence and the shortcuts it teaches. Pure, so the one
// rule that has bitten before (a step leaving the sequence under the user's
// feet) is pinned by a test rather than by the page.

/**
 * A *sequence of keys*, not a count: the `obsidian` step is the one page that
 * bootstraps the external-protocol grant (`docs/ENGINEERING.md` §Obsidian
 * launch), so it disappears entirely for someone filing to plain files rather
 * than sitting there as a dead screen.
 */
export const STEP_KEYS = ["welcome", "destination", "obsidian", "start"] as const;
export type StepKey = (typeof STEP_KEYS)[number];

export type Destination = "obsidian" | "file";

export function visibleSteps(destination: Destination): StepKey[] {
  return STEP_KEYS.filter((key) => key !== "obsidian" || destination === "obsidian");
}

/**
 * Where to land when `requested` is not in the sequence any more. Only the
 * destination choice can take a step away, so that is where to go back to.
 */
export function landingStep(requested: StepKey, steps: readonly StepKey[]): StepKey {
  return steps.includes(requested) ? requested : "destination";
}

export type StepMark = "done" | "current" | "upcoming";

export function stepMark(
  key: StepKey,
  current: StepKey,
  steps: readonly StepKey[],
): StepMark | null {
  const at = steps.indexOf(key);
  if (at === -1) return null;
  const now = steps.indexOf(current);
  return at < now ? "done" : at === now ? "current" : "upcoming";
}

/** The parts of `commands.Command` this reads. */
export interface CommandLike {
  name?: string;
  shortcut?: string;
}

export interface Shortcuts {
  /** Opens the popup. Null when the user or the browser left it unbound. */
  popup: string | null;
  /** Opens the full view in a tab. */
  fullView: string | null;
}

/**
 * Read from `commands.getAll`, never from the manifest's suggestion: Chrome
 * drops a suggested key that collides with another extension's, and either
 * browser lets the user rebind or clear it.
 */
export function shortcutsFrom(commands: readonly CommandLike[]): Shortcuts {
  const bound = (name: string): string | null => {
    const key = commands.find((c) => c.name === name)?.shortcut?.trim();
    return key ? key : null;
  };
  return { popup: bound("_execute_action"), fullView: bound("open-cockpit") };
}
