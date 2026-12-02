import { describe, expect, test } from "bun:test";
import { bytesFromBase64, citationExportVerdict, parsePageAnswer } from "../src/citation-export.js";
import { citationFromCsl } from "../src/csl-item.js";
import {
  paperSource,
  type CitationExportSource,
  type SourceResponse,
} from "../src/paper-source.js";

const NOW = "2026-12-01T00:00:00.000Z";
const DOI = "10.1145/3544548.3581388";

// Written by hand from the export a signed-in Chrome fetched on 2026-12-01:
// every key and the values quoted in the measurement, the abstract cut short.
// From outside the browser the endpoint answers Cloudflare's bot check.
const CHI_ITEM = {
  id: DOI,
  type: "PAPER_CONFERENCE",
  author: [
    { family: "Zamfirescu-Pereira", given: "J.D." },
    { family: "Wong", given: "Richmond Y." },
    { literal: "The Prompting Collective" },
  ],
  accessed: { "date-parts": [[2026, 12, 1]] },
  issued: { "date-parts": [[2023, 4, 19]] },
  "original-date": { "date-parts": [[2023, 4, 19]] },
  abstract:
    "Pre-trained large language models (“LLMs”) like GPT-3 can engage in fluent, multi-turn instruction-taking out-of-the-box.",
  "call-number": "437",
  "collection-number": "437",
  "collection-title": "CHI '23",
  "container-title": "Proceedings of the 2023 CHI Conference on Human Factors in Computing Systems",
  DOI,
  "event-place": "Hamburg, Germany",
  ISBN: "9781450394215",
  keyword: "design tools, end-users, language models",
  number: "437",
  "number-of-pages": "21",
  page: "1–21",
  publisher: "Association for Computing Machinery",
  "publisher-place": "New York, NY, USA",
  title: "Why Johnny Can’t Prompt: How Non-AI Experts Try (and Fail) to Design LLM Prompts",
  URL: "https://doi.org/10.1145/3544548.3581388",
};

function exportBody(items: unknown[]): string {
  return JSON.stringify({
    exportedDoiLength: items.length,
    fileName: "acm_3544548.3581388",
    style: "custom-bibtex",
    suffix: "bib",
    locale: "en-US",
    contentType: "Application/x-bibtex",
    items,
  });
}

function acm(url = `https://dl.acm.org/doi/pdf/${DOI}`): CitationExportSource {
  const found = paperSource(url);
  if (found?.kind !== "citation-export") throw new Error(`${url} should resolve to ACM`);
  return found;
}

function answer(text: string, overrides: Partial<SourceResponse> = {}): SourceResponse {
  return {
    status: 200,
    finalUrl: "https://dl.acm.org/action/exportCiteProcCitation",
    mitigated: null,
    contentType: "application/json",
    text,
    ...overrides,
  };
}

const URLS = { url: `https://dl.acm.org/doi/${DOI}`, pdfUrl: `https://dl.acm.org/doi/pdf/${DOI}` };

describe("citationFromCsl", () => {
  test("maps ACM's conference paper", () => {
    expect(citationFromCsl(CHI_ITEM, URLS, NOW)).toEqual({
      item: {
        itemType: "conferencePaper",
        title: "Why Johnny Can’t Prompt: How Non-AI Experts Try (and Fail) to Design LLM Prompts",
        creators: [
          { creatorType: "author", firstName: "J.D.", lastName: "Zamfirescu-Pereira" },
          { creatorType: "author", firstName: "Richmond Y.", lastName: "Wong" },
          { creatorType: "author", name: "The Prompting Collective" },
        ],
        url: `https://dl.acm.org/doi/${DOI}`,
        accessDate: NOW,
        date: "2023-04-19",
        DOI,
        abstractNote: CHI_ITEM.abstract,
        publisher: "Association for Computing Machinery",
        place: "New York, NY, USA",
        pages: "1-21",
        proceedingsTitle:
          "Proceedings of the 2023 CHI Conference on Human Factors in Computing Systems",
        series: "CHI '23",
        ISBN: "9781450394215",
        tags: [{ tag: "design tools" }, { tag: "end-users" }, { tag: "language models" }],
      },
      pdfUrl: `https://dl.acm.org/doi/pdf/${DOI}`,
    });
  });

  test("maps a journal article, with numbers where strings were expected", () => {
    const citation = citationFromCsl(
      {
        type: "ARTICLE",
        title: "A Journal Paper",
        "container-title": "Communications of the ACM",
        "container-title-short": "Commun. ACM",
        volume: 66,
        number: "7",
        ISSN: "0001-0782",
        page: "80–89",
        issued: { "date-parts": [["2023", "6"]] },
      },
      URLS,
      NOW,
    );
    expect(citation?.item).toMatchObject({
      itemType: "journalArticle",
      publicationTitle: "Communications of the ACM",
      journalAbbreviation: "Commun. ACM",
      volume: "66",
      issue: "7",
      ISSN: "0001-0782",
      pages: "80-89",
      date: "2023-06",
    });
  });

  test("files any other type as a document, and refuses junk", () => {
    expect(citationFromCsl({ type: "BOOK", title: "A Book" }, URLS, NOW)?.item.itemType).toBe(
      "document",
    );
    expect(citationFromCsl({ type: "PAPER_CONFERENCE" }, URLS, NOW)).toBeNull();
    expect(citationFromCsl("a string", URLS, NOW)).toBeNull();
    expect(citationFromCsl([CHI_ITEM], URLS, NOW)).toBeNull();
    const odd = citationFromCsl(
      { title: "T", author: ["Not a name", { given: "Only Given" }, null], issued: "2023" },
      URLS,
      NOW,
    );
    expect(odd?.item.creators).toEqual([{ creatorType: "author", name: "Only Given" }]);
    expect(odd?.item.date).toBeUndefined();
  });

  test("reads date parts in order and stops at the first one out of range", () => {
    const cases: Array<[unknown[], string | undefined]> = [
      [[2023, 4, 19], "2023-04-19"],
      [["2023", "6"], "2023-06"],
      [[2023, 0, 19], "2023"],
      [[2023, "x", 19], "2023"],
      [[2023, 13, 1], "2023"],
      [[2023, 4, 32], "2023-04"],
      [[0, 4, 19], undefined],
    ];
    for (const [parts, date] of cases) {
      const citation = citationFromCsl(
        { title: "T", issued: { "date-parts": [parts] } },
        URLS,
        NOW,
      );
      expect(citation?.item.date).toBe(date);
    }
  });

  test("caps what the site wrote", () => {
    const citation = citationFromCsl(
      { title: "x".repeat(5000), publisher: "p".repeat(5000), abstract: "a".repeat(50_000) },
      URLS,
      NOW,
    );
    expect(citation?.item.title).toHaveLength(1000);
    expect(citation?.item.publisher).toHaveLength(500);
    expect(citation?.item.abstractNote).toHaveLength(20_000);
  });
});

describe("citationExportVerdict", () => {
  test("files the item exported for the tab's DOI, with ACM's own URL and PDF", () => {
    const verdict = citationExportVerdict(
      acm(`https://dl.acm.org/doi/abs/${DOI}`),
      answer(
        exportBody([{ "10.1145/other": { title: "Not this" } }, { [DOI.toUpperCase()]: CHI_ITEM }]),
      ),
      NOW,
    );
    if (verdict.kind !== "citation") throw new Error(verdict.detail);
    expect(verdict.citation.item.title).toBe(CHI_ITEM.title);
    expect(verdict.citation.item.url).toBe(`https://dl.acm.org/doi/${DOI}`);
    expect(verdict.citation.pdfUrl).toBe(`https://dl.acm.org/doi/pdf/${DOI}`);
  });

  test("an HTML answer where JSON was asked for is a bot check the tab must finish", () => {
    for (const response of [
      answer("<!DOCTYPE html><title>Just a moment...</title>", { contentType: "text/html" }),
      answer("  <html></html>", { contentType: null }),
    ]) {
      expect(citationExportVerdict(acm(), response, NOW)).toEqual({
        kind: "failed",
        detail:
          "ACM Digital Library answered with a bot check instead of this paper's citation data, so Tabglutton could not read it and left the tab open. Reload the paper's page in this tab, finish any check it shows, then clip the tab again.",
      });
    }
  });

  test("an export without this DOI is not a paper; one that is not JSON fails", () => {
    const missing = answer(exportBody([{ "10.1145/other": CHI_ITEM }]));
    expect(citationExportVerdict(acm(), missing, NOW).kind).toBe("not-a-paper");
    expect(citationExportVerdict(acm(), answer("{ truncated"), NOW).kind).toBe("failed");
  });
});

describe("what the tab hands back", () => {
  test("parsePageAnswer keeps the four shapes and caps the text", () => {
    expect(
      parsePageAnswer(
        {
          kind: "response",
          status: 200,
          finalUrl: "https://dl.acm.org/x",
          mitigated: 5,
          text: "abcdef",
        },
        3,
      ),
    ).toEqual({
      kind: "response",
      response: {
        status: 200,
        finalUrl: "https://dl.acm.org/x",
        mitigated: null,
        contentType: null,
        text: "abc",
      },
    });
    expect(parsePageAnswer({ kind: "elsewhere" }, 3)).toEqual({ kind: "elsewhere" });
    expect(parsePageAnswer({ kind: "error", name: "TimeoutError", message: "x" }, 3)).toEqual({
      kind: "error",
      timedOut: true,
    });
    for (const junk of [null, "x", { kind: "response", status: "200" }, { kind: "other" }]) {
      expect(parsePageAnswer(junk, 3)).toBeNull();
    }
  });

  test("bytesFromBase64 decodes base64 and nothing else", () => {
    expect(bytesFromBase64(btoa("%PDF-1.7"))).toEqual(new TextEncoder().encode("%PDF-1.7"));
    expect(bytesFromBase64("")).toEqual(new Uint8Array(0));
    expect(bytesFromBase64("not base64!")).toBeNull();
    expect(bytesFromBase64("abc")).toBeNull();
  });
});
