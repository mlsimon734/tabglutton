// Zotero 10's local API: the route papers take into the user's library.
//
// `http://127.0.0.1:23119/api/` is the web API's shape served by the running
// desktop app, and from Zotero 10 it takes writes. That replaced the Zotero
// Connector route, which needed an extension API upstream declined to add
// (docs/ZOTERO_POC.md). Every wire fact below was read in Zotero's own source at
// tag 10.0.6 (`chrome/content/zotero/xpcom/server/server.js` and
// `server_localAPI.js`) and measured live (docs/ENGINEERING.md §Zotero):
//
// - Zotero silently drops any request that looks like a browser's — an
//   `Origin` header or a `Mozilla/` User-Agent, so every request an extension
//   makes — unless it carries `Zotero-Allowed-Request`. No HTTP status comes
//   back, just a closed connection, which `fetch` reports exactly as it reports
//   Zotero not running.
// - Reads need no key. Writes need a local API key (`Zotero-API-Key`), which the
//   user grants in a Zotero dialog, and a `Zotero-Server-ID` naming the
//   instance, read from any response. A key the user approved with "Allow"
//   rather than "Always Allow" is consumed by the first write, and one save is
//   several writes, so only a remembered key is kept (`connectZotero`).
// - Zotero sends no CORS headers, so the extension reaches it only through a
//   host permission for the loopback origin (`ZOTERO_ORIGINS`).
//
// The key is a credential: it lives in settings beside `bridgeToken`, under the
// same rules — never logged, never in Copy diagnostics.

import type { ZoteroAttachPdfParams, ZoteroAttachPdfResult } from "./bridge-protocol.js";
import { md5Hex } from "./md5.js";
import { createTaskPool, createTaskQueue } from "./serialize.js";
import {
  bareDoi,
  pdfFileName,
  pruneToSchema,
  type ZoteroCitation,
  type ZoteroItemData,
} from "./zotero-item.js";
import {
  collectionPathRefusal,
  resolveCollectionPath,
  type ZoteroCollectionEntry,
} from "./zotero-collection.js";
import {
  arxivIds,
  normalizePaperUrl,
  normalizeTitle,
  pdfAttachmentState,
  identifierProbe,
  type PdfAttachmentState,
  samePaper,
  stringField,
  type LibraryItemData,
  type PaperMatch,
} from "./zotero-match.js";

/**
 * The loopback address, not `localhost`: Zotero binds IPv4, and a `localhost`
 * that resolves to `::1` first would read as Zotero not running.
 */
export const ZOTERO_LOCAL_ORIGIN = "http://127.0.0.1:23119";
const LIBRARY = "/api/users/0";

/** What Zotero's authorization dialog says is asking. */
export const ZOTERO_APP_NAME = "Tabglutton";

/** A PDF larger than this is not downloaded into the background page; the item is filed without it. */
export const ZOTERO_MAX_PDF_BYTES = 64 * 1024 * 1024;

/**
 * How many saves may be in flight at once, across every caller.
 *
 * A ceiling, not a queue. Each save is a handful of local requests plus one
 * download from the paper's site, so the ceiling bounds the request rate that
 * site sees when Devour files a backlog of papers at once, and the memory held
 * by PDFs in flight. See docs/ENGINEERING.md §Concurrency before moving it.
 */
export const ZOTERO_SAVE_CONCURRENCY = 3;

/**
 * The ceiling belongs to Zotero, not to any one run, so it lives beside the call
 * it bounds: Devour and the bridge both save, and a per-caller pool would let
 * the two add up to a number neither chose.
 */
const savePool = createTaskPool(ZOTERO_SAVE_CONCURRENCY);

/** Why a Zotero call failed, closed set. The sentence for each is `zoteroFailureMessage`. */
export type ZoteroFailureKind =
  | "unreachable"
  | "api-disabled"
  | "not-connected"
  | "key-rejected"
  | "denied"
  | "rate-limited"
  | "server-changed"
  | "refused"
  /** A per-call collection path that names no single collection; `detail` says why. */
  | "collection"
  /** An item named to attach a PDF to that is missing, ambiguous, or not a paper; `detail` says which. */
  | "item";

export class ZoteroError extends Error {
  constructor(
    readonly kind: ZoteroFailureKind,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The user-facing sentence for a failure, naming its remedy. `detail` is
 * Zotero's own message for a refusal this cannot name better; it carries no
 * credential (Zotero never echoes the key).
 */
export function zoteroFailureMessage(kind: ZoteroFailureKind, detail = ""): string {
  switch (kind) {
    case "unreachable":
      return "Zotero did not answer at 127.0.0.1:23119. Open Zotero, then try again.";
    case "api-disabled":
      return "Zotero's local API is off. In Zotero, open Settings → Advanced and turn on “Allow other applications on this computer to communicate with Zotero”, then try again.";
    case "not-connected":
      return "Tabglutton is not connected to Zotero yet. Press Connect to Zotero in Tabglutton's settings and choose Always Allow.";
    case "key-rejected":
      return "Zotero no longer accepts Tabglutton's key. Press Connect to Zotero in Tabglutton's settings and choose Always Allow.";
    case "denied":
      return "Zotero declined the connection. Press Connect to Zotero again and choose Always Allow.";
    case "rate-limited":
      return "Zotero is limiting how often it asks for permission. Wait a minute, then press Connect to Zotero again.";
    case "server-changed":
      return "A different Zotero answered partway through the save, so nothing more was written. Try again.";
    case "refused":
      return `Zotero refused the save${detail ? `: ${detail}` : "."}`;
    case "collection":
    case "item":
      return detail;
  }
}

/** Classify one non-success answer. Pure, so the status table is pinned by tests. */
export function failureForStatus(status: number, phase: "read" | "write"): ZoteroFailureKind {
  if (status === 401) return "key-rejected";
  // 403 on a read is the API switched off (Zotero answers every endpoint that
  // way); on a write it is the library refusing, which only Zotero can explain.
  if (status === 403) return phase === "read" ? "api-disabled" : "refused";
  if (status === 412) return "server-changed";
  if (status === 429) return "rate-limited";
  return "refused";
}

interface ZoteroResponse {
  status: number;
  headers: Headers;
  text: string;
}

/**
 * How long one local-API request may take, answer included. Saves share a
 * pool of `ZOTERO_SAVE_CONCURRENCY`, so one answer that never came would hold
 * its slot, and every save queued behind it, for the life of the page.
 */
export const ZOTERO_CALL_TIMEOUT_MS = 30_000;

/** The PDF upload's own budget: up to `ZOTERO_MAX_PDF_BYTES` for Zotero to take and hash. */
export const ZOTERO_UPLOAD_TIMEOUT_MS = 60_000;

/**
 * `deadlineMs: null` is for the one request that waits on a person: authorize
 * stays open until the user answers Zotero's dialog.
 */
async function call(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: BodyInit; deadlineMs?: number | null } = {},
): Promise<ZoteroResponse> {
  const { deadlineMs = ZOTERO_CALL_TIMEOUT_MS } = init;
  try {
    const response = await fetch(`${ZOTERO_LOCAL_ORIGIN}${path}`, {
      method,
      headers: { "Zotero-Allowed-Request": "1", ...init.headers },
      body: init.body,
      // Zotero's answers carry nothing a cookie or a redirect should touch.
      credentials: "omit",
      redirect: "error",
      ...(deadlineMs === null ? {} : { signal: AbortSignal.timeout(deadlineMs) }),
    });
    return { status: response.status, headers: response.headers, text: await response.text() };
  } catch {
    // A refused connection, Zotero's silent drop of a request it took for a
    // browser's, a missing host grant and an answer past the deadline all
    // reach here; the caller that can check the grant does (`zoteroSaveFailure`).
    throw new ZoteroError("unreachable", zoteroFailureMessage("unreachable"));
  }
}

function fail(response: ZoteroResponse, phase: "read" | "write"): never {
  const kind = failureForStatus(response.status, phase);
  const detail = `HTTP ${response.status}${response.text.trim() ? ` — ${response.text.trim().slice(0, 200)}` : ""}`;
  throw new ZoteroError(kind, zoteroFailureMessage(kind, detail));
}

function parseJson<T>(response: ZoteroResponse): T {
  try {
    return JSON.parse(response.text) as T;
  } catch {
    throw new ZoteroError("refused", zoteroFailureMessage("refused", "its answer was not JSON"));
  }
}

/** The instance id every write must name, read fresh so a restarted Zotero cannot be written blind. */
async function serverId(): Promise<string> {
  const response = await call("GET", "/api/");
  const id = response.headers.get("Zotero-Server-ID");
  if (response.status !== 200 || !id) fail(response, "read");
  return id;
}

/** Whether Zotero is there and answering, for the options page's status line. Never throws. */
export async function zoteroReachability(): Promise<"ready" | "api-disabled" | "unreachable"> {
  try {
    await serverId();
    return "ready";
  } catch (err) {
    return err instanceof ZoteroError && err.kind === "api-disabled"
      ? "api-disabled"
      : "unreachable";
  }
}

export type ZoteroConnectResult = { kind: "connected"; key: string } | { kind: "once" };

/** What the options page says after an "Allow" rather than "Always Allow". */
export const ZOTERO_ALLOWED_ONCE =
  "Zotero allowed a single write, and filing a paper takes several, so that approval was not kept. Press Connect to Zotero again and choose Always Allow.";

/**
 * Ask Zotero for a key. Zotero shows its own dialog and holds this request open
 * until the user answers it, so this can take as long as the user does.
 *
 * `once` is an "Allow" rather than "Always Allow": that key is spent by the
 * first write and a save takes several, so it is not returned at all.
 */
export async function connectZotero(): Promise<ZoteroConnectResult> {
  const id = await serverId();
  const response = await call("POST", "/api/local/authorize", {
    headers: { "Content-Type": "application/json", "Zotero-Server-ID": id },
    body: JSON.stringify({ appName: ZOTERO_APP_NAME }),
    deadlineMs: null,
  });
  if (response.status === 403) {
    throw new ZoteroError("denied", zoteroFailureMessage("denied"));
  }
  if (response.status !== 200) fail(response, "write");
  const body = parseJson<{ key?: unknown; remember?: unknown }>(response);
  if (typeof body.key !== "string" || !body.key) {
    throw new ZoteroError("refused", zoteroFailureMessage("refused", "it answered without a key"));
  }
  return body.remember === true ? { kind: "connected", key: body.key } : { kind: "once" };
}

/** What a save produced, read back from the library rather than taken from the write's answer. */
export interface ZoteroSaveReceipt {
  itemKey: string;
  /** Whether the PDF the page named is in the library with the bytes that were sent. */
  pdf: "attached" | "none" | "failed";
  /**
   * Why the library holds no copy of the PDF the page named: present exactly
   * when the page named one and the item ends up without it.
   */
  pdfNote?: string;
  /**
   * The collection the item was filed into, as its names from the top level
   * joined by `/`. Absent for the library root. For a paper that was already
   * there, the collection this save aimed at, and only if the item is in it.
   */
  collection?: string;
  /**
   * The paper was already in the library, so nothing was written: `itemKey` is
   * the existing item, `pdf` says whether it has a PDF, and `matchedBy` which
   * rule recognised it (`samePaper`).
   */
  existing?: true;
  matchedBy?: PaperMatch;
  /** Why a per-call collection was not applied to a paper already in the library. */
  collectionNote?: string;
}

export interface ZoteroSaveOptions {
  key: string;
  /** The setting's top-level collection name, found or created; empty files into the library root. */
  collection: string;
  /**
   * A collection path an agent named for this one save, which outranks
   * `collection`. It must already name exactly one collection: it is never
   * created, so a typo cannot add a collection to the user's library.
   */
  collectionPath?: string;
  /** Fetch the PDF with the browser's view of the site. Injected so tests need no network. */
  fetchPdf: (url: string) => Promise<Uint8Array<ArrayBuffer>>;
}

/**
 * File one paper: the item, then its PDF, each read back before this resolves.
 * Resolves only when the item is in the library under the title that was sent;
 * anything that goes wrong with the PDF after that is reported on the receipt,
 * never thrown, because a thrown save keeps the tab open over a paper that is
 * in the library, and the retry it invites files the paper twice.
 *
 * A paper already in the library is reported instead of filed (#136), and
 * nothing is written for it: no item, no PDF, no collection created or changed.
 */
export async function saveCitationToZotero(
  citation: ZoteroCitation,
  options: ZoteroSaveOptions,
): Promise<ZoteroSaveReceipt> {
  const saved = await savePool(async (): Promise<ZoteroSaveReceipt | ExistingReport> => {
    if (!options.key) throw new ZoteroError("not-connected", zoteroFailureMessage("not-connected"));
    const id = await serverId();
    const writeHeaders = { "Zotero-API-Key": options.key, "Zotero-Server-ID": id };

    // Resolved first, for a paper already there and a new one alike, so a path
    // that names no single collection fails the call the same way either way.
    const named =
      options.collectionPath !== undefined
        ? await collectionAtPath(options.collectionPath)
        : undefined;

    // Lookup and create are one critical section, so no two saves of one paper
    // can both miss and both create, whichever identifier links them. Only
    // these few local requests are serialized; the PDF downloads after them
    // still run concurrently under the pool.
    let finished = (): void => undefined;
    const step = await lookupAndCreate(async () => {
      const [found] = await searchLibrary(citation.item, true);
      if (found) return found;
      const created = await createPaperItem(citation, id, options, named, writeHeaders);
      // Claimed before the section is released, so a later save that finds
      // this item waits for its PDF instead of reading a half-finished one.
      finished = claimInFlight(`${id}\u0000${created.itemKey}`);
      return { created };
    });
    if (!("created" in step)) {
      return () => existingReceipt(id, step, citation, options, named);
    }

    try {
      const { itemKey, target } = step.created;
      // The path comes from the library's own names (listed, or found by name),
      // and the read-back proved the item is in that collection.
      const filed = { itemKey, ...(target ? { collection: target.path } : {}) };
      if (!citation.pdfUrl) return { ...filed, pdf: "none" };
      try {
        await attachPdf(
          itemKey,
          citation.pdfUrl,
          citation.item,
          citation.fetchPdf ?? options.fetchPdf,
          writeHeaders,
        );
        return { ...filed, pdf: "attached" };
      } catch (err) {
        // Even a key or instance failure: it fails the next save on its own, at
        // the item, where it should; this one is already in the library.
        return {
          ...filed,
          pdf: "failed",
          pdfNote: err instanceof Error ? err.message : String(err),
        };
      }
    } finally {
      finished();
    }
  });
  // A paper already there is reported outside the pool: the report may wait on
  // another writer of the item, and holding a slot through that wait can
  // starve the pool of the slot that writer needs.
  return typeof saved === "function" ? saved() : saved;
}

/** The report on a paper already in the library, run once the save's slot is released. */
type ExistingReport = () => Promise<ZoteroSaveReceipt>;

/** One Zotero answers at the loopback address, so one queue serves every save. */
const lookupAndCreate = createTaskQueue();

/** Items this process is still writing a PDF to, by instance and item key. */
const savesInFlight = new Map<string, Promise<void>>();

/** Mark an item as being written to; a reader or writer that finds it waits for the release. */
function claimInFlight(key: string): () => void {
  let release = (): void => undefined;
  savesInFlight.set(
    key,
    new Promise<void>((resolve) => {
      release = () => {
        savesInFlight.delete(key);
        resolve();
      };
    }),
  );
  return release;
}

/** Write the item into its collection and read it back. Nothing here runs for a paper already filed. */
async function createPaperItem(
  citation: ZoteroCitation,
  id: string,
  options: ZoteroSaveOptions,
  named: { key: string; path: string } | undefined,
  writeHeaders: Record<string, string>,
): Promise<{ itemKey: string; target?: { key: string; path: string } }> {
  const fields = await schemaFields(id, citation.item.itemType);
  const target =
    named ??
    (options.collection.trim()
      ? {
          key: await collectionKeyFor(id, options.collection.trim(), writeHeaders),
          path: options.collection.trim(),
        }
      : undefined);
  const collectionKey = target?.key;
  const item = {
    ...pruneToSchema(citation.item, fields),
    ...(collectionKey ? { collections: [collectionKey] } : {}),
  };
  const itemKey = await createOne(item, writeHeaders);

  const back = parseJson<{ data?: { title?: unknown; collections?: unknown } }>(
    await readOk(`${LIBRARY}/items/${itemKey}`),
  );
  const collections = Array.isArray(back.data?.collections) ? back.data.collections : [];
  if (
    !sameText(back.data?.title, item.title) ||
    (collectionKey && !collections.includes(collectionKey))
  ) {
    throw new ZoteroError(
      "refused",
      zoteroFailureMessage("refused", "the item read back did not match what was sent"),
    );
  }
  return { itemKey, ...(target ? { target } : {}) };
}

interface LibraryItem {
  key: string;
  data: LibraryItemData;
}

interface ExistingPaper {
  item: LibraryItem;
  matchedBy: PaperMatch;
}

const SEARCH_PAGE_SIZE = 100;
/**
 * Pages read per search. Title words match anywhere in a title, so a library
 * with many similar titles can hold the paper well past the first page; past
 * this many candidates the query is too broad to be worth reading on.
 */
const SEARCH_MAX_PAGES = 10;

/**
 * The library items that are `item`'s paper, each once; only the first when
 * `firstOnly`. The searches only gather candidates — by DOI, arXiv id and URL
 * across every field, then by title — and `samePaper` decides. A search Zotero
 * refuses fails the call like any other read: filing blind is the very
 * duplicate this exists to prevent.
 */
async function searchLibrary(item: ZoteroItemData, firstOnly: boolean): Promise<ExistingPaper[]> {
  const fields = item as LibraryItemData;
  const searches = new Map<string, string>();
  // Bare, as Zotero stores it: a resolver prefix would match nothing.
  const doi = bareDoi(stringField(fields, "DOI"));
  if (doi) searches.set(doi, "everything");
  // On their own too: an item saved with only an arXiv URL, or a page's URL,
  // carries no DOI and may carry an older title.
  for (const arxivId of arxivIds(fields)) searches.set(arxivId, "everything");
  const url = normalizePaperUrl(stringField(fields, "url"));
  if (url) searches.set(url, "everything");
  // Punctuation is left out of the query: Zotero matches words, and a colon in
  // one title and a dash in the other must not hide the match `samePaper` makes.
  const words = normalizeTitle(item.title);
  if (words && !searches.has(words)) searches.set(words, "titleCreatorYear");

  const found = new Map<string, ExistingPaper>();
  for (const [q, qmode] of searches) {
    for (let page = 0; page < SEARCH_MAX_PAGES; page += 1) {
      const entries = parseJson<Array<{ key?: unknown; data?: unknown }>>(
        await readOk(
          `${LIBRARY}/items/top?q=${encodeURIComponent(q)}&qmode=${qmode}` +
            `&limit=${SEARCH_PAGE_SIZE}&start=${page * SEARCH_PAGE_SIZE}`,
        ),
      );
      for (const entry of entries) {
        if (typeof entry.key !== "string" || typeof entry.data !== "object" || !entry.data) {
          continue;
        }
        if (found.has(entry.key)) continue;
        const data = entry.data as LibraryItemData;
        const matchedBy = samePaper(item, data);
        if (!matchedBy) continue;
        found.set(entry.key, { item: { key: entry.key, data }, matchedBy });
        if (firstOnly) return [...found.values()];
      }
      if (entries.length < SEARCH_PAGE_SIZE) break;
    }
  }
  return [...found.values()];
}

/**
 * What a paper already in the library is reported as. Everything here is a
 * read: the collection this save aimed at is reported only if the item is
 * already in it, and a per-call one it is not in is said, never applied.
 */
async function existingReceipt(
  id: string,
  found: ExistingPaper,
  citation: ZoteroCitation,
  options: ZoteroSaveOptions,
  named: { key: string; path: string } | undefined,
): Promise<ZoteroSaveReceipt> {
  const { item, matchedBy } = found;
  const memberOf = Array.isArray(item.data.collections) ? item.data.collections : [];
  let collection: string | undefined;
  let collectionNote: string | undefined;
  if (named) {
    if (memberOf.includes(named.key)) collection = named.path;
    else {
      collectionNote = `The paper was already in the library and was left as it is: it was not added to the collection ${JSON.stringify(named.path)}.`;
    }
  } else if (options.collection.trim()) {
    // Looked up, never created: creating the setting's collection is a write.
    const key = await findTopCollection(options.collection.trim());
    if (key && memberOf.includes(key)) collection = options.collection.trim();
  }

  // An item this process is still filing is reported once its PDF has settled,
  // not from the moment between its creation and its upload.
  await savesInFlight.get(`${id}\u0000${item.key}`);
  const state = await pdfState(item.key);
  const attached = state.kind === "file";
  // Said, because the tab is about to close: either the PDF this page names is
  // not in the library and nothing was written to add it, or Zotero has an
  // attachment whose file this machine cannot see.
  const pdfNote =
    state.kind === "no-local-file"
      ? "The paper was already in the library with a PDF attachment that has no file on this machine: either an upload that never arrived, or a file Zotero has synced but not downloaded here. zotero_attach_pdf fills the first and reports the second as already attached."
      : !attached && citation.pdfUrl
        ? "The paper was already in the library without a PDF, and the PDF this page names was not attached. Zotero's Find Available PDF can add one."
        : undefined;
  return {
    itemKey: item.key,
    existing: true,
    matchedBy,
    pdf: attached ? "attached" : "none",
    ...(pdfNote ? { pdfNote } : {}),
    ...(collection ? { collection } : {}),
    ...(collectionNote ? { collectionNote } : {}),
  };
}

export interface ZoteroAttachOptions {
  key: string;
  fetchPdf: (url: string) => Promise<Uint8Array<ArrayBuffer>>;
  /**
   * Where the item's own data says its PDF is (`src/zotero-pdf-address.ts`),
   * and for an ACM paper the fetch from inside its tab, which replaces
   * `fetchPdf` as a citation's own does. Injected because reading the item's
   * page is the background's fetch; rejects with a sentence naming what was
   * tried. Never an address from the caller.
   */
  pdfAddress: (item: LibraryItemData) => Promise<{
    url: string;
    fetchPdf?: (url: string) => Promise<Uint8Array<ArrayBuffer>>;
  }>;
}

/**
 * Attach the PDF an item already in the library lacks (#137): the repair for a
 * save whose PDF failed, or a paper found already there without one. Fetched,
 * checked and uploaded exactly as a save's PDF is (`attachPdf`), under the same
 * pool. Never a second PDF: an item holding one is reported and left alone, and
 * a stored attachment with no file here is filled, or reported as already
 * attached when Zotero says its file synced from elsewhere.
 */
export async function attachPdfToLibraryItem(
  ref: ZoteroAttachPdfParams,
  options: ZoteroAttachOptions,
): Promise<ZoteroAttachPdfResult> {
  if (!options.key) throw new ZoteroError("not-connected", zoteroFailureMessage("not-connected"));
  const id = await serverId();
  const writeHeaders = { "Zotero-API-Key": options.key, "Zotero-Server-ID": id };
  const item = await libraryItemFor(ref);
  const title = typeof item.data.title === "string" ? item.data.title : "";

  // One writer per item at a time: a save of this paper still attaching its
  // PDF, or another attach. Waited for outside the pool, so a slot is never
  // held for another writer's download, and checked and claimed with no await
  // between, so two callers cannot both find the item free.
  const inFlight = `${id}\u0000${item.key}`;
  for (let waiting = savesInFlight.get(inFlight); waiting; waiting = savesInFlight.get(inFlight)) {
    await waiting;
  }
  const release = claimInFlight(inFlight);
  try {
    return await savePool(async (): Promise<ZoteroAttachPdfResult> => {
      const state = await pdfState(item.key);
      if (state.kind === "file") return { itemKey: item.key, title, pdf: "already-attached" };
      const pdf = await options.pdfAddress(item.data);
      const outcome = await attachPdf(
        item.key,
        pdf.url,
        asItemData(item.data),
        pdf.fetchPdf ?? options.fetchPdf,
        writeHeaders,
        state.kind === "no-local-file" ? state.attachmentKey : undefined,
      );
      if (outcome === "file-not-here") {
        return {
          itemKey: item.key,
          title,
          pdf: "already-attached",
          pdfNote:
            "Zotero already holds this item's PDF, synced from another computer and not downloaded on this machine, so nothing was attached. Opening it in Zotero downloads it.",
        };
      }
      return { itemKey: item.key, title, pdf: "attached", pdfUrl: pdf.url };
    });
  } finally {
    release();
  }
}

/** Zotero's own item keys: eight characters from its alphabet, so one is never a path. */
const ITEM_KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;

/** The one regular, top-level, untrashed item a reference names, or a sentence saying why not. */
async function libraryItemFor(ref: ZoteroAttachPdfParams): Promise<LibraryItem> {
  if ("itemKey" in ref) {
    const missing = `Zotero has no item ${JSON.stringify(ref.itemKey)}, so nothing was attached.`;
    if (!ITEM_KEY.test(ref.itemKey)) throw new ZoteroError("item", missing);
    const response = await call("GET", `${LIBRARY}/items/${ref.itemKey}`);
    if (response.status === 404) throw new ZoteroError("item", missing);
    if (response.status !== 200) fail(response, "read");
    const data = parseJson<{ data?: LibraryItemData }>(response).data ?? {};
    const type = data.itemType;
    if (type === "note" || type === "attachment" || type === "annotation" || data.parentItem) {
      throw new ZoteroError(
        "item",
        `Zotero item ${ref.itemKey} is ${typeof type === "string" ? `a ${type}` : "not a paper"}, not a paper a PDF belongs to, so nothing was attached.`,
      );
    }
    if (data.deleted) {
      throw new ZoteroError(
        "item",
        `Zotero item ${ref.itemKey} is in the trash, so nothing was attached. Restore it in Zotero first.`,
      );
    }
    return { key: ref.itemKey, data };
  }

  // The identifier rules only: a DOI or an address names one paper, a title many.
  const probe = identifierProbe("doi" in ref ? { doi: ref.doi } : { url: ref.url });
  const matches = await searchLibrary(probe, false);
  const what = "doi" in ref ? `DOI ${ref.doi}` : `address ${ref.url}`;
  const [only, ...others] = matches;
  if (!only) {
    throw new ZoteroError(
      "item",
      `No item in the Zotero library has the ${what}, so nothing was attached.`,
    );
  }
  if (others.length > 0) {
    throw new ZoteroError(
      "item",
      `${matches.length} items in the Zotero library have the ${what}: ` +
        `${matches.map((m) => m.item.key).join(", ")}. Nothing was attached; name one by itemKey.`,
    );
  }
  return only.item;
}

/** A library item's data in the shape `pdfFileName` reads. */
function asItemData(data: LibraryItemData): ZoteroItemData {
  return {
    itemType: typeof data.itemType === "string" ? data.itemType : "document",
    title: typeof data.title === "string" ? data.title : "",
    creators: Array.isArray(data.creators) ? (data.creators as ZoteroItemData["creators"]) : [],
    ...(typeof data.date === "string" ? { date: data.date } : {}),
  };
}

/** What PDF the item holds, read from its children (`pdfAttachmentState`). */
async function pdfState(itemKey: string): Promise<PdfAttachmentState> {
  return pdfAttachmentState(
    parseJson<Array<{ key?: unknown; data?: LibraryItemData }>>(
      await readOk(`${LIBRARY}/items/${itemKey}/children`),
    ),
  );
}

/**
 * Zotero trims and NFC-normalizes a string field as it stores it, so a title
 * from a page in decomposed form reads back different and still the same.
 */
function sameText(stored: unknown, sent: string): boolean {
  return typeof stored === "string" && stored.trim().normalize() === sent.trim().normalize();
}

async function readOk(path: string): Promise<ZoteroResponse> {
  const response = await call("GET", path);
  if (response.status !== 200) fail(response, "read");
  return response;
}

/** Field names per item type, per instance, so one Zotero restart cannot serve another's schema. */
const schemaCache = new Map<string, Promise<ReadonlySet<string>>>();

function schemaFields(id: string, itemType: string): Promise<ReadonlySet<string>> {
  const cacheKey = `${id}\u0000${itemType}`;
  let fields = schemaCache.get(cacheKey);
  if (!fields) {
    fields = (async () => {
      const response = await readOk(`/api/itemTypeFields?itemType=${encodeURIComponent(itemType)}`);
      const list = parseJson<Array<{ field?: unknown }>>(response);
      return new Set(
        list.map((entry) => entry.field).filter((f): f is string => typeof f === "string"),
      );
    })();
    schemaCache.set(cacheKey, fields);
    fields.catch(() => schemaCache.delete(cacheKey));
  }
  return fields;
}

/**
 * Single-flight per instance and name, and only while in flight: three saves
 * into a collection that does not exist yet must create it once, not three
 * times, but a key kept past that would outlive the user deleting or renaming
 * the collection, failing or misfiling every later paper. A settled lookup is
 * dropped, and the next save pays one GET to look again.
 */
const collectionCache = new Map<string, Promise<string>>();

function collectionKeyFor(
  id: string,
  name: string,
  writeHeaders: Record<string, string>,
): Promise<string> {
  const cacheKey = `${id}\u0000${name}`;
  let key = collectionCache.get(cacheKey);
  if (!key) {
    key = (async () => {
      const found = await findTopCollection(name);
      if (found) return found;
      const response = await call("POST", `${LIBRARY}/collections`, {
        headers: { ...writeHeaders, "Content-Type": "application/json" },
        body: JSON.stringify([{ name }]),
      });
      return writtenKey(response, "collection");
    })();
    collectionCache.set(cacheKey, key);
    void key.then(
      () => collectionCache.delete(cacheKey),
      () => collectionCache.delete(cacheKey),
    );
  }
  return key;
}

async function findTopCollection(name: string): Promise<string | undefined> {
  const pageSize = 100;
  for (let start = 0; ; start += pageSize) {
    const page = parseJson<Array<{ key?: unknown; data?: { name?: unknown } }>>(
      await readOk(`${LIBRARY}/collections/top?limit=${pageSize}&start=${start}`),
    );
    const match = page.find((entry) => entry.data?.name === name);
    if (match && typeof match.key === "string") return match.key;
    if (page.length < pageSize) return undefined;
  }
}

/**
 * The one existing collection a path names, read fresh for every save: like
 * the setting's key, a list kept between saves would outlive the user renaming
 * or moving a collection.
 */
async function collectionAtPath(path: string): Promise<{ key: string; path: string }> {
  const resolution = resolveCollectionPath(await allCollections(), path);
  if (resolution.kind !== "found") {
    throw new ZoteroError("collection", collectionPathRefusal(path.trim(), resolution));
  }
  return { key: resolution.key, path: resolution.names.join("/") };
}

/**
 * Every collection in the library, subcollections included. The flat listing
 * carries each one's `parentCollection`, `false` at the top level (measured on
 * Zotero 10.0.9), so one paged read gives the whole tree.
 */
async function allCollections(): Promise<ZoteroCollectionEntry[]> {
  const pageSize = 100;
  const entries: ZoteroCollectionEntry[] = [];
  for (let start = 0; ; start += pageSize) {
    const page = parseJson<
      Array<{ key?: unknown; data?: { name?: unknown; parentCollection?: unknown } }>
    >(await readOk(`${LIBRARY}/collections?limit=${pageSize}&start=${start}`));
    for (const entry of page) {
      const parent = entry.data?.parentCollection;
      if (typeof entry.key !== "string" || typeof entry.data?.name !== "string") continue;
      entries.push({
        key: entry.key,
        name: entry.data.name,
        parent: typeof parent === "string" ? parent : null,
      });
    }
    if (page.length < pageSize) return entries;
  }
}

async function createOne(
  object: Record<string, unknown>,
  writeHeaders: Record<string, string>,
): Promise<string> {
  const response = await call("POST", `${LIBRARY}/items`, {
    headers: { ...writeHeaders, "Content-Type": "application/json" },
    body: JSON.stringify([object]),
  });
  return writtenKey(response, "item");
}

/** The web API answers a batch write 200 with per-object outcomes; one object went in. */
function writtenKey(response: ZoteroResponse, what: string): string {
  if (response.status !== 200) fail(response, "write");
  const body = parseJson<{
    successful?: Record<string, { key?: unknown }>;
    failed?: Record<string, { message?: unknown }>;
  }>(response);
  const key = body.successful?.["0"]?.key;
  if (typeof key === "string") return key;
  const reason = body.failed?.["0"]?.message;
  throw new ZoteroError(
    "refused",
    zoteroFailureMessage("refused", typeof reason === "string" ? reason : `no ${what} was created`),
  );
}

/**
 * The web API's three-step file upload, served locally: authorize with the
 * MD5, send the bytes to the URL Zotero names, register. Zotero hashes what
 * arrived and refuses a mismatch, and the attachment then reads back carrying
 * the MD5 it accepted, which is the check here. `file-not-here` answers an
 * upload into an existing attachment that Zotero says already has a file
 * (`fileExists`): synced from another computer, not downloaded on this one.
 */
async function attachPdf(
  parentItem: string,
  pdfUrl: string,
  item: ZoteroItemData,
  fetchPdf: (url: string) => Promise<Uint8Array<ArrayBuffer>>,
  writeHeaders: Record<string, string>,
  into?: string,
): Promise<"attached" | "file-not-here"> {
  const bytes = await fetchPdf(pdfUrl);
  if (bytes.length > ZOTERO_MAX_PDF_BYTES) {
    throw new Error(
      `The PDF is larger than ${ZOTERO_MAX_PDF_BYTES / (1024 * 1024)} MB, so it was not attached.`,
    );
  }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error(
      "The page's PDF link did not return a PDF (often a login or bot-check page), so none was attached.",
    );
  }
  const md5 = md5Hex(bytes);
  const filename = pdfFileName(item);
  // A stored attachment with no file here is filled rather than joined by a
  // second one. Zotero 10.0.9's `authorizeUpload` checks `If-None-Match: *`
  // against the attachment's synced hash alone: an attachment whose upload
  // never arrived has none and takes the bytes, and one whose file synced from
  // elsewhere has one and is refused (`fileExists`), so nothing is replaced.
  const attachmentKey =
    into ??
    (await createOne(
      {
        itemType: "attachment",
        parentItem,
        linkMode: "imported_url",
        title: "Full Text PDF",
        url: pdfUrl,
        contentType: "application/pdf",
        filename,
        accessDate: new Date().toISOString(),
      },
      writeHeaders,
    ));

  const filePath = `${LIBRARY}/items/${attachmentKey}/file`;
  const form = {
    ...writeHeaders,
    "Content-Type": "application/x-www-form-urlencoded",
    "If-None-Match": "*",
  };
  const authorized = await call("POST", filePath, {
    headers: form,
    body: new URLSearchParams({
      md5,
      filename,
      filesize: String(bytes.length),
      mtime: String(Date.now()),
    }).toString(),
  });
  if (into && fileExists(authorized)) return "file-not-here";
  if (authorized.status !== 200) fail(authorized, "write");
  const upload = parseJson<{ exists?: unknown; url?: unknown; uploadKey?: unknown }>(authorized);
  if (upload.exists !== 1) {
    if (typeof upload.url !== "string" || typeof upload.uploadKey !== "string") {
      throw new ZoteroError("refused", zoteroFailureMessage("refused", "no upload URL was given"));
    }
    // Only the path and query are taken from Zotero's URL: it builds the host
    // from the request's own Host header, and the origin the grant covers is this one.
    const target = new URL(upload.url);
    const sent = await call("POST", target.pathname + target.search, {
      // Not text, JSON, or form-encoded: Zotero decodes those as UTF-8 and
      // would corrupt the PDF before hashing it.
      headers: { "Content-Type": "application/pdf" },
      body: bytes,
      deadlineMs: ZOTERO_UPLOAD_TIMEOUT_MS,
    });
    if (sent.status !== 201) fail(sent, "write");
    const registered = await call("POST", filePath, {
      headers: form,
      body: new URLSearchParams({ upload: upload.uploadKey }).toString(),
    });
    if (into && fileExists(registered)) return "file-not-here";
    if (registered.status !== 204) fail(registered, "write");
  }

  const back = parseJson<{ data?: { md5?: unknown } }>(
    await readOk(`${LIBRARY}/items/${attachmentKey}`),
  );
  if (back.data?.md5 !== md5) {
    throw new ZoteroError(
      "refused",
      zoteroFailureMessage("refused", "the attached PDF read back with a different checksum"),
    );
  }
  return "attached";
}

/**
 * Zotero's refusal of `If-None-Match: *` on an attachment that has a synced
 * file. Its other 412 here, a server-id mismatch, is the same status with the
 * body "Zotero-Server-ID does not match this server" (Zotero 10.0.9's
 * `server_localAPI.js`), so the body is what tells them apart: that one stays
 * `server-changed`.
 */
function fileExists(response: ZoteroResponse): boolean {
  return response.status === 412 && response.text.includes("file exists");
}
