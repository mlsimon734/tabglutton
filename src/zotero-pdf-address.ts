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
  tabExportSource,
  type CitationExportSource,
  type LandingPageSource,
  type SourceResponse,
} from "./paper-source.js";
import { bareDoi } from "./zotero-item.js";
import { stringField, type LibraryItemData } from "./zotero-match.js";

/**
 * How the item's PDF is found: an address its URL or DOI determines, or a known
 * host's landing page to read it from, or `acm` for an ACM paper, whose PDF is
 * fetched only from inside an open tab showing it (`acmPaperTab`). `null` for
 * an item on no known host.
 */
export type PdfAddressPlan =
  | { kind: "address"; url: string }
  | { kind: "landing-page"; source: LandingPageSource }
  | { kind: "acm"; source: CitationExportSource };

/** The hosts the tool serves, named in its refusals. */
export const PDF_HOSTS_SENTENCE =
  "arXiv, OpenReview, ACL Anthology, PMLR and the ACM Digital Library";

/**
 * The refusal for an ACM item no loaded tab shows. ACM answered every request
 * from the extension background with a bot check (measured 2026-12-02), so its
 * PDF is fetched only from such a tab, and this tool never opens or wakes one.
 */
export function acmNoTabMessage(source: CitationExportSource): string {
  return `This item is on the ACM Digital Library, which serves its PDFs only inside a browser tab on its own site, and no loaded tab shows this paper, so nothing was attached. Open the paper's page ${source.landingUrl} in a tab, let it load, and try again. Zotero's Find Available PDF, or dragging the PDF onto the item in Zotero, also adds it.`;
}

/**
 * ACM's bot check met inside the tab. The tab's clearance lapses in under two
 * hours while the page still looks fine, so the remedy is a reload there.
 */
export const ACM_PDF_BOT_CHECK =
  "ACM answered the PDF request with a bot check, so no PDF was attached. Reload the paper's page in that tab, finish any check it shows, and try again.";

/** An open tab as `acmPaperTab` weighs it: its URL as `tabUrl` reads it. */
export interface OpenTab {
  id: number;
  url: string | undefined;
  discarded: boolean;
}

/**
 * The loaded tab showing this ACM paper, by DOI, or `null`. A page tab is
 * preferred to one on the PDF itself, which Firefox shows in a viewer that
 * takes no injection. A discarded tab has no page to fetch from and is never
 * woken for this.
 */
export function acmPaperTab(tabs: readonly OpenTab[], source: CitationExportSource): number | null {
  const showing = tabs.filter(
    (tab) => !tab.discarded && tabExportSource(tab.url)?.doi === source.doi,
  );
  const page = showing.find((tab) => !/^\/doi\/e?pdf\//i.test(new URL(tab.url ?? "").pathname));
  return (page ?? showing[0])?.id ?? null;
}

/**
 * The item's URL on a known paper host, then an arXiv DOI, each mapped through
 * `paperSource` so no address can come from anywhere but its table. An ACM URL
 * or DOI is answered `acm`, with the paper's addresses rebuilt from its DOI.
 */
export function pdfAddressPlan(data: LibraryItemData): PdfAddressPlan | null {
  const own = paperSource(stringField(data, "url"));
  if (own?.kind === "citation-export") return { kind: "acm", source: own };
  if (own?.pdfUrl) return { kind: "address", url: own.pdfUrl };

  // Case kept as written: an old-style arXiv id carries an upper-case archive.
  const doi = bareDoi(stringField(data, "DOI"));
  const arxiv = /^10\.48550\/arxiv\.(.+)$/i.exec(doi)?.[1];
  const implied = arxiv ? paperSource(`https://arxiv.org/abs/${arxiv}`) : null;
  if (implied?.pdfUrl) return { kind: "address", url: implied.pdfUrl };

  if (own?.kind === "landing-page") return { kind: "landing-page", source: own };
  const acm = doi.startsWith("10.1145/") ? tabExportSource(`https://dl.acm.org/doi/${doi}`) : null;
  return acm ? { kind: "acm", source: acm } : null;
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
