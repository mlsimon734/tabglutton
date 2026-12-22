// Where the page ledger lives, and the tab events that feed it. The model is
// pure and lives in `page-ledger.ts`; this half touches `browser.*` and is
// live-only.
//
// Both halves of the state are in storage, never only in memory: a Chrome MV3
// worker or a Firefox event page can be stopped between any two tab events.
// Pending opens are `storage.session` (they mean nothing after a restart, whose
// tab ids are new); page records are `storage.local`. Every event goes through
// one batched store, so a burst of opens is one read and one write of each.
//
// Opener and page addresses are page-written: no line here logs one.

import type { NormalizeOpts } from "./normalize.js";
import {
  applyProvenance,
  ledgerKey,
  PAGE_LEDGER_KEY,
  parsePageLedger,
  parsePendingOpens,
  PENDING_OPENS_KEY,
  pruneDue,
  type PageLedger,
  type ProvenanceEvent,
  type ProvenanceState,
} from "./page-ledger.js";
import { createBatchedStore } from "./serialize.js";
import { queryAllTabs, tabUrl } from "./tab-close.js";

export async function loadPageLedger(): Promise<PageLedger> {
  const stored = await browser.storage.local.get(PAGE_LEDGER_KEY);
  return parsePageLedger((stored as Record<string, unknown>)[PAGE_LEDGER_KEY]);
}

async function readState(): Promise<ProvenanceState> {
  const [local, session] = await Promise.all([
    browser.storage.local.get(PAGE_LEDGER_KEY),
    browser.storage.session.get(PENDING_OPENS_KEY),
  ]);
  return {
    ledger: parsePageLedger((local as Record<string, unknown>)[PAGE_LEDGER_KEY]),
    pending: parsePendingOpens((session as Record<string, unknown>)[PENDING_OPENS_KEY]),
  };
}

async function writeState(next: ProvenanceState, before: ProvenanceState): Promise<void> {
  await Promise.all([
    next.ledger === before.ledger
      ? null
      : browser.storage.local.set({ [PAGE_LEDGER_KEY]: next.ledger }),
    next.pending === before.pending
      ? null
      : browser.storage.session.set({ [PENDING_OPENS_KEY]: next.pending }),
  ]);
}

const updateProvenance = createBatchedStore(readState, writeState);

/** Fold one event in. Never throws: the ledger is a record, not a gate. */
async function record(event: ProvenanceEvent, opts: NormalizeOpts): Promise<void> {
  try {
    await updateProvenance((state) => applyProvenance(state, event, opts, Date.now()));
  } catch (err) {
    console.warn(`[tabglutton] page ledger: could not record a tab ${event.type}`, err);
  }
}

/** On every wake: dates the session if nothing has yet (the startup guard). */
export function recordWake(opts: NormalizeOpts): Promise<void> {
  return record({ type: "wake" }, opts);
}

/**
 * Each tab's `created` event while its opener is being looked up. A tab's
 * other events wait on it, so the batched store sees them in the order they
 * happened: a link opened in the background can commit its URL before the
 * lookup answers, and a commit applied ahead of its `created` finds no pending
 * open and records nothing.
 */
const creating = new Map<number, Promise<void>>();

function afterCreated(tabId: number): Promise<void> {
  return creating.get(tabId) ?? Promise.resolve();
}

/**
 * `tabs.onCreated`. The opener is asked for now, because it may be closed by
 * the time this tab commits a URL. A tab created discarded is never an open, so
 * its opener is not looked up. `lastAccessed` goes in as the tab arrived: a
 * restored tab already carries its old one (`usedBeforeCreated`).
 */
export function recordTabCreated(tab: browser.tabs.Tab, opts: NormalizeOpts): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return Promise.resolve();
  const done = (async () => {
    let openerUrl: string | undefined;
    if (tab.openerTabId !== undefined && tab.discarded !== true) {
      try {
        openerUrl = tabUrl(await browser.tabs.get(tab.openerTabId));
      } catch {
        // Already gone: the open is still recorded, without an opener.
      }
    }
    await record(
      {
        type: "created",
        tabId,
        ...(tab.discarded === true ? { discarded: true } : {}),
        ...(tab.lastAccessed !== undefined ? { lastAccessed: tab.lastAccessed } : {}),
        ...(openerUrl !== undefined ? { openerUrl } : {}),
      },
      opts,
    );
  })();
  creating.set(tabId, done);
  void done.finally(() => {
    if (creating.get(tabId) === done) creating.delete(tabId);
  });
  return done;
}

export function recordTabReplaced(
  added: number,
  removed: number,
  opts: NormalizeOpts,
): Promise<void> {
  return record({ type: "replaced", added, removed }, opts);
}

export async function recordTabRemoved(tabId: number, opts: NormalizeOpts): Promise<void> {
  await afterCreated(tabId);
  return record({ type: "removed", tabId }, opts);
}

/**
 * `tabs.onUpdated` with a `url` change. Only a web URL can commit an open.
 * `lastAccessed` is the tab's as the URL committed, so a tab restored into
 * after its creation is caught here.
 */
export async function recordTabUrl(
  tabId: number,
  url: string,
  lastAccessed: number | undefined,
  opts: NormalizeOpts,
): Promise<void> {
  if (ledgerKey(url, opts) === null) return;
  await afterCreated(tabId);
  return record(
    { type: "committed", tabId, url, ...(lastAccessed !== undefined ? { lastAccessed } : {}) },
    opts,
  );
}

/**
 * Drop old records no open tab matches, at most once a day. Reads every
 * window's tabs, so it runs off the startup path, after the badge.
 */
export async function pruneLedgerIfDue(opts: NormalizeOpts): Promise<void> {
  try {
    if (!pruneDue(await loadPageLedger(), Date.now())) return;
    const openKeys = new Set<string>();
    for (const tab of await queryAllTabs()) {
      const key = ledgerKey(tabUrl(tab), opts);
      if (key !== null) openKeys.add(key);
    }
    await record({ type: "prune", openKeys }, opts);
  } catch (err) {
    console.warn("[tabglutton] page ledger: could not prune", err);
  }
}
