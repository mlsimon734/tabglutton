// Builders shared by the test files. A file that needs other defaults wraps one.

import type { PopupTab } from "../src/background.js";
import type { ClipPayload } from "../src/clip-format.js";
import type { DigestItemRecord, DigestRecord, LiveTab } from "../src/digest.js";
import { normalizeUrl } from "../src/normalize.js";
import { BUILT_IN_RULES, type SiteRule } from "../src/site-rules.js";

export const githubRule = BUILT_IN_RULES.find((r) => r.id === "github") as SiteRule;

export function makePayload(partial: Partial<ClipPayload> = {}): ClipPayload {
  return {
    title: "Example Title",
    url: "https://example.com/article",
    author: "Ada Lovelace",
    published: "2026-01-15",
    description: "A short description.",
    site: "example.com",
    wordCount: 100,
    markdown: "# Heading\n\nBody text.",
    ...partial,
  };
}

export function popupTab(id: number, extra: Partial<PopupTab> = {}): PopupTab {
  return {
    id,
    title: `tab-${id}`,
    url: `https://a.test/${id}`,
    favIconUrl: undefined,
    lastAccessed: 0,
    active: false,
    pinned: false,
    discarded: false,
    windowId: 1,
    index: id,
    ...extra,
  };
}

export function liveTab(id: number, url: string, extra: Partial<LiveTab> = {}): LiveTab {
  return {
    id,
    url,
    windowId: 1,
    index: 0,
    incognito: false,
    pinned: false,
    active: false,
    hidden: false,
    discarded: false,
    ...extra,
  };
}

export function digestItem(url: string, extra: Partial<DigestItemRecord> = {}): DigestItemRecord {
  return {
    url,
    title: url,
    fate: "close",
    reason: "r",
    tabIdHint: 1,
    anchor: { windowId: 1, incognito: false },
    observed: { open: true },
    ...extra,
  };
}

export function digestRecord(
  items: DigestItemRecord[],
  extra: Partial<DigestRecord> = {},
): DigestRecord {
  return {
    id: "0".repeat(32),
    receivedAt: 1000,
    reporter: {},
    sitting: { sources: [] },
    items,
    closes: [],
    mirror: { state: "pending" },
    ...extra,
  };
}

/** `normalizeUrl` for a URL the test knows is a page. */
export function pageKey(url: string): string {
  const key = normalizeUrl(url, {});
  if (key === null) throw new Error(`not a page: ${url}`);
  return key;
}
