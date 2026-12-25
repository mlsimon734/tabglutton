// The webextension-polyfill global (`browser`) is supplied by the runtime, not
// imported here. Firefox provides `browser` natively; the Chrome build injects
// the polyfill ahead of this module in its bundle entry (see chromeBundleEntry
// in build.ts). Importing the bare "webextension-polyfill" specifier here would
// break the Firefox background, which tsc emits unbundled — the bare specifier
// is unresolvable in a Firefox module service worker and aborts registration.
import { BridgeClient, type BridgeStatus } from "./bridge-client.js";
import { BridgeMethodRunner, isHttpUrl } from "./bridge-methods.js";
import {
  closeOwnPage,
  closeTabs,
  queryAllTabs,
  readUndoLog,
  tabUrl,
  undoClose,
  type CloseOutcome,
} from "./tab-close.js";
import {
  DIGEST_READ_LINES_CAPABILITY,
  digestCounts,
  isSaveServiceId,
  parseDigestLineResults,
  parseSaveServiceResult,
  saveServiceCapability,
  type ClipMark,
  type ZoteroAttachPdfParams,
  type ZoteroAttachPdfResult,
  type SaveServiceParams,
  type SaveServiceResult,
} from "./bridge-protocol.js";
import { browserVersionLabel, getBrowserInfoOnce, isZen } from "./browser-info.js";
import { clipDownloadPath, saveClipFile, type SavedClipFile } from "./clip-file.js";
import { thinClipVerdict, type ClipGuardReason, type ThinClipVerdict } from "./clip-guard.js";
import type { DiagnosticsBackgroundFacts } from "./diagnostics.js";
import { isSenderPage } from "./digest.js";
import {
  DigestActions,
  isDigestMutation,
  liveTabById,
  type DigestMessage,
} from "./digest-actions.js";
import { digestReceipt, reopenWatchList, type ReopenWatch } from "./digest-receipt.js";
import { noteDigestReopen, onDigestsWritten, readDigests, toLiveTab } from "./digest-store.js";
import { landedAtTop, restoreSequence, topIndex, type TabPosition } from "./move-to-top.js";
import { readPageFacts, recordPageFacts } from "./page-facts-store.js";
import { recentDays, type RecentDay } from "./recent.js";
import {
  dupNoticeAfterReopen,
  planDupNotice,
  type DupNoticeMemory,
  type DupNoticeObservation,
} from "./dup-notice.js";
import {
  loadClipMemory,
  lookupClip,
  recordClip,
  type ClipMemory,
  type ClipMemoryEntry,
  type ClipTarget,
} from "./clip-memory.js";
import {
  markdownForClip,
  OBSIDIAN_HANDOFF_GAP_MS,
  resolveClipRequest,
  type ClipPayload,
  type ObsidianClipRequest,
} from "./clip-format.js";
import { normalizeUrl, type NormalizeOpts } from "./normalize.js";
import {
  bytesFromBase64,
  citationExportVerdict,
  parsePageAnswer,
  type PageAnswer,
} from "./citation-export.js";
import { landingPageVerdict } from "./landing-page.js";
import {
  acmExportRequest,
  MAX_SOURCE_RESPONSE_BYTES,
  paperHostName,
  sourceRemedy,
  sourceResponseFailure,
  tabExportSource,
  urlPaperSource,
  type CitationExportSource,
  type PaperHost,
  type SourceResponse,
  type SourceVerdict,
  type UrlPaperSource,
} from "./paper-source.js";
import {
  CLIP_ORIGINS,
  DOWNLOADS_GONE,
  downloadsGrant,
  originsGrant,
  SITE_ACCESS_GONE_FOR_PAPER,
  ZOTERO_ACCESS_GONE,
  ZOTERO_ORIGINS,
} from "./permissions.js";
import { getFilePlatformOnce } from "./platform.js";
import { createTaskPool, createTaskQueue, delay } from "./serialize.js";
import { createLoadWatch, type LoadWatch } from "./load-watch.js";
import { createTabExtractor } from "./tab-extract.js";
import type { PlannedGroup } from "./grouping.js";
import { pickRule, ruleLabel, type SiteRule } from "./site-rules.js";
import { groupDuplicates, pickKeeper, zenStandIns, type SyncedTab, type Tab } from "./dedup.js";
import {
  clipsToFile,
  defaults,
  hasClipDestination,
  loadSettings,
  normalizeOptsFrom,
  notesPlace,
  readingAppAfterUpdate,
  saveSettings,
  type Settings,
} from "./storage.js";
import { IS_CHROME } from "./target.js";
import {
  attachPdfToLibraryItem,
  saveCitationToZotero,
  ZOTERO_MAX_PDF_BYTES,
  ZoteroError,
  type ZoteroSaveReceipt,
} from "./zotero.js";
import {
  ACM_PDF_BOT_CHECK,
  acmNoTabMessage,
  acmPaperTab,
  pdfAddressFromLanding,
  pdfAddressPlan,
  unsupportedHostMessage,
} from "./zotero-pdf-address.js";
import type { LibraryItemData } from "./zotero-match.js";
import {
  loadPageLedger,
  pruneLedgerIfDue,
  recordTabCreated,
  recordTabRemoved,
  recordTabReplaced,
  recordTabUrl,
  recordWake,
} from "./page-ledger-store.js";
import { lookupPage, type PageLedger } from "./page-ledger.js";
import {
  citationFromSnapshot,
  parseCitationSnapshot,
  webpageCitation,
  type ZoteroCitation,
} from "./zotero-item.js";
import {
  bookmarkPostInPage,
  outcomeFromPage,
  readPageState,
  xPostId,
  type BookmarkXPostMessage,
  type XBookmarkOutcome,
} from "./x-bookmark.js";

export type GetScopedTabsMessage = { type: "get-scoped-tabs" };
export type ClipSelectedTabsMessage = {
  type: "clip-selected-tabs";
  tabIds: number[];
};
export type CloseDuplicatesMessage = { type: "close-duplicates" };
export type CloseTabsMessage = { type: "close-tabs"; tabIds: number[] };
export type FocusTabMessage = { type: "focus-tab"; tabId: number };
/**
 * Reopen close batches by id — the toast's Undo, and Recent's. Accepted from
 * the popup and the full view only (`undoMessageAllowed`).
 */
export type UndoCloseMessage = { type: "undo-close"; batchIds: string[] };
/** The full view's Recent: the last week of closes, clips and digests (`src/recent.ts`). */
export type GetRecentMessage = { type: "get-recent" };
/**
 * The duplicate notice's own close/undo, which carry a nonce because the frame
 * that sends them is embedded in an untrusted page. The popup's
 * `close-duplicates` stays ungated: nothing a web page can drive reaches it, and
 * only `notice/dup-notice.html` is web-accessible.
 */
export type DupNoticeActMessage = {
  type: "dup-notice-act";
  action: "close" | "undo";
  nonce: string;
  batchId?: string;
};
/** `view: "digest"` opens (or switches a reused tab) straight to the Digest panel. */
export type OpenCockpitMessage = { type: "open-cockpit"; view?: "digest" };
export type GetBridgeStatusMessage = { type: "get-bridge-status" };
export type GetDiagnosticsMessage = { type: "get-diagnostics" };
export type ApplyGroupingMessage = { type: "apply-grouping"; groups: PlannedGroup[] };
/** Settings connects, forgets or asks after an app Gullet saves to. Answers `SaveServiceResult`. */
export type SaveServiceMessage = { type: "save-service" } & SaveServiceParams;
export type IncomingMessage =
  | GetScopedTabsMessage
  | ClipSelectedTabsMessage
  | ClipCurrentResultMessage
  | CloseDuplicatesMessage
  | CloseTabsMessage
  | FocusTabMessage
  | UndoCloseMessage
  | GetRecentMessage
  | DupNoticeActMessage
  | OpenCockpitMessage
  | GetBridgeStatusMessage
  | GetDiagnosticsMessage
  | SaveServiceMessage
  | ApplyGroupingMessage
  | BookmarkXPostMessage
  | DigestMessage;

/**
 * Everything the diagnostics block needs that only this page knows — the bridge
 * client's state and its error log, and the tab counts. The options page adds
 * the permission grants and renders; see `collectDiagnostics`.
 */
export type GetDiagnosticsResponse = DiagnosticsBackgroundFacts;

export interface ApplyGroupingResponse {
  /** Tabs actually placed into a group. */
  grouped: number;
  /** Their ids — the Digest panel reports per item. */
  groupedIds: number[];
  /** Browser groups created or added to. */
  groupsTouched: number;
  /**
   * A stated fact when this engine cannot group at all — `tabs.group` absent,
   * or `tabGroups` missing despite the manifest permission. Nothing was moved.
   */
  unsupported?: string;
}

export interface GetBridgeStatusResponse {
  status: BridgeStatus;
  port?: number;
}

/** Pushed to the options page on every transition, so it never has to poll. */
export interface BridgeStatusChangedMessage {
  type: "bridge-status-changed";
  status: BridgeStatus;
  port?: number;
}

export type ClipFailureReason =
  | "extract-failed"
  /** The page was read fine and had almost nothing on it — see `clip-guard.ts`. */
  | ClipGuardReason
  | "trigger-failed"
  | "vault-missing"
  | "zotero-failed"
  | "download-failed"
  /** An auto-close rule's `tabs.remove` was refused and the tab is still open. */
  | "close-failed"
  /**
   * Not a fault: a site rule marks this site never-devour, so the run left the
   * tab open on purpose. Reported through the same channel because a selected
   * tab that was not clipped needs saying either way — the pill and summary
   * name the rule rather than calling it a failure.
   */
  | "never-devour";

export interface ClipFailure {
  tabId: number;
  title: string;
  url: string;
  reason: ClipFailureReason;
  detail?: string;
}

/**
 * Why a run refused before touching a single tab. One field rather than a flag
 * per cause, because they are alternatives and the popups render exactly one of
 * them: `no-destination` is nothing configured to file into, `downloads-revoked`
 * is the file destination with its optional grant taken back.
 */
export type ClipBlockedReason = "no-destination" | "downloads-revoked";

export interface ClipSelectedTabsResponse {
  failed: number;
  obsidianSaved: number;
  /** Written as markdown files in the download folder (`clipDestination: "file"`). */
  fileSaved: number;
  zoteroSaved: number;
  /**
   * Of `zoteroSaved`, the items in the library without the PDF their page
   * named: filed without it, or already there without one.
   */
  zoteroPdfMissing: number;
  /** Of `zoteroSaved`, the papers already in the library, so nothing was written for them. */
  zoteroExisting: number;
  /** Closed without saving by an `auto-close` site rule. */
  ruleClosed: number;
  /**
   * The run's close batches — what it filed, and what a rule closed — for the
   * toast's Undo. Empty when the run closed nothing.
   */
  closedBatchIds: string[];
  /** Present only when nothing was attempted — and nothing was woken either. */
  blocked?: ClipBlockedReason;
  failures: ClipFailure[];
}

export interface ClipProgressMessage {
  type: "clip-progress";
  completed: number;
  total: number;
}

export interface PopupTab {
  id: number;
  title: string | undefined;
  url: string | undefined;
  favIconUrl: string | undefined;
  lastAccessed: number;
  active: boolean;
  pinned: boolean;
  /** Unloaded: the browser holds the entry but not the page. */
  discarded: boolean;
  windowId: number | undefined;
  index: number;
  /** When the page ledger first saw this page opened. Absent when unknown. */
  openedAt?: number;
  /** The host of the page that opened it, when the ledger knows. Page-derived. */
  openerHost?: string;
  /**
   * Present when this page has been clipped before, from any tab and in any
   * earlier session. A record of the past, never a claim about the vault or the
   * download folder as they are now — see `ClipMark` and `src/clip-memory.ts`.
   *
   * The whole entry, where the wire's `BridgeTab` carries only the state: this
   * one crosses `runtime.sendMessage` to a surface with a tooltip to fill, not
   * into a model's context, so the listing budget `BridgeTab` protects does not
   * apply.
   */
  clipped?: ClipMemoryEntry;
}

export interface GetScopedTabsResponse {
  tabs: PopupTab[];
  settings: Settings;
  /**
   * On Zen, the synced windows' tabs that `tabs` leaves out (none under the
   * default scope). Present only on Zen: `tabs` plus these is the listing
   * `groupDuplicates` pairs copies across; see `syncedWindowTabs`.
   */
  syncedElsewhere?: SyncedTab[];
}

export interface CloseDuplicatesResponse {
  closed: number;
  /** The batch Undo reopens; null when nothing closed. */
  batchId: string | null;
}

export interface CloseTabsResponse {
  closed: number;
  batchId: string | null;
  /** Requested tabs still open: unrecordable, a Zen stand-in, or refused by the browser. */
  open: number[];
}

export interface UndoCloseResponse {
  restored: number;
  failed: number;
}

export type { ClipPayload };

export interface ClipCurrentResponse {
  ok: boolean;
  payload?: ClipPayload;
  error?: string;
  /**
   * Set when the guard refused an extraction that had in fact succeeded, so a
   * caller can tell it from an extraction that failed. The bridge needs the
   * distinction twice over: `readTab` answers a failure by asking whether site
   * access is held, and reporting a missing grant for a page it just read would
   * name the wrong problem and hand over a remedy that fixes nothing — and
   * `tab_read`, which files and closes nothing, wants the verdict as a label
   * rather than as a refusal.
   *
   * The refused text hangs off the verdict rather than staying on `payload`, so
   * `ok` and `payload` keep agreeing everywhere and the only way to reach a junk
   * extraction is to name the verdict. `BridgeExtractResult` mirrors this shape.
   * Diverging them fails the build, though not from one spot: the `extract` dep
   * assignment below catches anything the bridge requires that this does not
   * supply, and the reverse fails at `guardExtraction`'s own literal or at
   * `thinRead`. Measured, all four ways. An optional field added to one side
   * alone does compile — harmless while nothing sets or reads it, and the reason
   * the claim here is "diverging fails the build" rather than a named enforcer.
   */
  guarded?: ThinClipVerdict & { payload: ClipPayload };
  /** Age of the document that was read; see `src/read-settle.ts`. */
  documentAgeMs?: number;
}

interface ClipCurrentResultMessage extends ClipCurrentResponse {
  type: "clip-current-result";
  requestId?: string;
}

const COCKPIT_URL = browser.runtime.getURL("popup/devour.html");

let settings: Settings = defaults();
/**
 * The initial load, and the thing to await before reading `settings`.
 *
 * This page is an event page on Gecko and a service worker on Chrome, so a
 * runtime message is frequently what *wakes* it — arriving while the load is
 * still in flight, when `settings` is still the defaults. For most handlers
 * that is a scope or a folder being briefly wrong; for the diagnostics block it
 * would freeze "bridge off, no token, clips to obsidian" into a paste, at the
 * exact moment someone is filing a report about an install that had been
 * sitting idle.
 *
 * It owns the load rather than signalling one, so there is no path on which it
 * never settles — a rejected `storage.local.get` would otherwise hang every
 * awaiting handler forever, which is a worse answer than the stale one this
 * exists to prevent. A failed load leaves the defaults standing, as before.
 * Await *this*, never `init()` — the badge pass at the end of init costs
 * seconds on a thousand-tab backlog.
 */
const settingsReady: Promise<void> = (async () => {
  try {
    settings = await loadSettings();
  } catch (err) {
    console.warn("[tabglutton] initial settings load failed; using defaults", err);
  }
})();
// Only the connected/not-connected split reaches the badge, so that is all we
// mirror; `bridge.status` stays the source of truth for anyone who asks.
let bridgeConnected = false;

/**
 * The one way the clipper is run, for Devour and the bridge both, because the
 * ceiling belongs to the machine rather than to a caller. The extraction clock
 * is also the only cap on what Defuddle's async extractors fetch.
 */
const tabExtractor = createTabExtractor(
  {
    whenInjectable: (tabId) =>
      browser.scripting.executeScript({ target: { tabId }, func: () => true }),
    start: async (tabId, requestId) => {
      await browser.scripting.executeScript({
        target: { tabId },
        func: setClipRequestId,
        args: [requestId],
      });
      await browser.scripting.executeScript({
        target: { tabId },
        files: ["src/clip-current.js"],
      });
    },
  },
  { injectableMs: 20_000, extractMs: 10_000, concurrency: 3 },
);

// Agent bridge (docs/BRIDGE.md). The runner owns the tab/undo surface; everything
// that touches a page is handed down from here, so the bridge cannot reach any
// capability the popup does not already have.
const bridgeRunner = new BridgeMethodRunner({
  getSettings: () => settings,
  extract: (tabId, deadline) => clipTab(tabId, { wake: false, deadline }),
  // The Digest panel's page voice (`page-facts.ts`). Not awaited, so `tab_read`
  // never waits on an image.
  recordRead: (tabId, payload) => void recordFactsForRead(tabId, payload),
  load: ensureTabReady,
  openObsidianUrl,
  copyToClipboardViaTab,
  // The bridge routes papers exactly as Devour does, through the same function,
  // so the destination a user chose holds whichever surface the clip came from.
  // No wake: waking is `tabs_load`'s own gated act, and reading a page's
  // citation data never navigates — `destinationForTab` is where the popup's
  // wake lives.
  zoteroCitation: async (tabId, url) => {
    const destination = await zoteroDestination(
      tabId,
      urlPaperSource(url) ?? tabExportSource(url),
      null,
    );
    if (destination === null) return null;
    // A page that could not be read is reported as such, never flattened into
    // "not a paper" — that `null` would file a paper into Obsidian.
    if (destination.kind === "failed") throw new Error(destination.detail);
    return destination.kind === "zotero" ? destination.citation : null;
  },
  saveToZotero: saveRoutedPaper,
  attachZoteroPdf: attachLibraryPdf,
});

const bridge = new BridgeClient({
  getSettings: () => settings,
  run: (method, params) => bridgeRunner.run(method, params),
  onStatusChange: (status, port) => {
    // Nobody may be listening — an options page that is closed rejects, and
    // that is the normal case, not an error.
    const msg: BridgeStatusChangedMessage = { type: "bridge-status-changed", status, port };
    void browser.runtime.sendMessage(msg).catch(() => {});
    // A failed dial cycles idle → connecting → idle every 30s. Repainting on
    // each would re-query and re-dedup every tab twice a minute to draw the
    // same pixels, so only an actual connect/disconnect gets through.
    const connected = status === "connected";
    if (connected === bridgeConnected) return;
    bridgeConnected = connected;
    void refreshBadge();
  },
});

function tabInScope(tab: Tab): boolean {
  if (!tab || !tab.url) return false;
  if (settings.scope === "current-window") return true;
  return tab.hidden === false || tab.hidden === undefined;
}

/**
 * `ownWindow` is the asking page's window, when the page lives in a tab. Without
 * it "current" means whichever window was last focused here, and a full view
 * updating itself in the background would turn into another window's list.
 */
async function queryScopedTabs(ownWindow?: number): Promise<Tab[]> {
  // Chrome has no `hidden` filter, so always treat scope as current-window there.
  if (IS_CHROME || settings.scope === "current-window") {
    return browser.tabs.query(
      ownWindow === undefined ? { currentWindow: true } : { windowId: ownWindow },
    );
  }
  return browser.tabs.query({ hidden: false });
}

/**
 * Tabs the browser has said are gone. `tabs.query` on Zen goes on returning a
 * page's copy in another window for a while after its `onRemoved` (over 150 ms,
 * measured on 1.27.1b), so a list redrawn on that event would show it again and
 * have no later event to correct it. Ids are not reused within a session.
 */
const removedTabs = new Set<number>();
browser.tabs.onRemoved.addListener((tabId) => void removedTabs.add(tabId));

/**
 * Every window's tabs when they may be Zen's synced copies of one another, for
 * `groupDuplicates` to pair; undefined on Firefox and Chrome. Zen's sync setting
 * is not readable, so Zen is taken to sync: a wrong guess only hides
 * duplicates. The default scope already spans every window; a current-window
 * scope still needs the others, because a copy reporting an address its page
 * has left is only visible as such beside the copy that shows where it went.
 */
async function syncedWindowTabs(scoped: Tab[]): Promise<Tab[] | undefined> {
  if (IS_CHROME || !(await isZen())) return undefined;
  return settings.scope === "current-window" ? browser.tabs.query({ hidden: false }) : scoped;
}

async function refreshBadge(tabsHint?: Tab[]): Promise<void> {
  const tabs = tabsHint ?? (await queryScopedTabs());
  const opts = normalizeOptsFrom(settings);
  const synced = await syncedWindowTabs(tabs);
  const groups = groupDuplicates(tabs, opts, synced);
  const dupCount = groups.reduce((n, g) => n + (g.tabs.length - 1), 0);
  // Tabs whose navigation has not committed carry no URL the grouping can read
  // — Chrome reports `""`, Gecko `about:blank` — so while any is in flight the
  // count above is a floor. The badge paints it regardless, as it always has;
  // the notice's memory must not treat it as the pile having gone. On Zen the
  // other windows' tabs feed the grouping too, so they are checked as well.
  const inFlight = (t: Tab): boolean => t.status === "loading" && !isHttpUrl(t.url);
  const settled = !tabs.some(inFlight) && !synced?.some(inFlight);
  try {
    // The duplicate count is the badge's primary job. A live agent connection
    // only claims the badge when there is nothing to report, as a terracotta
    // dot — accent means "state indicator" in DESIGN.md, never decoration.
    if (dupCount > 0) {
      await browser.action.setBadgeText({ text: String(dupCount) });
      await browser.action.setBadgeBackgroundColor({ color: "#ef4444" });
    } else if (bridgeConnected) {
      await browser.action.setBadgeText({ text: "•" });
      await browser.action.setBadgeBackgroundColor({ color: "#7a4a2c" });
    } else {
      await browser.action.setBadgeText({ text: "" });
    }
  } catch (err) {
    console.warn("[tabglutton] badge update failed", err);
  }
  // The notice reads the same count the badge just painted, so it rides the
  // same pass rather than grouping the tabs a second time.
  try {
    await noticeDuplicates({ dupCount, settled });
  } catch (err) {
    console.warn("[tabglutton] duplicate notice failed", err);
  }
}

// ---------- duplicate notice ----------

const DUP_NOTICE_MEMORY_KEY = "dupNoticeMemory";
/**
 * The nonce the current notice must quote to act. In `storage.session` for the
 * same reason the memory is: this page dies between the notice appearing and
 * the user clicking it.
 */
const DUP_NOTICE_NONCE_KEY = "dupNoticeNonce";
const DUP_NOTICE_PAGE_URL = browser.runtime.getURL("notice/dup-notice.html");

/**
 * `storage.session`, not a module variable: this page dies between tab events
 * on both engines, and a memory that died with it would announce the same pile
 * on every wake. Session rather than local because "once per pile" is a promise
 * about this browser session — a restart with the pile still standing may say
 * so once more.
 */
async function loadDupNoticeMemory(): Promise<DupNoticeMemory> {
  const stored = (await browser.storage.session.get(DUP_NOTICE_MEMORY_KEY)) as Record<
    string,
    Partial<DupNoticeMemory> | undefined
  >;
  const raw = stored[DUP_NOTICE_MEMORY_KEY];
  const memory: DupNoticeMemory = { shown: raw?.shown === true };
  if (typeof raw?.lastShownAt === "number") memory.lastShownAt = raw.lastShownAt;
  return memory;
}

async function saveDupNoticeMemory(memory: DupNoticeMemory): Promise<void> {
  await browser.storage.session.set({ [DUP_NOTICE_MEMORY_KEY]: memory });
}

function sameDupNoticeMemory(a: DupNoticeMemory, b: DupNoticeMemory): boolean {
  return a.shown === b.shown && a.lastShownAt === b.lastShownAt;
}

/**
 * Badge passes are not serialized — init's and a coalesced tab event's overlap
 * on a wake — and two of them reading the same memory would both decide to
 * show. One queue, the same shape the undo log uses.
 */
const dupNoticeQueue = createTaskQueue();

function noticeDuplicates(seen: DupNoticeObservation): Promise<void> {
  return dupNoticeQueue(async () => {
    // A tab event can be what woke this page, so `settings` may still be the
    // defaults; `planDupNotice` leaves the memory alone for a disabled setting
    // precisely so this wait is about showing, not about not disarming.
    await settingsReady;
    const memory = await loadDupNoticeMemory();
    const plan = planDupNotice(memory, seen, settings, Date.now());
    if (!plan.show) {
      if (!sameDupNoticeMemory(plan.memory, memory)) await saveDupNoticeMemory(plan.memory);
      return;
    }
    // Recorded only once the frame is actually on a page. A pass that found
    // nowhere to put it leaves the memory as it was, so the next pass — the
    // next tab event, in practice — tries again.
    if (await showDupNotice(seen.dupCount)) await saveDupNoticeMemory(plan.memory);
  });
}

/** Reopening is keeping — see `dupNoticeAfterReopen`. Runs ahead of the badge pass that follows. */
function rememberReopenForDupNotice(): Promise<void> {
  return dupNoticeQueue(async () => {
    await settingsReady;
    // Off means untouched, the same rule `planDupNotice` follows. Arming the
    // memory while the notice is disabled would otherwise suppress the first
    // announcement after the user switches it on, for a pile still standing.
    if (!settings.dupNoticeEnabled) return;
    const memory = await loadDupNoticeMemory();
    const next = dupNoticeAfterReopen(memory);
    if (!sameDupNoticeMemory(next, memory)) await saveDupNoticeMemory(next);
  });
}

/**
 * Does this action come from the notice this background actually placed? Only
 * that frame was handed the nonce, and it was handed it out of the embedding
 * page's reach — see `DupNoticeHostMessage`.
 */
async function isDupNoticeNonce(nonce: unknown): Promise<boolean> {
  if (typeof nonce !== "string" || nonce.length === 0) return false;
  const stored = (await browser.storage.session.get(DUP_NOTICE_NONCE_KEY)) as Record<
    string,
    unknown
  >;
  return stored[DUP_NOTICE_NONCE_KEY] === nonce;
}

/**
 * Runs inside the tab; the companion file injection reads it back. This lands
 * in the isolated content-script world, not the page's, which is what lets the
 * nonce cross without the page ever seeing it.
 */
function setDupNoticeConfig(url: string, nonce: string): void {
  (
    window as Window & { __tabgluttonDupNotice?: { url: string; nonce: string } }
  ).__tabgluttonDupNotice = { url, nonce };
}

/**
 * Put the notice on the page the user is looking at. False when there is no
 * such page — the active tab is a new-tab page, an extension page, a PDF, one
 * of Gecko's permanently restricted domains, a page mid-navigation (Chrome
 * reports `url: ""` until it commits), or, on Chrome, a tab whose site access
 * was revoked after the setting was switched on. Deliberately unlogged: that is
 * the expected answer for a fair share of passes while a pile stands, and a
 * warning per tab event would be noise where the caller's retry is the design.
 */
async function showDupNotice(dupCount: number): Promise<boolean> {
  const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined || !isHttpUrl(tab.url)) return false;
  // The count may ride in the URL — the page it is shown on can see the pile
  // for itself. The nonce may not, so it goes through the isolated world.
  const url = `${DUP_NOTICE_PAGE_URL}#count=${dupCount}`;
  const nonce = crypto.randomUUID();
  try {
    await browser.storage.session.set({ [DUP_NOTICE_NONCE_KEY]: nonce });
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: setDupNoticeConfig,
      args: [url, nonce],
    });
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["src/dup-notice-page.js"],
    });
    return true;
  } catch {
    return false;
  }
}

type TabUpdatedListener = Parameters<typeof browser.tabs.onUpdated.addListener>[0];
type TabUpdatedProperty = NonNullable<
  NonNullable<Parameters<typeof browser.tabs.onUpdated.addListener>[1]>["properties"]
>[number];

// Firefox supports tabs.onUpdated event filters; Chrome throws
// "This event does not support filters" — and at top level that error aborts
// service-worker registration entirely. Every listener registered through here
// guards on the `changeInfo` field it filters for, so on Chrome it is
// registered unfiltered.
function onTabUpdated(
  listener: TabUpdatedListener,
  properties: TabUpdatedProperty[] = ["status"],
): void {
  if (IS_CHROME) {
    browser.tabs.onUpdated.addListener(listener);
  } else {
    browser.tabs.onUpdated.addListener(listener, { properties });
  }
}

/**
 * Trailing-edge coalesce for the tab-event listeners, which fire once *per tab*.
 * A bridge triage run closes a batch of ~180 in one call and `undo_close`
 * recreates them just as fast; without this each tab would kick off its own
 * `tabs.query` + full duplicate grouping to land on a single badge number.
 */
let badgeTimer: ReturnType<typeof setTimeout> | undefined;
function queueBadgeRefresh(): void {
  if (badgeTimer) clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    badgeTimer = undefined;
    void refreshBadge();
  }, 250);
}

onTabUpdated((_tabId, changeInfo) => {
  if (changeInfo.status === "complete") {
    queueBadgeRefresh();
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  queueBadgeRefresh();
  void settingsReady.then(() => recordTabRemoved(tabId, normalizeOptsFrom(settings)));
});

// The page ledger (`page-ledger.ts`): when a page was opened and from where.
// Each listener only hands the event on; what is unmeasured about these events
// is docs/ENGINEERING.md §Page ledger.
browser.tabs.onCreated.addListener((tab) => {
  queueBadgeRefresh();
  void settingsReady.then(() => recordTabCreated(tab, normalizeOptsFrom(settings)));
});

browser.tabs.onReplaced.addListener((added, removed) => {
  void settingsReady.then(() => recordTabReplaced(added, removed, normalizeOptsFrom(settings)));
});

onTabUpdated(
  (tabId, changeInfo, tab) => {
    const url = changeInfo.url;
    if (url === undefined) return;
    void settingsReady.then(() =>
      recordTabUrl(tabId, url, tab.lastAccessed, normalizeOptsFrom(settings)),
    );
  },
  ["url"],
);

// storage.local has tenants that are not settings (the undo log today, more
// later). Match positively on what a setting *is*, so a new non-setting key
// cannot silently start triggering reloads and badge repaints. DEFAULTS is
// frozen, so this set is fixed for the module's lifetime.
const SETTING_KEYS = new Set(Object.keys(defaults()));

// The subset the badge pass is actually computed from: the duplicate count's
// inputs, and the notice's, since it rides the same pass and switching it on
// should show it at once when a pile already stands. The bridge's own
// contribution to the badge arrives via onStatusChange, not through here.
const BADGE_SETTING_KEYS = [
  "stripFragment",
  "extraStripParams",
  "scope",
  "dupNoticeEnabled",
  "dupNoticeThreshold",
];

browser.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  if (!Object.keys(changes).some((key) => SETTING_KEYS.has(key))) return;
  settings = await loadSettings();
  bridge.sync();
  // The URL rules decide which pages the receipt watches.
  refreshReopenWatch();
  // Repainting the badge means a tabs.query plus a full duplicate grouping —
  // ~1000 URL normalizations at this project's scale — so it runs only when a
  // badge input truly changed. Presence alone is not that: Firefox reports
  // every key a write names, and the options page saves the whole object, so a
  // bridge toggle would regroup every tab for a number that cannot move.
  const badgeAffected = BADGE_SETTING_KEYS.some((key) => {
    const change = changes[key];
    return (
      change !== undefined && JSON.stringify(change.oldValue) !== JSON.stringify(change.newValue)
    );
  });
  if (badgeAffected) await refreshBadge();
});

const SAFE_FAVICON_SCHEMES = new Set([
  "http:",
  "https:",
  "data:",
  "moz-extension:",
  "chrome-extension:",
]);

function safeFavIconUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return SAFE_FAVICON_SCHEMES.has(new URL(raw).protocol) ? raw : undefined;
  } catch {
    return undefined;
  }
}

function tabToPopupTab(
  t: Tab,
  memory: ClipMemory,
  ledger: PageLedger,
  opts: NormalizeOpts,
): PopupTab {
  const tab: PopupTab = {
    id: t.id ?? -1,
    title: t.title,
    url: t.url,
    favIconUrl: safeFavIconUrl(t.favIconUrl),
    lastAccessed: t.lastAccessed ?? 0,
    active: t.active,
    pinned: t.pinned,
    discarded: t.discarded === true,
    windowId: t.windowId,
    index: t.index,
  };
  const clipped = lookupClip(memory, t.url, opts);
  if (clipped) tab.clipped = clipped;
  const opened = lookupPage(ledger, t.url, opts);
  if (opened) {
    tab.openedAt = opened.firstSeen;
    if (opened.openerHost !== undefined) tab.openerHost = opened.openerHost;
  }
  return tab;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function setClipRequestId(requestId: string): void {
  (window as Window & { __tabDedupClipRequestId?: string }).__tabDedupClipRequestId = requestId;
}

function finishClipResult(msg: ClipCurrentResultMessage): ClipCurrentResponse {
  if (!msg.requestId) return { ok: false, error: "Missing clip request id." };
  const documentAgeMs = msg.documentAgeMs;
  const delivered = tabExtractor.deliver(
    msg.requestId,
    msg.ok
      ? { ok: true, payload: msg.payload, documentAgeMs }
      : { ok: false, error: msg.error ?? "Clip failed." },
  );
  return delivered ? { ok: true } : { ok: false, error: "Unknown clip request id." };
}

async function resolveTargetTab(tabId?: number): Promise<Tab | null> {
  if (tabId !== undefined) {
    try {
      return await browser.tabs.get(tabId);
    } catch {
      return null;
    }
  }
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

/** How long a user-initiated clip waits for a woken tab to finish loading. */
const TAB_READY_TIMEOUT_MS = 15000;

// Auto Tab Discard (and Firefox's own unloader) puts inactive tabs into a
// discarded state with no live document — scripting.executeScript fails on
// those. Reload via tabs.reload(); tabs.update({ discarded: false }) is
// inconsistent across Firefox versions.
//
// The completion listener is attached before the tab is inspected rather than
// after. `tabs.get` is an IPC round trip, and a tab that reaches "complete"
// during it would otherwise fire into a listener that does not exist yet and
// then sit until the timeout — cheap when one clip pays it, expensive now that
// `tabs_load` runs this over a batch. Nothing is read back after the reload for
// the mirror-image reason: `tabs.reload` resolves before the navigation starts,
// so a status read there still reports the pre-reload "complete".
//
// A newly created Firefox tab has a separate placeholder state: tabs.create
// resolves with `about:blank` already marked "complete" before the requested
// URL begins loading. Callers waiting for a particular document can supply its
// URL so neither that placeholder nor an intervening navigation counts.
async function ensureTabReady(
  tabId: number,
  timeoutMs: number,
  expectedUrl?: string,
): Promise<void> {
  let cleanup = (): void => {};
  let watch: LoadWatch | undefined;
  const settled = new Promise<void>((resolve, reject) => {
    const loadWatch = createLoadWatch(() => {
      cleanup();
      resolve();
    });
    watch = loadWatch;
    const listener = (
      updatedTabId: number,
      changeInfo: { status?: string },
      updatedTab: Tab,
    ): void => {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === undefined) return;
      if (
        changeInfo.status === "complete" &&
        expectedUrl !== undefined &&
        updatedTab.url !== expectedUrl
      ) {
        return;
      }
      loadWatch.status(changeInfo.status);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Tab did not finish loading within ${timeoutMs}ms`));
    }, timeoutMs);
    cleanup = (): void => {
      clearTimeout(timer);
      loadWatch.stop();
      browser.tabs.onUpdated.removeListener(listener);
    };
    onTabUpdated(listener);
  });

  try {
    const tab = await browser.tabs.get(tabId);
    const isExpectedDocument = expectedUrl === undefined || tab.url === expectedUrl;
    if (!tab.discarded && tab.status === "complete" && isExpectedDocument) {
      // Cleared, so `settled` simply never resolves — nothing awaits it here.
      cleanup();
      return;
    }
    if (tab.discarded) {
      watch?.reloading();
      await browser.tabs.reload(tabId);
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  await settled;
}

interface ClipTabOptions {
  /**
   * Reload a discarded tab before extracting. True for user-initiated clips;
   * the agent bridge passes false, because waking a tab on the agent's behalf is
   * its own opt-in act there — the `tabs_load` method, which the user has to
   * enable — and must never happen as a side effect of a read (see docs/BRIDGE.md).
   */
  wake: boolean;
  /** Epoch ms by which the caller needs an answer. Absent: the clip's own limits. */
  deadline?: number;
}

/**
 * The one place a successful extraction can be refused, and it is here rather
 * than in either caller because both of them reach a page through `clipTab`:
 * Devour's phase 1 and the bridge runner's `extract` dep. A guard per
 * destination would be three guards, and the destination is not what is wrong.
 *
 * **The refused text moves onto the verdict, and `payload` goes away with `ok`.**
 * Two guardrails rather than one: a caller that writes branches on `ok` and
 * stops, and a caller that ignores `ok` anyway finds nothing to file, because
 * reaching the junk text now means naming `guarded` and having read why it is
 * there. `tab_read` is the one caller that does — it files nothing and closes
 * nothing, #49 risks neither, and refusing it would cost an agent every
 * legitimately short page with no way through, to withhold text it can judge for
 * itself. Opting in by name is exactly the property this shape buys.
 */
function guardExtraction(res: ClipCurrentResponse): ClipCurrentResponse {
  if (!res.ok || !res.payload) return res;
  const verdict = thinClipVerdict(res.payload);
  if (!verdict) return res;
  return {
    ok: false,
    error: verdict.message,
    documentAgeMs: res.documentAgeMs,
    guarded: { ...verdict, payload: res.payload },
  };
}

async function clipTab(
  tabId?: number,
  { wake, deadline }: ClipTabOptions = { wake: true },
): Promise<ClipCurrentResponse> {
  const tab = await resolveTargetTab(tabId);
  if (!tab?.id) return { ok: false, error: "Tab not found." };
  if (!isHttpUrl(tab.url)) {
    return { ok: false, error: "Only http and https pages can be clipped." };
  }

  if (wake) {
    try {
      await ensureTabReady(tab.id, TAB_READY_TIMEOUT_MS);
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }

  return guardExtraction(await tabExtractor.extract(tab.id, deadline));
}

// Runs inside the source tab's content-script world. With `clipboardWrite`
// permission, document.execCommand("copy") works without a user gesture there —
// unlike in the background page, where it requires page focus we can't get.
// Throws on failure so the caller (executeScript) rejects.
function copyInTab(textToCopy: string): void {
  const ta = document.createElement("textarea");
  ta.value = textToCopy;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("execCommand copy returned false");
}

// Runs in the tab's isolated world as a `scripting.executeScript` `func`, so it
// is serialized and re-parsed there and may close over nothing. Reads only the
// tags `citationFromSnapshot` maps, and a page without `citation_title` sends
// nothing else back: it is not a paper, and its tags are none of our business.
// Everything it returns is page-written and is shape-checked by
// `parseCitationSnapshot` on arrival.
function readCitationSnapshot(): {
  url: string;
  meta: Array<[string, string]>;
  abstract?: string;
} {
  const meta: Array<[string, string]> = [];
  for (const tag of document.querySelectorAll("meta[name]")) {
    const name = (tag.getAttribute("name") ?? "").toLowerCase();
    if (!name.startsWith("citation_") && !name.startsWith("dc.")) continue;
    const content = tag.getAttribute("content");
    if (content) meta.push([name, content]);
    if (meta.length >= 400) break;
  }
  if (!meta.some(([name]) => name === "citation_title")) return { url: location.href, meta: [] };
  if (meta.some(([name]) => name === "citation_abstract" || name === "dc.description")) {
    return { url: location.href, meta };
  }
  // ACL Anthology and PMLR keep the abstract in the body alone; PMLR's
  // `twitter:description` stops at 160 characters, so it is not a substitute.
  const abstract = document
    .querySelector(".acl-abstract span, .acl-abstract, #abstract")
    ?.textContent?.slice(0, 20_000);
  return abstract ? { url: location.href, meta, abstract } : { url: location.href, meta };
}

async function copyToClipboardViaTab(tabId: number, text: string): Promise<boolean> {
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      func: copyInTab,
      args: [text],
    });
    return true;
  } catch (err) {
    console.warn("[tabglutton] copyToClipboardViaTab failed", err);
    return false;
  }
}

/**
 * How long the handoff waits for the launch page to run. Bounded because the
 * only cost of giving up is the behaviour this had before the wait existed, and
 * a per-clip stall would multiply across a Devour batch.
 */
const OBSIDIAN_LAUNCH_PAGE_TIMEOUT_MS = 2000;
/** Grace for the external-protocol dispatch before the launch tab is dropped. */
const OBSIDIAN_LAUNCH_TAB_CLOSE_MS = 500;

async function openObsidianUrl(url: string): Promise<void> {
  // A tabs.create straight to obsidian:// is browser-initiated, so Firefox has
  // no page principal against which it can remember an external-protocol grant
  // (Chrome has the equivalent limitation). Launch from a packaged page on both
  // engines instead. Its extension origin is the same one the onboarding ping
  // is approved for, so that one approval applies to every later clip.
  const launchUrl = `${browser.runtime.getURL("redirect/obsidian-redirect.html")}#${encodeURIComponent(url)}`;
  const ephemeral = await browser.tabs.create({ url: launchUrl, active: false });
  const ephemeralId = ephemeral.id;
  if (ephemeralId === undefined) return;
  // The page load is now on the handoff's critical path — tabs.create resolves
  // before the redirect page's module script has issued the obsidian:// launch,
  // and "complete" for that URL is the earliest proof that it has (a module
  // script runs before the load event). The URL qualification matters on
  // Firefox, where the new tab first reports about:blank as already complete.
  // Two things ride on that proof: the close below, which would otherwise be
  // racing the page load and could drop the clip outright, and the caller's
  // OBSIDIAN_HANDOFF_GAP_MS pacing — in clipboard mode the next clip overwrites
  // the OS clipboard this launch has yet to read.
  try {
    await ensureTabReady(ephemeralId, OBSIDIAN_LAUNCH_PAGE_TIMEOUT_MS, launchUrl);
  } catch (err) {
    console.warn("[tabglutton] obsidian launch page did not finish loading", err);
  }
  setTimeout(() => {
    void closeOwnPage(ephemeralId).catch(() => {});
  }, OBSIDIAN_LAUNCH_TAB_CLOSE_MS);
}

async function resolveTabMeta(tabId: number): Promise<{ title: string; url: string }> {
  try {
    const t = await browser.tabs.get(tabId);
    return { title: t.title ?? "", url: t.url ?? "" };
  } catch {
    return { title: "", url: "" };
  }
}

type TabDestination =
  | { kind: "obsidian" }
  | { kind: "file" }
  | { kind: "zotero"; citation: ZoteroCitation }
  | { kind: "never-devour"; rule: SiteRule }
  | { kind: "auto-close" }
  | { kind: "failed"; reason: ClipFailureReason; detail: string };

/** Both note destinations run Defuddle; a paper's item is already in its citation. */
function needsExtraction(destination: TabDestination): boolean {
  return destination.kind === "obsidian" || destination.kind === "file";
}

/**
 * Decides where one tab goes, and owns the wake for the whole run — the
 * extraction below is called with `wake: false`.
 *
 * The wake has to come first because whether a page is a paper is read from
 * its live document's citation tags, and Devour's normal workload is a backlog
 * of discarded tabs, which have no document to read. A tab that resolves from
 * its URL (`urlPaperSource`) is the exception: its citation data is read from
 * its host instead. An ACM tab is not: it is read through its own page.
 */
async function destinationForTab(
  tabId: number,
  { title, url }: { title: string; url: string },
  downloadsHeld: boolean,
  rule: SiteRule | null,
): Promise<TabDestination> {
  // The two dispositions that never touch the page are answered before the
  // wake below: a never-devour tab is left exactly as it is, and an auto-close
  // needs no content — reloading a discarded backlog just to keep or close its
  // tabs would spend what discarding saved.
  if (rule?.disposition === "never-devour") return { kind: "never-devour", rule };
  if (rule?.disposition === "auto-close") return { kind: "auto-close" };
  // A zotero rule names the destination outright, the same way a `vault`
  // override names Obsidian, and holds whether or not routing is on: a page
  // with no citation data still goes, as a web page. The save is where a
  // missing Zotero fails loudly rather than silently going elsewhere.
  const forced = rule?.disposition === "zotero" ? { title, url } : null;
  const routesPapers = forced !== null || settings.zoteroRoutingEnabled;
  // A tab that resolves from its URL alone (a PDF on a known paper host) is
  // read from its host, not from the tab, so it needs no document and is not
  // woken for one.
  const paper = routesPapers ? urlPaperSource(url) : null;
  if (paper) {
    const zotero = await zoteroDestination(tabId, paper, forced);
    if (zotero) return zotero;
  }
  // clipTab re-checks the scheme against its own fresh read and owns the error
  // message; this gate only keeps a tab that provably cannot be clipped from
  // being woken and probed for nothing. An address we cannot read yet is not
  // proof — Chrome reports `url: ""` until a navigation commits — so an empty
  // one is waited on rather than written off.
  const clippable = !url || isHttpUrl(url);
  if (clippable) {
    try {
      await ensureTabReady(tabId, TAB_READY_TIMEOUT_MS);
    } catch (err) {
      // Neither destination can have a tab that will not load. Reported as an
      // extract failure, which is what the Obsidian path always called it.
      return { kind: "failed", reason: "extract-failed", detail: errorMessage(err) };
    }
    if (routesPapers) {
      // Read again: the wake may have landed where the listed URL did not say,
      // such as OpenReview's bot check, or committed a URL Chrome had left empty.
      // The woken URL feeds both routes that read from the URL: the no-wake
      // table (a tab now parked on OpenReview's check) and ACM's in-tab route.
      const woken = await browser.tabs.get(tabId).then(tabUrl, () => undefined);
      const zotero = await zoteroDestination(
        tabId,
        urlPaperSource(woken) ?? tabExportSource(woken),
        forced,
      );
      if (zotero) return zotero;
    }
  }
  // The chosen destination, not a fallback: file mode never asks about a vault
  // and Obsidian mode never quietly writes a file. See `ClipDestination`.
  if (clipsToFile(settings)) {
    // The grant is run-global, so it was answered once in `clipSelectedTabs`
    // rather than re-asked per tab — and asked there because this function has
    // already woken the tab by the time it would run, so a revoked grant would
    // reload an entire backlog only to fail every page of it. A run reaches
    // here holding a `false` in exactly one configuration: Zotero routing on
    // *and* the file destination chosen, where the whole run cannot be refused
    // because the papers in it still file to Zotero. Those tabs were woken to
    // read their citation data regardless of this grant, so nothing is spent on it.
    if (!downloadsHeld) {
      return { kind: "failed", reason: "download-failed", detail: DOWNLOADS_GONE };
    }
    return { kind: "file" };
  }
  if (!settings.obsidianVault.trim()) {
    return {
      kind: "failed",
      reason: "vault-missing",
      detail: "This tab carries no citation data for Zotero and no Obsidian vault is configured.",
    };
  }
  return { kind: "obsidian" };
}

/**
 * Read the page's citation data and decide. `null` when the page is simply not
 * a paper — the caller falls through to the clip destination. `forced` is a
 * `zotero` site rule's tab: it goes to Zotero whatever it carries, as a web
 * page when it carries nothing.
 *
 * A page that cannot be read is a failure, never "not a paper": the user asked
 * for papers to go to Zotero, and not knowing whether this is one is not
 * permission to file it somewhere else.
 *
 * `paper` is the tab's address as a known paper. A PDF on a known paper host
 * cannot be read (Firefox's PDF viewer takes no injection), so its citation
 * data comes from the abstract page the address maps to, fetched by the
 * background (#120). An ACM page carries none, and ACM refuses the background,
 * so its export is fetched from inside the tab (#134). Without one, the tab's
 * own tags are read.
 */
async function zoteroDestination(
  tabId: number,
  paper: UrlPaperSource | CitationExportSource | null,
  forced: { title: string; url: string } | null,
): Promise<TabDestination | null> {
  if (paper) {
    const accessDate = new Date().toISOString();
    let verdict: SourceVerdict;
    if (paper.kind === "landing-page") {
      let response: SourceResponse;
      try {
        response = await fetchSourceText(paper.landingUrl);
      } catch (err) {
        return {
          kind: "failed",
          reason: "zotero-failed",
          detail: await sourceFetchFailure(paper.host, err),
        };
      }
      verdict = landingPageVerdict(paper, response, accessDate);
    } else {
      verdict = await acmTabVerdict(tabId, paper, accessDate);
    }
    if (verdict.kind === "citation") return { kind: "zotero", citation: verdict.citation };
    // A `zotero` rule files a page that is not a paper as a web page, here as
    // anywhere; a page that could not be read is not known to be that page.
    if (verdict.kind === "not-a-paper" && forced) {
      return { kind: "zotero", citation: webpageCitation(forced.title, forced.url, accessDate) };
    }
    return { kind: "failed", reason: "zotero-failed", detail: verdict.detail };
  }
  let raw: unknown;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: readCitationSnapshot,
    });
    raw = injection?.result;
  } catch (err) {
    // Left open rather than guessed about: with routing on, an unreadable page
    // might be a paper, and filing it as a note is the misfiling routing exists
    // to prevent. A PDF viewer or a page the engine keeps closed lands here, and
    // could not have been clipped as a note either.
    return {
      kind: "failed",
      reason: "zotero-failed",
      detail: `Tabglutton could not read this page to tell whether it is a paper, so it was left open: ${errorMessage(err)}`,
    };
  }
  const snapshot = parseCitationSnapshot(raw);
  if (!snapshot) {
    return {
      kind: "failed",
      reason: "zotero-failed",
      detail: "Tabglutton could not read this page's citation data.",
    };
  }
  const accessDate = new Date().toISOString();
  const citation = citationFromSnapshot(snapshot, accessDate);
  if (citation) return { kind: "zotero", citation };
  if (forced) {
    return {
      kind: "zotero",
      citation: webpageCitation(forced.title, snapshot.url, accessDate),
    };
  }
  return null;
}

/** Save one routed paper, with the failure said in the user's terms (`withZoteroGrant`). */
function saveRoutedPaper(
  citation: ZoteroCitation,
  collectionPath?: string,
): Promise<ZoteroSaveReceipt> {
  return withZoteroGrant(() =>
    saveCitationToZotero(citation, {
      key: settings.zoteroApiKey,
      collection: settings.zoteroCollection,
      collectionPath,
      fetchPdf: fetchPdfBytes,
    }),
  );
}

/**
 * Attach the PDF an item already in the library lacks, for the bridge's
 * `zotero_attach_pdf` (#137). The address comes from the item's own data
 * (`itemPdfAddress`), never from the agent.
 */
function attachLibraryPdf(ref: ZoteroAttachPdfParams): Promise<ZoteroAttachPdfResult> {
  return withZoteroGrant(() =>
    attachPdfToLibraryItem(ref, {
      key: settings.zoteroApiKey,
      fetchPdf: fetchPdfBytes,
      pdfAddress: itemPdfAddress,
    }),
  );
}

/**
 * Where an item's PDF is, on the known paper hosts only: an address its URL or
 * DOI determines, or the one its host's landing page names (PMLR), fetched with
 * the browser's view of the site and the same checks a routed paper's abstract
 * page gets. An ACM paper's PDF is fetched from inside a loaded tab already
 * showing that DOI, as a clip's is, and refused when there is none: no tab is
 * opened or woken for it. An item's URL was written by the page it was saved
 * from, so an item on any other host is refused rather than fetched
 * (`zotero-pdf-address.ts`).
 */
async function itemPdfAddress(
  item: LibraryItemData,
): Promise<{ url: string; fetchPdf?: (url: string) => Promise<Uint8Array<ArrayBuffer>> }> {
  const plan = pdfAddressPlan(item);
  if (!plan) throw new Error(unsupportedHostMessage());
  if (plan.kind === "address") return { url: plan.url };
  if (plan.kind === "acm") {
    const tabs = (await queryAllTabs()).flatMap((tab) =>
      tab.id === undefined ? [] : [{ id: tab.id, url: tabUrl(tab), discarded: !!tab.discarded }],
    );
    const tabId = acmPaperTab(tabs, plan.source);
    if (tabId === null) throw new Error(acmNoTabMessage(plan.source));
    return {
      url: plan.source.pdfUrl,
      fetchPdf: (url) => fetchAcmPdfInTab(tabId, plan.source, url),
    };
  }
  let response: SourceResponse;
  try {
    response = await fetchSourceText(plan.source.landingUrl);
  } catch (err) {
    throw new Error(await sourceFetchFailure(plan.source.host, err));
  }
  const found = pdfAddressFromLanding(plan.source, response);
  if (found.kind === "failed") throw new Error(found.detail);
  return { url: found.url };
}

/**
 * Run a Zotero call with the failure said in the user's terms. A request that
 * got no answer is checked against the loopback grant before it is reported
 * as Zotero not running: Chrome's grant is revocable, and without it the
 * request fails exactly the way an absent Zotero does. Asked only once a call
 * has failed, so a working one pays nothing for it.
 */
async function withZoteroGrant<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (
      err instanceof ZoteroError &&
      err.kind === "unreachable" &&
      (await originsGrant(ZOTERO_ORIGINS)) === "missing"
    ) {
      throw new Error(ZOTERO_ACCESS_GONE);
    }
    throw err;
  }
}

/** Longer than any PDF a working connection takes; short enough not to strand a run. */
const PDF_FETCH_TIMEOUT_MS = 60_000;

/**
 * A paper's PDF, fetched with the browser's own view of the site — cookies
 * included, so a PDF the user can open through an institutional login comes
 * down the same way. Two addresses reach here, never one an agent wrote: the
 * `citation_pdf_url` of the page the user has open in the tab being filed, and,
 * for `zotero_attach_pdf`, an address on a known paper host derived by
 * `zotero-pdf-address.ts` (an item's own URL is page-written, so no other host
 * is served).
 */
async function fetchPdfBytes(url: string): Promise<Uint8Array<ArrayBuffer>> {
  // Bounds the body as well as the headers: a stalled server would otherwise
  // hold one of the Zotero pool's slots, and Devour's whole run behind it.
  const signal = AbortSignal.timeout(PDF_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { credentials: "include", signal });
    if (!response.ok) {
      throw new Error(`The PDF did not download (HTTP ${response.status}), so none was attached.`);
    }
    if (Number(response.headers.get("Content-Length")) > ZOTERO_MAX_PDF_BYTES) {
      await response.body?.cancel();
      throw new Error(
        `The PDF is larger than ${ZOTERO_MAX_PDF_BYTES / (1024 * 1024)} MB, so it was not attached.`,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    if (signal.aborted) {
      throw new Error(
        `The PDF took longer than ${PDF_FETCH_TIMEOUT_MS / 1000} seconds to download, so none was attached.`,
      );
    }
    throw err;
  }
}

/** An abstract page or an export is small; a server that takes this long is not going to answer. */
const SOURCE_FETCH_TIMEOUT_MS = 20_000;

/**
 * A PDF tab's abstract page, fetched with the browser's own view of the site,
 * cookies included, so a host that has already let the user through its bot
 * check lets this through too. Only an address from `paperSource`'s fixed host
 * table reaches here: derived from the tab's own URL for a routed save, or from
 * a library item's URL for `zotero_attach_pdf` (a PMLR landing page). Reads at
 * most `MAX_SOURCE_RESPONSE_BYTES` and stops.
 */
async function fetchSourceText(url: string): Promise<SourceResponse> {
  const signal = AbortSignal.timeout(SOURCE_FETCH_TIMEOUT_MS);
  const response = await fetch(url, { credentials: "include", signal });
  const base = {
    status: response.status,
    finalUrl: response.url,
    mitigated: response.headers.get("cf-mitigated"),
    contentType: response.headers.get("Content-Type"),
  };
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { ...base, text: "" };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  while (bytes < MAX_SOURCE_RESPONSE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return { ...base, text: text + decoder.decode() };
}

// Runs in the ACM tab's own page (`world: "MAIN"`) as a `scripting.executeScript`
// `func`, so it is serialized and re-parsed there and may close over nothing.
// The page's world is where ACM's clearance counts: the same POST and GET from
// the extension background were answered 403 with `cf-mitigated: challenge`,
// and from here 200 (measured 2026-12-02 in Firefox). Every argument is a plain
// value built by the background from the tab's DOI, and the request is built
// here, because a request object passed in through `args` was refused in
// Firefox. It never throws: Chrome and Firefox report a thrown error
// differently, so every outcome comes back as a tagged object, which
// `parsePageAnswer` shape-checks. `base64` encodes the body for the PDF, since
// Chrome returns results as JSON.
async function fetchInPage(
  url: string,
  body: string | null,
  encoding: "text" | "base64",
  maxBytes: number,
  timeoutMs: number,
): Promise<
  | {
      kind: "response";
      status: number;
      finalUrl: string;
      mitigated: string | null;
      contentType: string | null;
      text: string;
    }
  | { kind: "elsewhere" }
  | { kind: "too-large" }
  | { kind: "error"; name: string }
> {
  if (location.hostname !== "dl.acm.org") return { kind: "elsewhere" };
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === null
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body,
          }),
    });
    const head = {
      status: response.status,
      finalUrl: response.url,
      mitigated: response.headers.get("cf-mitigated"),
      contentType: response.headers.get("Content-Type"),
    };
    if (Number(response.headers.get("Content-Length")) > maxBytes) {
      await response.body?.cancel();
      return { kind: "too-large" };
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) return { kind: "too-large" };
    if (encoding === "text") {
      return { kind: "response", ...head, text: new TextDecoder().decode(buffer) };
    }
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { kind: "response", ...head, text: btoa(binary) };
  } catch (err) {
    return { kind: "error", name: err instanceof Error ? err.name : "" };
  }
}

const PAGE_FETCH_GRACE_MS = 5_000;

/**
 * Run `fetchInPage` in the tab and shape-check what it says. Rejects only when
 * the injection itself fails, which is the caller's to word: an ACM PDF in
 * Firefox's viewer takes no injection.
 */
async function fetchInAcmTab(
  tabId: number,
  request: { url: string; body: string | null },
  encoding: "text" | "base64",
  maxBytes: number,
  timeoutMs: number,
): Promise<PageAnswer | null> {
  const injected = browser.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: fetchInPage,
    args: [request.url, request.body, encoding, maxBytes, timeoutMs],
  });
  // The page's own timeout is only as good as the page's `fetch` and
  // `AbortSignal`, which it can replace, so the background bounds the wait too.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs + PAGE_FETCH_GRACE_MS);
  });
  const results = await Promise.race([injected, late]).finally(() => clearTimeout(timer));
  if (!results) return { kind: "error", timedOut: true };
  // base64 is four characters for every three bytes.
  return parsePageAnswer(results[0]?.result, encoding === "base64" ? maxBytes * 2 : maxBytes);
}

/**
 * The item an ACM tab files as, read through its own page: the export now, and
 * the PDF at save time through `citation.fetchPdf`, from the same tab. Both
 * addresses come from the tab's DOI (`acmExportRequest`, the source's
 * `pdfUrl`); only the answers come from the page.
 */
async function acmTabVerdict(
  tabId: number,
  source: CitationExportSource,
  accessDate: string,
): Promise<SourceVerdict> {
  const request = acmExportRequest(source.doi);
  let answer: PageAnswer | null;
  try {
    answer = await fetchInAcmTab(
      tabId,
      request,
      "text",
      MAX_SOURCE_RESPONSE_BYTES,
      SOURCE_FETCH_TIMEOUT_MS,
    );
  } catch (err) {
    if ((await originsGrant(CLIP_ORIGINS)) === "missing") {
      return { kind: "failed", detail: SITE_ACCESS_GONE_FOR_PAPER };
    }
    return { kind: "failed", detail: acmUninjectableDetail(source, errorMessage(err)) };
  }
  if (answer?.kind !== "response") {
    return { kind: "failed", detail: acmPageProblem(source, answer) };
  }
  const verdict = citationExportVerdict(source, answer.response, accessDate);
  if (verdict.kind !== "citation") return verdict;
  return {
    kind: "citation",
    citation: { ...verdict.citation, fetchPdf: (url) => fetchAcmPdfInTab(tabId, source, url) },
  };
}

/**
 * A failed ACM PDF, said with what is true: the item is filed already, and
 * Zotero itself can add the PDF whatever the tab does.
 */
function acmPdfFailure(why: string): Error {
  return new Error(
    `${why} The paper is filed without its PDF; Zotero's Find Available PDF, or dragging the PDF onto the item in Zotero, adds it.`,
  );
}

/**
 * The paper's PDF, fetched from inside its tab when the save asks for it. The
 * tab is read again first: a tab that has moved to another paper since routing
 * must not supply this one's PDF. Size and the `%PDF-` check are the save's,
 * as for every PDF.
 */
async function fetchAcmPdfInTab(
  tabId: number,
  source: CitationExportSource,
  url: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const now = await browser.tabs.get(tabId).then(tabUrl, () => undefined);
  if (tabExportSource(now)?.doi !== source.doi) {
    throw acmPdfFailure("The tab no longer shows this paper, so its PDF was not attached.");
  }
  let answer: PageAnswer | null;
  try {
    answer = await fetchInAcmTab(
      tabId,
      { url, body: null },
      "base64",
      ZOTERO_MAX_PDF_BYTES,
      PDF_FETCH_TIMEOUT_MS,
    );
  } catch (err) {
    throw acmPdfFailure(
      `Tabglutton could not run in the tab to fetch the PDF (${errorMessage(err)}), so none was attached.`,
    );
  }
  // The item is already saved when this runs, so these say what happened to
  // the PDF and nothing about the tab.
  if (answer?.kind === "too-large") {
    throw acmPdfFailure(
      `The PDF is larger than ${ZOTERO_MAX_PDF_BYTES / (1024 * 1024)} MB, so it was not attached.`,
    );
  }
  if (answer?.kind !== "response") {
    const cause = answer?.kind === "error" && answer.timedOut ? " in time" : "";
    throw acmPdfFailure(
      `The PDF could not be fetched from inside the tab${cause}, so none was attached.`,
    );
  }
  const failure = sourceResponseFailure(source, answer.response);
  if (failure === "bot-check") {
    throw acmPdfFailure(ACM_PDF_BOT_CHECK);
  }
  if (failure) {
    throw acmPdfFailure(
      failure === "redirect"
        ? "ACM sent the PDF request off its own site, so no PDF was attached."
        : `ACM did not serve the PDF (HTTP ${failure.status}), so none was attached.`,
    );
  }
  const bytes = bytesFromBase64(answer.response.text);
  if (!bytes)
    throw acmPdfFailure("The tab sent back something that is not a file, so no PDF was attached.");
  return bytes;
}

/** An ACM tab that takes no injection, said with what the user can do instead. */
function acmUninjectableDetail(source: CitationExportSource, engine: string): string {
  return `Tabglutton could not run in this ACM Digital Library tab (${engine}), so it left the tab open. A PDF shown in the browser's own viewer cannot be read this way: open the paper's page ${source.landingUrl} and clip that tab instead.`;
}

/** What went wrong inside the tab before ACM answered, in the user's terms. */
function acmPageProblem(source: CitationExportSource, answer: PageAnswer | null): string {
  if (answer?.kind === "elsewhere") {
    return "The tab is no longer on the ACM Digital Library, so Tabglutton could not read this paper's citation data and left the tab open.";
  }
  if (answer?.kind === "too-large") {
    return "ACM Digital Library's citation export for this paper was larger than Tabglutton reads, so it left the tab open.";
  }
  const cause = answer?.kind === "error" && answer.timedOut ? " in time" : "";
  return `Tabglutton could not fetch this paper's citation data from inside the ACM Digital Library tab${cause}, so it left the tab open. ${sourceRemedy(source)}`;
}

/**
 * Why a citation source could not be fetched at all, in the user's terms. On
 * Chrome the site grant is optional and revocable, and without it the fetch
 * fails the way a site that is down does, so the grant is asked about before
 * the site is blamed — only once the fetch has failed, so a working run pays
 * nothing for it.
 */
async function sourceFetchFailure(host: PaperHost, err: unknown): Promise<string> {
  const site = paperHostName(host);
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return `${site} took longer than ${SOURCE_FETCH_TIMEOUT_MS / 1000} seconds to answer, so Tabglutton could not read this paper's citation data. Try again later.`;
  }
  if ((await originsGrant(CLIP_ORIGINS)) === "missing") return SITE_ACCESS_GONE_FOR_PAPER;
  return `Tabglutton could not reach ${site} to read this paper's citation data (${errorMessage(err)}). Try again once the site answers.`;
}

type ExtractOutcome = { kind: "ok"; res: ClipCurrentResponse } | { kind: "threw"; err: unknown };

interface PreparedTab {
  meta: { title: string; url: string };
  destination: TabDestination;
  /** Only for note-bound tabs (Obsidian or file); Zotero needs no extraction. */
  extract?: ExtractOutcome;
}

/**
 * Why one download failed, after the run's up-front grant check had already
 * passed. A grant revoked mid-run is the one cause the engine reports opaquely
 * — Gecko throws a schema error naming the `data:` URL, Chrome a bare "not
 * allowed" — so it is named, and named with a remedy. Asked only once a write
 * has already failed, so a run that works pays no extra IPC for it; the same
 * shape the bridge's `fileClip` uses.
 */
async function downloadFailureDetail(err: unknown): Promise<string> {
  // Only a grant we can see is gone earns the claim that it is: a check that
  // threw knows nothing, and the engine's own message is the honest answer.
  if ((await downloadsGrant()) === "missing") return DOWNLOADS_GONE;
  return errorMessage(err);
}

/**
 * Note one clip in the clip memory, against the settings this run is using.
 * Never throws (see `recordClip`) — the page is already filed by the time this
 * runs, and a memory write that fails must not turn it into a reported failure.
 */
async function noteClip(
  url: string | undefined,
  state: ClipMark,
  destination: ClipTarget,
): Promise<void> {
  await recordClip({ url, state, destination }, normalizeOptsFrom(settings));
}

function clipBlocked(blocked: ClipBlockedReason): ClipSelectedTabsResponse {
  return {
    failed: 0,
    obsidianSaved: 0,
    fileSaved: 0,
    zoteroSaved: 0,
    zoteroPdfMissing: 0,
    zoteroExisting: 0,
    ruleClosed: 0,
    closedBatchIds: [],
    blocked,
    failures: [],
  };
}

/**
 * How many of a Devour run's tabs are read, woken and extracted at once. Each
 * may reload a discarded tab, so a selection of a hundred would otherwise put a
 * hundred page loads in flight, each against its own 15 s wake limit. Sized
 * like `TABS_LOAD_CONCURRENCY` and `X_BOOKMARK_CONCURRENCY`, a little higher
 * because a loaded tab passes through in milliseconds.
 */
const DEVOUR_WAKE_CONCURRENCY = 4;

async function clipSelectedTabs(requestedTabIds: number[]): Promise<ClipSelectedTabsResponse> {
  // Deduped once, before anything routes, counts or acts. Phase 1's map already
  // collapses a repeated id to one entry, so a duplicate would be routed once
  // and then *reported* twice by the loop below — one save counted as two, and a
  // second `tabs.remove` against a tab that is already gone. `total` would be
  // wrong by the same amount. `parseTabsCloseParams` dedupes its input for the
  // same reason.
  const tabIds = [...new Set(requestedTabIds)];
  const vault = settings.obsidianVault.trim();
  if (!hasClipDestination(settings)) return clipBlocked("no-destination");

  // Metadata and rules come first: the downloads gate below has to know
  // whether anything in the run could go somewhere other than a file, and a
  // rule disposition is one of the ways it can. `resolveTabMeta` is a plain
  // read — nothing is woken by it.
  const metas = new Map<number, { title: string; url: string }>();
  const rules = new Map<number, SiteRule | null>();
  await Promise.all(
    tabIds.map(async (tabId) => {
      const meta = await resolveTabMeta(tabId);
      metas.set(tabId, meta);
      rules.set(tabId, pickRule(meta.url, settings.siteRules));
    }),
  );

  // `downloads` is optional and revocable from the browser's own add-on UI, so
  // the grant the options page collected may be gone. It is run-global, so it
  // is answered once here — and *before* phase 1, which reloads every discarded
  // tab in the run. Checked any later, a revoked grant would cost a backlog of
  // page loads to reach the same answer, and would report it as tens of
  // identical per-tab failures rather than as the one fact it is.
  //
  // Refusing the whole run needs the stronger claim that nothing in it could
  // have gone anywhere else. Zotero routing breaks that: a paper files through
  // Zotero's local API, which needs no `downloads` at all, so a run with
  // routing on is let through and only its file-bound tabs fail. A site rule
  // breaks it the same way — a never-devour, auto-close, or zotero disposition
  // spends nothing on the grant. And only a grant seen to be missing refuses
  // anything — `unknown` carries on, because a check that threw is not
  // evidence of a revocation.
  const downloadsHeld = clipsToFile(settings) ? (await downloadsGrant()) !== "missing" : true;
  const couldGoElsewhere =
    settings.zoteroRoutingEnabled ||
    [...rules.values()].some((rule) => rule !== null && rule.disposition !== "devour");
  if (!downloadsHeld && !couldGoElsewhere) return clipBlocked("downloads-revoked");

  // Phase 1: read, wake, route and extract each tab as one per-tab chain,
  // DEVOUR_WAKE_CONCURRENCY of them at a time. There is deliberately no barrier
  // between the steps — the slow part is ensureTabReady's reload-and-wait, so a
  // tab that resolves early must not wait on the slowest one before extracting.
  // Zotero-bound tabs stop after routing: the citation data routing read is the
  // whole item, so a paper needs no Defuddle pass. clipTab is concurrency-safe
  // (per-tab onUpdated listener, one extraction per tab in tabExtractor) and is passed
  // `wake: false` because destinationForTab has already woken the tab.
  const wakePool = createTaskPool(DEVOUR_WAKE_CONCURRENCY);
  const prepared = new Map(
    await Promise.all(
      tabIds.map((tabId) =>
        wakePool(async (): Promise<[number, PreparedTab]> => {
          const meta = metas.get(tabId) ?? { title: "", url: "" };
          const destination = await destinationForTab(
            tabId,
            meta,
            downloadsHeld,
            rules.get(tabId) ?? null,
          );
          if (!needsExtraction(destination)) return [tabId, { meta, destination }];
          try {
            return [
              tabId,
              {
                meta,
                destination,
                extract: { kind: "ok", res: await clipTab(tabId, { wake: false }) },
              },
            ];
          } catch (err) {
            return [tabId, { meta, destination, extract: { kind: "threw", err } }];
          }
        }),
      ),
    ),
  );

  // Phase 2: report in selection order. Zotero saves are the one part of it
  // that overlaps — all of them handed over here, so one is already in flight
  // while the loop below is still filing earlier tabs. `saveCitationToZotero`
  // owns the ceiling (ZOTERO_SAVE_CONCURRENCY), because Zotero is shared with
  // the bridge and a per-run pool here would only bound this run.
  //
  // Everything the loop does itself stays serial: Obsidian because clipboard
  // mode uses the global OS clipboard (and the 200ms gap keeps its URI handler
  // reliable), and each close because the results are reported in order.
  //
  // Started in selection order and awaited in it too, so a save finishing early
  // changes nothing an agent or the popup can see: same counts, same failure
  // order, same progress ticks.
  const zoteroSaves = new Map<number, Promise<ZoteroSaveReceipt>>();
  for (const tabId of tabIds) {
    const destination = prepared.get(tabId)?.destination;
    if (destination?.kind !== "zotero") continue;
    const save = saveRoutedPaper(destination.citation);
    // The loop below is the real handler; this only keeps a save that rejects
    // before its turn from surfacing as an unhandled rejection in the console.
    save.catch(() => {});
    zoteroSaves.set(tabId, save);
  }

  const total = tabIds.length;
  const broadcastProgress = (completed: number): void => {
    const msg: ClipProgressMessage = { type: "clip-progress", completed, total };
    browser.runtime.sendMessage(msg).catch(() => {});
  };
  broadcastProgress(0);
  let obsidianSaved = 0;
  let fileSaved = 0;
  let zoteroSaved = 0;
  let zoteroPdfMissing = 0;
  let zoteroExisting = 0;
  // Closed together after the loop, as one undoable batch per origin: the
  // filed tabs (`devour`) and the ones a rule closed unsaved (`rule`). One
  // undo-log write each, not one per tab, and the toast's Undo takes the run
  // back whole.
  const filedIds: number[] = [];
  const ruleIds: number[] = [];
  const failures: ClipFailure[] = [];
  for (const [i, tabId] of tabIds.entries()) {
    try {
      const entry = prepared.get(tabId);
      if (!entry) continue;
      const { meta, destination, extract } = entry;
      // Every failure in this loop reports the same tab against the same
      // metadata; only the payload-derived titles below override it.
      const fail = (
        reason: ClipFailureReason,
        detail: string | undefined,
        title = meta.title,
        url = meta.url,
      ): void => void failures.push({ tabId, title, url, reason, detail });

      if (destination.kind === "failed") {
        fail(destination.reason, destination.detail);
        continue;
      }

      if (destination.kind === "never-devour") {
        fail(
          "never-devour",
          `A site rule (${ruleLabel(destination.rule)}) keeps this site out of Devour. ` +
            "Edit or remove the rule in Settings to clip it.",
        );
        continue;
      }

      if (destination.kind === "auto-close") {
        ruleIds.push(tabId);
        continue;
      }

      // The dispatch above holds exactly the Zotero-bound tabs, so its entry is
      // what selects this branch — no second predicate to fall out of step with
      // it. Awaited here rather than there, which is what keeps the counts and
      // the failure order reading exactly as a serial run's.
      const save = zoteroSaves.get(tabId);
      if (save) {
        let receipt: ZoteroSaveReceipt;
        try {
          receipt = await save;
        } catch (err) {
          fail("zotero-failed", errorMessage(err));
          console.warn("[tabglutton] Zotero save failed for tab", tabId, err);
          continue;
        }
        // Already in the library counts as handled: the paper is where the user
        // keeps papers, so the tab closes as for a new save.
        if (receipt.existing) zoteroExisting += 1;
        // A note is the receipt's word that the page named a PDF the library
        // does not hold: one that failed to attach, or a paper already there
        // without one. Either way the tab closes, so the summary says it.
        if (receipt.pdfNote !== undefined) {
          zoteroPdfMissing += 1;
          console.warn(
            "[tabglutton] Zotero item in the library without its PDF for tab",
            tabId,
            receipt.pdfNote,
          );
        }
        // The item was read back from the library before the save resolved, so
        // this is a sighting, like a download seen to finish — `verified`.
        await noteClip(meta.url, "verified", "zotero");
        filedIds.push(tabId);
        zoteroSaved += 1;
        continue;
      }

      if (!extract) continue;
      if (extract.kind === "threw") {
        fail("extract-failed", errorMessage(extract.err));
        console.warn("[tabglutton] clip threw for tab", tabId, extract.err);
        continue;
      }
      const res = extract.res;
      if (!res.ok || !res.payload) {
        // A guarded extraction is reported under its own reason so the failure
        // row says what happened and its Retry button is worth pressing after
        // the user has cleared the challenge. Nothing is closed either way —
        // this is the same `continue` an extract failure has always taken.
        fail(res.guarded?.reason ?? "extract-failed", res.error);
        console.warn("[tabglutton] clip failed for tab", tabId, res.error);
        continue;
      }

      if (destination.kind === "file") {
        let saved: SavedClipFile;
        try {
          const path = clipDownloadPath(
            res.payload,
            pickRule(res.payload.url, settings.siteRules),
            settings.clippingsBaseFolder,
            await getFilePlatformOnce(),
          );
          saved = await saveClipFile(path, markdownForClip(res.payload));
        } catch (err) {
          fail(
            "download-failed",
            await downloadFailureDetail(err),
            res.payload.title || meta.title,
            res.payload.url || meta.url,
          );
          console.warn("[tabglutton] file save failed for tab", tabId, err);
          continue;
        }
        if (!saved.confirmed) {
          // The browser had erased the download's record before we could read
          // it, which is as consistent with an interrupted write as a finished
          // one. Keep the tab: the whole reason this destination is allowed to
          // close one is that it can normally prove the file exists, and here
          // it cannot. Reported rather than counted, so the run says so.
          fail(
            "download-failed",
            "The browser had already forgotten this download, so the file could not be confirmed. The tab was kept — check the download folder.",
            res.payload.title || meta.title,
            res.payload.url || meta.url,
          );
          continue;
        }
        // `verified`: reaching here means saveClipFile watched the download
        // reach `state: "complete"`, which is the same evidence that licenses
        // the close below. The unconfirmed branch above never gets this far.
        await noteClip(res.payload.url || meta.url, "verified", "file");
        // No OBSIDIAN_HANDOFF_GAP_MS here: that gap paces an external app
        // reading the OS clipboard, and this destination touches neither.
        // saveClipFile has now seen the file land, so the close is safe.
        filedIds.push(tabId);
        fileSaved += 1;
        continue;
      }

      let req: ObsidianClipRequest;
      try {
        const rule = pickRule(res.payload.url, settings.siteRules);
        const content = markdownForClip(res.payload);
        req = await resolveClipRequest(
          res.payload,
          vault,
          content,
          rule,
          settings.clipMode,
          settings.clippingsBaseFolder,
          await getFilePlatformOnce(),
          async (text) => {
            const copied = await copyToClipboardViaTab(tabId, text);
            if (!copied) {
              console.warn(
                "[tabglutton] clipboard write failed for tab",
                tabId,
                "— falling back to legacy URI",
              );
            }
            return copied;
          },
        );
      } catch (err) {
        fail(
          "extract-failed",
          errorMessage(err),
          res.payload.title || meta.title,
          res.payload.url || meta.url,
        );
        console.warn("[tabglutton] format failed for tab", tabId, err);
        continue;
      }

      try {
        await openObsidianUrl(req.url);
      } catch (err) {
        fail("trigger-failed", errorMessage(err), res.payload.title, res.payload.url);
        console.warn("[tabglutton] trigger failed for tab", tabId, err);
        continue;
      }

      // `launched` and nothing stronger: the popup has no sidecar to ask, and a
      // refused obsidian:// launch is indistinguishable from a taken one.
      await noteClip(res.payload.url || meta.url, "launched", "obsidian");

      await delay(OBSIDIAN_HANDOFF_GAP_MS);
      filedIds.push(tabId);
      obsidianSaved += 1;
    } finally {
      broadcastProgress(i + 1);
    }
  }

  // A rule close that left its tab open is a failure the summary must carry (a
  // silently dropped tab counts nowhere at all); one already gone owes nothing.
  // A filed tab left open is only logged: the page is filed either way.
  const closedBatchIds: string[] = [];
  const ruleRun = await closeTabs(ruleIds, { origin: "rule" });
  for (const tabId of [...ruleRun.skipped, ...ruleRun.refused]) {
    const meta = metas.get(tabId) ?? { title: "", url: "" };
    failures.push({
      tabId,
      title: meta.title,
      url: meta.url,
      reason: "close-failed",
      detail: "The browser left the tab open.",
    });
  }
  const filedRun = await closeTabs(filedIds, { origin: "devour" });
  const leftOpen = [...filedRun.skipped, ...filedRun.refused];
  if (leftOpen.length > 0) console.warn("[tabglutton] filed tabs left open", leftOpen);
  for (const run of [filedRun, ruleRun]) if (run.batchId) closedBatchIds.push(run.batchId);
  return {
    failed: failures.length,
    obsidianSaved,
    fileSaved,
    zoteroSaved,
    zoteroPdfMissing,
    zoteroExisting,
    ruleClosed: ruleRun.closed,
    closedBatchIds,
    failures,
  };
}

/**
 * Close every duplicate but its group's keeper, as one undoable batch. Shared by
 * the popup, the cockpit, and the duplicate notice, so one definition of
 * "dedup" answers all three.
 */
async function closeDuplicateTabs(): Promise<CloseDuplicatesResponse> {
  const tabs = await queryScopedTabs();
  const opts = normalizeOptsFrom(settings);
  const groups = groupDuplicates(tabs, opts, await syncedWindowTabs(tabs));
  const closeIds: number[] = [];
  for (const group of groups) {
    const keeper = pickKeeper(group.tabs, opts);
    for (const t of group.tabs) {
      if (t.id !== undefined && t.id !== keeper.id) closeIds.push(t.id);
    }
  }
  const { closed, batchId } = await closeTabs(closeIds, { origin: "dedup" });
  return { closed, batchId };
}

/**
 * Reopen close batches for the user — the toast's Undo, the duplicate notice's,
 * and Recent's. Each batch is its own undo; one that has already gone (undone
 * elsewhere, or aged out of the log) counts nothing.
 */
async function undoForUser(batchIds: readonly string[]): Promise<UndoCloseResponse> {
  // Before the restores: the badge pass at the end would otherwise meet a
  // re-armed memory with the pile back and, past the cooldown, announce the
  // tabs the user just asked to keep.
  await rememberReopenForDupNotice();
  const out: UndoCloseResponse = { restored: 0, failed: 0 };
  for (const id of batchIds) {
    if (typeof id !== "string") continue;
    const result = await undoClose(id, normalizeOptsFrom(settings));
    out.restored += result?.restored ?? 0;
    out.failed += result?.failed ?? 0;
  }
  await refreshBadge();
  return out;
}

/** Recent, from the three records that hold it; nothing here is stored anew. */
async function recentForUser(): Promise<RecentDay[]> {
  await settingsReady;
  const [undoLog, clipMemory, digests] = await Promise.all([
    readUndoLog(),
    loadClipMemory(),
    readDigests(),
  ]);
  return recentDays({ undoLog, clipMemory, digests }, Date.now(), normalizeOptsFrom(settings));
}

/**
 * The Digest panel's surface. Agent-written text reaches it, and so does any
 * page that can send this extension a message — `notice/dup-notice.html` is
 * web-accessible and so framable by any site — so the panel's mutations are
 * accepted from the full view alone, and the popup may only read.
 */
const digestActions = new DigestActions({
  opts: () => normalizeOptsFrom(settings),
  liveTabs: async () =>
    (await queryAllTabs())
      .map((tab) => toLiveTab(tab, safeFavIconUrl(tab.favIconUrl)))
      .filter((tab) => tab !== null),
  getTab: liveTabById,
  readUndoLog,
  closeTabs: (tabIds, digestId) => closeTabs(tabIds, { origin: "digest", digestId }),
  undoClose: (batchId) => undoClose(batchId, normalizeOptsFrom(settings)),
  moveToTop: moveTabsToTop,
  restoreOrder: restoreTabOrder,
  writeLines: async (request) => {
    const reads = request.lines.some(({ want, was }) =>
      [want, ...was].some((line) => line?.fate === "read"),
    );
    // Named only for a page to save, so moving a row out never needs the app.
    const reading = request.lines.some(({ want }) => want?.fate === "read")
      ? settings.readingService
      : "";
    const answer = await bridge.request(
      "digest_lines",
      { ...request, ...notesPlace(settings), ...(reading ? { reading } : {}) },
      reading ? saveServiceCapability(reading) : reads ? DIGEST_READ_LINES_CAPABILITY : undefined,
    );
    return answer.ok ? { ok: true, lines: parseDigestLineResults(answer.result) } : answer;
  },
  readingApp: () => settings.readingApp,
  readingService: () => settings.readingService,
  pageFacts: readPageFacts,
  focusTab,
  openUrl: async (url) => {
    await browser.tabs.create({ url, active: true });
  },
});

/**
 * A closed page coming back, for the digest receipt (`src/digest-receipt.ts`).
 * Every navigation passes through here, so the closed items still watched are
 * held by URL key and rebuilt after each digest write or URL-rule change, not
 * per navigation; with nothing watched, a navigation costs one size check. The
 * committed `tab.url` only (docs/ENGINEERING.md §Uncommitted URLs): a tab still
 * loading has not come back to anything yet, and its commit fires this again.
 */
interface ReopenWatchState {
  opts: NormalizeOpts;
  watched: Map<string, ReopenWatch[]>;
  /**
   * Tabs on a watched page, by its key, as of the rebuild and every navigation
   * since. A URL change that leaves a tab on the page it was already on (an
   * anchor, a pushState, a duplicate the digest did not close) is not the user
   * coming back.
   */
  onPage: Map<number, string>;
}

async function buildReopenWatch(): Promise<ReopenWatchState> {
  await settingsReady;
  const opts = normalizeOptsFrom(settings);
  const watched = new Map<string, ReopenWatch[]>();
  for (const watch of reopenWatchList(await readDigests(), opts, Date.now())) {
    const same = watched.get(watch.key);
    if (same) same.push(watch);
    else watched.set(watch.key, [watch]);
  }
  const onPage = new Map<number, string>();
  if (watched.size > 0) {
    for (const tab of await browser.tabs.query({})) {
      const key = tab.id !== undefined && tab.url ? normalizeUrl(tab.url, opts) : null;
      if (tab.id !== undefined && key !== null && watched.has(key)) onPage.set(tab.id, key);
    }
  }
  return { opts, watched, onPage };
}

// A failed read watches nothing until the next write rebuilds it.
const watchOrNothing = (): Promise<ReopenWatchState> =>
  buildReopenWatch().catch(() => ({ opts: {}, watched: new Map(), onPage: new Map() }));

let reopenWatch = watchOrNothing();

function refreshReopenWatch(): void {
  reopenWatch = watchOrNothing();
}

onDigestsWritten(refreshReopenWatch);

async function noteReopen(tabId: number, tab: browser.tabs.Tab): Promise<void> {
  const state = await reopenWatch;
  if (state.watched.size === 0) return;
  const key = tab.url && isHttpUrl(tab.url) ? normalizeUrl(tab.url, state.opts) : null;
  const before = state.onPage.get(tabId);
  if (key === null || !state.watched.has(key)) {
    state.onPage.delete(tabId);
    return;
  }
  state.onPage.set(tabId, key);
  if (before === key) return;
  for (const watch of state.watched.get(key) ?? []) {
    if (watch.incognito !== tab.incognito) continue;
    await noteDigestReopen(watch.digestId, watch.index, Date.now());
  }
}

onTabUpdated(
  (tabId, changeInfo, tab) => {
    if (changeInfo.url === undefined) return;
    noteReopen(tabId, tab).catch((err) =>
      console.warn("[tabglutton] digest: could not check a reopened page", String(err?.name ?? "")),
    );
  },
  ["url"],
);

async function recordFactsForRead(tabId: number, payload: ClipPayload): Promise<void> {
  let tab: browser.tabs.Tab;
  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    return;
  }
  await recordPageFacts(
    {
      id: tabId,
      url: tab.url ?? "",
      incognito: tab.incognito,
      ...(safeFavIconUrl(tab.favIconUrl) ? { favIconUrl: safeFavIconUrl(tab.favIconUrl) } : {}),
    },
    payload,
  );
}

/**
 * Move to top, browser half (`src/move-to-top.ts` has the arithmetic and the
 * measurements). One listing is the source for both the recorded positions and
 * the target index, and the result is read back rather than trusted: an index
 * the engine ignores (Firefox does, inside the pinned block; Zen may, as it
 * does for `tabs.create`) leaves the tab where it was and reports it unmoved.
 */
async function moveTabsToTop(
  windowId: number,
  tabIds: number[],
): Promise<{ from: TabPosition[]; landed: number[] }> {
  const listing = await browser.tabs.query({ windowId });
  const byId = new Map(listing.map((t) => [t.id, t] as const));
  const ids = tabIds.filter((id) => {
    const tab = byId.get(id);
    return tab !== undefined && !tab.pinned;
  });
  const order = listing.map((t) => ({ id: t.id ?? -1, index: t.index, pinned: t.pinned }));
  const top = topIndex(order);
  if (ids.length === 0 || top === null) return { from: [], landed: [] };
  const from = ids.map((id) => ({ tabId: id, windowId, index: byId.get(id)?.index ?? top }));
  await browser.tabs.move(ids, { windowId, index: top });
  const after = await browser.tabs.query({ windowId });
  const landed = landedAtTop(
    after.map((t) => ({ id: t.id ?? -1, index: t.index, pinned: t.pinned })),
    ids,
  );
  // Only what really moved is put back by Undo.
  return {
    from: from.filter((p) => landed.has(p.tabId)),
    landed: [...landed],
  };
}

/**
 * Undo a Move to top: each tab back to its recorded index, highest first per
 * window (`restoreSequence`). A tab that has since closed, changed window, or
 * been pinned is skipped; the index is clamped to the window as it is now.
 */
async function restoreTabOrder(
  from: TabPosition[],
): Promise<{ restored: number; skipped: number }> {
  let restored = 0;
  let skipped = 0;
  for (const p of restoreSequence(from)) {
    try {
      const tab = await browser.tabs.get(p.tabId);
      if (tab.windowId !== p.windowId || tab.pinned) {
        skipped++;
        continue;
      }
      // Clamped to the highest index the listing shows, never to its length: on
      // Zen another workspace's tabs are absent from the listing but hold
      // indexes, and counting only the visible tabs would drop a tab among them.
      const last = Math.max(
        ...(await browser.tabs.query({ windowId: p.windowId })).map((t) => t.index),
      );
      await browser.tabs.move(p.tabId, {
        windowId: p.windowId,
        index: Math.min(p.index, last),
      });
      restored++;
    } catch {
      skipped++;
    }
  }
  return { restored, skipped };
}

const POPUP_URL = browser.runtime.getURL("popup/popup.html");
const OPTIONS_URL = browser.runtime.getURL("options/options.html");

/**
 * Undo and Recent answer the popup and the full view, and no other page:
 * `notice/dup-notice.html` is web-accessible, so any site can frame it, and its
 * own Undo goes through the nonce-checked `dup-notice-act` instead.
 */
function undoMessageAllowed(sender: browser.runtime.MessageSender): boolean {
  if (sender.id !== undefined && sender.id !== browser.runtime.id) return false;
  return isSenderPage(sender.url, COCKPIT_URL) || isSenderPage(sender.url, POPUP_URL);
}

function digestMessageAllowed(type: string, sender: browser.runtime.MessageSender): boolean {
  if (sender.id !== undefined && sender.id !== browser.runtime.id) return false;
  if (isSenderPage(sender.url, COCKPIT_URL)) return true;
  return !isDigestMutation(type) && isSenderPage(sender.url, POPUP_URL);
}

/**
 * Each press wakes its tab if it is discarded, so a run of presses is held to a
 * few tabs loading at once rather than every tab the user clicked down the list.
 */
const X_BOOKMARK_CONCURRENCY = 3;
const xBookmarkPool = createTaskPool(X_BOOKMARK_CONCURRENCY);

/** Bookmarks the X post a tab shows, clicking in the tab itself. src/x-bookmark.ts. */
async function bookmarkXPost(tabId: number): Promise<XBookmarkOutcome> {
  let url: string | undefined;
  try {
    url = tabUrl(await browser.tabs.get(tabId));
  } catch {
    return { ok: false, reason: "tab-gone" };
  }
  const postId = xPostId(url);
  if (!postId) return { ok: false, reason: "not-a-post" };
  try {
    await ensureTabReady(tabId, TAB_READY_TIMEOUT_MS);
  } catch (err) {
    return { ok: false, reason: "not-loaded", detail: errorMessage(err) };
  }
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: bookmarkPostInPage,
      args: [postId],
    });
    return outcomeFromPage(readPageState(injection?.result));
  } catch (err) {
    return { ok: false, reason: "no-access", detail: errorMessage(err) };
  }
}

async function focusTab(tabId: number): Promise<void> {
  const tab = await browser.tabs.get(tabId);
  if (tab.id !== undefined) {
    await browser.tabs.update(tab.id, { active: true });
  }
  if (tab.windowId !== undefined) {
    await browser.windows.update(tab.windowId, { focused: true });
  }
}

browser.runtime.onMessage.addListener(
  async (rawMsg: unknown, sender: browser.runtime.MessageSender): Promise<unknown> => {
    if (!rawMsg || typeof rawMsg !== "object") return undefined;
    const msg = rawMsg as IncomingMessage;
    switch (msg.type) {
      case "clip-current-result":
        return finishClipResult(msg);
      case "get-scoped-tabs": {
        const scoped = (await queryScopedTabs(sender.tab?.windowId)).filter(
          (t) => tabInScope(t) && !(t.id !== undefined && removedTabs.has(t.id)),
        );
        // Both read once for the whole listing, not once per tab.
        const memory = await loadClipMemory();
        const ledger = await loadPageLedger();
        const opts = normalizeOptsFrom(settings);
        const synced = await syncedWindowTabs(scoped);
        // A Zen stand-in is never offered: closing it would close the page it
        // stands in for, which the list already shows in its own window.
        const standIns = synced ? zenStandIns(synced) : null;
        const tabs = standIns
          ? scoped.filter((t) => t.id === undefined || !standIns.has(t.id))
          : scoped;
        const response: GetScopedTabsResponse = {
          tabs: tabs
            .map((t) => tabToPopupTab(t, memory, ledger, opts))
            .sort((a, b) => (a.windowId ?? 0) - (b.windowId ?? 0) || a.index - b.index),
          settings,
        };
        if (synced) {
          const listed = new Set(tabs.map((t) => t.id));
          response.syncedElsewhere = synced
            .filter((t) => !listed.has(t.id))
            .map(({ url, index, active, pinned, lastAccessed }) => ({
              url,
              index,
              active,
              pinned,
              ...(lastAccessed === undefined ? {} : { lastAccessed }),
            }));
        }
        return response;
      }
      case "clip-selected-tabs":
        return clipSelectedTabs(Array.isArray(msg.tabIds) ? msg.tabIds : []);
      case "close-duplicates":
        return closeDuplicateTabs();
      case "close-tabs": {
        const ids = Array.isArray(msg.tabIds) ? msg.tabIds : [];
        const out: CloseOutcome = await closeTabs(ids, { origin: "you" });
        const response: CloseTabsResponse = {
          closed: out.closed,
          batchId: out.batchId,
          open: [...out.skipped, ...out.refused],
        };
        return response;
      }
      case "apply-grouping":
        return applyGrouping(Array.isArray(msg.groups) ? msg.groups : []);
      case "bookmark-x-post": {
        // Only the full view has the button; the duplicate notice is an
        // extension page framed into a web page, so the sender is checked.
        if (sender.id !== browser.runtime.id || !isSenderPage(sender.url, COCKPIT_URL)) {
          return undefined;
        }
        const tabId = msg.tabId;
        if (!Number.isInteger(tabId)) return undefined;
        return xBookmarkPool(() => bookmarkXPost(tabId));
      }
      case "save-service": {
        // It can replace the user's key, so only Settings may ask.
        if (sender.id !== browser.runtime.id || !isSenderPage(sender.url, OPTIONS_URL)) {
          return undefined;
        }
        if (!isSaveServiceId(msg.service)) return undefined;
        const params: SaveServiceParams = {
          service: msg.service,
          ...(msg.key === undefined ? {} : { key: msg.key }),
        };
        const answer = await bridge.request(
          "save_service",
          params,
          saveServiceCapability(msg.service),
        );
        const result: SaveServiceResult = answer.ok
          ? parseSaveServiceResult(answer.result)
          : { connected: false, reason: answer.reason };
        return result;
      }
      case "focus-tab":
        await focusTab(msg.tabId);
        return { ok: true };
      case "undo-close":
        if (!undoMessageAllowed(sender)) return undefined;
        return undoForUser(Array.isArray(msg.batchIds) ? msg.batchIds : []);
      case "get-recent":
        if (!undoMessageAllowed(sender)) return undefined;
        return recentForUser();
      case "dup-notice-act": {
        // The frame lives in a page nothing here controls, so it proves itself
        // before it is allowed to close or restore anything.
        if (!(await isDupNoticeNonce(msg.nonce))) {
          console.warn("[tabglutton] duplicate notice: refused an unproven action");
          return undefined;
        }
        if (msg.action === "close") return closeDuplicateTabs();
        return typeof msg.batchId === "string" ? undoForUser([msg.batchId]) : undefined;
      }
      case "open-cockpit": {
        await openCockpit(msg.view);
        return { ok: true };
      }
      case "get-bridge-status": {
        const response: GetBridgeStatusResponse = {
          status: bridge.status,
          port: bridge.connectedPort,
        };
        return response;
      }
      case "get-diagnostics":
        return collectDiagnostics();
      case "get-digests":
      case "digest-seen":
      case "digest-set-fate":
      case "digest-act":
      case "digest-edit-line":
      case "digest-remove-line":
      case "digest-undo":
      case "digest-undo-move":
      case "digest-show":
        await settingsReady;
        if (!digestMessageAllowed(msg.type, sender)) {
          console.warn("[tabglutton] digest: refused a message from outside the full view");
          return undefined;
        }
        return digestActions.handle(msg);
    }
    return undefined;
  },
);

/**
 * Materialize a grouping plan the cockpit previewed. The plan is the contract:
 * only the ids it names are touched, and ids that stopped resolving since the
 * preview are skipped rather than retried — Chrome renumbers a tab on discard,
 * and grouping a guess would move something the preview never showed.
 *
 * Typed through narrow local casts because `tabs.group` (Firefox 138) and
 * `tabGroups` (139, behind the manifest permission) postdate the ambient
 * types, and their absence at runtime has to be a stated fact either way.
 */
async function applyGrouping(groups: PlannedGroup[]): Promise<ApplyGroupingResponse> {
  const tabsApi = browser.tabs as typeof browser.tabs & {
    group?: (options: {
      tabIds: number[];
      groupId?: number;
      createProperties?: { windowId?: number };
    }) => Promise<number>;
  };
  const tabGroups = (
    browser as typeof browser & {
      tabGroups?: {
        query: (info: { windowId?: number; title?: string }) => Promise<{ id: number }[]>;
        update: (groupId: number, props: { title?: string; color?: string }) => Promise<unknown>;
      };
    }
  ).tabGroups;
  if (typeof tabsApi.group !== "function" || !tabGroups) {
    return {
      grouped: 0,
      groupedIds: [],
      groupsTouched: 0,
      unsupported:
        typeof tabsApi.group !== "function"
          ? "This browser has no tabs.group API (Firefox 138+ / Chrome 88+), so nothing was moved."
          : "The tabGroups API is missing despite the manifest permission, so nothing was moved.",
    };
  }

  let grouped = 0;
  const groupedIds: number[] = [];
  let groupsTouched = 0;
  for (const plan of groups) {
    const wanted = Array.isArray(plan.tabIds) ? plan.tabIds.filter(Number.isInteger) : [];
    const live: number[] = [];
    for (const id of wanted) {
      try {
        await browser.tabs.get(id);
        live.push(id);
      } catch {
        // Closed or renumbered since the preview; skipped, never guessed at.
      }
    }
    if (!live.length) continue;

    // Add to a same-named group in that window rather than minting a twin.
    let existingGroupId: number | undefined;
    try {
      const existing = await tabGroups.query({ windowId: plan.windowId, title: plan.name });
      existingGroupId = existing[0]?.id;
    } catch (err) {
      console.warn("[tabglutton] tabGroups.query failed for", plan.name, err);
    }

    try {
      const groupId =
        existingGroupId !== undefined
          ? await tabsApi.group({ tabIds: live, groupId: existingGroupId })
          : await tabsApi.group({
              tabIds: live,
              ...(plan.windowId >= 0 ? { createProperties: { windowId: plan.windowId } } : {}),
            });
      grouped += live.length;
      groupedIds.push(...live);
      groupsTouched += 1;
      try {
        await tabGroups.update(groupId, { title: plan.name, color: plan.color });
      } catch (err) {
        // The tabs are grouped; only the label/colour write failed. Grouping
        // stands — reporting a whole group as failed over a cosmetic write
        // would overstate it.
        console.warn("[tabglutton] tabGroups.update failed for", plan.name, err);
      }
    } catch (err) {
      console.warn("[tabglutton] tabs.group failed for", plan.name, err);
    }
  }
  return { grouped, groupedIds, groupsTouched };
}

/**
 * The half of the diagnostics block this page owns.
 *
 * Deliberately assembled field by field out of `settings` rather than spread
 * from it: `Settings` carries `bridgeToken`, a spread would carry it into a
 * block whose whole purpose is to be pasted into a public issue, and a later
 * field added to `Settings` would be published by a spread without anyone
 * deciding to publish it. Same reason `loggableSettings` exists a few lines
 * down. Nothing here reads a tab's URL or title either — `queryScopedTabs`
 * returns whole tabs, and only their count leaves this function.
 *
 * The grants are not read here on purpose: `permissions.contains` is a
 * WebExtension API call, every one of them resets Chrome's 30s MV3 idle timer,
 * and the options page can ask the same question without touching this worker's
 * clock at all.
 */
async function collectDiagnostics(): Promise<GetDiagnosticsResponse> {
  // The message that asked for this may be what woke the page — see
  // `settingsReady`. Reading `settings` before it resolves would report the
  // defaults as though they were the user's configuration.
  await settingsReady;
  const inScope = (await queryScopedTabs()).filter(tabInScope);
  const all = await browser.tabs.query({});
  // Counted over the same list `tabsInScope` reports, so the two numbers in the
  // block cannot disagree. That still matches the badge: `refreshBadge` groups
  // the unfiltered scoped list, and the only tabs `tabInScope` drops beyond it
  // have no URL, which `groupDuplicates` skips anyway.
  const duplicates = groupDuplicates(
    inScope,
    normalizeOptsFrom(settings),
    await syncedWindowTabs(inScope),
  ).reduce((n, group) => n + (group.tabs.length - 1), 0);
  const now = Date.now();
  const digests = (await readDigests().catch(() => [])).map((record) => {
    const receipt = digestReceipt(record, now);
    return {
      receivedAt: record.receivedAt,
      fates: digestCounts(record.items),
      lines: {
        written: record.items.filter(
          (i) => i.route?.state === "written" || i.route?.state === "saved",
        ).length,
        failed: record.items.filter((i) => i.route?.state === "failed").length,
      },
      ...(receipt ? { receipt } : {}),
    };
  });
  return {
    engine: await engineLabel(),
    platform: await platformLabel(),
    tabsInScope: inScope.length,
    tabsTotal: all.length,
    duplicates,
    windows: new Set(all.map((tab) => tab.windowId)).size,
    scope: settings.scope,
    clipDestination: settings.clipDestination,
    zoteroRouting: settings.zoteroRoutingEnabled,
    zoteroConnected: settings.zoteroApiKey.length > 0,
    dupNotice: { enabled: settings.dupNoticeEnabled, threshold: settings.dupNoticeThreshold },
    bridge: {
      enabled: settings.bridgeEnabled,
      hasToken: settings.bridgeToken.length > 0,
      portMode: settings.bridgePortMode,
      fixedPort: settings.bridgePort,
      status: bridge.status,
      connectedPort: bridge.connectedPort,
      allowTabLoad: settings.bridgeAllowTabLoad,
      errors: bridge.recentErrors,
    },
    digests,
  };
}

/** Chrome's client-hints surface, which the DOM lib does not declare. */
interface UserAgentData {
  getHighEntropyValues?: (hints: string[]) => Promise<{ uaFullVersion?: string }>;
}

/**
 * Gecko answers with a name and version outright; Chrome has no
 * `getBrowserInfo`, so the version comes from client hints, falling back to the
 * user-agent string. The fallback is the poorer answer on purpose rather than
 * by accident: Chrome's UA reduction freezes the last three parts, so it
 * reports `151.0.0.0` for what is really `151.0.7922.174` — measured on 151 —
 * and a build number is exactly what makes a bug report reproducible.
 *
 * Every branch can come up empty, and "unknown" is a better line in a report
 * than a confidently wrong one.
 */
async function engineLabel(): Promise<string> {
  if (!IS_CHROME) {
    return browserVersionLabel(await getBrowserInfoOnce()) ?? "Firefox (version unknown)";
  }
  const uaData = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  try {
    const full = (await uaData?.getHighEntropyValues?.(["uaFullVersion"]))?.uaFullVersion;
    if (full) return `Chrome ${full}`;
  } catch (err) {
    console.warn("[tabglutton] client-hint version lookup failed", err);
  }
  const version = /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1];
  return version ? `Chrome ${version}` : "Chrome (version unknown)";
}

async function platformLabel(): Promise<string> {
  try {
    const { os, arch } = await browser.runtime.getPlatformInfo();
    return `${os} ${arch}`;
  } catch {
    return "unknown";
  }
}

async function openCockpit(view?: "digest"): Promise<void> {
  const url = view ? `${COCKPIT_URL}#${view}` : COCKPIT_URL;
  try {
    const existing = await browser.tabs.query({ url: COCKPIT_URL });
    const reusable = existing.find((t) => t.id !== undefined);
    if (reusable?.id !== undefined) {
      // A hash change does not reload the page; the full view listens for it.
      await browser.tabs.update(reusable.id, { active: true, ...(view ? { url } : {}) });
      if (reusable.windowId !== undefined) {
        await browser.windows.update(reusable.windowId, { focused: true });
      }
      return;
    }
    await browser.tabs.create({ url, active: true });
  } catch (err) {
    console.warn("[tabglutton] failed to open cockpit", err);
  }
}

browser.commands.onCommand.addListener((name) => {
  if (name === "open-cockpit") void openCockpit();
});

browser.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "update") {
    const { readingApp } = await browser.storage.local.get("readingApp");
    const kept = readingAppAfterUpdate(details.previousVersion, readingApp);
    if (kept !== null) await saveSettings({ readingApp: kept });
  }
  if (details.reason !== "install") return;
  const current = await loadSettings();
  if (current.onboardingComplete) return;
  try {
    await browser.tabs.create({
      url: browser.runtime.getURL("onboarding/onboarding.html"),
      active: true,
    });
  } catch (err) {
    console.warn("[tabglutton] failed to open onboarding tab", err);
  }
});

void (async function init() {
  await settingsReady;
  void recordWake(normalizeOptsFrom(settings));
  // Dial before the tab-heavy work below, not after. This is an event page: the
  // browser re-runs init on every wake, including the wakes the reconnect alarm
  // causes, so anything ahead of `start()` is paid again on every single
  // reconnect attempt. `refreshBadge` costs a `tabs.query` plus a full
  // duplicate-grouping pass — cheap on a
  // normal window, seconds on the thousand-tab backlogs the bridge exists for,
  // and every one of those seconds is time an agent is told no browser is
  // connected. `start()` only *initiates* the dial, so the handshake completes
  // while the badge work runs.
  await bridge.start();
  await refreshBadge();
  void pruneLedgerIfDue(normalizeOptsFrom(settings));
  console.log("[tabglutton] ready", loggableSettings(settings), "bridge:", bridge.status);
})();

/**
 * Settings minus its two credentials. The bridge token is the whole of the
 * bridge's authentication — anything holding it can list, read, clip, and close
 * every tab — and the Zotero key writes to the user's library. This line runs on
 * every wake of an event page, so leaving either in prints it continuously into
 * a console whose contents get pasted wholesale into bug reports and agent
 * sessions.
 */
function loggableSettings(current: Settings): Record<string, unknown> {
  return {
    ...current,
    bridgeToken: current.bridgeToken ? "<set>" : "",
    zoteroApiKey: current.zoteroApiKey ? "<set>" : "",
  };
}
