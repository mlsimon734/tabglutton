// Where a paper's citation data lives when the tab cannot say.
//
// A tab showing a PDF has no `citation_*` tags to read, and Firefox's PDF viewer
// cannot be injected at all, so routing could not tell the tab was a paper
// (#120). The hosts below publish every PDF beside an abstract page that does
// carry the tags, at an address the PDF's own address determines. This module
// is that mapping, and nothing else: it never fetches, and the landing URL it
// gives comes only from the URL it was handed, so no caller can aim the
// background's fetch anywhere the fixed patterns below do not lead.
//
// Both shapes of each host are recognised, PDF and landing page, because a
// library item's landing URL leads back to its PDF the same way. Only the PDF
// shape changes routing today; a landing-shaped tab carries its own tags and is
// read through the injection, as before.
//
// Pure, so the URL table is unit-tested.

export type PaperHost = "arxiv" | "openreview" | "acl-anthology" | "pmlr";

/**
 * One paper on a known host, as both of its addresses.
 *
 * `kind` says how the citation data is read. Every host here serves it as HTML
 * meta tags on the landing page; a host that serves it some other way (a JSON
 * export endpoint, say) is a second kind, not a special case of this one.
 */
export interface PaperSource {
  kind: "landing-page";
  host: PaperHost;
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

interface HostPattern {
  host: PaperHost;
  hostnames: readonly string[];
  /** The landing page and PDF for this URL, or `null` when it is neither shape. */
  match: (url: URL) => { shape: "pdf" | "landing"; landing: string; pdf?: string } | null;
}

// New-style (`2310.06825`) and old-style (`hep-th/9901001`, `math.GT/0309136`)
// identifiers, each with an optional version.
const ARXIV_ID = String.raw`(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?/\d{7})(v\d+)?`;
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

export type PdfPaperSource = PaperSource & { shape: "pdf"; pdfUrl: string };

/**
 * The paper behind a PDF tab, which routing reads from the landing page because
 * the tab itself cannot be read. `null` for a landing-shaped URL too: that page
 * carries its own tags.
 */
export function pdfPaperSource(rawUrl: string | undefined): PdfPaperSource | null {
  const source = paperSource(rawUrl);
  if (source?.shape !== "pdf" || !source.pdfUrl) return null;
  return { ...source, shape: "pdf", pdfUrl: source.pdfUrl };
}

/** A user-facing name for the host, for the sentences that report a failure. */
export function paperHostName(host: PaperHost): string {
  switch (host) {
    case "arxiv":
      return "arXiv";
    case "openreview":
      return "OpenReview";
    case "acl-anthology":
      return "the ACL Anthology";
    case "pmlr":
      return "PMLR";
  }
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
