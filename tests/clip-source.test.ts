// The one line of format shared across the extension/sidecar boundary.
//
// Gullet attributes a clip to the note that recorded its URL, which means it
// parses the `source` property `markdownForClip` writes. It cannot import this
// module — clip-format's import graph reaches browser-typed code and Gullet's
// tsconfig has no DOM — so the coupling is pinned from this side, where the
// format lives. `noteOwnership` degrades to freshness-only if these ever drift,
// so a break here is a lost defence rather than a wrong answer, and this test is
// how it stops being silent.

import { describe, expect, test } from "bun:test";
import { markdownForClip, type ClipPayload } from "../src/clip-format.js";
import { clipContentHash } from "../src/clip-hash.js";
import { noteSourceUrl } from "../gullet/src/clip-verify.js";

function payload(overrides: Partial<ClipPayload> = {}): ClipPayload {
  return {
    title: "A Post",
    url: "https://example.com/post",
    author: "",
    published: "",
    description: "",
    site: "Example",
    wordCount: 10,
    markdown: "Body.",
    ...overrides,
  };
}

describe("frontmatter source, as Gullet reads it", () => {
  test("round-trips the clipped page's URL", () => {
    expect(noteSourceUrl(markdownForClip(payload()))).toBe("https://example.com/post");
  });

  test("round-trips a URL carrying quotes and other escapables", () => {
    const url = 'https://example.com/search?q="quoted"&x=\\';
    expect(noteSourceUrl(markdownForClip(payload({ url })))).toBe(url);
  });

  // The strip Gullet mirrors: a text fragment addresses a position, not a page.
  test("records a text-fragment URL without the fragment", () => {
    const note = markdownForClip(payload({ url: "https://example.com/post#:~:text=some%20words" }));
    expect(noteSourceUrl(note)).toBe("https://example.com/post");
  });

  // A title with a quote in it must not truncate the frontmatter and take the
  // source line with it.
  test("survives a title that itself contains quotes", () => {
    const note = markdownForClip(payload({ title: 'The "Best" Post' }));
    expect(noteSourceUrl(note)).toBe("https://example.com/post");
  });
});

/**
 * An installed extension and Gullet can be different versions, so the digest
 * itself is the contract. A changed encoding, algorithm or format would report
 * every clip as unconfirmed.
 */
describe("content hash, across the extension/sidecar boundary", () => {
  test("is the hex SHA-256 of the text as UTF-8", async () => {
    expect(await clipContentHash("Ünïcödé — 🐊 “smart” quotes\n")).toBe(
      "2d7c8baec1cf2a242d1ed6c94639f31e6d1eabefff3fde7a21c48d6c52ad84d0",
    );
  });

  // The Windows clipboard route: the extension hashes the LF text it composed,
  // but plain text crosses the OS clipboard as CF_UNICODETEXT with CRLF, so the
  // note Obsidian writes has endings the extension never produced. Unnormalized,
  // that is every clip on Windows reported as `mismatched` with its close undone.
  test("a CRLF note on disk still hashes to the LF clip that produced it", async () => {
    const note = markdownForClip(payload({ markdown: "First line.\n\nSecond line." }));
    const asWindowsWroteIt = note.replaceAll("\n", "\r\n");
    expect(asWindowsWroteIt).not.toBe(note);
    expect(await clipContentHash(asWindowsWroteIt)).toBe(await clipContentHash(note));
  });

  // The weakening stops there: line endings are transport, anything else is not.
  test("still tells two clips apart by their text", async () => {
    const a = markdownForClip(payload({ markdown: "Body." }));
    const b = markdownForClip(payload({ markdown: "Body!" }));
    expect(await clipContentHash(a)).not.toBe(await clipContentHash(b));
  });
});
