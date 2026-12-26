// The icon of each site a tab was closed on, so Recent can show it once no tab
// is left to ask. One per host and apart from the undo log: a log entry per tab
// would repeat the same few kilobytes hundreds of times, and what the log holds
// goes back to an agent.
//
// Pure over a plain object, with the two functions that touch storage last.

import { errorName } from "./diagnostics.js";
import { createTaskQueue } from "./serialize.js";

export const SITE_ICONS_KEY = "siteIcons";

/** One icon, as the browser reports it. Firefox hands over `data:`, Chrome mostly an address. */
const ICON_MAX_CHARS = 24_000;
/** All of them together; past it the sites closed longest ago lose theirs. */
export const SITE_ICONS_BUDGET_CHARS = 1_000_000;
/** Recent goes back seven calendar days (`RECENT_DAYS`), so an older icon has no row to be on. */
export const SITE_ICONS_MAX_AGE_MS = 8 * 86_400_000;

export interface SiteIcon {
  icon: string;
  /** Epoch ms a tab of this site last closed. */
  at: number;
}

export type SiteIcons = Record<string, SiteIcon>;

/** The host an icon is kept under, from a URL or a clip memory key (`a.test/x`, no scheme). */
export function iconHost(page: string): string {
  const host = page.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0] ?? "";
  return host.toLowerCase().replace(/^www\./, "");
}

/**
 * An icon that may be stored and drawn as a CSS background: http(s), or an image
 * `data:`. SVG is allowed, because a background image runs no script and loads
 * nothing.
 */
export function storableIcon(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= ICON_MAX_CHARS &&
    (/^data:image\/[a-z0-9.+-]+[;,]/i.test(value) || /^https?:\/\//i.test(value))
  );
}

export interface ClosedSite {
  url?: string | undefined;
  favIconUrl?: string | null | undefined;
  incognito?: boolean | undefined;
}

/** Remember the closed tabs' icons and forget what is too old or over budget. Never a private tab's. */
export function rememberIcons(
  icons: SiteIcons,
  tabs: readonly ClosedSite[],
  now: number,
  budget: number = SITE_ICONS_BUDGET_CHARS,
): SiteIcons {
  const next = new Map(Object.entries(icons));
  for (const tab of tabs) {
    if (tab.incognito || !tab.url || !/^https?:\/\//i.test(tab.url)) continue;
    if (storableIcon(tab.favIconUrl)) {
      next.set(iconHost(tab.url), { icon: tab.favIconUrl, at: now });
    }
  }
  let used = 0;
  const kept: [string, SiteIcon][] = [];
  for (const [host, entry] of [...next].sort(([, a], [, b]) => b.at - a.at)) {
    if (now - entry.at > SITE_ICONS_MAX_AGE_MS) break;
    used += host.length + entry.icon.length;
    if (used > budget) break;
    kept.push([host, entry]);
  }
  return Object.fromEntries(kept);
}

/** Storage is user-editable and survives upgrades, so validate what comes back. */
export function parseSiteIcons(raw: unknown): SiteIcons {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, Partial<SiteIcon> | null>).filter(
      (e): e is [string, SiteIcon] => storableIcon(e[1]?.icon) && Number.isFinite(e[1]?.at),
    ),
  );
}

export async function readSiteIcons(): Promise<SiteIcons> {
  const stored = await browser.storage.local.get(SITE_ICONS_KEY);
  return parseSiteIcons((stored as Record<string, unknown>)[SITE_ICONS_KEY]);
}

const withSiteIcons = createTaskQueue();

/** Never throws: an icon is a nicety, and the tabs it belongs to are already closed. */
export async function recordSiteIcons(tabs: readonly ClosedSite[]): Promise<void> {
  if (!tabs.some((t) => !t.incognito && t.favIconUrl)) return;
  try {
    await withSiteIcons(async () => {
      const next = rememberIcons(await readSiteIcons(), tabs, Date.now());
      await browser.storage.local.set({ [SITE_ICONS_KEY]: next });
    });
  } catch (err) {
    // The error's name only: a message could carry a page's address.
    console.warn("[tabglutton] could not record site icons", errorName(err));
  }
}
