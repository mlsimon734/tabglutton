import { describe, expect, test } from "bun:test";
import {
  BRIDGE_METHODS,
  BRIDGE_SIDECAR_METHODS,
  BridgeRequestError,
  DIGEST_LIMITS,
  parseDigestMirrorParams,
  parseDigestReportParams,
  speaksReadwise,
  toReadwiseItem,
  sanitizeDigestText,
  type DigestLineOutcome,
} from "../src/bridge-protocol.js";

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tabId: 1,
    url: "https://example.com/a",
    title: "A page",
    fate: "close",
    reason: "One line.",
    ...overrides,
  };
}

function refusal(raw: unknown): string {
  try {
    parseDigestReportParams(raw);
  } catch (err) {
    expect(err).toBeInstanceOf(BridgeRequestError);
    expect((err as BridgeRequestError).code).toBe("bad-request");
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("method lists", () => {
  test("digest_report is an agent tool, digest_mirror is sidecar-only", () => {
    expect(BRIDGE_METHODS).toContain("digest_report");
    expect(BRIDGE_METHODS as readonly string[]).not.toContain("digest_mirror");
    expect(BRIDGE_SIDECAR_METHODS).toContain("digest_mirror");
  });
});

describe("parseDigestReportParams", () => {
  test("accepts a minimal report and keeps only what it knows", () => {
    const parsed = parseDigestReportParams({ items: [item({ extra: "ignored" })] });
    expect(parsed).toEqual({
      items: [
        {
          tabId: 1,
          url: "https://example.com/a",
          title: "A page",
          fate: "close",
          reason: "One line.",
        },
      ],
    });
  });

  test("items must be 1..150", () => {
    expect(refusal({ items: [] })).toContain("items");
    const many = Array.from({ length: DIGEST_LIMITS.items }, (_, i) => item({ tabId: i }));
    expect(parseDigestReportParams({ items: many }).items).toHaveLength(150);
    expect(refusal({ items: [...many, item({ tabId: 999 })] })).toContain("limit is 150");
  });

  test("names the item index and field", () => {
    expect(refusal({ items: [item(), item({ tabId: 2, fate: "maybe" })] })).toContain(
      "items[1].fate",
    );
    expect(refusal({ items: [item({ tabId: 1.5 })] })).toContain("items[0].tabId");
  });

  test("a reason is one line for every fate, at N and N+1", () => {
    const at = (n: number) => "x".repeat(n);
    expect(() => parseDigestReportParams({ items: [item({ reason: at(240) })] })).not.toThrow();
    expect(refusal({ items: [item({ reason: at(241) })] })).toContain("limit is 240");
    expect(refusal({ items: [item({ fate: "track", reason: at(241) })] })).toContain("240");
  });

  test("other field caps at N and N+1", () => {
    const cases: Array<[string, number]> = [
      ["title", DIGEST_LIMITS.title],
      ["quote", DIGEST_LIMITS.quote],
      ["interest", DIGEST_LIMITS.interest],
    ];
    for (const [field, max] of cases) {
      expect(() =>
        parseDigestReportParams({ items: [item({ [field]: "y".repeat(max) })] }),
      ).not.toThrow();
      expect(refusal({ items: [item({ [field]: "y".repeat(max + 1) })] })).toContain(
        `items[0].${field}`,
      );
    }
    const longUrl = `https://example.com/${"p".repeat(DIGEST_LIMITS.url)}`;
    expect(refusal({ items: [item({ url: longUrl })] })).toContain("items[0].url");
  });

  test("url and link are http(s) only", () => {
    expect(refusal({ items: [item({ url: "javascript:alert(1)" })] })).toContain("http");
    expect(refusal({ items: [item({ url: "file:///etc/passwd" })] })).toContain("http");
    expect(refusal({ items: [item({ url: "not a url" })] })).toContain("not a URL");
    expect(refusal({ items: [item({ link: "data:text/html,hi" })] })).toContain("items[0].link");
    expect(
      parseDigestReportParams({ items: [item({ link: "http://example.org/x" })] }).items[0]?.link,
    ).toBe("http://example.org/x");
  });

  test("unreadable is required for could-not-read and refused elsewhere", () => {
    expect(refusal({ items: [item({ fate: "could-not-read" })] })).toContain("unreadable");
    expect(refusal({ items: [item({ fate: "could-not-read", unreadable: "nope" })] })).toContain(
      "unreadable",
    );
    expect(refusal({ items: [item({ unreadable: "thin" })] })).toContain(
      "only for fate could-not-read",
    );
    expect(
      parseDigestReportParams({
        items: [item({ fate: "could-not-read", unreadable: "pdf-viewer" })],
      }).items[0]?.unreadable,
    ).toBe("pdf-viewer");
  });

  test("the same page twice is fine; the same tab twice is not", () => {
    const parsed = parseDigestReportParams({
      items: [item({ tabId: 1 }), item({ tabId: 2 })],
    });
    expect(parsed.items).toHaveLength(2);
    expect(
      refusal({ items: [item({ tabId: 7 }), item({ tabId: 7, url: "https://b.test/" })] }),
    ).toContain("items[1].tabId repeats items[0].tabId");
  });

  test("strips controls, bidi characters, and newlines", () => {
    const parsed = parseDigestReportParams({
      items: [
        item({
          title: "  Evil‮gnp.exe\u0007 title ",
          reason: "line one\n\n## heading\r\n---\tend",
          quote: "a⁦b⁩c‏d",
        }),
      ],
    });
    const [only] = parsed.items;
    expect(only?.title).toBe("Evilgnp.exe title");
    expect(only?.reason).toBe("line one ## heading --- end");
    expect(only?.quote).toBe("abcd");
    // NEL is a C1 control, not JS whitespace: removed, not spaced.
    expect(sanitizeDigestText("a\u0085b")).toBe("ab");
    expect(sanitizeDigestText("a\u2028b")).toBe("a b");
  });

  test("an empty reason is refused", () => {
    expect(refusal({ items: [item({ reason: " \n " })] })).toContain("must not be empty");
  });

  test("the whole report is capped at 200 KB, with advice on how to split", () => {
    const fat = Array.from({ length: 140 }, (_, i) =>
      item({
        tabId: i,
        title: "t".repeat(300),
        quote: "q".repeat(300),
        reason: "r".repeat(240),
        filler: "f".repeat(1000),
      }),
    );
    expect(refusal({ items: fat })).toContain("several reports, each one honest group");
  });

  test("sitting is validated", () => {
    const parsed = parseDigestReportParams({
      items: [item()],
      sitting: { label: "Morning feeds", sources: ["X.com", "reddit.com"] },
    });
    expect(parsed.sitting).toEqual({ label: "Morning feeds", sources: ["x.com", "reddit.com"] });
    expect(refusal({ items: [item()], sitting: { sources: ["https://x.com/"] } })).toContain(
      "sitting.sources[0]",
    );
    expect(
      refusal({ items: [item()], sitting: { sources: Array.from({ length: 9 }, () => "a.b") } }),
    ).toContain("limit is 8");
    expect(refusal({ items: [item()], sitting: { label: "l".repeat(81) } })).toContain("80");
  });

  test("a model-supplied reporter passes through the parser, truncated (Gullet overwrites it)", () => {
    const parsed = parseDigestReportParams({
      items: [item()],
      reporter: { client: "c".repeat(100), gullet: 5, clientVersion: "1.0\n" },
    });
    expect(parsed.reporter).toEqual({ client: "c".repeat(60), clientVersion: "1.0" });
  });
});

describe("parseDigestMirrorParams", () => {
  const id = "0123456789abcdef0123456789abcdef";
  test("accepts the three states", () => {
    expect(parseDigestMirrorParams({ digestId: id, state: "written", file: "/v/D/x.md" })).toEqual({
      digestId: id,
      state: "written",
      file: "/v/D/x.md",
    });
    expect(parseDigestMirrorParams({ digestId: id, state: "failed", reason: "no vault" })).toEqual({
      digestId: id,
      state: "failed",
      reason: "no vault",
    });
    expect(parseDigestMirrorParams({ digestId: id, state: "off" })).toEqual({
      digestId: id,
      state: "off",
    });
  });
  test("refuses malformed input", () => {
    expect(() => parseDigestMirrorParams({ digestId: "x", state: "off" })).toThrow();
    expect(() => parseDigestMirrorParams({ digestId: id, state: "pending" })).toThrow();
    expect(() => parseDigestMirrorParams({ digestId: id, state: "written" })).toThrow();
    expect(() => parseDigestMirrorParams({ digestId: id })).toThrow("state or lines");
  });
  test("carries line outcomes, with or without the note's state", () => {
    const lines: DigestLineOutcome[] = [
      { index: 0, state: "written", file: "Routes/LLM evals.md", created: true },
      { index: 2, state: "failed", reason: "no-vault" },
    ];
    expect(parseDigestMirrorParams({ digestId: id, lines })).toEqual({ digestId: id, lines });
    expect(parseDigestMirrorParams({ digestId: id, state: "off", lines: [lines[1]] })).toEqual({
      digestId: id,
      state: "off",
      lines: [lines[1]],
    });
  });
  test("refuses a line outcome outside the closed set", () => {
    const bad = (line: unknown) => () => parseDigestMirrorParams({ digestId: id, lines: [line] });
    expect(bad({ index: 0, state: "failed", reason: "EACCES: /secret" })).toThrow("one of");
    expect(bad({ index: 0, state: "written" })).toThrow("file is required");
    expect(bad({ index: -1, state: "failed", reason: "off" })).toThrow("item index");
    expect(bad({ index: 0, state: "pending" })).toThrow();
  });
});

describe("route fates", () => {
  test("the old fate names are refused, naming the five", () => {
    for (const fate of ["worth-it", "file"]) {
      expect(refusal({ items: [item({ fate })] })).toBe(
        "items[0].fate must be one of track, read, note, close, could-not-read",
      );
    }
  });

  test("note needs a topic; try, due and savedTo belong to one fate each", () => {
    expect(refusal({ items: [item({ fate: "note" })] })).toContain("topic is required for note");
    const note = parseDigestReportParams({
      items: [item({ fate: "note", topic: "LLM evals", try: true })],
    }).items[0];
    expect(note).toMatchObject({ fate: "note", topic: "LLM evals", try: true });
    expect(
      parseDigestReportParams({ items: [item({ fate: "note", topic: "x", try: false })] }).items[0],
    ).not.toHaveProperty("try");
    expect(refusal({ items: [item({ try: true })] })).toContain("try is only for fate note");
    expect(refusal({ items: [item({ due: "2026-12-20" })] })).toContain(
      "due is only for fate track",
    );
    expect(refusal({ items: [item({ savedTo: "Bear" })] })).toContain(
      "savedTo is only for fate read",
    );
    expect(refusal({ items: [item({ fate: "read", savedTo: " " })] })).toContain(
      "must name the app",
    );
    expect(refusal({ items: [item({ fate: "readwise", readwise: "yes" })] })).toContain(
      "is now savedTo",
    );
  });

  test("a report from before 0.6.1 is read in today's words, and can be put back in its own", () => {
    const old = [
      item({ fate: "readwise", readwise: "saved" }),
      item({ tabId: 99, fate: "readwise" }),
      item({ tabId: 98, fate: "close" }),
    ];
    const { items } = parseDigestReportParams({ items: old });
    expect(items.map((i) => [i.fate, i.savedTo])).toEqual([
      ["read", "Readwise"],
      ["read", undefined],
      ["close", undefined],
    ]);
    // The id is a hash of these, so a report re-sent across the update keeps it.
    expect(items.map(toReadwiseItem)).toEqual(old);
    expect(old.map(speaksReadwise)).toEqual([true, true, false]);
  });

  test("an older extension is only told of a save to Readwise", () => {
    const sent = (savedTo?: string) =>
      toReadwiseItem({ fate: "read", ...(savedTo && { savedTo }) });
    expect(sent("Readwise Reader")).toEqual({ fate: "readwise", readwise: "saved" });
    expect(sent("Bear")).toEqual({ fate: "readwise" });
    expect(sent()).toEqual({ fate: "readwise" });
  });

  test("track takes a real ISO date", () => {
    const track = parseDigestReportParams({
      items: [item({ fate: "track", due: "2026-12-20", topic: "Applications" })],
    }).items[0];
    expect(track).toMatchObject({ fate: "track", due: "2026-12-20", topic: "Applications" });
    for (const due of ["2026-02-30", "20/12/2026", "2026-12-20T00:00", ""]) {
      expect(refusal({ items: [item({ fate: "track", due })] })).toContain("YYYY-MM-DD");
    }
  });

  test("a topic is a bare note name, refused rather than rewritten", () => {
    const ok = (topic: string) =>
      parseDigestReportParams({ items: [item({ topic })] }).items[0]?.topic;
    expect(ok("LLM evals")).toBe("LLM evals");
    expect(ok("t".repeat(DIGEST_LIMITS.topic))).toBe("t".repeat(DIGEST_LIMITS.topic));
    for (const topic of [
      "",
      "t".repeat(DIGEST_LIMITS.topic + 1),
      "../Secrets",
      "a/b",
      "a\\b",
      "[[Home]]",
      "#tag",
      "x^y",
      "a:b",
      ".hidden",
      "trailing.",
      " padded",
      "two  spaces",
      "new\nline",
      "con",
      "bidi\u202e",
    ]) {
      expect(refusal({ items: [item({ topic })] })).toContain("items[0].topic");
    }
  });

  test("the item cap says how to split a big sitting", () => {
    const many = Array.from({ length: DIGEST_LIMITS.items + 1 }, (_, i) => item({ tabId: i }));
    expect(refusal({ items: many })).toContain("one honest group of it");
  });
});
