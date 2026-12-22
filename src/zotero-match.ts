// Whether a library item is the paper about to be filed. Pure, so the identity
// rules are pinned by tests without a Zotero to ask.
//
// The library's search only finds candidates; this decides. The rules run from
// the most specific identifier to the least. A title match still counts across
// a preprint's arXiv DOI and a publisher's DOI, because a preprint already in
// the library and the published version open in a tab are one paper to the user.

import { ARXIV_ID } from "./paper-source.js";
import { bareDoi, type ZoteroCreator, type ZoteroItemData } from "./zotero-item.js";

/** Which rule recognised the paper, reported so the agent can judge the match. */
export type PaperMatch = "doi" | "arxiv" | "url" | "title";

/** A library item's data as the local API returns it: every field is untrusted. */
export type LibraryItemData = Record<string, unknown>;

/** Lowercased, without a resolver prefix: `https://doi.org/10.1/X` and `10.1/x` are one DOI. */
export function normalizeDoi(raw: string): string {
  return bareDoi(raw).toLowerCase();
}

/** A string field, trimmed; anything else is empty. */
export function stringField(data: LibraryItemData, field: string): string {
  const value = data[field];
  return typeof value === "string" ? value.trim() : "";
}

// Case-insensitive, so an old-style id's subject class matches in either case.
const ARXIV_IN_DOI = new RegExp(`^10\\.48550/arxiv\\.${ARXIV_ID}$`, "i");
const ARXIV_IN_URL = new RegExp(
  `^https?://(?:www\\.|export\\.)?arxiv\\.org/(?:abs|pdf)/${ARXIV_ID}`,
  "i",
);
const ARXIV_LABELLED = new RegExp(`arxiv:\\s*${ARXIV_ID}`, "i");

/** The arXiv ids an item carries anywhere, versionless and lowercased. */
export function arxivIds(data: LibraryItemData): Set<string> {
  const ids = new Set<string>();
  const add = (match: RegExpExecArray | null): void => {
    if (match?.[1]) ids.add(match[1].toLowerCase());
  };
  add(ARXIV_IN_DOI.exec(normalizeDoi(stringField(data, "DOI"))));
  add(ARXIV_LABELLED.exec(stringField(data, "archiveID")));
  add(ARXIV_IN_URL.exec(stringField(data, "url")));
  // Zotero keeps an arXiv id in Extra for item types without an archive field.
  add(ARXIV_LABELLED.exec(stringField(data, "extra")));
  return ids;
}

/**
 * The same page whatever the scheme, a `www.`, a trailing slash or a fragment:
 * the Zotero Connector saved arXiv abstracts as `http://`, a tab reads `https://`.
 */
export function normalizePaperUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  return `${host}${path}${url.search}`;
}

/** NFC, case-folded, with every run of whitespace or punctuation one space. */
export function normalizeTitle(raw: string): string {
  return raw
    .normalize()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function firstSurname(creators: unknown): string {
  if (!Array.isArray(creators)) return "";
  const first = creators[0] as Partial<ZoteroCreator> | undefined;
  if (!first || typeof first !== "object") return "";
  const name =
    typeof first.lastName === "string" && first.lastName.trim()
      ? first.lastName
      : typeof first.name === "string"
        ? (first.name.trim().split(/\s+/).pop() ?? "")
        : "";
  return normalizeTitle(name);
}

/**
 * Which rule makes `candidate` the paper `item` describes, or null. Notes and
 * attachments are never a paper, whatever their text says, and an item in the
 * trash is not in the library: a paper only there is filed again.
 */
export function samePaper(item: ZoteroItemData, candidate: LibraryItemData): PaperMatch | null {
  const type = candidate.itemType;
  if (type === "note" || type === "attachment" || type === "annotation") return null;
  if (candidate.deleted) return null;
  const mine = item as LibraryItemData;

  const doi = normalizeDoi(stringField(mine, "DOI"));
  const theirDoi = normalizeDoi(stringField(candidate, "DOI"));
  if (doi && doi === theirDoi) return "doi";

  const theirs = arxivIds(candidate);
  for (const id of arxivIds(mine)) if (theirs.has(id)) return "arxiv";

  const url = normalizePaperUrl(stringField(mine, "url"));
  if (url && url === normalizePaperUrl(stringField(candidate, "url"))) return "url";

  // Two publisher DOIs that differ are two papers, whatever their titles say
  // ("Introduction" is a title many papers share). An arXiv DOI on either side
  // is the preprint's own, so it does not rule out the published version.
  if (doi && theirDoi && !ARXIV_IN_DOI.test(doi) && !ARXIV_IN_DOI.test(theirDoi)) return null;

  // A title is shared too often to stand alone, so both sides must name a first
  // author and it must be the same one.
  const title = normalizeTitle(item.title);
  const author = firstSurname(item.creators);
  if (
    title &&
    author &&
    title === normalizeTitle(stringField(candidate, "title")) &&
    author === firstSurname(candidate.creators)
  ) {
    return "title";
  }
  return null;
}

/**
 * An item an identifier alone describes, for matching with `samePaper`: with no
 * title, only the identifier rules can fire, since a caller naming an item by
 * DOI or URL has given no title to compare.
 */
export function identifierProbe(named: { doi: string } | { url: string }): ZoteroItemData {
  return {
    itemType: "document",
    title: "",
    creators: [],
    ...("doi" in named ? { DOI: named.doi } : { url: named.url }),
  };
}

/**
 * What PDF an item holds, from its children as `/items/<key>/children` lists
 * them. The local API computes a stored attachment's `md5` from the file on
 * disk (`toResponseJSONAsync` in Zotero 10.0.9's item.js), so a stored PDF
 * attachment with no `md5` has no file on this machine, which does not say
 * why: an upload that never arrived, or a file synced from another computer
 * and not downloaded here. A linked file counts as a PDF without one; the
 * user's library keeps its PDFs that way. Trashed children are not the item's.
 */
export type PdfAttachmentState =
  | { kind: "file" }
  | { kind: "no-local-file"; attachmentKey: string }
  | { kind: "none" };

export function pdfAttachmentState(
  children: ReadonlyArray<{ key?: unknown; data?: LibraryItemData }>,
): PdfAttachmentState {
  let noLocalFile: string | undefined;
  for (const child of children) {
    const data = child.data;
    if (!data || data.itemType !== "attachment" || data.deleted) continue;
    if (data.contentType !== "application/pdf") continue;
    if (data.linkMode === "linked_file") return { kind: "file" };
    if (data.linkMode !== "imported_url" && data.linkMode !== "imported_file") continue;
    if (typeof data.md5 === "string" && data.md5) return { kind: "file" };
    if (noLocalFile === undefined && typeof child.key === "string") noLocalFile = child.key;
  }
  return noLocalFile === undefined
    ? { kind: "none" }
    : { kind: "no-local-file", attachmentKey: noLocalFile };
}
