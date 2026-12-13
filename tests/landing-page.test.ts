import { describe, expect, test } from "bun:test";
import {
  abstractPageRead,
  citationSnapshotFromHtml,
  landingPageVerdict,
} from "../src/landing-page.js";
import {
  urlPaperSource,
  type LandingPageSource,
  type SourceResponse,
} from "../src/paper-source.js";

const NOW = "2026-12-01T00:00:00.000Z";

// Captured with curl on 2026-12-01 and trimmed: the citation tags as each host
// writes them (attribute order, quoting) and, for ACL and PMLR, the body
// abstract. Abstracts are cut short.
const ARXIV_HTML = `<!DOCTYPE html><html lang="en"><head>
<title>[1810.04805v2] BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding</title>
<meta name="citation_title" content="BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding" />
<meta name="citation_author" content="Devlin, Jacob" />
<meta name="citation_author" content="Chang, Ming-Wei" />
<meta name="citation_date" content="2018/10/11" />
<meta name="citation_online_date" content="2019/05/24" />
<meta name="citation_pdf_url" content="https://arxiv.org/pdf/1810.04805" />
<meta name="citation_arxiv_id" content="1810.04805" />
<meta name="citation_abstract" content="We introduce a new language representation model called BERT, which stands for Bidirectional Encoder Representations from Transformers." />
</head><body></body></html>`;

const ACL_HTML = `<!doctype html><html lang=en-us><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,shrink-to-fit=no"><title>BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding - ACL Anthology</title><meta content="BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding" name=citation_title><meta content="Jacob Devlin" name=citation_author><meta content="Ming-Wei Chang" name=citation_author><meta content="Proceedings of the 2019 Conference of the North American Chapter of the Association for Computational Linguistics: Human Language Technologies, Volume 1 (Long and Short Papers)" name=citation_conference_title><meta content="2019/6" name=citation_publication_date><meta content="https://aclanthology.org/N19-1423.pdf" name=citation_pdf_url><meta content="4171" name=citation_firstpage><meta content="4186" name=citation_lastpage><meta content="10.18653/v1/N19-1423" name=citation_doi><meta property="og:title" content="BERT"></head><body><div class="card bg-light mb-2 mb-lg-3"><div class="card-body acl-abstract"><h5 class=card-title>Abstract</h5><div class=acl-markup-paragraphs><p>We introduce a new language representation model called BERT, which stands for <i>Bidirectional</i> Encoder Representations from Transformers.</p></div></div></div><dl><dt>Anthology ID:</dt><dd>N19-1423</dd></dl></body></html>`;

const PMLR_HTML = `<!DOCTYPE html><html><head>
  <title>A Watermark for Large Language Models</title>
  <meta name="citation_publisher" content="PMLR"/>
  <meta name="citation_title" content="A Watermark for Large Language Models"/>
  <meta name="citation_abstract_html_url" content="https://proceedings.mlr.press/v202/kirchenbauer23a.html"/>
  <meta name="citation_pdf_url" content="https://proceedings.mlr.press/v202/kirchenbauer23a/kirchenbauer23a.pdf">
  <meta name="citation_author" content="John Kirchenbauer">
  <meta name="citation_publication_date" content="2023/07/03">
  <meta name="citation_conference_title" content="International Conference on Machine Learning"/>
</head><body>
  <h4>Abstract</h4>
  <div id="abstract" class="abstract">
    Potential harms of large language models can be mitigated by watermarking model output, i.e., embedding signals into generated text.
  </div>
  <h4>Cite this Paper</h4>
</body></html>`;

// Written by hand from the tag list a signed-in Chrome fetched on 2026-12-01:
// curl is served OpenReview's bot check instead.
const OPENREVIEW_HTML = `<!DOCTYPE html><html><head><title>Forum | OpenReview</title>
<meta name='citation_title' content='Gated Delta Networks: Improving Mamba2 with Delta Rule'/>
<meta content='Songlin Yang' name='citation_author'/>
<meta name="citation_author" content="Jan Kautz"/>
<meta name="citation_online_date" content="2025/01/22"/>
<meta name="citation_pdf_url" content="https://openreview.net/pdf?id=YicbFdNTTy"/>
<meta name="citation_abstract" content="Linear Transformers have gained attention as efficient alternatives to standard Transformers &amp; their &#8220;delta rule&#x201D;."/>
<meta name="citation_conference_title" content="The Thirteenth International Conference on Learning Representations"/>
</head><body><script>self.__next_f.push('<meta name="citation_title" content="decoy">')</script></body></html>`;

function source(url: string): LandingPageSource & { pdfUrl: string } {
  const found = urlPaperSource(url);
  if (found?.kind !== "landing-page") throw new Error(`${url} should resolve to a landing page`);
  return found;
}

function ok(finalUrl: string, text: string): SourceResponse {
  return { status: 200, finalUrl, mitigated: null, contentType: "text/html", text };
}

describe("citationSnapshotFromHtml", () => {
  test("reads arXiv's double-quoted tags in document order", () => {
    const snapshot = citationSnapshotFromHtml(ARXIV_HTML, "https://arxiv.org/abs/1810.04805v2");
    expect(snapshot.url).toBe("https://arxiv.org/abs/1810.04805v2");
    expect(snapshot.meta.filter(([name]) => name === "citation_author")).toEqual([
      ["citation_author", "Devlin, Jacob"],
      ["citation_author", "Chang, Ming-Wei"],
    ]);
    expect(snapshot.abstract).toBeUndefined();
  });

  test("reads ACL's bare names written after the content, and the body abstract", () => {
    const snapshot = citationSnapshotFromHtml(ACL_HTML, "https://aclanthology.org/N19-1423/");
    expect(snapshot.meta[0]).toEqual([
      "citation_title",
      "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
    ]);
    expect(snapshot.meta.some(([name]) => name === "og:title" || name === "viewport")).toBe(false);
    expect(snapshot.abstract).toBe(
      "We introduce a new language representation model called BERT, which stands for Bidirectional Encoder Representations from Transformers.",
    );
  });

  test("reads PMLR's body abstract", () => {
    const snapshot = citationSnapshotFromHtml(PMLR_HTML, "https://proceedings.mlr.press/x.html");
    expect(snapshot.abstract).toBe(
      "Potential harms of large language models can be mitigated by watermarking model output, i.e., embedding signals into generated text.",
    );
  });

  test("reads single quotes, decodes entities, and ignores tags inside scripts", () => {
    const snapshot = citationSnapshotFromHtml(OPENREVIEW_HTML, "https://openreview.net/forum?id=1");
    expect(snapshot.meta.filter(([name]) => name === "citation_title")).toEqual([
      ["citation_title", "Gated Delta Networks: Improving Mamba2 with Delta Rule"],
    ]);
    expect(snapshot.meta).toContainEqual(["citation_author", "Songlin Yang"]);
    expect(snapshot.meta).toContainEqual([
      "citation_abstract",
      "Linear Transformers have gained attention as efficient alternatives to standard Transformers & their “delta rule”.",
    ]);
  });

  test("an element only named like the abstract is not read as it", () => {
    const tags = `<meta name="citation_title" content="T">`;
    for (const decoy of [
      `<div data-id="abstract">Not it.</div>`,
      `<div id="abstract-toggle">Not it.</div>`,
      `<div class="acl-abstract-link">Not it.</div>`,
    ]) {
      expect(citationSnapshotFromHtml(tags + decoy, "https://x/").abstract).toBeUndefined();
    }
    expect(
      citationSnapshotFromHtml(`${tags}<div class=abstract id=abstract>It.</div>`, "https://x/")
        .abstract,
    ).toBe("It.");
  });

  test("a page without citation_title hands back no tags", () => {
    const html = `<meta name="citation_author" content="Someone"><meta name="description" content="x">`;
    expect(citationSnapshotFromHtml(html, "https://arxiv.org/abs/1")).toEqual({
      url: "https://arxiv.org/abs/1",
      meta: [],
    });
  });
});

describe("landingPageVerdict", () => {
  test("files arXiv's item at the abstract page with the tab's own PDF", () => {
    const paper = source("https://arxiv.org/pdf/1810.04805v2");
    const verdict = landingPageVerdict(
      paper,
      ok("https://arxiv.org/abs/1810.04805v2", ARXIV_HTML),
      NOW,
    );
    if (verdict.kind !== "citation") throw new Error(verdict.detail);
    expect(verdict.citation.pdfUrl).toBe("https://arxiv.org/pdf/1810.04805v2");
    expect(verdict.citation.item).toMatchObject({
      itemType: "preprint",
      title: "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
      url: "https://arxiv.org/abs/1810.04805v2",
      DOI: "10.48550/arXiv.1810.04805",
      archiveID: "arXiv:1810.04805",
      date: "2018-10-11",
    });
  });

  test("files OpenReview, ACL and PMLR papers as conference papers", () => {
    const pages: Array<[string, string, string]> = [
      [
        "https://openreview.net/pdf?id=YicbFdNTTy",
        "https://openreview.net/forum?id=YicbFdNTTy",
        OPENREVIEW_HTML,
      ],
      ["https://aclanthology.org/N19-1423.pdf", "https://aclanthology.org/N19-1423/", ACL_HTML],
      [
        "https://proceedings.mlr.press/v202/kirchenbauer23a/kirchenbauer23a.pdf",
        "https://proceedings.mlr.press/v202/kirchenbauer23a.html",
        PMLR_HTML,
      ],
    ];
    for (const [pdf, landing, html] of pages) {
      const verdict = landingPageVerdict(source(pdf), ok(landing, html), NOW);
      if (verdict.kind !== "citation") throw new Error(verdict.detail);
      expect(verdict.citation.item.itemType).toBe("conferencePaper");
      expect(verdict.citation.item.url).toBe(landing);
      expect(verdict.citation.item.abstractNote).toBeTruthy();
      expect(verdict.citation.pdfUrl).toBe(pdf);
    }
  });

  test("OpenReview's challenge redirect and interstitial are bot checks", () => {
    const openReview = source("https://openreview.net/pdf?id=YicbFdNTTy");
    for (const response of [
      ok("https://openreview.net/challenge?redirect=%2Fforum", "<title>Forum</title>"),
      ok(openReview.landingUrl, "<title>Verifying your browser</title>"),
    ]) {
      const verdict = landingPageVerdict(openReview, response, NOW);
      expect(verdict.kind).toBe("failed");
      if (verdict.kind === "failed") expect(verdict.detail).toContain("bot check");
    }
  });

  test("a page read cleanly without citation_title is not a paper", () => {
    const verdict = landingPageVerdict(
      source("https://arxiv.org/pdf/1810.04805"),
      ok("https://arxiv.org/abs/1810.04805", "<title>arXiv</title><p>Nothing here.</p>"),
      NOW,
    );
    expect(verdict.kind).toBe("not-a-paper");
  });
});

describe("abstractPageRead", () => {
  test("a PDF tab reads as its paper's abstract, marked as that (#95)", () => {
    const paper = source("https://arxiv.org/pdf/1810.04805v2");
    const verdict = landingPageVerdict(
      paper,
      ok("https://arxiv.org/abs/1810.04805v2", ARXIV_HTML),
      NOW,
    );
    if (verdict.kind !== "citation") throw new Error(verdict.detail);
    const read = abstractPageRead(verdict.citation.item, paper);
    expect(read.abstractPage).toBe("https://arxiv.org/abs/1810.04805v2");
    expect(read.title).toBe(
      "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
    );
    expect(read.author.startsWith("Jacob Devlin, Ming-Wei Chang")).toBe(true);
    expect(read.site).toBe("arXiv");
    expect(read.description).toBe(verdict.citation.item.abstractNote as string);
    expect(read.wordCount).toBeGreaterThan(0);
    expect(read.markdown).toContain("## Abstract");
    expect(read.markdown).toContain("not the paper's text");
  });

  test("an abstract page with no abstract says so rather than reading empty", () => {
    const read = abstractPageRead(
      { itemType: "preprint", title: "T", creators: [{ creatorType: "author", name: "Solo" }] },
      source("https://arxiv.org/pdf/1810.04805v2"),
    );
    expect(read.author).toBe("Solo");
    expect(read.wordCount).toBe(0);
    expect(read.markdown).toContain("gives no abstract");
  });
});
