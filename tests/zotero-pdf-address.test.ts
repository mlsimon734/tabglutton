import { describe, expect, test } from "bun:test";
import type { LandingPageSource, SourceResponse } from "../src/paper-source.js";
import { pdfAddressFromLanding, pdfAddressPlan } from "../src/zotero-pdf-address.js";

describe("pdfAddressPlan()", () => {
  test("the item's URL on a known paper host gives its PDF", () => {
    expect(pdfAddressPlan({ url: "http://arxiv.org/abs/1706.03762" })).toEqual({
      kind: "address",
      url: "https://arxiv.org/pdf/1706.03762",
    });
  });

  test("an arXiv DOI gives its PDF when the URL does not; an ACM URL or DOI is refused", () => {
    expect(
      pdfAddressPlan({ url: "https://example.org/x", DOI: "10.48550/arXiv.1706.03762" }),
    ).toEqual({
      kind: "address",
      url: "https://arxiv.org/pdf/1706.03762",
    });
    const acm = [{ DOI: "10.1145/1.2" }, { url: "https://dl.acm.org/doi/10.1145/1.2" }];
    expect(acm.map((item) => pdfAddressPlan(item)?.kind)).toEqual(["acm", "acm"]);
  });

  test("a PMLR landing page is read for its PDF", () => {
    expect(pdfAddressPlan({ url: "https://proceedings.mlr.press/v37/ioffe15.html" })).toMatchObject(
      {
        kind: "landing-page",
        source: { host: "pmlr", landingUrl: "https://proceedings.mlr.press/v37/ioffe15.html" },
      },
    );
  });

  test("an item on any other host is not served, whatever its URL says", () => {
    expect(pdfAddressPlan({ url: "https://example.org/paper", DOI: "10.1000/x" })).toBeNull();
    expect(pdfAddressPlan({ url: "file:///tmp/x.pdf" })).toBeNull();
  });
});

describe("pdfAddressFromLanding()", () => {
  const source: LandingPageSource = {
    kind: "landing-page",
    host: "pmlr",
    shape: "landing",
    landingUrl: "https://proceedings.mlr.press/v37/ioffe15.html",
  };
  const page = (pdf: string, over: Partial<SourceResponse> = {}): SourceResponse => ({
    status: 200,
    finalUrl: source.landingUrl,
    mitigated: null,
    contentType: "text/html",
    text: `<html><head><meta name="citation_title" content="T"><meta name="citation_pdf_url" content="${pdf}"></head></html>`,
    ...over,
  });

  // PMLR writes `citation_pdf_url` as `http://` on its own host.
  test("reads the PDF the host's own page names on its own site, as https", () => {
    for (const pdf of ["ioffe15.pdf", "http://proceedings.mlr.press/v37/ioffe15.pdf"]) {
      expect(pdfAddressFromLanding(source, page(pdf))).toEqual({
        kind: "address",
        url: "https://proceedings.mlr.press/v37/ioffe15.pdf",
      });
    }
  });

  test("a PDF on another host, or a page that was a bot check, is refused", () => {
    expect(pdfAddressFromLanding(source, page("https://evil.example/x.pdf")).kind).toBe("failed");
    const challenged = page("ioffe15.pdf", { mitigated: "challenge" });
    expect(pdfAddressFromLanding(source, challenged).kind).toBe("failed");
  });
});
