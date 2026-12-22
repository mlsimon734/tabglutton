// `browser.runtime.getBrowserInfo` is an IPC round trip whose answer is
// constant for the life of the browser, and several callers want it on the same
// event-page wake (the bridge's connection label, the diagnostics, and every
// duplicate grouping). One memoized call serves the page's lifetime.
// Chrome, which lacks the API, resolves to undefined — as does a call that
// fails, since no caller can do more with the error than fall back.

export interface BrowserInfo {
  name?: string;
  /** Only the diagnostics block reads this; the bridge label wants the name alone. */
  version?: string;
  /**
   * Zen's own mark: it answers `name: "Firefox"` but adds this, since Zen
   * 1.18.6b (zen-browser/desktop 466d089f). Plain Firefox has no such field.
   */
  zen?: { version?: string };
}

let cached: Promise<BrowserInfo | undefined> | null = null;

export function getBrowserInfoOnce(): Promise<BrowserInfo | undefined> {
  cached ??= (async (): Promise<BrowserInfo | undefined> => {
    try {
      return await browser.runtime.getBrowserInfo?.();
    } catch {
      return undefined;
    }
  })();
  return cached;
}

/**
 * Whether this is Zen, whose windows may be synced copies of one another
 * (`docs/ENGINEERING.md` §Zen window sync). Zen's sync setting is not
 * readable, so Zen is taken to sync.
 */
export async function isZen(): Promise<boolean> {
  return (await getBrowserInfoOnce())?.zen !== undefined;
}

/**
 * The browser's own name for a label: Zen answers `name: "Firefox"`, so its
 * `zen` field is what says Zen (#123). Undefined when the browser gave nothing.
 */
export function browserName(info: BrowserInfo | undefined): string | undefined {
  return info?.zen !== undefined ? "Zen" : info?.name;
}

/**
 * Name and version for the diagnostics block. Zen's own version leads, and the
 * Firefox it is built on follows, because a Gecko bug is filed against the latter.
 */
export function browserVersionLabel(info: BrowserInfo | undefined): string | undefined {
  if (info?.zen !== undefined) {
    const zen = info.zen.version ? `Zen ${info.zen.version}` : "Zen";
    return info.version ? `${zen} (Firefox ${info.version})` : zen;
  }
  if (!info?.name) return undefined;
  return info.version ? `${info.name} ${info.version}` : info.name;
}
