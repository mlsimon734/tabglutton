import { describe, expect, test } from "bun:test";
import { paperSource, pdfPaperSource } from "../src/paper-source.js";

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

describe("pdfPaperSource", () => {
  test("answers only for the PDF shape", () => {
    expect(pdfPaperSource("https://arxiv.org/pdf/1810.04805")?.landingUrl).toBe(
      "https://arxiv.org/abs/1810.04805",
    );
    expect(pdfPaperSource("https://arxiv.org/abs/1810.04805")).toBeNull();
    expect(pdfPaperSource(undefined)).toBeNull();
  });
});
