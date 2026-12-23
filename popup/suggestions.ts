// What the popup offers to do about the backlog, once the user has asked it to.
// Each kind is a switch in Settings, off by default, and is worked out from what
// the browser already reports when the popup opens: no model, no page read, no
// timer, nothing outside the popup. Pure, beside `backlog.ts`.

import type { PopupTab } from "../src/background.js";
import { zenMirrorCopies, type SyncedTab } from "../src/dedup.js";
import type { NormalizeOpts } from "../src/normalize.js";
import { GRACE_PERIOD_MS, lastTouched } from "../src/page-ledger.js";
import type { Settings } from "../src/storage.js";
import { xPostId } from "../src/x-bookmark.js";
import { ageWords } from "./backlog.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** An X post untouched this long is old. */
export const OLD_POST_MS = 7 * DAY;
/** Fewer than this is quicker to close by hand than to be told about. */
export const MIN_OLD_POSTS = 10;
/** Tabs last used with no longer gap than this between them are one sitting. */
export const SITTING_GAP_MS = 20 * MINUTE;
export const MIN_SITTING = 8;
/** `digest_report` takes 150 items. A bigger run is a restore or a whole day, not a sitting. */
export const MAX_SITTING = 150;

export type SuggestionSetting = "suggestOldPosts" | "suggestSittings";

interface SuggestionBase {
  /** The switch that turned it on, and that dismissing it turns off. */
  setting: SuggestionSetting;
  title: string;
  /** Why it is offered, in the browser's own facts. */
  detail: string;
  tabIds: number[];
}

export type Suggestion =
  | (SuggestionBase & { kind: "close" })
  /** The extension cannot start an agent, so the user carries the prompt to one. */
  | (SuggestionBase & { kind: "prompt"; prompt: string });

type Dated = { tab: PopupTab; at: number };

/**
 * Unpinned, inactive and dated. On Zen (`syncedWindows` present) closing one
 * copy of a page closes it in every window, so a page counts once, and it is as
 * recent, and as much in use, as any copy at its index. That holds even where
 * the copies' addresses disagree: a stale copy here is a page that has moved on
 * there, and hiding a suggestion is the safe mistake.
 */
function candidates(
  tabs: readonly PopupTab[],
  syncedWindows: readonly SyncedTab[] | undefined,
  opts: NormalizeOpts,
): Dated[] {
  const mirrors = syncedWindows ? zenMirrorCopies(tabs, opts) : new Set<number>();
  const inUse = new Set<number>();
  const latest = new Map<number, number>();
  for (const copy of syncedWindows ?? []) {
    if (copy.active || copy.pinned) inUse.add(copy.index);
    // A blank stand-in was never looked at, whatever date it carries.
    if (copy.url === "about:blank") continue;
    latest.set(copy.index, Math.max(latest.get(copy.index) ?? 0, lastTouched(copy) ?? 0));
  }
  return tabs.flatMap((tab) => {
    const own = lastTouched(tab);
    if (tab.pinned || tab.active || own === undefined) return [];
    if (mirrors.has(tab.id) || inUse.has(tab.index)) return [];
    return [{ tab, at: Math.max(own, latest.get(tab.index) ?? 0) }];
  });
}

function oldPosts(dated: readonly Dated[], now: number): Suggestion | null {
  const old = dated.filter((d) => now - d.at >= OLD_POST_MS && xPostId(d.tab.url) !== null);
  if (old.length < MIN_OLD_POSTS) return null;
  const oldest = Math.min(...old.map((d) => d.at));
  return {
    kind: "close",
    setting: "suggestOldPosts",
    title: `${old.length} X posts untouched for a week`,
    detail: `The oldest was last used ${ageWords(now - oldest)}. Undo reopens them all.`,
    tabIds: old.map((d) => d.tab.id),
  };
}

function biggestSitting(dated: readonly Dated[], now: number): Suggestion | null {
  const byTime = [...dated].sort((a, b) => a.at - b.at);
  let best: Dated[] = [];
  let run: Dated[] = [];
  const settle = (): void => {
    const last = run.at(-1);
    const over = last !== undefined && now - last.at >= GRACE_PERIOD_MS;
    // `>=`: of two equal sittings, the later one is the easier to remember.
    if (over && run.length >= MIN_SITTING && run.length <= MAX_SITTING && run.length >= best.length)
      best = run;
  };
  for (const d of byTime) {
    const last = run.at(-1);
    if (last && d.at - last.at > SITTING_GAP_MS) {
      settle();
      run = [];
    }
    run.push(d);
  }
  settle();
  const first = best[0];
  const last = best.at(-1);
  if (!first || !last) return null;
  return {
    kind: "prompt",
    setting: "suggestSittings",
    title: `${best.length} tabs last used in one sitting`,
    detail: `${ageWords(now - last.at)}, and not since. An agent reads them; you approve.`,
    tabIds: best.map((d) => d.tab.id),
    // Times and a count only: a title or an address is page-written, and this is
    // text the user is about to hand an agent as their own words.
    prompt:
      `Use the digest skill on one sitting of my browser tabs: the ${best.length} or so whose ` +
      `lastAccessed (openedAt where there is none) is from ${first.at} to ${last.at} (epoch ms). ` +
      `Leave out pinned and active tabs.`,
  };
}

/** The suggestions the user turned on that have something to say, cheapest to act on first. */
export function suggestions(
  tabs: readonly PopupTab[],
  settings: Pick<Settings, SuggestionSetting | "bridgeEnabled">,
  syncedWindows: readonly SyncedTab[] | undefined,
  opts: NormalizeOpts,
  now: number,
): Suggestion[] {
  if (!settings.suggestOldPosts && !settings.suggestSittings) return [];
  const dated = candidates(tabs, syncedWindows, opts);
  return [
    settings.suggestOldPosts ? oldPosts(dated, now) : null,
    // Without the bridge no agent can see the tabs, so there is nothing to offer.
    settings.suggestSittings && settings.bridgeEnabled ? biggestSitting(dated, now) : null,
  ].filter((s) => s !== null);
}
