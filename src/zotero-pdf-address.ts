// Where an item already in the library keeps its PDF, from the item's own data.
//
// `zotero_attach_pdf` never takes a PDF address from its caller: the browser
// fetches the PDF with the user's cookies, and an agent able to name the address
// could aim that fetch anywhere (docs/BRIDGE.md §Trust boundary). Nor is the
// item's own data trusted further than the caller: an item's `url` was written
// by the page it was saved from (`citation_abstract_html_url`), so a poisoned
// page could plant any address there. Every address therefore comes through the
// fixed host table routing uses (`src/paper-source.ts`), and only those hosts
// are served. Where a host's PDF address is not determined by its page address
// (PMLR's two layouts), it is read from that host's own landing page, which must
// answer on the host and name a PDF on the same host. Pure, so the derivations
// are unit-tested; the landing-page fetch is the background's.

import { citationSnapshotFromHtml } from "./landing-page.js";
import {
  paperHostName,
  paperSource,
  sourceResponseFailure,
  type LandingPageSource,
  type SourceResponse,
} from "./paper-source.js";
import { bareDoi } from "./zotero-item.js";
import { stringField, type LibraryItemData } from "./zotero-match.js";

/**
 * How the item's PDF is found: an address its URL or DOI determines, or a known
 * host's landing page to read it from, or `acm` for an ACM paper, whose PDF
 * this tool cannot fetch. `null` for an item on no known host.
 */
export type PdfAddressPlan =
  | { kind: "address"; url: string }
  | { kind: "landing-page"; source: LandingPageSource }
  | { kind: "acm" };

/** The hosts the tool serves, named in its refusals. */
export const PDF_HOSTS_SENTENCE = "arXiv, OpenReview, ACL Anthology and PMLR";

/**
 * Why an ACM item is refused rather than fetched. ACM answered every request
 * from the extension background with a bot check (measured 2026-12-02), and
 * this tool has no tab to fetch from, so offering the route would only fail.
 */
export const ACM_PDF_TAB_ONLY =
  "This item is on the ACM Digital Library, which serves its PDFs only inside a browser tab on its own site, so this tool cannot download it and nothing was attached. Zotero's Find Available PDF, or dragging the PDF onto the item in Zotero, adds it.";

/**
 * The item's URL on a known paper host, then an arXiv DOI, each mapped through
 * `paperSource` so no address can come from anywhere but its table. An ACM URL
 * or DOI is answered `acm` (`ACM_PDF_TAB_ONLY`).
 */
export function pdfAddressPlan(data: LibraryItemData): PdfAddressPlan | null {
  const own = paperSource(stringField(data, "url"));
  if (own?.kind === "citation-export") return { kind: "acm" };
  if (own?.pdfUrl) return { kind: "address", url: own.pdfUrl };

  // Case kept as written: an old-style arXiv id carries an upper-case archive.
  const doi = bareDoi(stringField(data, "DOI"));
  const arxiv = /^10\.48550\/arxiv\.(.+)$/i.exec(doi)?.[1];
  const implied = arxiv ? paperSource(`https://arxiv.org/abs/${arxiv}`) : null;
  if (implied?.pdfUrl) return { kind: "address", url: implied.pdfUrl };

  if (own?.kind === "landing-page") return { kind: "landing-page", source: own };
  if (doi.startsWith("10.1145/")) return { kind: "acm" };
  return null;
}

/**
 * The PDF a known host's landing page names, or the sentence for why not. The
 * page must pass `sourceResponseFailure`, and the PDF it names must be on the
 * same host, upgraded to https: PMLR writes `citation_pdf_url` as `http://`,
 * and a page cannot send the fetch to any other host.
 */
export function pdfAddressFromLanding(
  source: LandingPageSource,
  response: SourceResponse,
): { kind: "address"; url: string } | { kind: "failed"; detail: string } {
  const site = paperHostName(source.host);
  const failure = sourceResponseFailure(source, response);
  if (failure) {
    const what =
      failure === "bot-check"
        ? "answered with a bot check"
        : failure === "redirect"
          ? "redirected away from its own site"
          : `answered HTTP ${failure.status}`;
    return {
      kind: "failed",
      detail: `${site}'s page ${source.landingUrl} ${what}, so nothing was attached. Open it in a tab once, then try again.`,
    };
  }
  const named = citationSnapshotFromHtml(response.text, response.finalUrl).meta.find(
    ([name]) => name === "citation_pdf_url",
  )?.[1];
  let url: URL | null = null;
  try {
    url = named ? new URL(named, response.finalUrl) : null;
  } catch {
    url = null;
  }
  const onHost =
    url !== null &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.hostname === new URL(source.landingUrl).hostname;
  if (!url || !onHost) {
    return {
      kind: "failed",
      detail: `${site}'s page ${source.landingUrl} names no PDF on its own site, so nothing was attached.`,
    };
  }
  url.protocol = "https:";
  return { kind: "address", url: url.href };
}
/** The refusal for an item on no host the tool serves. */
export function unsupportedHostMessage(): string {
  return (
    `This item's URL and DOI lead to none of the paper hosts Tabglutton attaches PDFs from ` +
    `(${PDF_HOSTS_SENTENCE}), so nothing was attached. An item's address was written by the ` +
    "page it was saved from, so no other site is fetched. The user can attach the PDF in Zotero."
  );
}
