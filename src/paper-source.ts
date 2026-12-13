// Where a paper's citation data lives when the tab cannot say.
//
// A tab showing a PDF has no `citation_*` tags to read, and Firefox's PDF viewer
// cannot be injected at all, so routing could not tell the tab was a paper
// (#120). The hosts below publish every PDF beside an abstract page that does
// carry the tags, at an address the PDF's own address determines. ACM's Digital
// Library carries no tags on any page, and answers a citation export for a DOI
// instead (#134). This module is those mappings, the shared shape of what a
// fetch of a source brings back, and the sentences for when it fails. It never
// fetches, and every address it gives comes only from the URL it was handed, so
// no caller can aim a fetch anywhere the fixed patterns below do not lead.
//
// Both shapes of each host are recognised, PDF and landing page, because a
// library item's landing URL leads back to its PDF the same way. For the
// landing-page hosts only the PDF shape changes routing: the background fetches
// the abstract page, and a landing-shaped tab carries its own tags and is read
// through the injection, as before. An ACM tab is read through its own page in
// every shape, because ACM answers the background with a bot check.
//
// Pure, so the URL table and the sentences are unit-tested.

import type { ZoteroCitation } from "./zotero-item.js";

export type PaperHost = "arxiv" | "openreview" | "acl-anthology" | "pmlr" | "acm";

/**
 * One paper on a known host, as both of its addresses. `kind` says how its
 * citation data is read: HTML meta tags on the landing page, or a citation
 * export the host answers for the paper's DOI.
 */
export type PaperSource = LandingPageSource | CitationExportSource;

export interface LandingPageSource {
  kind: "landing-page";
  host: Exclude<PaperHost, "acm">;
  /** Which of the paper's two addresses the URL was. */
  shape: "pdf" | "landing";
  /** The abstract page, https, canonical host. */
  landingUrl: string;
  /**
   * The PDF, https. For a PDF-shaped URL it is that URL itself, fragment
   * dropped: the file the user was looking at. Absent for a landing page whose
   * address does not determine its PDF's (PMLR's volumes disagree on the layout).
   */
  pdfUrl?: string;
}

/** A paper whose host exports its citation data as CSL-JSON for a DOI: ACM's Digital Library. */
export interface CitationExportSource {
  kind: "citation-export";
  host: "acm";
  /** As written in the tab's address, `10.<registrant>/<suffix>`. */
  doi: string;
  /** `https://dl.acm.org/doi/<doi>`, the item's URL. */
  landingUrl: string;
  /** `https://dl.acm.org/doi/pdf/<doi>`, whichever of the paper's pages the tab showed. */
  pdfUrl: string;
}

/**
 * A paper routing files from the tab's URL alone, without reading the tab: a
 * landing-page host's paper, normally its PDF shape, though OpenReview's
 * bot-check address can stand for either shape (`openReviewChallengeSource`).
 */
export type UrlPaperSource = LandingPageSource & { pdfUrl: string };

interface HostPattern {
  host: LandingPageSource["host"];
  hostnames: readonly string[];
  /** The landing page and PDF for this URL, or `null` when it is neither shape. */
  match: (url: URL) => { shape: "pdf" | "landing"; landing: string; pdf?: string } | null;
}

/**
 * An arXiv identifier, new-style (`2310.06825`) or old-style (`hep-th/9901001`,
 * `math.GT/0309136`), captured apart from its optional version. Shared with
 * the library match (`zotero-match.ts`), so both read the same ids.
 */
export const ARXIV_ID = String.raw`(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?/\d{7})(v\d+)?`;
const ARXIV_PDF = new RegExp(String.raw`^/pdf/${ARXIV_ID}(?:\.pdf)?/?$`);
const ARXIV_ABS = new RegExp(String.raw`^/abs/${ARXIV_ID}/?$`);
const OPENREVIEW_ID = /^[A-Za-z0-9_-]{1,64}$/;
// `N19-1423` before 2020, `2023.acl-long.1` since.
const ACL_ID = String.raw`([A-Z]\d{2}-\d{4}|\d{4}\.[a-z0-9-]+\.\d+)`;
const ACL_PDF = new RegExp(String.raw`^/${ACL_ID}\.pdf$`);
const ACL_LANDING = new RegExp(String.raw`^/${ACL_ID}/?$`);
// Older volumes keep the PDF beside the page (`/v37/ioffe15.pdf`), newer ones
// in a folder of its own (`/v202/kirchenbauer23a/kirchenbauer23a.pdf`).
const PMLR_PDF = /^\/(v\d+)\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?\.pdf$/;
const PMLR_LANDING = /^\/(v\d+)\/([A-Za-z0-9_-]+)\.html$/;

const HOSTS: readonly HostPattern[] = [
  {
    host: "arxiv",
    hostnames: ["arxiv.org", "www.arxiv.org"],
    match: ({ pathname }) => {
      const pdf = ARXIV_PDF.exec(pathname);
      if (pdf) return { shape: "pdf", landing: arxivAbs(pdf[1], pdf[2]) };
      const abs = ARXIV_ABS.exec(pathname);
      if (!abs) return null;
      return {
        shape: "landing",
        landing: arxivAbs(abs[1], abs[2]),
        pdf: `https://arxiv.org/pdf/${abs[1]}${abs[2] ?? ""}`,
      };
    },
  },
  {
    host: "openreview",
    hostnames: ["openreview.net", "www.openreview.net"],
    match: ({ pathname, searchParams }) => {
      const id = searchParams.get("id") ?? "";
      if (!OPENREVIEW_ID.test(id)) return null;
      const landing = `https://openreview.net/forum?id=${id}`;
      if (pathname === "/pdf") return { shape: "pdf", landing };
      if (pathname === "/forum") {
        return { shape: "landing", landing, pdf: `https://openreview.net/pdf?id=${id}` };
      }
      return null;
    },
  },
  {
    host: "acl-anthology",
    hostnames: ["aclanthology.org", "www.aclanthology.org"],
    match: ({ pathname }) => {
      const pdf = ACL_PDF.exec(pathname);
      if (pdf) return { shape: "pdf", landing: `https://aclanthology.org/${pdf[1]}/` };
      const landing = ACL_LANDING.exec(pathname);
      if (!landing) return null;
      return {
        shape: "landing",
        landing: `https://aclanthology.org/${landing[1]}/`,
        pdf: `https://aclanthology.org/${landing[1]}.pdf`,
      };
    },
  },
  {
    host: "pmlr",
    hostnames: ["proceedings.mlr.press"],
    match: ({ pathname }) => {
      const pdf = PMLR_PDF.exec(pathname);
      // The folder layout repeats the name; anything else in the folder, and a
      // supplement in either layout (`ioffe15-supp.pdf`), is not the paper.
      const name = pdf?.[2] ?? "";
      if (pdf && !name.endsWith("-supp") && (pdf[3] === undefined || pdf[3] === name)) {
        return { shape: "pdf", landing: `https://proceedings.mlr.press/${pdf[1]}/${pdf[2]}.html` };
      }
      const landing = PMLR_LANDING.exec(pathname);
      if (!landing) return null;
      return {
        shape: "landing",
        landing: `https://proceedings.mlr.press/${landing[1]}/${landing[2]}.html`,
      };
    },
  },
];

// Every ACM paper page sits under `/doi/`, bare or behind a format segment.
// The suffix is held to the characters Crossref recommends, so the addresses
// rebuilt from it need no escaping.
const ACM_DOI_PATH =
  /^\/doi\/(?:(?:abs|full|fullHtml|pdf|epdf)\/)?(10\.\d{4,9}\/[A-Za-z0-9._;()/:-]+?)\/?$/i;

/** The paper this URL is one address of, or `null` when it is not on a known host in a known shape. */
export function paperSource(rawUrl: string | undefined): PaperSource | null {
  if (!rawUrl) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const hostname = url.hostname.toLowerCase();
  if (hostname === "dl.acm.org") return acmSource(url);
  const pattern = HOSTS.find((candidate) => candidate.hostnames.includes(hostname));
  const found = pattern?.match(url);
  if (!pattern || !found) return null;
  const pdfUrl = found.shape === "pdf" ? ownPdfUrl(url) : found.pdf;
  return {
    kind: "landing-page",
    host: pattern.host,
    shape: found.shape,
    landingUrl: found.landing,
    ...(pdfUrl ? { pdfUrl } : {}),
  };
}

/**
 * Whether this address is a PDF: a `.pdf` path, or a known paper host's PDF
 * shape, which often has none (`arxiv.org/pdf/2310.06825`). Firefox's PDF
 * viewer takes no injection, so a failed read of such a tab is the viewer, not
 * a permission (#95).
 */
export function isPdfUrl(rawUrl: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl ?? "");
  } catch {
    return false;
  }
  if (/\.pdf$/i.test(url.pathname)) return true;
  const source = paperSource(url.href);
  if (source?.kind === "landing-page") return source.shape === "pdf";
  return source?.kind === "citation-export" && /^\/doi\/e?pdf\//i.test(url.pathname);
}

/**
 * The paper routing files from this tab's URL alone: a PDF on a landing-page
 * host, whose tab cannot be read, or an OpenReview paper the tab is parked on a
 * bot check in front of; the background fetches its abstract page. `null` for
 * a landing-page host's abstract page, which carries its own tags and is read
 * from the tab, and for ACM (`tabExportSource`).
 */
export function urlPaperSource(rawUrl: string | undefined): UrlPaperSource | null {
  const challenged = openReviewChallengeSource(rawUrl);
  if (challenged) return challenged;
  const source = paperSource(rawUrl);
  if (source?.kind !== "landing-page" || source.shape !== "pdf" || !source.pdfUrl) return null;
  return { ...source, shape: "pdf", pdfUrl: source.pdfUrl };
}

/**
 * The paper behind OpenReview's bot-check address. A challenged tab navigates
 * to `openreview.net/challenge?redirect=<path>`, so its document is the check
 * whichever page the user opened, and only the URL says which paper it was
 * (measured 2026-12-01, both engines). `redirect` is written by the page, so it
 * is taken only as a same-site relative path that the OpenReview patterns
 * above match, PDF or forum, and the PDF is rebuilt from the paper's id, never
 * taken from the page.
 */
function openReviewChallengeSource(
  rawUrl: string | undefined,
): (LandingPageSource & { pdfUrl: string }) | null {
  let url: URL;
  try {
    url = new URL(rawUrl ?? "");
  } catch {
    return null;
  }
  const onOpenReview = ["openreview.net", "www.openreview.net"].includes(
    url.hostname.toLowerCase(),
  );
  if (!onOpenReview || url.pathname !== "/challenge" || !/^https?:$/.test(url.protocol)) {
    return null;
  }
  const redirect = url.searchParams.get("redirect") ?? "";
  // `//host/…` and `/\host/…` are other sites to a browser, not paths.
  if (!/^\/(?![/\\])/.test(redirect)) return null;
  let target: URL;
  try {
    target = new URL(redirect, "https://openreview.net");
  } catch {
    return null;
  }
  if (target.origin !== "https://openreview.net") return null;
  const paper = paperSource(target.href);
  if (paper?.kind !== "landing-page" || paper.host !== "openreview") return null;
  const id = new URL(paper.landingUrl).searchParams.get("id") ?? "";
  return { ...paper, pdfUrl: `https://openreview.net/pdf?id=${id}` };
}

/**
 * The ACM paper a tab shows, read through the tab's own page: ACM answered
 * every request from the extension background with a bot check (measured
 * 2026-12-02), and the same requests made from the tab's page with a 200. So,
 * unlike `urlPaperSource`, it needs a live document, and a discarded tab is
 * woken or refused like any other.
 */
export function tabExportSource(rawUrl: string | undefined): CitationExportSource | null {
  const source = paperSource(rawUrl);
  return source?.kind === "citation-export" ? source : null;
}

/** ACM's citation export for one DOI: the request its own Export Citation dialog sends. */
export function acmExportRequest(doi: string): { url: string; body: string } {
  return {
    url: "https://dl.acm.org/action/exportCiteProcCitation",
    body: new URLSearchParams({
      dois: doi,
      targetFile: "custom-bibtex",
      format: "bibTex",
    }).toString(),
  };
}

/**
 * How much of a source's answer is read. OpenReview's forum page was 187 KB and
 * arXiv's abstract page 42 KB on 2026-12-01, and the tags sit near the top of
 * both; an ACM export is a few KB.
 */
export const MAX_SOURCE_RESPONSE_BYTES = 2 * 1024 * 1024;

/** What the background's fetch of a source came back with. */
export interface SourceResponse {
  status: number;
  /** `Response.url`: where the redirects ended. */
  finalUrl: string;
  /** Cloudflare's `cf-mitigated` header, which says `challenge` on a bot check. */
  mitigated: string | null;
  contentType: string | null;
  /** The body as text, at most `MAX_SOURCE_RESPONSE_BYTES`. */
  text: string;
}

export type SourceVerdict =
  | { kind: "citation"; citation: ZoteroCitation }
  /** The source was read and says this is not a paper. `detail` is the sentence for a caller with no other route. */
  | { kind: "not-a-paper"; detail: string }
  /** The source could not be read: a bot check, an error, a redirect away. */
  | { kind: "failed"; detail: string };

/** Why a source's answer is not worth reading, for each caller to word. */
export type SourceFailure = "bot-check" | "redirect" | { status: number };

/**
 * The failures every source shares, checked before its body is read: a bot
 * check, a non-OK answer, and a redirect off the paper's host. `null` when the
 * body is worth reading. The challenge header comes first because Cloudflare
 * answers it with a 403, which is not the site refusing the paper.
 */
export function sourceResponseFailure(
  source: PaperSource,
  response: SourceResponse,
): SourceFailure | null {
  if (response.mitigated?.toLowerCase() === "challenge") return "bot-check";
  if (response.status < 200 || response.status > 299) return { status: response.status };
  let finalUrl: URL;
  try {
    finalUrl = new URL(response.finalUrl);
  } catch {
    return "redirect";
  }
  const sameHost = finalUrl.hostname === new URL(source.landingUrl).hostname;
  return finalUrl.protocol === "https:" && sameHost ? null : "redirect";
}

/**
 * The remedy every routed failure ends with. A landing page is fetched by the
 * background, and opening it once in a tab clears most bot checks for that
 * fetch. An ACM paper is read through its own tab, whose clearance can expire while
 * the page still looks fine, so the tab is reloaded and any check finished.
 */
export function sourceRemedy(source: PaperSource): string {
  return source.kind === "citation-export"
    ? "Reload the paper's page in this tab, finish any check it shows, then clip the tab again."
    : `Open ${source.landingUrl} in a tab once, then try again.`;
}

/** A routed tab's failure, in the user's terms. */
export function sourceFailedVerdict(source: PaperSource, failure: SourceFailure): SourceVerdict {
  const site = paperHostName(source.host);
  const what =
    failure === "bot-check"
      ? `${site} answered with a bot check instead of this paper's citation data`
      : failure === "redirect"
        ? `${site} sent the request for this paper's citation data off its own site`
        : `${site} did not serve this paper's citation data (HTTP ${failure.status})`;
  return {
    kind: "failed",
    detail: `${what}, so Tabglutton could not read it and left the tab open. ${sourceRemedy(source)}`,
  };
}

/** A user-facing name for the host, for the sentences that report a failure. */
export function paperHostName(host: PaperHost): string {
  switch (host) {
    case "arxiv":
      return "arXiv";
    case "openreview":
      return "OpenReview";
    case "acl-anthology":
      return "ACL Anthology";
    case "pmlr":
      return "PMLR";
    case "acm":
      return "ACM Digital Library";
  }
}

function acmSource(url: URL): CitationExportSource | null {
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const doi = ACM_DOI_PATH.exec(path)?.[1];
  // A `.` or `..` segment survives the pattern and would walk the addresses
  // rebuilt below out of `/doi/` (`10.1145/../../action/logout`).
  if (!doi || doi.split("/").some((segment) => segment === "" || /^\.+$/.test(segment))) {
    return null;
  }
  return {
    kind: "citation-export",
    host: "acm",
    doi,
    landingUrl: `https://dl.acm.org/doi/${doi}`,
    pdfUrl: `https://dl.acm.org/doi/pdf/${doi}`,
  };
}

function arxivAbs(id: string | undefined, version: string | undefined): string {
  return `https://arxiv.org/abs/${id ?? ""}${version ?? ""}`;
}

/** The tab's own PDF address, upgraded to https and without a fragment (`#page=3`). */
function ownPdfUrl(url: URL): string {
  const own = new URL(url.href);
  own.protocol = "https:";
  own.hash = "";
  return own.toString();
}
