// The result toast the popup and the full view share: one line saying what just
// happened, with Undo while it applies. Every close comes with one — never a
// confirmation prompt: the close happens, and taking it back is one press of
// the button, `u`, or ⌘/Ctrl+Z, for ten seconds. After that the batch is still
// in the undo log, and the full view's Recent can still put it back.
//
// The element is a `role="status"` region, so its text is announced once when
// the toast appears. The countdown sits apart in an `aria-hidden` span: written
// into the announced text, it re-announced the whole toast every second.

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

export function mountToast(root: HTMLElement): Toast {
  const textEl = root.querySelector<HTMLElement>(".toast-text");
  const countEl = root.querySelector<HTMLElement>(".toast-count");
  const undoBtn = root.querySelector<HTMLButtonElement>(".toast-undo");
  if (!textEl || !countEl || !undoBtn) throw new Error("toast markup is missing a part");

  let onUndo: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const clear = (): void => {
    if (timer !== null) clearInterval(timer);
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
      let remaining = TOAST_SECONDS;
      textEl.textContent = text;
      undoBtn.hidden = onUndo === null;
      countEl.hidden = onUndo === null;
      countEl.textContent = `${remaining}s`;
      root.hidden = false;
      timer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) clear();
        else countEl.textContent = `${remaining}s`;
      }, 1000);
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
