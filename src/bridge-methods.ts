// Extension-side implementations of the bridge methods (see docs/BRIDGE.md).
// Everything that touches the real page — extraction, the Obsidian handoff — is
// injected as a dependency by background.ts, which already owns that machinery;
// this module only adds the tab/undo-log surface the agent sees.
//
// Trust boundary: read + file + close, plus `zotero_attach_pdf`'s fetch of a
// PDF from a known paper host (docs/BRIDGE.md §Trust boundary). No navigation,
// no scripting beyond the existing Defuddle clipper, and every close is logged
// before it happens.

import { clipContentHash } from "./clip-hash.js";
import type { ThinClipVerdict } from "./clip-guard.js";
import { clipDownloadPath, saveClipFile, type SavedClipFile } from "./clip-file.js";
import { markdownForClip, OBSIDIAN_HANDOFF_GAP_MS, resolveClipRequest } from "./clip-format.js";
import type { ClipPayload } from "./clip-format.js";
import {
  asRecord,
  BridgeRequestError,
  DIGEST_REPORT_NEXT,
  errorMessage,
  parseClipConfirmParams,
  parseDigestMirrorParams,
  parseDigestReportParams,
  parseTabClipParams,
  parseZoteroAttachPdfParams,
  parseTabReadParams,
  parseTabsCloseParams,
  parseTabsListParams,
  selectTabs,
  parseTabsLoadParams,
  parseUndoCloseParams,
  READING_NOTE,
  SAVE_SERVICES,
  speaksReadwise,
  toReadwiseItem,
  TABS_LOAD_DEADLINE_MS,
  type BridgeErrorCode,
  type BridgeTab,
  type BridgeWireMethod,
  type ClipMark,
  type DigestReportResult,
  type FileClipResult,
  type ObsidianClipResult,
  type TabClipParams,
  type TabClipResult,
  type TabLoadOutcome,
  type TabReadResult,
  type TabsCloseResult,
  type TabsListResult,
  type TabsLoadResult,
  type UndoCloseResult,
  type ZoteroAttachPdfParams,
  type ZoteroAttachPdfResult,
  type ZoteroClipResult,
} from "./bridge-protocol.js";
import {
  clipMarkFor,
  loadClipMemory,
  lookupClip,
  recordClip,
  type ClipMemory,
  type ClipTarget,
} from "./clip-memory.js";
import { digestCounts, digestId, noteSourceFor, observeReport, withRoutes } from "./digest.js";
import { announceDigestsChanged, insertDigest, toLiveTab, updateDigest } from "./digest-store.js";
import type { NormalizeOpts } from "./normalize.js";
import { isPdfUrl, tabExportSource, urlPaperSource } from "./paper-source.js";
import { abstractPageRead } from "./landing-page.js";
import { getFilePlatformOnce } from "./platform.js";
import { isPlaceholderReading, readWhenSettled } from "./read-settle.js";
import { createTaskQueue, delay } from "./serialize.js";
import type { ZoteroSaveReceipt } from "./zotero.js";
import type { ZoteroCitation } from "./zotero-item.js";
import { pickRule, ruleLabel, type SiteRule } from "./site-rules.js";
import { clipDestinationFor, normalizeOptsFrom, notesPlace, type Settings } from "./storage.js";
import { CLIP_ORIGINS, DOWNLOADS_REMEDY, downloadsGrant, hasOrigins } from "./permissions.js";
import { IS_CHROME } from "./target.js";
import { isZen } from "./browser-info.js";
import { duplicateKeepers, zenMirrorCopies, zenStandIns } from "./dedup.js";
import { closeTabs, queryAllTabs, tabUrl, undoClose } from "./tab-close.js";
import { lookupPage, type PageLedger } from "./page-ledger.js";
import { loadPageLedger } from "./page-ledger-store.js";

/**
 * Appended to every "no such tab id" error. A stale id reads as "the tab was
 * closed", but Chrome hands a discarded tab a *brand new* id — so a listing
 * taken before a memory-pressure unload points at ids that no longer resolve
 * even though the tabs are all still sitting there. Triage runs list once and
 * act later, which is exactly when this bites.
 */
const STALE_ID_HINT =
  "It may have been closed, or unloaded and given a new id (Chrome does this when it discards a tab). Re-run tabs_list for current ids.";

/** The single place the hint is attached — throwing and per-tab paths alike. */
function missingTabReason(message: string): string {
  return `${message} ${STALE_ID_HINT}`;
}

/** The only way to raise "no such tab id" as a whole-call failure. */
function failMissingTab(message: string): never {
  fail("not-found", missingTabReason(message));
}

/** The browser's answer to "does this id still resolve?", failure swallowed. */
async function tryGetTab(tabId: number): Promise<browser.tabs.Tab | null> {
  try {
    return await browser.tabs.get(tabId);
  } catch {
    return null;
  }
}

/**
 * Every lookup that should fail the whole call goes through here, so the hint
 * cannot be attached to some of them and not others. `tab_clip`'s close step is
 * deliberately not one of these — the note is already filed by then.
 */
async function getTabOrFail(tabId: number): Promise<browser.tabs.Tab> {
  return (await tryGetTab(tabId)) ?? failMissingTab(`No tab with id ${tabId}.`);
}

export interface BridgeExtractResult {
  ok: boolean;
  payload?: ClipPayload;
  error?: string;
  /**
   * The extraction itself succeeded and was refused for being too thin to be a
   * clip (`src/clip-guard.ts`); `ok` is false and the refused text hangs off the
   * verdict, not off `payload`. Its own field rather than an `error` prefix,
   * because `readTab` has to branch on it before it starts diagnosing a failure
   * that did not happen. Mirrors `ClipCurrentResponse` in `background.ts`, whose
   * comment records where a divergence between the two actually fails.
   */
  guarded?: ThinClipVerdict & { payload: ClipPayload };
  /** Age of the document that was read; see `src/read-settle.ts`. */
  documentAgeMs?: number;
}

export interface BridgeMethodDeps {
  getSettings: () => Settings;
  /**
   * Extract the tab through Defuddle WITHOUT waking it. Waking is its own
   * explicitly-gated act (`tabs_load`), so reading never navigates as a side
   * effect — a discarded tab is reported as discarded instead. `deadline` is
   * epoch ms, and covers any wait for the page or for other reads.
   */
  extract: (tabId: number, deadline: number) => Promise<BridgeExtractResult>;
  /**
   * What a read finally saw of a page, once per read: attempts made while the
   * page was still rendering are not the page's own voice.
   */
  recordRead: (tabId: number, payload: ClipPayload) => void;
  /** Reload a discarded tab and resolve once it is loaded. Backs `tabs_load`. */
  load: (tabId: number, timeoutMs: number) => Promise<void>;
  openObsidianUrl: (url: string) => Promise<void>;
  copyToClipboardViaTab: (tabId: number, text: string) => Promise<boolean>;
  /**
   * Read this tab's citation data and answer whether it is a paper — the very
   * same question the popup's Devour asks, injected rather than re-derived so
   * the verdict cannot drift. `null` is "not a paper"; the citation is the
   * item to file.
   *
   * Only the page's verdict; whether the user routes papers at all is the
   * caller's to check, because that answer also decides whether the tab is
   * touched in the first place.
   *
   * Rejects when the page could not be read. Never a `null`: the caller must
   * not read "I could not ask" as "this is not a paper".
   */
  zoteroCitation: (tabId: number, url: string) => Promise<ZoteroCitation | null>;
  /**
   * File a routed paper through Zotero's local API, into `collectionPath` when
   * the agent named one and the setting's collection otherwise. Resolves only
   * once the item has been read back from the library; rejects with a sentence
   * naming the remedy.
   */
  saveToZotero: (citation: ZoteroCitation, collectionPath?: string) => Promise<ZoteroSaveReceipt>;
  /**
   * Attach the PDF an item already in the library lacks, from an address its
   * own data gives. Rejects with a sentence naming the remedy.
   */
  attachZoteroPdf: (ref: ZoteroAttachPdfParams) => Promise<ZoteroAttachPdfResult>;
}

/**
 * Per-tab ceiling, held separate from the batch deadline so one page that never
 * finishes cannot spend the whole call's budget: it is reported pending and the
 * next tab gets its turn.
 */
const TAB_LOAD_TIMEOUT_MS = 20_000;

/**
 * How many pages load at once. Anyone with a backlog big enough to need
 * `tabs_load` is running an auto-discarder because memory is scarce, and waking
 * twenty pages simultaneously would spend exactly what the discarder saved.
 */
const TABS_LOAD_CONCURRENCY = 3;

/**
 * One read's whole budget, under BRIDGE_REQUEST_TIMEOUT_MS so that the agent is
 * told what went wrong with the page instead of that Gullet stopped waiting.
 */
const TAB_READ_DEADLINE_MS = 40_000;

/**
 * Gecko was observed rejecting the first script injection after `tabs_load`
 * reported a page ready even though the extension still held its host grant.
 * The identical extraction succeeded a moment later; keep this pause local to
 * that measured error instead of delaying or repeating every failed read.
 */
const TRANSIENT_EXTRACT_RETRY_MS = 250;
const NO_INJECTION_TARGET_ERROR = "missing host permission for the tab";

/**
 * Appended when the retry has been spent. Gecko raises the message above for
 * *any* injection that came back with no results, so it names a permission
 * whether or not one is missing — say what is actually known instead of
 * repeating it, and never advise a retry that cannot help.
 */
const NO_INJECTION_TARGET_HINT =
  "Firefox reports this whenever no frame accepted the injection: the page may have been navigating, or it may be one the engine keeps closed to extensions (its own add-on, support, and account sites). The host grant is held, so a second failure means this page cannot be read.";

/**
 * Said in place of NO_INJECTION_TARGET_HINT when the tab's address is a PDF:
 * Firefox's PDF viewer takes no injection, and no permission changes that, so
 * the agent is not sent after one (#95).
 */
const PDF_VIEWER_HINT =
  "This tab shows a PDF in the browser's PDF viewer, which takes no script, so Tabglutton cannot read its text. No permission or retry changes that. A PDF on arXiv, OpenReview, ACL Anthology or PMLR is answered from its abstract page instead.";

/**
 * Appended when routing could not read a tab's citation data, which is the one
 * thing that decides whether it is a paper. The page is left open rather than
 * guessed about; the engine's own message, and NO_INJECTION_TARGET_HINT when it
 * applies, say why. No retry advice: `zoteroClip` has already spent the one
 * retry that helps.
 */
const CITATION_UNREADABLE_HINT =
  "The user routes papers to Zotero, and Tabglutton could not tell whether this tab is one, so it was left open rather than filed somewhere the user did not choose.";

/** Pure so the engine-string gate can be pinned without a browser harness. */
export function isNoInjectionTargetError(message: string | undefined): boolean {
  return message?.toLowerCase().includes(NO_INJECTION_TARGET_ERROR) === true;
}

function fail(code: BridgeErrorCode, message: string): never {
  throw new BridgeRequestError(code, message);
}

/** The second half of `loadedTab`, for a caller that already holds the tab. */
function requireLoaded(tab: browser.tabs.Tab, tabId: number): browser.tabs.Tab {
  // Deliberately the committed `tab.url`, not the `tabUrl` fallback: a tab
  // still resolving its `pendingUrl` has no document to extract, and `wake` is
  // false here, so there is nothing to wait for either.
  if (!isHttpUrl(tab.url)) {
    fail("unsupported", "Only http and https pages can be read.");
  }
  if (tab.discarded) {
    fail(
      "tab-discarded",
      `Tab ${tabId} is unloaded, so its content cannot be read. Wake it with tabs_load and read it again; if that reports the capability is off, the tab needs a manual load.`,
    );
  }
  return tab;
}

/** Distinguish a real missing host grant from an injection failure. */
async function requireClipAccess(): Promise<void> {
  if (await hasOrigins(CLIP_ORIGINS)) return;
  fail(
    "not-enabled",
    "Tabglutton has no access to page contents, so tabs cannot be read or clipped. " +
      "Ask the user to open the Tabglutton popup and run Devour once — that is where " +
      "the browser asks for the permission.",
  );
}

/** Why `tabs_close` leaves a Zen stand-in open; see `zenStandIns`. */
const STAND_IN_REASON =
  "On Zen, a tab that reads about:blank in a window not showing its page is that page's synced copy, and closing it would close the page itself. Close the page from the window that shows it — re-run tabs_list for its id.";

/** Defuddle needs a real document; `about:`, `file:`, and the rest never have one. */
export function isHttpUrl(url: string | undefined): boolean {
  return url?.startsWith("http://") === true || url?.startsWith("https://") === true;
}

/**
 * `memory` and `opts` come from the caller rather than being read here: a
 * listing maps up to a few thousand tabs and the memory is one `storage.local`
 * read for all of them.
 */
function toBridgeTab(
  tab: browser.tabs.Tab,
  memory: ClipMemory,
  opts: NormalizeOpts,
  keepers: ReadonlyMap<number, number>,
  ledger: PageLedger,
): BridgeTab | null {
  const url = tabUrl(tab);
  if (tab.id === undefined || url === undefined) return null;
  const bridgeTab: BridgeTab = {
    id: tab.id,
    title: tab.title ?? "",
    url,
    windowId: tab.windowId ?? -1,
    index: tab.index,
  };
  // Everything below is omitted unless it says something. See BridgeTab: a
  // listing is repeated once per tab into a model's context, and false flags
  // were most of what it carried.
  if (tab.lastAccessed !== undefined && tab.lastAccessed > 0) {
    bridgeTab.lastAccessed = tab.lastAccessed;
  }
  if (tab.discarded === true) bridgeTab.discarded = true;
  if (tab.pinned) bridgeTab.pinned = true;
  if (tab.active) bridgeTab.active = true;
  // Chrome has no `tab.hidden` at all, so there it is never a signal either way.
  if (!IS_CHROME && tab.hidden === true) bridgeTab.hidden = true;
  const clipped = lookupClip(memory, url, opts);
  if (clipped) bridgeTab.clipped = clipMarkFor(clipped);
  const keeper = keepers.get(tab.id);
  if (keeper !== undefined) bridgeTab.dupOf = keeper;
  const opened = lookupPage(ledger, url, opts);
  if (opened) {
    bridgeTab.openedAt = opened.firstSeen;
    if (opened.openedFrom !== undefined) bridgeTab.openedFrom = opened.openedFrom;
  }
  return bridgeTab;
}

export class BridgeMethodRunner {
  private readonly deps: BridgeMethodDeps;
  /** Serializes Obsidian handoffs; the OS clipboard is a global resource. */
  private readonly handoffQueue = createTaskQueue();
  /** Serializes file writes; `uniquify` picks a name against the filesystem. */
  private readonly fileQueue = createTaskQueue();

  constructor(deps: BridgeMethodDeps) {
    this.deps = deps;
  }

  async run(method: BridgeWireMethod, params: unknown): Promise<unknown> {
    switch (method) {
      case "tabs_list":
        return this.tabsList(params);
      case "tabs_load":
        return this.tabsLoad(params);
      case "tab_read":
        return this.tabRead(params);
      case "tab_clip":
        return this.tabClip(params);
      case "tabs_close":
        return this.tabsClose(params);
      case "undo_close":
        return this.undoClose(params);
      case "clip_confirm":
        return this.clipConfirm(params);
      case "digest_report":
        return this.digestReport(params);
      case "digest_mirror":
        return this.digestMirror(params);
      case "zotero_attach_pdf":
        return this.zoteroAttachPdf(params);
    }
  }

  /**
   * Attach a PDF to an item already in the library (#137): the repair for a
   * save whose PDF failed, or a paper `tab_clip` found already there without
   * one. Opens, wakes and closes no tab; an ACM paper's PDF is fetched from
   * inside a loaded tab already showing it. Gated by the user's own routing
   * switch, like every other Zotero write the bridge can cause.
   */
  private async zoteroAttachPdf(raw: unknown): Promise<ZoteroAttachPdfResult> {
    const ref = parseZoteroAttachPdfParams(raw);
    if (!this.deps.getSettings().zoteroRoutingEnabled) {
      fail(
        "not-enabled",
        "Route papers to Zotero is off in Tabglutton's settings, so no PDF was attached. The user can turn it on there.",
      );
    }
    try {
      return await this.deps.attachZoteroPdf(ref);
    } catch (err) {
      fail("zotero-failed", errorMessage(err));
    }
  }

  /**
   * Gullet found the note this extension could only report having launched.
   * Raises that page's clip memory to `verified` — see `ClipConfirmParams` for
   * why the sidecar is the only party that can say so, and
   * `BRIDGE_SIDECAR_METHODS` for why no agent can.
   *
   * Obsidian by construction: it is sent only after a vault check, because the
   * file destination is confirmed by the browser that watched the download and
   * Gullet deliberately verifies nothing there.
   */
  private async clipConfirm(raw: unknown): Promise<{ recorded: true }> {
    const { url } = parseClipConfirmParams(raw);
    await this.noteClip(url, "verified", "obsidian");
    return { recorded: true };
  }

  /**
   * Store an agent's digest for the user to act on — and do nothing else.
   * Nothing is grouped, filed, or closed here; that waits for a click in the
   * full view's Digest panel, which re-resolves every item at that moment.
   *
   * Identical reports are one digest (`digestId` is a content hash), so a report
   * re-sent after a timeout answers `duplicate` with the mirror state it already
   * has, and Gullet re-attempts only a mirror that never landed.
   */
  private async digestReport(raw: unknown): Promise<DigestReportResult> {
    const params = parseDigestReportParams(raw);
    // A Gullet from before 0.6.1 says `readwise` and only knows it back. Its
    // report keeps the id it always had, so a re-sent one is still recognised.
    const old = (asRecord(raw)?.items as unknown[]).some(speaksReadwise);
    const inItsWords = <T>(items: readonly T[]): T[] =>
      old ? (items.map(toReadwiseItem) as T[]) : [...items];
    const id = await digestId({ ...params, items: inItsWords(params.items) });
    const settings = this.deps.getSettings();
    const opts = normalizeOptsFrom(settings);
    // Observed outside the lock: a listing is the slow part, and nothing about
    // it depends on what the store holds.
    const live = (await queryAllTabs()).map((tab) => toLiveTab(tab)).filter((tab) => tab !== null);
    const { record, stored } = await insertDigest(id, () => {
      const observed = observeReport(params.items, live, opts);
      const label = params.sitting?.label;
      return {
        id,
        receivedAt: Date.now(),
        reporter: params.reporter ?? {},
        sitting: {
          ...(label ? { label } : {}),
          sources: params.sitting?.sources ?? [],
          ...(observed.firstAccessed !== undefined
            ? { firstAccessed: observed.firstAccessed }
            : {}),
          ...(observed.lastAccessed !== undefined ? { lastAccessed: observed.lastAccessed } : {}),
        },
        // A claim closes a row. Where Gullet saves the page itself, only the
        // app's own confirmation may, so the agent's is not kept.
        items: settings.readingService
          ? observed.items.map(({ savedTo: _claim, ...item }) => item)
          : observed.items,
        closes: [],
        mirror: { state: "pending" },
      };
    });
    if (stored === "new") announceDigestsChanged();

    const unmatched = record.items.flatMap((item, index) => (item.observed.open ? [] : [index]));
    const { read, ...counts } = digestCounts(record.items);
    const note = noteSourceFor(record);
    return {
      digestId: record.id,
      stored,
      counts: { ...counts, [old ? "readwise" : "read"]: read },
      ...(unmatched.length > 0 ? { unmatched } : {}),
      mirror: record.mirror,
      routesDue: [],
      ...notesPlace(settings),
      note: { ...note, items: inItsWords(note.items) },
      next: DIGEST_REPORT_NEXT,
    };
  }

  /**
   * Gullet wrote the digest's note and its items' lines, or could not.
   * Sidecar-only (see `BRIDGE_SIDECAR_METHODS`): the one party that can see the
   * disk is the one that says so, and a line's `written` is what lets a Note
   * row close. An unknown digest is not an error — it may have been pruned.
   */
  private async digestMirror(raw: unknown): Promise<{ recorded: boolean }> {
    const params = parseDigestMirrorParams(raw);
    const at = Date.now();
    const updated = await updateDigest(params.digestId, (record) => {
      const routed = params.lines ? withRoutes(record, params.lines, at) : record;
      switch (params.state) {
        case undefined:
          return routed;
        case "written":
          return { ...routed, mirror: { state: "written", file: params.file ?? "", at } };
        case "failed":
          return { ...routed, mirror: { state: "failed", reason: params.reason ?? "unknown", at } };
        case "off":
          return { ...routed, mirror: { state: "off", at } };
      }
    });
    if (updated) announceDigestsChanged();
    return { recorded: updated !== null };
  }

  private async tabsList(raw: unknown): Promise<TabsListResult> {
    const params = parseTabsListParams(raw);
    const currentWindow = params.scope === "current-window";
    const listed = currentWindow
      ? await browser.tabs.query({ currentWindow: true })
      : await queryAllTabs();
    const settings = this.deps.getSettings();
    const opts = normalizeOptsFrom(settings);
    // On Zen, a page's copy in a window not showing it is left out: closing it
    // would close the page, which is listed under the window that shows it. The
    // page sits in another window, so a current-window listing still needs them.
    // A listing of every window also lists a page once, not once per window
    // (`zenMirrorCopies`); a current-window listing has one copy of each already.
    let tabs = listed;
    let synced: browser.tabs.Tab[] | undefined;
    if (await isZen()) {
      synced = currentWindow ? await queryAllTabs() : listed;
      const left = zenStandIns(synced);
      if (!currentWindow) for (const id of zenMirrorCopies(listed, opts)) left.add(id);
      tabs = listed.filter((t) => t.id === undefined || !left.has(t.id));
    }
    // Over the whole listing, before `query` and `limit`, so a duplicate names
    // its keeper even when the keeper is filtered out of what is returned.
    const keepers = duplicateKeepers(tabs, opts, synced);
    const [memory, ledger] = await Promise.all([loadClipMemory(), loadPageLedger()]);
    const mapped = tabs
      .map((tab) => toBridgeTab(tab, memory, opts, keepers, ledger))
      .filter((t): t is BridgeTab => t !== null);
    // `groupBy` counts every match, so truncating here would corrupt the counts.
    // Gullet does the grouping, over every browser at once — and the full list
    // crossing loopback costs nothing, unlike the same list crossing into a
    // model's context, which is the only budget any of this is protecting.
    //
    // The Infinity stays local: `selectTabs` spends it on a `slice` and it is
    // absent from `TabsListResult`, so it never meets `JSON.stringify`, which
    // would silently turn it into `null`. Anything that later puts a limit on
    // the wire has to send a real number.
    const limit = params.groupBy === undefined ? params.limit : Number.POSITIVE_INFINITY;
    const { readingApp, readingService } = settings;
    return {
      ...selectTabs(mapped, { ...params, limit }),
      readingList: readingService
        ? { direct: SAVE_SERVICES[readingService].name }
        : readingApp
          ? { app: readingApp }
          : { note: READING_NOTE },
    };
  }

  /**
   * Wake unloaded tabs so `tab_read` can reach them — the bridge's one action
   * tool, and the only place it navigates anything. It ships default-off, and a
   * reload is all it will ever do: the URL comes from a tab the user opened, not
   * from the agent.
   *
   * Batched rather than one-per-call because loading is dominated by the network
   * wait, and a triage run has tens of discarded survivors. Loads run a few at a
   * time under a wall-clock deadline, and every tab in the request gets an
   * outcome — a call that ran out of budget still reports what it managed.
   */
  private async tabsLoad(raw: unknown): Promise<TabsLoadResult> {
    const { tabIds } = parseTabsLoadParams(raw);
    if (!this.deps.getSettings().bridgeAllowTabLoad) {
      fail(
        "not-enabled",
        'Loading tabs is switched off. The user can turn it on in Tabglutton\'s settings, under Agent bridge → "Let agents load unloaded tabs".',
      );
    }

    const deadline = Date.now() + TABS_LOAD_DEADLINE_MS;
    const outcomes: TabLoadOutcome[] = Array.from({ length: tabIds.length });
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < tabIds.length; i = next++) {
        const tabId = tabIds[i];
        const budget = Math.min(deadline - Date.now(), TAB_LOAD_TIMEOUT_MS);
        outcomes[i] =
          budget > 0
            ? await this.loadOne(tabId, budget)
            : {
                tabId,
                status: "pending",
                reason: `Not reached within the ${TABS_LOAD_DEADLINE_MS}ms budget for one tabs_load call. Call again for this tab.`,
              };
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(TABS_LOAD_CONCURRENCY, tabIds.length) }, worker),
    );

    return {
      tabs: outcomes,
      ready: outcomes.filter((o) => o.status === "ready").length,
      pending: outcomes.filter((o) => o.status === "pending").length,
      failed: outcomes.filter((o) => o.status === "failed").length,
    };
  }

  /**
   * One tab, never throwing: a batch reports per-tab outcomes, so a tab that
   * cannot be loaded must not take the other nineteen down with it.
   */
  private async loadOne(tabId: number, timeoutMs: number): Promise<TabLoadOutcome> {
    const tab = await tryGetTab(tabId);
    if (!tab) {
      return { tabId, status: "failed", reason: missingTabReason(`No tab with id ${tabId}.`) };
    }
    const url = tabUrl(tab) ?? "";
    if (!isHttpUrl(url)) {
      return { tabId, status: "failed", url, reason: "Only http and https pages can be loaded." };
    }
    // Already live: loading it again would re-fetch a page the user may have
    // state in, which is well outside what waking a discarded tab authorises.
    if (!tab.discarded && tab.status === "complete") return { tabId, status: "ready", url };

    try {
      await this.deps.load(tabId, timeoutMs);
      return { tabId, status: "ready", url };
    } catch (err) {
      // A wait that ended badly is not proof the tab did not load, so ask the
      // browser before answering. It settles two cases the wait cannot see: a
      // page that finished right at the timeout boundary, and — the one that
      // would otherwise make this tool useless on Chrome — a tab whose id
      // changed under us, since the completion event then names an id our
      // listener is not watching for. The second reads back as a vanished tab,
      // which STALE_ID_HINT already knows how to explain.
      return await this.verifyLoaded(tabId, url, errorMessage(err));
    }
  }

  private async verifyLoaded(
    tabId: number,
    url: string,
    waitError: string,
  ): Promise<TabLoadOutcome> {
    const tab = await tryGetTab(tabId);
    if (!tab) {
      return { tabId, status: "failed", url, reason: missingTabReason(`${waitError}.`) };
    }
    if (!tab.discarded && tab.status === "complete" && isHttpUrl(tab.url)) {
      return { tabId, status: "ready", url };
    }
    // Pending, not failed: the reload is usually still running and the tab is
    // often readable a moment later, so the agent's move is to try again.
    return { tabId, status: "pending", url, reason: waitError };
  }

  /**
   * The tab a read or a clip can actually act on: an id that still resolves, an
   * http(s) page, and a document that is loaded. Separate from `readTab` because
   * Zotero routing has to clear the same three before it reads a page's
   * citation data — a discarded tab has no document to read, and the honest
   * reply is the one already written here.
   */
  private async loadedTab(tabId: number): Promise<browser.tabs.Tab> {
    return requireLoaded(await getTabOrFail(tabId), tabId);
  }

  /**
   * What the thin-content guard means depends on who asked, so the caller says.
   *
   * `tab_clip` refuses: it would file a junk note and close the tab, which is
   * #49 exactly. `tab_read` does not: it files nothing and closes nothing, so
   * refusing would cost an agent every legitimately short page — a
   * one-paragraph issue, a link post, a docs page that is mostly code — with no
   * override, in order to withhold text the agent can judge for itself. It takes
   * the text and the label instead. The one thing it refuses is a page with no
   * text of its own, only a blank or a notice about JavaScript.
   */
  private thinRead(
    guarded: ThinClipVerdict & { payload: ClipPayload },
    refuseThin: boolean,
  ): { payload: ClipPayload; guarded: ThinClipVerdict } {
    if (refuseThin) fail(guarded.reason, guarded.message);
    // Not a short page but none at all, so there is no text to judge. Whatever
    // stood in its place is quoted, so nothing is withheld.
    if (isPlaceholderReading(guarded)) {
      const shown = guarded.payload.markdown.replace(/\s+/g, " ").trim().slice(0, 200);
      fail(
        "extract-failed",
        shown
          ? `The page never rendered its content. All it showed was a notice about JavaScript: "${shown}". Open the tab to see what it needs.`
          : "The page has loaded but shows no readable text. It may not have rendered yet, or it may have none; open the tab to see.",
      );
    }
    return { payload: guarded.payload, guarded };
  }

  /**
   * Reads through the same Defuddle clipper the popup uses. Discarded tabs
   * cannot host a content script and are reported with a distinct code so the
   * agent can say "needs manual load" instead of retrying.
   */
  private async readTab(
    tabId: number,
    { refuseThin }: { refuseThin: boolean },
  ): Promise<{ payload: ClipPayload; guarded?: ThinClipVerdict }> {
    const tab = await this.loadedTab(tabId);
    const deadline = Date.now() + TAB_READ_DEADLINE_MS;
    const read = async (): Promise<BridgeExtractResult> => {
      const reading = await readWhenSettled(
        () => this.deps.extract(tabId, deadline),
        deadline,
        delay,
      );
      const payload = reading.payload ?? reading.guarded?.payload;
      if (payload) this.deps.recordRead(tabId, payload);
      return reading;
    };
    let result = await read();
    // Ahead of everything below, because none of it applies: the injection ran
    // and the page answered, so site access is plainly held and there is no
    // second document arriving to make a retry worth its 250ms. Both of those
    // checks would name a problem this page does not have and hand the agent a
    // remedy that cannot fix it. Reached before `tabClip` gets to its close, so
    // a refused clip leaves the tab open — the disposition #49 asks for.
    if (result.guarded) return this.thinRead(result.guarded, refuseThin);
    if (!result.ok || !result.payload) {
      // Asked only once extraction has already failed, so a read costs no extra
      // IPC in the normal case. Site access is optional on Chrome and only a
      // click can request it, which the bridge does not have — so an agent whose
      // user has never clipped from the popup would otherwise meet this as an
      // opaque injection error with no stated remedy.
      await requireClipAccess();

      // Firefox returned this error on the first read after a discarded tab
      // finished `tabs_load`, despite the grant above being held throughout,
      // and an identical call moments later succeeded. A page still swapping
      // documents is the likeliest of the causes the engine folds together, so
      // pause once — but report the engine's own words either way, since one of
      // those causes is a page that will never be readable.
      if (isNoInjectionTargetError(result.error)) {
        await delay(TRANSIENT_EXTRACT_RETRY_MS);
        result = await read();
        // The retry goes through the same guard, and this is the likeliest way
        // to meet one: a challenge swapping documents is exactly what makes the
        // first attempt report no injection target. Checked again rather than
        // left to fall through, where it would earn "extract-failed" plus a hint
        // insisting the page can never be read — both wrong, and the hint
        // contradicts the message it would be glued to.
        if (result.guarded) return this.thinRead(result.guarded, refuseThin);
        if (result.ok && result.payload) return { payload: result.payload };
        fail(
          "extract-failed",
          `${result.error ?? "Extraction failed."} ${isPdfUrl(tabUrl(tab)) ? PDF_VIEWER_HINT : NO_INJECTION_TARGET_HINT}`,
        );
      }

      fail("extract-failed", result.error ?? "Extraction failed.");
    }
    return { payload: result.payload };
  }

  private async tabRead(raw: unknown): Promise<TabReadResult> {
    const { tabId } = parseTabReadParams(raw);
    // A PDF on a landing-page host is read from its abstract page, as routing
    // reads it (#120): the address comes from the tab's URL alone, and the
    // viewer is never injected or woken, so a discarded tab answers too.
    const listed = await getTabOrFail(tabId);
    const url = tabUrl(listed);
    const paper = urlPaperSource(url);
    if (paper && url !== undefined) {
      let citation: Awaited<ReturnType<BridgeMethodDeps["zoteroCitation"]>>;
      try {
        citation = await this.deps.zoteroCitation(tabId, url);
      } catch (err) {
        fail("extract-failed", errorMessage(err));
      }
      if (!citation) {
        fail(
          "extract-failed",
          `The paper's abstract page carries no citation data. ${PDF_VIEWER_HINT}`,
        );
      }
      return { tabId, url, ...abstractPageRead(citation.item, paper) };
    }
    const { payload, guarded } = await this.readTab(tabId, { refuseThin: false });
    return {
      tabId,
      title: payload.title,
      url: payload.url,
      author: payload.author,
      published: payload.published,
      description: payload.description,
      site: payload.site,
      wordCount: payload.wordCount,
      markdown: payload.markdown,
      ...(guarded
        ? { thin: { chars: guarded.chars, challengeSuspect: guarded.challengeSuspect } }
        : {}),
    };
  }

  /**
   * File a tab the way the popup's Devour would, into whichever destination the
   * user chose. The three are not interchangeable in what they can promise: a
   * download is confirmed on disk and a Zotero item is read back from the
   * library before this returns, while the `obsidian://` handoff is
   * unobservable from here and is left for Gullet to confirm.
   */
  private async tabClip(raw: unknown): Promise<TabClipResult> {
    const params = parseTabClipParams(raw);
    const settings = this.deps.getSettings();

    // A never-devour rule is the user's standing refusal, and it outranks the
    // agent's request the way it outranks the popup's Devour button — refused
    // from tab metadata, before a citation read or a Defuddle injection is
    // spent on it. Ahead of Zotero routing deliberately: a routed save still
    // files and closes the tab, which is exactly what the rule forbids. The
    // other dispositions do not reroute an explicit tab_clip: the agent asked
    // for a clip, and a rule silently closing the tab or re-aiming the note
    // instead would be the tool acting on its own. A metadata read that throws
    // is left for readTab below, which owns the missing-tab error and its hint.
    let metaUrl = "";
    try {
      metaUrl = tabUrl(await browser.tabs.get(params.tabId)) ?? "";
    } catch {
      // readTab reports this tab properly.
    }
    const metaRule = pickRule(metaUrl, settings.siteRules);
    if (metaRule?.disposition === "never-devour") {
      fail(
        "not-enabled",
        `The user's site rules mark this site (${ruleLabel(metaRule)}) never-devour, ` +
          "so this tab is not clipped. They can edit the rule in Tabglutton's settings.",
      );
    }

    // A named collection means "this paper goes to Zotero", which cannot happen
    // with routing off. Refused rather than ignored: ignoring it would file the
    // tab as a note while the agent believes a paper went to Zotero.
    if (params.collection !== undefined && !settings.zoteroRoutingEnabled) {
      fail(
        "not-enabled",
        "collection files a paper into Zotero, and Route papers to Zotero is off in Tabglutton's settings, so nothing was filed. The user can turn it on there.",
      );
    }

    // Zotero routing runs next, and runs the *same* routing the popup's Devour
    // does. An agent clearing a backlog for a user who routes papers to Zotero
    // must not quietly file them into Obsidian instead
    // ([#50](https://github.com/mlsimon734/tabglutton/issues/50)) — a
    // destination the user chose is the user's, whichever surface the clip came
    // from. The one thing that outranks it is an explicit `vault`, which is a
    // destination the caller asked for outright rather than a setting.
    const routed = params.vault
      ? null
      : await this.zoteroClip(params.tabId, settings, params.collection);
    if (routed) return this.closeAfterClip(params, routed);

    const destination = clipDestinationFor(settings, params.vault);
    // An override stands alone: it is the destination the caller named, so a
    // vault the user has not configured is not a reason to refuse. Resolved
    // *before* `readTab` — a clip with nowhere to go must not spend a Defuddle
    // injection, and on a page the engine keeps closed to extensions the
    // injection failure would arrive first and hand the agent
    // NO_INJECTION_TARGET_HINT's retry advice for a problem a retry cannot fix.
    const vault = destination === "obsidian" ? (params.vault ?? settings.obsidianVault.trim()) : "";
    if (destination === "obsidian" && !vault) {
      // Named against what the user has actually configured: with routing on
      // they do have a working destination, just not one this tab qualified for,
      // and the popup's own message says so rather than reading as "nothing is
      // set up".
      fail(
        "vault-missing",
        settings.zoteroRoutingEnabled
          ? "This tab carries no citation data for Zotero, no Obsidian vault is configured in Tabglutton's settings, and clips are not set to save as files either."
          : "No Obsidian vault is configured in Tabglutton's settings, and clips are not set to save as files either.",
      );
    }

    const { payload } = await this.readTab(params.tabId, { refuseThin: true });
    const rule = pickRule(payload.url, settings.siteRules);
    const content = markdownForClip(payload);

    const filed =
      destination === "file"
        ? await this.fileClip(params.tabId, payload, rule, content, settings)
        : await this.obsidianClip(params.tabId, payload, rule, content, settings, vault);
    return this.closeAfterClip(params, filed);
  }

  /**
   * Honour `close` once the tab has been filed somewhere. Shared by all three
   * destinations, because the reason a close may not fail the call is the same
   * for each: the item is already saved, so a close that does not happen is a
   * partial success and a thrown `tab_clip` would only provoke a duplicate.
   */
  private async closeAfterClip<T extends TabClipResult>(
    params: TabClipParams,
    filed: T,
  ): Promise<T> {
    if (!params.close) return filed;
    // Through the one closer, so the close is logged before it happens and a tab
    // that cannot be (no committed URL: it navigated away from the page just
    // filed) stays open. A close that does not happen is reported, not thrown.
    const { batchId } = await closeTabs([params.tabId], { origin: "agent" });
    return batchId === null ? filed : { ...filed, closed: true, batchId };
  }

  /**
   * The Zotero destination: read the tab's citation data and file the item it
   * describes through Zotero's local API. `null` when the tab is not one Zotero
   * should take — routing off, or a page with no citation data — and the caller
   * falls through to the note destinations.
   *
   * No Defuddle pass: the citation data is the whole item, exactly as in
   * Devour's phase 1. The result is `confirmedBy: "browser"` because the save
   * resolves only after the item has been read back from the library.
   *
   * Same routing function as the popup, but **not** the same precondition:
   * Devour wakes a tab before asking, and this cannot — waking is `tabs_load`'s
   * own gated act. A discarded tab is therefore refused outright rather than
   * read, unless it resolves from its URL (a PDF on a known paper host, #120):
   * its citation data is fetched from its host, which needs no document. An
   * ACM tab is not one of those: its export is fetched from inside its own page
   * (#134), so it needs the document like any other read.
   */
  private async zoteroClip(
    tabId: number,
    settings: Settings,
    collection: string | undefined,
  ): Promise<ZoteroClipResult | null> {
    if (!settings.zoteroRoutingEnabled) return null;
    // Ahead of the read, not after it: a discarded tab has no document to read
    // citation data from, and this already has the remedy for that.
    const listed = await getTabOrFail(tabId);
    const resolvesFromUrl = urlPaperSource(listed.url) !== null;
    const acm = tabExportSource(listed.url) !== null;
    const tab = resolvesFromUrl ? listed : requireLoaded(listed, tabId);

    let citation: ZoteroCitation | null;
    try {
      citation = await this.deps.zoteroCitation(tabId, listed.url ?? "");
    } catch (first) {
      const message = errorMessage(first);
      // The background has already asked about the site grant for an abstract
      // page and said what happened.
      if (resolvesFromUrl) fail("zotero-failed", message);
      // The read is an injection, so it fails the ways `readTab`'s does and
      // gets the same handling: the grant first, then one pause for a page
      // still swapping documents, then the engine's words.
      await requireClipAccess();
      // An ACM tab is known to be a paper, and the background's sentence says
      // what failed in the tab and what to do about it.
      if (acm) fail("zotero-failed", message);
      if (!isNoInjectionTargetError(message)) {
        // Never a fallthrough to Obsidian. The user asked for papers to go to
        // Zotero, and "could not tell whether this is one" is not permission
        // to file it somewhere else — the popup fails the tab here too.
        fail("zotero-failed", `${message} ${CITATION_UNREADABLE_HINT}`);
      }
      await delay(TRANSIENT_EXTRACT_RETRY_MS);
      try {
        citation = await this.deps.zoteroCitation(tabId, listed.url ?? "");
      } catch (second) {
        fail(
          "zotero-failed",
          `${errorMessage(second)} ${NO_INJECTION_TARGET_HINT} ${CITATION_UNREADABLE_HINT}`,
        );
      }
    }
    if (!citation) {
      // Not a paper. A named collection does not make it one: the agent meant
      // a paper, and a web-page item or a note would answer a different request.
      if (collection !== undefined) {
        fail(
          "zotero-failed",
          "This tab carries no citation data, so it is not a paper, and collection applies only to papers going to Zotero. Nothing was filed and the tab was left open; clip it without collection to file it as a note.",
        );
      }
      return null;
    }

    let receipt: ZoteroSaveReceipt;
    try {
      receipt = await this.deps.saveToZotero(citation, collection);
    } catch (err) {
      fail("zotero-failed", errorMessage(err));
    }
    await this.noteClip(tab.url ?? "", "verified", "zotero");

    return {
      tabId,
      title: tab.title ?? "",
      url: tab.url ?? "",
      destination: "zotero",
      confirmedBy: "browser",
      closed: false,
      itemKey: receipt.itemKey,
      pdf: receipt.pdf,
      ...(receipt.pdfNote ? { pdfNote: receipt.pdfNote } : {}),
      ...(receipt.collection ? { collection: receipt.collection } : {}),
      ...(receipt.existing
        ? {
            existing: true,
            ...(receipt.matchedBy ? { matchedBy: receipt.matchedBy } : {}),
            ...(receipt.collectionNote ? { collectionNote: receipt.collectionNote } : {}),
          }
        : {}),
    };
  }

  /**
   * The Obsidian destination: compose the note, hand it to the OS, and report
   * the path it was *asked* to write. Nothing here can confirm it arrived — a
   * refused launch looks exactly like a taken one (docs/ENGINEERING.md §Clip
   * verification) — hence `confirmedBy: "nobody"` until Gullet says otherwise.
   */
  private async obsidianClip(
    tabId: number,
    payload: ClipPayload,
    rule: SiteRule | null,
    content: string,
    settings: Settings,
    vault: string,
  ): Promise<ObsidianClipResult> {
    // Taken from the request rather than derived again, so the path reported to
    // the agent is by construction the one the `obsidian://` URL was built from.
    const file = await this.handoff(async () => {
      const request = await resolveClipRequest(
        payload,
        vault,
        content,
        rule,
        settings.clipMode,
        settings.clippingsBaseFolder,
        await getFilePlatformOnce(),
        (text) => this.deps.copyToClipboardViaTab(tabId, text),
      );
      await this.deps.openObsidianUrl(request.url);
      return request.file;
    });

    // Launched, never verified: this is the destination whose handoff cannot be
    // observed from here. Gullet raises it with `clip_confirm` if the note
    // turns up in the vault.
    await this.noteClip(payload.url, "launched", "obsidian");

    return {
      tabId,
      title: payload.title,
      url: payload.url,
      destination: "obsidian",
      file,
      vault,
      contentHash: await clipContentHash(content),
      confirmedBy: "nobody",
      closed: false,
    };
  }

  /**
   * Note one clip in the clip memory. Never throws — `recordClip` swallows its
   * own failures, and a filed note must not be reported as a failed clip
   * because remembering it did not work.
   */
  private async noteClip(url: string, state: ClipMark, destination: ClipTarget): Promise<void> {
    await recordClip({ url, state, destination }, normalizeOptsFrom(this.deps.getSettings()));
  }

  /**
   * The file destination: the same note, written to the download folder.
   *
   * Usually the one clip that comes back already confirmed — the browser was
   * seen to complete the download — and Gullet then has nothing to add. When
   * the browser cannot say (its record of the download was already erased, see
   * `settled`), that is reported as `nobody` rather than dressed up as proof:
   * an erased record is equally consistent with an interrupted write, and this
   * destination must not be allowed to close a tab on weaker evidence than the
   * one whose whole verification layer exists because it has none.
   *
   * Not on `handoff` — that queue paces an external app reading the OS
   * clipboard, which a download touches neither of — but on a queue all the
   * same. Bridge requests are served concurrently, and `conflictAction:
   * "uniquify"` is resolved against the filesystem when a download starts, so
   * two clips of the same page racing could both be handed the same free name.
   * Shared browser state gets a queue, not a hope (AGENTS.md §Concurrency).
   */
  private async fileClip(
    tabId: number,
    payload: ClipPayload,
    rule: SiteRule | null,
    content: string,
    settings: Settings,
  ): Promise<FileClipResult> {
    const path = clipDownloadPath(
      payload,
      rule,
      settings.clippingsBaseFolder,
      await getFilePlatformOnce(),
    );
    let saved: SavedClipFile;
    try {
      saved = await this.fileQueue(() => saveClipFile(path, content));
    } catch (err) {
      // `downloads` is optional and revocable from the browser's own add-on UI,
      // and the bridge has no gesture with which to ask for it back. Checked
      // only once the write has already failed, like `requireClipAccess`: the
      // clip that works pays no extra IPC for it.
      if ((await downloadsGrant()) === "missing") {
        fail(
          "not-enabled",
          "Tabglutton no longer has permission to save downloads, so clips cannot be written as files. " +
            `Ask the user to restore it: ${DOWNLOADS_REMEDY}`,
        );
      }
      fail(
        "internal",
        `The clip could not be written to the download folder: ${errorMessage(err)}`,
      );
    }

    // The browser watched this download reach `state: "complete"`, which is the
    // same evidence `confirmedBy: "browser"` rests on and the strongest anything
    // in the extension can produce. An erased record proves nothing, so that
    // case is remembered as `launched` — the file may well be there, and this is
    // exactly the distinction the two states exist to keep.
    await this.noteClip(payload.url, saved.confirmed ? "verified" : "launched", "file");

    return {
      tabId,
      title: payload.title,
      url: payload.url,
      destination: "file",
      // Both absent together: no record to read means neither proof nor path.
      ...(saved.path !== undefined ? { file: saved.path } : {}),
      confirmedBy: saved.confirmed ? "browser" : "nobody",
      closed: false,
    };
  }

  private async tabsClose(raw: unknown): Promise<TabsCloseResult> {
    const { tabIds } = parseTabsCloseParams(raw);
    const out = await closeTabs(tabIds, { origin: "agent" });
    if (out.missing.length === tabIds.length) failMissingTab("None of the given tab ids exist.");
    if (out.batchId === null) {
      // Nothing closed: either nothing could be recorded (so nothing was
      // attempted), or the browser refused every removal.
      if (out.refused.length > 0) {
        fail(
          "internal",
          `The browser refused to close any of the ${out.refused.length} tab(s). Nothing was closed and nothing was recorded; re-run tabs_list for current ids and try again.`,
        );
      }
      fail(
        "not-found",
        out.standIns.length === out.skipped.length
          ? `${STAND_IN_REASON} Nothing was closed.`
          : "None of the given tabs have committed a URL yet, so closing them could not be undone. They are still loading — re-run tabs_list and close them again.",
      );
    }
    const skipped = [...out.skipped, ...out.refused];
    return {
      closed: out.closed,
      batchId: out.batchId,
      entries: out.entries,
      // Present only when there is something to say, so the common case stays
      // compact in a model's context.
      ...(out.missing.length > 0 ? { missing: out.missing } : {}),
      ...(skipped.length > 0 ? { skipped } : {}),
      ...(out.standIns.length > 0 ? { standIns: out.standIns } : {}),
    };
  }

  /** With no batch id, the newest batch an agent closed — never the user's own. */
  private async undoClose(raw: unknown): Promise<UndoCloseResult> {
    const params = parseUndoCloseParams(raw);
    const result = await undoClose(params.batchId, normalizeOptsFrom(this.deps.getSettings()));
    if (result) return result;
    fail(
      "not-found",
      params.batchId
        ? `No close batch with id ${params.batchId}.`
        : "Nothing to undo — no agent close is left in the close log.",
    );
  }

  /**
   * The gap is paid inside the queued task, not between tasks, so the next clip
   * cannot start launching `obsidian://` until this one's pacing has elapsed.
   */
  private handoff<T>(task: () => Promise<T>): Promise<T> {
    return this.handoffQueue(async () => {
      const result = await task();
      await delay(OBSIDIAN_HANDOFF_GAP_MS);
      return result;
    });
  }
}
