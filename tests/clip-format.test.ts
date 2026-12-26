import { describe, test, expect } from "bun:test";
import {
  CLIPBOARD_FALLBACK_CONTENT,
  markdownForClip,
  normalizeBaseFolder,
  obsidianClipRequest,
} from "../src/clip-format.js";
import type { FilePlatform } from "../src/path-segment.js";
import { BUILT_IN_RULES, type SiteRule } from "../src/site-rules.js";
import { githubRule, makePayload } from "./fixtures.js";

const socialRule = BUILT_IN_RULES.find((r) => r.id === "social-x") as SiteRule;

const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

describe("markdownForClip - frontmatter shape", () => {
  test("output starts with --- and contains closing --- before body", () => {
    const md = markdownForClip(makePayload());
    expect(md.startsWith("---\n")).toBe(true);
    const closingIdx = md.indexOf("\n---\n");
    expect(closingIdx).toBeGreaterThan(0);
    const body = md.slice(closingIdx + "\n---\n".length);
    expect(body).toBe("# Heading\n\nBody text.");
  });

  test("body content is trimmed", () => {
    const md = markdownForClip(makePayload({ markdown: "\n\n  body\n\n" }));
    expect(md.endsWith("body")).toBe(true);
  });

  test("title is emitted as a quoted text value", () => {
    const md = markdownForClip(makePayload({ title: "Hello" }));
    expect(md).toContain('title: "Hello"\n');
  });

  test("double quotes in text values are escaped", () => {
    const md = markdownForClip(makePayload({ title: 'A "quoted" word', description: 'say "hi"' }));
    expect(md).toContain('title: "A \\"quoted\\" word"\n');
    expect(md).toContain('description: "say \\"hi\\""\n');
  });

  test("tags is always present as multitext with `clippings`", () => {
    const md = markdownForClip(makePayload());
    expect(md).toMatch(/tags:\n  - "clippings"\n/);
  });
});

describe("markdownForClip - source field", () => {
  test("emits the URL as the source", () => {
    const md = markdownForClip(makePayload({ url: "https://example.com/x" }));
    expect(md).toContain('source: "https://example.com/x"\n');
  });

  test("strips a trailing #:~:text= fragment from the source URL", () => {
    const md = markdownForClip(makePayload({ url: "https://example.com/x#:~:text=hello%20world" }));
    expect(md).toContain('source: "https://example.com/x"\n');
    expect(md).not.toContain("text=");
  });
});

describe("markdownForClip - author field", () => {
  test("wraps single author in [[wikilink]]", () => {
    const md = markdownForClip(makePayload({ author: "Ada Lovelace" }));
    expect(md).toMatch(/author:\n  - "\[\[Ada Lovelace\]\]"\n/);
  });

  test("splits CSV authors and wraps each", () => {
    const md = markdownForClip(makePayload({ author: "Ada Lovelace, Alan Turing" }));
    expect(md).toContain('  - "[[Ada Lovelace]]"\n');
    expect(md).toContain('  - "[[Alan Turing]]"\n');
  });

  test("empty author emits an empty multitext block", () => {
    const md = markdownForClip(makePayload({ author: "" }));
    expect(md).toMatch(/author:\n(?!  - )/);
  });
});

describe("markdownForClip - published field", () => {
  test("emits date when present", () => {
    const md = markdownForClip(makePayload({ published: "2026-01-15" }));
    expect(md).toContain("published: 2026-01-15\n");
  });

  test("takes only the part before the first comma", () => {
    const md = markdownForClip(makePayload({ published: "2026-01-15, draft" }));
    expect(md).toContain("published: 2026-01-15\n");
  });

  test("empty published produces a bare key", () => {
    const md = markdownForClip(makePayload({ published: "" }));
    expect(md).toMatch(/published:\n/);
  });
});

describe("markdownForClip - created timestamp", () => {
  test("emits an ISO timestamp with timezone offset", () => {
    const md = markdownForClip(makePayload());
    const match = md.match(/created: ([^\n]+)\n/);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(ISO_OFFSET_RE);
  });
});

describe("obsidianClipRequest - legacy-uri mode", () => {
  test("uses Clippings/<title> as the file path", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Hello" }),
      "",
      "body",
      null,
      "legacy-uri",
    );
    expect(url).toContain("file=Clippings%2FHello");
  });

  test("encodes spaces and special chars in the file component", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Hello World & Co" }),
      "",
      "body",
      null,
      "legacy-uri",
    );
    expect(url).toContain("file=Clippings%2FHello%20World%20%26%20Co");
  });

  test("falls back to URL when title is empty", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "", url: "https://example.com/a" }),
      "",
      "body",
      null,
      "legacy-uri",
    );
    expect(url).toContain("file=Clippings%2F");
    expect(url).toContain("example.com");
  });

  test("includes vault only when non-empty", () => {
    const withVault = obsidianClipRequest(makePayload(), "MyVault", "body", null, "legacy-uri");
    expect(withVault.url).toContain("&vault=MyVault");
    const withoutVault = obsidianClipRequest(makePayload(), "", "body", null, "legacy-uri");
    expect(withoutVault.url).not.toContain("&vault=");
  });

  test("URL starts with obsidian://new?file= and ends with &content=...", () => {
    const { url } = obsidianClipRequest(makePayload(), "v", "hello", null, "legacy-uri");
    expect(url.startsWith("obsidian://new?file=")).toBe(true);
    expect(url).toContain("&content=hello");
  });

  test("does NOT include the &clipboard flag", () => {
    const { url } = obsidianClipRequest(makePayload(), "v", "hello", null, "legacy-uri");
    expect(url).not.toContain("&clipboard");
  });

  test("clipboard payload is null", () => {
    const { clipboard } = obsidianClipRequest(makePayload(), "v", "hello", null, "legacy-uri");
    expect(clipboard).toBeNull();
  });

  test("vault name is URL-encoded", () => {
    const { url } = obsidianClipRequest(makePayload(), "My Vault", "body", null, "legacy-uri");
    expect(url).toContain("&vault=My%20Vault");
  });

  test("content is URL-encoded (newlines, ampersands)", () => {
    const { url } = obsidianClipRequest(makePayload(), "", "line1\nline2&more", null, "legacy-uri");
    expect(url).toContain("content=line1%0Aline2%26more");
  });
});

describe("obsidianClipRequest - clipboard mode", () => {
  test("URL includes the &clipboard flag", () => {
    const { url } = obsidianClipRequest(makePayload(), "v", "hello", null, "clipboard");
    expect(url).toContain("&clipboard");
  });

  test("URL's &content= carries only the fallback string, not the real markdown", () => {
    const realContent = "real markdown body that should NOT appear in the URL";
    const { url } = obsidianClipRequest(makePayload(), "v", realContent, null, "clipboard");
    expect(url).toContain(`&content=${encodeURIComponent(CLIPBOARD_FALLBACK_CONTENT)}`);
    expect(url).not.toContain(encodeURIComponent(realContent));
  });

  test("clipboard payload equals the full content", () => {
    const realContent = "# Heading\n\nFull body with & special chars.";
    const { clipboard } = obsidianClipRequest(makePayload(), "v", realContent, null, "clipboard");
    expect(clipboard).toBe(realContent);
  });

  test("file path and vault are encoded the same as in legacy mode", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Hello World" }),
      "My Vault",
      "body",
      null,
      "clipboard",
    );
    expect(url).toContain("file=Clippings%2FHello%20World");
    expect(url).toContain("&vault=My%20Vault");
  });

  test("&clipboard appears before &content= so Obsidian sees the flag", () => {
    const { url } = obsidianClipRequest(makePayload(), "", "body", null, "clipboard");
    const clipboardIdx = url.indexOf("&clipboard");
    const contentIdx = url.indexOf("&content=");
    expect(clipboardIdx).toBeGreaterThan(0);
    expect(contentIdx).toBeGreaterThan(clipboardIdx);
  });
});

describe("obsidianClipRequest - site rule subfolder routing", () => {
  test("places file under Clippings/<subfolder>/ when a rule is provided", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Repo Readme" }),
      "",
      "body",
      githubRule,
      "legacy-uri",
    );
    expect(url).toContain("file=Clippings%2FGitHub%2FRepo%20Readme");
  });

  test("uses the social-x rule's subfolder for x.com/twitter clips", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Thread" }),
      "",
      "body",
      socialRule,
      "legacy-uri",
    );
    expect(url).toContain("file=Clippings%2FSocial%2FThread");
  });
});

describe("normalizeBaseFolder", () => {
  test("returns 'Clippings' for empty / whitespace-only input", () => {
    expect(normalizeBaseFolder("")).toBe("Clippings");
    expect(normalizeBaseFolder("   ")).toBe("Clippings");
    expect(normalizeBaseFolder("\t \n")).toBe("Clippings");
  });

  test("strips leading and trailing slashes", () => {
    expect(normalizeBaseFolder("/Inbox/")).toBe("Inbox");
    expect(normalizeBaseFolder("///Inbox///")).toBe("Inbox");
  });

  test("collapses runs of internal slashes", () => {
    expect(normalizeBaseFolder("Inbox//Web")).toBe("Inbox/Web");
    expect(normalizeBaseFolder("a///b////c")).toBe("a/b/c");
  });

  test("trims outer whitespace before normalizing", () => {
    expect(normalizeBaseFolder("  /Inbox/Web/  ")).toBe("Inbox/Web");
  });

  test("an input of just slashes collapses to the default", () => {
    expect(normalizeBaseFolder("///")).toBe("Clippings");
  });
});

describe("obsidianClipRequest - custom base folder", () => {
  test("custom base folder rebases the file path (no rule)", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Note" }),
      "",
      "body",
      null,
      "legacy-uri",
      "Inbox",
    );
    expect(url).toContain("file=Inbox%2FNote");
    expect(url).not.toContain("Clippings");
  });

  test("custom base folder composes with site rules", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Repo Readme" }),
      "",
      "body",
      githubRule,
      "legacy-uri",
      "Inbox",
    );
    expect(url).toContain("file=Inbox%2FGitHub%2FRepo%20Readme");
  });

  test("whitespace and stray slashes are normalized", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Note" }),
      "",
      "body",
      null,
      "legacy-uri",
      "  /Inbox//Web/  ",
    );
    expect(url).toContain("file=Inbox%2FWeb%2FNote");
  });

  test("custom base folder also applies in clipboard mode", () => {
    const { url } = obsidianClipRequest(
      makePayload({ title: "Repo Readme" }),
      "",
      "body",
      githubRule,
      "clipboard",
      "Inbox",
    );
    expect(url).toContain("file=Inbox%2FGitHub%2FRepo%20Readme");
  });
});

describe("obsidianClipRequest - sanitizeFileName per platform", () => {
  function nameOn(title: string, platform: FilePlatform): string {
    const { url } = obsidianClipRequest(
      makePayload({ title }),
      "",
      "x",
      null,
      "legacy-uri",
      "Clippings",
      platform,
    );
    return decodeURIComponent(url.match(/file=([^&]+)/)![1]!).replace(/^Clippings\//, "");
  }

  test("Obsidian's own reserved characters go on every platform", () => {
    for (const platform of ["win", "mac", "other"] as const) {
      expect(nameOn("a#b|c^d[e]f", platform)).toBe("abcdef");
    }
  });

  test("/ and : go on every platform", () => {
    for (const platform of ["win", "mac", "other"] as const) {
      expect(nameOn("a/b:c", platform)).toBe("abc");
    }
  });

  test("Windows strips the characters Windows rejects", () => {
    expect(nameOn(`a<b>c"d\\e?f*g`, "win")).toBe("abcdefg");
  });

  test("macOS keeps them, matching Obsidian Web Clipper", () => {
    expect(nameOn(`a<b>c"d\\e?f*g`, "mac")).toBe(`a<b>c"d\\e?f*g`);
  });

  test("Linux and the rest get the Windows set, for vaults that sync", () => {
    expect(nameOn(`a<b>c"d\\e?f*g`, "other")).toBe("abcdefg");
  });

  test("Windows rewrites reserved DOS device names", () => {
    expect(nameOn("CON", "win")).toBe("_CON");
    expect(nameOn("nul.txt", "win")).toBe("_nul.txt");
    expect(nameOn("com3", "win")).toBe("_com3");
    // Only the whole name is reserved; a prefix is not.
    expect(nameOn("Console tricks", "win")).toBe("Console tricks");
    expect(nameOn("CON", "mac")).toBe("CON");
  });

  test("Windows trims trailing dots, which it silently drops on write", () => {
    // Obsidian appends ".md", so the note would be looked up as "Markdown..md"
    // and written as "Markdown.md".
    expect(nameOn("Markdown.", "win")).toBe("Markdown");
    expect(nameOn("Markdown.", "mac")).toBe("Markdown.");
  });

  test("Windows trims a dot or space exposed by truncation", () => {
    expect(nameOn(`${"a".repeat(244)}.tail`, "win")).toBe("a".repeat(244));
    expect(nameOn(`${"a".repeat(244)} tail`, "win")).toBe("a".repeat(244));
  });

  test("a title that sanitizes away still falls back to Untitled", () => {
    expect(nameOn(`<>"?*`, "win")).toBe("Untitled");
  });

  test("control characters and leading dots go on every platform", () => {
    expect(nameOn("a\x00b\x1fc", "mac")).toBe("abc");
    expect(nameOn("...hidden", "mac")).toBe("hidden");
  });

  test("a blank or all-stripped title is Untitled, and a long one is capped at 245", () => {
    expect(nameOn("   ", "mac")).toBe("Untitled");
    expect(nameOn("###|||", "mac")).toBe("Untitled");
    expect(nameOn("a".repeat(500), "mac")).toHaveLength(245);
  });
});
