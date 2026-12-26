import { describe, expect, test } from "bun:test";
import { identifierProbe, pdfAttachmentState, samePaper } from "../src/zotero-match.js";
import type { ZoteroItemData } from "../src/zotero-item.js";

function tab(fields: Partial<ZoteroItemData> = {}): ZoteroItemData {
  return {
    itemType: "preprint",
    title: "Attention Is All You Need",
    creators: [{ creatorType: "author", firstName: "Ashish", lastName: "Vaswani" }],
    ...fields,
  };
}

describe("samePaper()", () => {
  test("the same DOI, whatever its case or prefix", () => {
    const mine = tab({ DOI: "10.48550/arXiv.1706.03762" });
    expect(samePaper(mine, { DOI: "https://doi.org/10.48550/ARXIV.1706.03762" })).toBe("doi");
  });

  test("the same arXiv id across fields and versions", () => {
    const mine = tab({ DOI: "10.48550/arXiv.1706.03762", title: "Other" });
    expect(samePaper(mine, { archiveID: "arXiv:1706.03762v7", title: "x" })).toBe("arxiv");
  });

  // The measured case: the Connector saved the abstract page over http.
  test("the same URL under another scheme", () => {
    const mine = tab({ url: "https://arxiv.org/abs/1706.03762", title: "Other" });
    expect(samePaper(mine, { url: "http://arxiv.org/abs/1706.03762", title: "x" })).toBe("arxiv");
    const page = tab({ url: "https://www.example.org/paper/", title: "Other" });
    expect(samePaper(page, { url: "http://example.org/paper", title: "x" })).toBe("url");
  });

  test("the same title and first author, even across different DOIs", () => {
    const published = tab({ DOI: "10.5555/3295222.3295349" });
    const preprint = {
      DOI: "10.48550/arXiv.1706.03762",
      title: "Attention is all you need.",
      creators: [{ creatorType: "author", firstName: "A.", lastName: "Vaswani" }],
    };
    expect(samePaper(published, preprint)).toBe("title");
  });

  test("the same title with a different first author is another paper", () => {
    const other = { title: "Attention Is All You Need", creators: [{ lastName: "Smith" }] };
    expect(samePaper(tab(), other)).toBeNull();
  });

  test("a title alone never counts: both sides must name the same first author", () => {
    expect(samePaper(tab(), { title: "Attention is all you need", creators: [] })).toBeNull();
    expect(samePaper(tab({ creators: [] }), { title: "Attention is all you need" })).toBeNull();
  });

  test("two different publisher DOIs are two papers, whatever the title", () => {
    const mine = tab({ title: "Introduction", DOI: "10.1000/one" });
    const other = {
      title: "Introduction",
      DOI: "10.1000/two",
      creators: [{ lastName: "Vaswani" }],
    };
    expect(samePaper(mine, other)).toBeNull();
  });

  test("an item in the trash is not in the library", () => {
    const trashed = { DOI: "10.48550/arXiv.1706.03762", deleted: true };
    expect(samePaper(tab({ DOI: "10.48550/arXiv.1706.03762" }), trashed)).toBeNull();
  });

  test("a note or attachment is never the paper", () => {
    const DOI = "10.48550/arXiv.1706.03762";
    expect(samePaper(tab({ DOI }), { itemType: "note", DOI })).toBeNull();
  });
});

describe("identifierProbe()", () => {
  test("matches by DOI or address, never by title", () => {
    const item = { title: "Attention Is All You Need", url: "http://arxiv.org/abs/1706.03762" };
    expect(samePaper(identifierProbe({ url: "https://arxiv.org/abs/1706.03762v2" }), item)).toBe(
      "arxiv",
    );
    expect(samePaper(identifierProbe({ doi: "10.1000/other" }), item)).toBeNull();
  });
});

describe("pdfAttachmentState()", () => {
  const pdf = (fields: Record<string, unknown>) => ({
    key: "A",
    data: { itemType: "attachment", contentType: "application/pdf", ...fields },
  });

  test("a stored file with its MD5, or a linked file, is a PDF", () => {
    expect(pdfAttachmentState([pdf({ linkMode: "imported_url", md5: "abc" })])).toEqual({
      kind: "file",
    });
    expect(pdfAttachmentState([pdf({ linkMode: "linked_file" })])).toEqual({ kind: "file" });
  });

  test("a stored attachment with no MD5 has no local file, and is named so it can be filled", () => {
    expect(pdfAttachmentState([pdf({ linkMode: "imported_url", md5: null })])).toEqual({
      kind: "no-local-file",
      attachmentKey: "A",
    });
  });

  test("a link, a trashed file, or another type is no PDF", () => {
    expect(
      pdfAttachmentState([
        pdf({ linkMode: "linked_url" }),
        pdf({ linkMode: "linked_file", deleted: true }),
        {
          key: "H",
          data: {
            itemType: "attachment",
            contentType: "text/html",
            linkMode: "imported_url",
            md5: "x",
          },
        },
      ]),
    ).toEqual({ kind: "none" });
  });
});
