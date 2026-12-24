// Telling a woken tab's real "complete" from the one Firefox sends first.
// docs/ENGINEERING.md §Waking tabs.

/** How long a "complete" with no "loading" before it waits to be contradicted. */
const UNANNOUNCED_COMPLETE_GRACE_MS = 1_000;

export interface LoadWatch {
  /** The tab is about to be reloaded: only a load that starts after this counts. */
  reloading: () => void;
  /** Feed every status change of the tab. */
  status: (status: string) => void;
  stop: () => void;
}

/**
 * Calls `onLoaded` when the tab has loaded. Firefox answers the reload of a
 * discarded tab by restoring it first, which fires "complete" before the page
 * has begun to load, then "loading", then the "complete" that means it. So after
 * `reloading()`, a "complete" counts at once only behind a "loading"; one that
 * stands alone counts if nothing follows it.
 */
export function createLoadWatch(
  onLoaded: () => void,
  graceMs: number = UNANNOUNCED_COMPLETE_GRACE_MS,
): LoadWatch {
  let needsLoading = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  return {
    reloading() {
      needsLoading = true;
    },
    status(status) {
      clearTimeout(grace);
      if (status === "loading") needsLoading = false;
      if (status !== "complete") return;
      if (needsLoading) grace = setTimeout(onLoaded, graceMs);
      else onLoaded();
    },
    stop() {
      clearTimeout(grace);
    },
  };
}
