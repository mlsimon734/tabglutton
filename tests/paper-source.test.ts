import { describe, expect, test } from "bun:test";
import {
  acmExportRequest,
  isPdfUrl,
  paperSource,
  sourceResponseFailure,
  tabExportSource,
  urlPaperSource,
  type SourceResponse,
} from "../src/paper-source.js";

describe("paperSource", () => {
  const cases: Array<[string, string, "pdf" | "landing", string, string | undefined]> = [
    // [url, host, shape, landingUrl, pdfUrl]
    [
      "https://arxiv.org/pdf/1810.04805",
      "arxiv",
      "pdf",
      "https://arxiv.org/abs/1810.04805",
      "https://arxiv.org/pdf/1810.04805",
    ],
    [
      "http://arxiv.org/pdf/1810.04805v2.pdf#page=3",
      "arxiv",
      "pdf",
      "https://arxiv.org/abs/1810.04805v2",
      "https://arxiv.org/pdf/1810.04805v2.pdf",
    ],
    // Old-style ids, whatever the subject class's case.
    [
      "https://arxiv.org/pdf/math.gt/0309136v1",
      "arxiv",
      "pdf",
      "https://arxiv.org/abs/math.gt/0309136v1",
      "https://arxiv.org/pdf/math.gt/0309136v1",
    ],
    [
      "https://www.arxiv.org/abs/2310.06825v3",
      "arxiv",
      "landing",
      "https://arxiv.org/abs/2310.06825v3",
      "https://arxiv.org/pdf/2310.06825v3",
    ],
    [
      "https://openreview.net/pdf?id=YicbFdNTTy",
      "openreview",
      "pdf",
      "https://openreview.net/forum?id=YicbFdNTTy",
      "https://openreview.net/pdf?id=YicbFdNTTy",
    ],
    [
      "https://openreview.net/forum?id=YicbFdNTTy&noteId=abc",
      "openreview",
      "landing",
      "https://openreview.net/forum?id=YicbFdNTTy",
      "https://openreview.net/pdf?id=YicbFdNTTy",
    ],
    [
      "https://aclanthology.org/N19-1423.pdf",
      "acl-anthology",
      "pdf",
      "https://aclanthology.org/N19-1423/",
      "https://aclanthology.org/N19-1423.pdf",
    ],
    [
      "https://aclanthology.org/2023.acl-long.1.pdf",
      "acl-anthology",
      "pdf",
      "https://aclanthology.org/2023.acl-long.1/",
      "https://aclanthology.org/2023.acl-long.1.pdf",
    ],
    [
      "https://aclanthology.org/2023.acl-long.1",
      "acl-anthology",
      "landing",
      "https://aclanthology.org/2023.acl-long.1/",
      "https://aclanthology.org/2023.acl-long.1.pdf",
    ],
    [
      "https://proceedings.mlr.press/v37/ioffe15.pdf",
      "pmlr",
      "pdf",
      "https://proceedings.mlr.press/v37/ioffe15.html",
      "https://proceedings.mlr.press/v37/ioffe15.pdf",
    ],
    [
      "http://proceedings.mlr.press/v202/kirchenbauer23a/kirchenbauer23a.pdf",
      "pmlr",
      "pdf",
      "https://proceedings.mlr.press/v202/kirchenbauer23a.html",
      "https://proceedings.mlr.press/v202/kirchenbauer23a/kirchenbauer23a.pdf",
    ],
    // PMLR's volumes disagree on where the PDF sits, so the page alone does not say.
    [
      "https://proceedings.mlr.press/v202/kirchenbauer23a.html",
      "pmlr",
      "landing",
      "https://proceedings.mlr.press/v202/kirchenbauer23a.html",
      undefined,
    ],
  ];

  for (const [url, host, shape, landingUrl, pdfUrl] of cases) {
    test(`${url} is ${host}'s ${shape}`, () => {
      expect(paperSource(url)).toEqual({
        kind: "landing-page",
        host,
        shape,
        landingUrl,
        ...(pdfUrl ? { pdfUrl } : {}),
      } as ReturnType<typeof paperSource>);
    });
  }

  test("anything else is not a known paper", () => {
    for (const url of [
      "",
      "not a url",
      "file:///Users/me/paper.pdf",
      "https://example.com/paper.pdf",
      "https://arxiv.org/list/cs.CL/recent",
      "https://arxiv.org/pdf/",
      "https://openreview.net/pdf",
      "https://openreview.net/group?id=ICLR.cc/2025/Conference",
      "https://aclanthology.org/events/acl-2023/",
      "https://proceedings.mlr.press/v202/kirchenbauer23a/kirchenbauer23a-supp.pdf",
      "https://proceedings.mlr.press/v37/ioffe15-supp.pdf",
      "https://proceedings.mlr.press/v202/",
      "https://evil.example/arxiv.org/pdf/1810.04805",
      "https://arxiv.org.evil.example/pdf/1810.04805",
    ]) {
      expect(paperSource(url)).toBeNull();
    }
  });
});

describe("ACM", () => {
  const doi = "10.1145/3544548.3581388";
  for (const path of [
    `/doi/${doi}`,
    `/doi/abs/${doi}`,
    `/doi/full/${doi}`,
    `/doi/fullHtml/${doi}`,
    `/doi/epdf/${doi}`,
    `/doi/pdf/${doi}`,
  ]) {
    test(`dl.acm.org${path} is ACM's, keyed by its DOI`, () => {
      expect(paperSource(`https://dl.acm.org${path}?download=true#sec-3`)).toEqual({
        kind: "citation-export",
        host: "acm",
        doi,
        landingUrl: `https://dl.acm.org/doi/${doi}`,
        pdfUrl: `https://dl.acm.org/doi/pdf/${doi}`,
      });
    });
  }

  test("takes any registrant, and an escaped slash", () => {
    expect(paperSource("https://dl.acm.org/doi/10.5555/3600270.3602532")).toMatchObject({
      doi: "10.5555/3600270.3602532",
    });
    expect(paperSource("https://dl.acm.org/doi/10.1145%2F3544548.3581388")).toMatchObject({
      doi: "10.1145/3544548.3581388",
    });
  });

  test("anything else on dl.acm.org is not a paper address", () => {
    for (const url of [
      "https://dl.acm.org/",
      "https://dl.acm.org/doi/",
      "https://dl.acm.org/doi/proceedings/10.1145/3544548",
      "https://dl.acm.org/doi/10.1145/<script>",
      // Dot segments the URL parser leaves escaped would leave `/doi/` once decoded.
      "https://dl.acm.org/doi/10.1145/..%2f..%2faction/logout",
      "https://dl.acm.org/doi/10.1145/.%2fx",
      "https://dl.acm.org/doi/10.1145%2f%2fx",
      "https://dl.acm.org/action/doSearch?AllField=llm",
      "https://dl.acm.org/profile/81100000000",
    ]) {
      expect(paperSource(url)).toBeNull();
    }
  });

  test("builds the export request from the DOI alone", () => {
    expect(acmExportRequest(doi)).toEqual({
      url: "https://dl.acm.org/action/exportCiteProcCitation",
      body: "dois=10.1145%2F3544548.3581388&targetFile=custom-bibtex&format=bibTex",
    });
  });
});

describe("urlPaperSource and tabExportSource", () => {
  test("only a landing-page host's PDF resolves from its URL; ACM is read through its tab", () => {
    const acm = "https://dl.acm.org/doi/10.1145/3544548.3581388";
    expect(urlPaperSource("https://arxiv.org/pdf/1810.04805")?.landingUrl).toBe(
      "https://arxiv.org/abs/1810.04805",
    );
    expect(urlPaperSource("https://arxiv.org/abs/1810.04805")).toBeNull();
    expect(urlPaperSource(acm)).toBeNull();
    expect(urlPaperSource(undefined)).toBeNull();
    expect(tabExportSource(acm)?.doi).toBe("10.1145/3544548.3581388");
    expect(tabExportSource("https://arxiv.org/pdf/1810.04805")).toBeNull();
  });
});

describe("sourceResponseFailure", () => {
  const openReview = paperSource("https://openreview.net/pdf?id=YicbFdNTTy");
  if (!openReview) throw new Error("should resolve");
  const answer = (patch: Partial<SourceResponse>): SourceResponse => ({
    status: 200,
    finalUrl: openReview.landingUrl,
    mitigated: null,
    contentType: "text/html",
    text: "",
    ...patch,
  });

  test("names the bot check, the status, or the redirect off the host", () => {
    expect(sourceResponseFailure(openReview, answer({}))).toBeNull();
    // Cloudflare answers its challenge with a 403, which is not the site refusing.
    expect(sourceResponseFailure(openReview, answer({ status: 403, mitigated: "challenge" }))).toBe(
      "bot-check",
    );
    expect(sourceResponseFailure(openReview, answer({ status: 404 }))).toEqual({ status: 404 });
    for (const finalUrl of ["https://login.example/sso", "http://openreview.net/forum", ""]) {
      expect(sourceResponseFailure(openReview, answer({ finalUrl }))).toBe("redirect");
    }
  });
});

describe("OpenReview's bot-check address", () => {
  const paper = {
    kind: "landing-page",
    host: "openreview",
    landingUrl: "https://openreview.net/forum?id=YicbFdNTTy",
    pdfUrl: "https://openreview.net/pdf?id=YicbFdNTTy",
  };

  test("resolves to the paper its redirect names, PDF or forum", () => {
    expect(
      urlPaperSource("https://openreview.net/challenge?redirect=%2Fpdf%3Fid%3DYicbFdNTTy"),
    ).toEqual({ ...paper, shape: "pdf" } as ReturnType<typeof urlPaperSource>);
    expect(
      urlPaperSource("https://openreview.net/challenge?redirect=%2Fforum%3Fid%3DYicbFdNTTy"),
    ).toEqual({ ...paper, shape: "landing" } as ReturnType<typeof urlPaperSource>);
    // Extra parameters on the redirect do not reach the attached PDF.
    expect(
      urlPaperSource(
        "https://openreview.net/challenge?redirect=%2Fpdf%3Fid%3DYicbFdNTTy%26download%3D1",
      )?.pdfUrl,
    ).toBe("https://openreview.net/pdf?id=YicbFdNTTy");
  });

  test("a loaded forum tab is still read from the tab", () => {
    expect(urlPaperSource("https://openreview.net/forum?id=YicbFdNTTy")).toBeNull();
  });

  test("a redirect off the site or at a page that is not a paper is not recognised", () => {
    for (const redirect of [
      "https://evil.example/pdf?id=YicbFdNTTy",
      "//evil.example/pdf?id=YicbFdNTTy",
      "/\\evil.example/pdf?id=YicbFdNTTy",
      "https://openreview.net/pdf?id=YicbFdNTTy",
      "pdf?id=YicbFdNTTy",
      "/group?id=ICLR.cc/2025/Conference",
      "/pdf",
      "/pdf?id=../../x",
      "",
    ]) {
      const url = `https://openreview.net/challenge?redirect=${encodeURIComponent(redirect)}`;
      expect(urlPaperSource(url)).toBeNull();
    }
    expect(urlPaperSource("https://openreview.net/challenge")).toBeNull();
    expect(
      urlPaperSource("https://evil.example/challenge?redirect=%2Fpdf%3Fid%3DYicbFdNTTy"),
    ).toBeNull();
  });
});

describe("isPdfUrl", () => {
  test("a .pdf path, or a paper host's PDF shape without one", () => {
    expect(isPdfUrl("https://example.com/files/Report.PDF")).toBe(true);
    expect(isPdfUrl("https://arxiv.org/pdf/2310.06825")).toBe(true);
    expect(isPdfUrl("https://openreview.net/pdf?id=abc123")).toBe(true);
    expect(isPdfUrl("https://dl.acm.org/doi/pdf/10.1145/3290605.3300233")).toBe(true);
  });

  test("an abstract page or an ordinary page is not", () => {
    expect(isPdfUrl("https://arxiv.org/abs/2310.06825")).toBe(false);
    expect(isPdfUrl("https://dl.acm.org/doi/10.1145/3290605.3300233")).toBe(false);
    expect(isPdfUrl("https://example.com/pdf-tools")).toBe(false);
    expect(isPdfUrl(undefined)).toBe(false);
  });
});
