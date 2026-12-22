// The result toast the popup and the full view share: one line saying what just
// happened, with Undo while it applies. Every close comes with one — never a
// confirmation prompt: the close happens, and taking it back is one press of
// the button, `u`, or ⌘/Ctrl+Z, for ten seconds. After that the batch is still
// in the undo log, and the full view's Recent can still put it back.
//
// What a screen reader hears goes through the page's announcer, a live region
// that is always rendered: the toast itself starts `hidden`, and a live region
// that is `display: none` when its first text arrives is not announced at all.
// The time left is a hairline draining along the toast's bottom edge,
// `aria-hidden` and not text: a number beside Undo read as a count of what
// would come back, and written into announced text it re-announced the toast
// every second.

export const TOAST_SECONDS = 10;

export interface Toast {
  /** Replace whatever is showing. With `undo`, the toast offers Undo. */
  show(text: string, undo?: () => void): void;
  clear(): void;
  /** Run the showing toast's Undo. False when there is none. */
  undo(): boolean;
  /**
   * `u`, or ⌘/Ctrl+Z, while an Undo is offered. The caller says whether focus is
   * in a text field, where both keys belong to the field.
   */
  handleKey(e: KeyboardEvent, inField: boolean): boolean;
}

export function isUndoKey(e: KeyboardEvent): boolean {
  if (e.altKey || e.shiftKey) return false;
  if (e.metaKey || e.ctrlKey) return e.key === "z" || e.key === "Z";
  return e.key === "u";
}

/**
 * Say `text` through a polite live region. Emptied first and filled a frame
 * later, so the same sentence twice in a row (two closes of one tab each) is
 * still heard twice.
 */
export function announce(live: HTMLElement, text: string): void {
  live.textContent = "";
  requestAnimationFrame(() => {
    live.textContent = text;
  });
}

export function mountToast(root: HTMLElement, live: HTMLElement): Toast {
  const textEl = root.querySelector<HTMLElement>(".toast-text");
  const timerEl = root.querySelector<HTMLElement>(".toast-timer");
  const undoBtn = root.querySelector<HTMLButtonElement>(".toast-undo");
  if (!textEl || !timerEl || !undoBtn) throw new Error("toast markup is missing a part");
  timerEl.style.setProperty("--toast-ms", `${TOAST_SECONDS * 1000}ms`);

  let onUndo: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    onUndo = null;
    root.hidden = true;
  };

  const undo = (): boolean => {
    const run = onUndo;
    if (!run) return false;
    clear();
    run();
    return true;
  };

  undoBtn.addEventListener("click", () => void undo());

  return {
    show(text, undoFn) {
      clear();
      onUndo = undoFn ?? null;
      textEl.textContent = text;
      announce(live, onUndo ? `${text}. Press U to undo.` : text);
      undoBtn.hidden = onUndo === null;
      timerEl.hidden = onUndo === null;
      root.hidden = false;
      // Restart the drain: the same element showing a new toast keeps its
      // finished animation unless it is taken off and put back.
      timerEl.classList.remove("is-running");
      void timerEl.offsetWidth;
      timerEl.classList.add("is-running");
      timer = setTimeout(clear, TOAST_SECONDS * 1000);
    },
    clear,
    undo,
    handleKey(e, inField) {
      if (onUndo === null || inField || !isUndoKey(e)) return false;
      e.preventDefault();
      return undo();
    },
  };
}
