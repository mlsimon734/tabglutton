// A paper's abstract page, read as text rather than as a document.
//
// Routing reads a PDF tab's citation data from the abstract page its address
// leads to (`src/paper-source.ts`), fetched by the background. Chrome's MV3
// service worker has no `DOMParser`, so the page's `<meta>` tags are read here
// by a narrow parser into the same raw shape the injected `readCitationSnapshot`
// returns. From there the result goes through `parseCitationSnapshot` and
// `citationFromSnapshot` unchanged, so a paper files the same item whichever
// way its tags were read.
//
// Everything here is site-written text, capped before it is scanned and
// shape-checked after. Pure, so the reader is tested against captured pages.

import { matchesChallengeSignature } from "./clip-guard.js";
import { paperHostName, type PdfPaperSource } from "./paper-source.js";
import { citationFromSnapshot, parseCitationSnapshot, type ZoteroCitation } from "./zotero-item.js";

/**
 * How much of a page is read. OpenReview's forum page was 187 KB and arXiv's
 * abstract page 42 KB on 2026-12-01; the tags sit near the top of both.
 */
export const MAX_LANDING_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_META_ENTRIES = 400;

/** What the reader hands back: the raw shape `readCitationSnapshot` returns in the tab. */
export interface RawCitationSnapshot {
  url: string;
  meta: Array<[string, string]>;
  abstract?: string;
}

/**
 * The citation tags in a page's HTML, as `readCitationSnapshot` would have read
 * them from the live document: only `citation_*` and `dc.*` names, nothing
 * else when `citation_title` is absent, and the body abstract only when no tag
 * carries one. `url` is the address the page was fetched from after redirects,
 * so the item's URL is the abstract page and not the PDF.
 */
export function citationSnapshotFromHtml(html: string, url: string): RawCitationSnapshot {
  // Script bodies and comments can hold strings that look like tags; neither
  // is markup the browser would have read as one.
  const text = html
    .slice(0, MAX_LANDING_PAGE_BYTES)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ");
  const meta: Array<[string, string]> = [];
  for (const tag of text.matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attributes = readAttributes(tag[1] ?? "");
    const name = (attributes.get("name") ?? "").toLowerCase();
    if (!name.startsWith("citation_") && !name.startsWith("dc.")) continue;
    const content = attributes.get("content");
    if (content) meta.push([name, content]);
    if (meta.length >= MAX_META_ENTRIES) break;
  }
  if (!meta.some(([name]) => name === "citation_title")) return { url, meta: [] };
  if (meta.some(([name]) => name === "citation_abstract" || name === "dc.description")) {
    return { url, meta };
  }
  const abstract = bodyAbstract(text);
  return abstract ? { url, meta, abstract } : { url, meta };
}

/** What the background's fetch of a landing page came back with. */
export interface LandingPageResponse {
  status: number;
  /** `Response.url`: where the redirects ended. */
  finalUrl: string;
  /** Cloudflare's `cf-mitigated` header, which says `challenge` on a bot check. */
  mitigated: string | null;
  html: string;
}

export type LandingPageVerdict =
  | { kind: "citation"; citation: ZoteroCitation }
  /** The page was read and is not a paper. `detail` is the sentence for a caller with no other route. */
  | { kind: "not-a-paper"; detail: string }
  /** The page could not be read: a bot check, an error, a redirect away. */
  | { kind: "failed"; detail: string };

/**
 * The item a PDF tab files as, read from its landing page, or the sentence that
 * says why not. The PDF attached is the one the tab shows, not the page's
 * `citation_pdf_url`: it is the file the user was looking at.
 *
 * A missing `citation_title` is the detector, exactly as on a live page. The
 * bot-check signs only sharpen the sentence, because no list of them stays
 * current (the same split as `clip-guard.ts`). A page read cleanly without the
 * title is `not-a-paper` rather than `failed`, because a `zotero` site rule
 * files exactly that page as a web page; a page that could not be read is never
 * that page.
 */
export function landingPageVerdict(
  source: PdfPaperSource,
  response: LandingPageResponse,
  accessDate: string,
): LandingPageVerdict {
  const site = paperHostName(source.host);
  const retry = `Open ${source.landingUrl} in a tab once, then try again.`;
  const challenged = (): LandingPageVerdict =>
    failed(
      `${site} answered with a bot check instead of this paper's abstract page, so Tabglutton could not read its citation data and left the tab open. ${retry}`,
    );

  if (response.mitigated?.toLowerCase() === "challenge") return challenged();
  if (response.status < 200 || response.status > 299) {
    return failed(
      `${site} did not serve this paper's abstract page (HTTP ${response.status}), so Tabglutton could not read its citation data and left the tab open. ${retry}`,
    );
  }
  let finalUrl: URL;
  try {
    finalUrl = new URL(response.finalUrl);
  } catch {
    return failed(
      `${site}'s abstract page came back without an address, so Tabglutton left the tab open.`,
    );
  }
  if (finalUrl.protocol !== "https:" || finalUrl.hostname !== new URL(source.landingUrl).hostname) {
    return failed(
      `${site} redirected this paper's abstract page to ${finalUrl.hostname}, so Tabglutton did not read it and left the tab open. ${retry}`,
    );
  }

  const snapshot = parseCitationSnapshot(citationSnapshotFromHtml(response.html, finalUrl.href));
  const citation = snapshot ? citationFromSnapshot(snapshot, accessDate) : null;
  if (!citation) {
    if (
      /challenge/i.test(finalUrl.pathname) ||
      matchesChallengeSignature(pageTitle(response.html))
    ) {
      return challenged();
    }
    return {
      kind: "not-a-paper",
      detail: `${site}'s abstract page for this PDF carries no citation data, so Tabglutton left the tab open. ${retry}`,
    };
  }
  return { kind: "citation", citation: { item: citation.item, pdfUrl: source.pdfUrl } };
}

function failed(detail: string): LandingPageVerdict {
  return { kind: "failed", detail };
}

/**
 * The name/value pairs of one tag's attribute list, names lowercased, first
 * occurrence kept as a browser does. Values may be double-quoted, single-quoted
 * or bare (ACL Anthology writes `name=citation_title`), in either order.
 */
function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(
    /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  )) {
    const name = (match[1] ?? "").toLowerCase();
    if (!name || attributes.has(name)) continue;
    attributes.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return attributes;
}

/**
 * The body abstract, for the two hosts that keep it out of the tags: ACL
 * Anthology's `.acl-abstract` card and PMLR's `#abstract`. Read up to the first
 * closing `</div>`, which ends both blocks on the pages captured on 2026-12-01;
 * a layout change costs the abstract, never the item.
 */
function bodyAbstract(html: string): string | undefined {
  // Anchored on both sides, so `data-id="abstract"` or `id="abstract-toggle"`
  // is not mistaken for it.
  const start =
    /<div\b[^>]*?\s(?:class=["']?(?:[^"'>]*\s)?acl-abstract|id=["']?abstract)(?=["'\s>])[^>]*>/i.exec(
      html,
    );
  if (!start) return undefined;
  const rest = html.slice(start.index + start[0].length, start.index + 200_000);
  const end = rest.search(/<\/div\s*>/i);
  const block = (end < 0 ? rest : rest.slice(0, end))
    // ACL's card opens with an "Abstract" heading the abstract itself is not.
    .replace(/<h\d\b[\s\S]*?<\/h\d\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  // `parseCitationSnapshot` caps it.
  return decodeEntities(block).replace(/\s+/g, " ").trim() || undefined;
}

function pageTitle(html: string): string {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html.slice(0, MAX_LANDING_PAGE_BYTES));
  return decodeEntities(title?.[1] ?? "");
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/**
 * Numeric references and the handful of named ones these pages use. An
 * unknown name is left as written, which costs a character, not the item.
 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}
