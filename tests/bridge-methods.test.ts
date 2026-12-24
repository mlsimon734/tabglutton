import { afterEach, describe, expect, test } from "bun:test";
import {
  BridgeMethodRunner,
  isNoInjectionTargetError,
  type BridgeExtractResult,
  type BridgeMethodDeps,
} from "../src/bridge-methods.js";
import type { ClipPayload } from "../src/clip-format.js";
import { SETTLED_DOCUMENT_AGE_MS } from "../src/read-settle.js";

describe("isNoInjectionTargetError()", () => {
  test("recognizes Gecko's empty-result injection rejection", () => {
    expect(isNoInjectionTargetError("Missing host permission for the tab")).toBe(true);
    expect(isNoInjectionTargetError("Error: Missing host permission for the tab.")).toBe(true);
    // Gecko appends " or frames" unless the injection targeted frame 0 alone.
    expect(isNoInjectionTargetError("Missing host permission for the tab or frames")).toBe(true);
  });

  test("does not retry unrelated extraction or access failures", () => {
    expect(isNoInjectionTargetError("Cannot access contents of url")).toBe(false);
    expect(isNoInjectionTargetError("Defuddle could not parse this page")).toBe(false);
    expect(isNoInjectionTargetError(undefined)).toBe(false);
  });
});

describe("tab_read on a thin page", () => {
  const globals = globalThis as { browser?: unknown };
  const realBrowser = globals.browser;
  afterEach(() => {
    globals.browser = realBrowser;
  });

  /** One read of a document old enough that nothing is waited for. */
  function read(markdown: string): Promise<unknown> {
    globals.browser = {
      tabs: { get: async () => ({ id: 1, url: "https://example.com/post", discarded: false }) },
    };
    const payload = { title: "Post", url: "https://example.com/post", markdown } as ClipPayload;
    const reply: BridgeExtractResult = {
      ok: false,
      documentAgeMs: SETTLED_DOCUMENT_AGE_MS,
      guarded: {
        reason: "thin-content",
        chars: markdown.length,
        challengeSuspect: false,
        message: "thin",
        payload,
      },
    };
    const deps = {
      extract: async () => reply,
      recordRead: () => {},
    } as unknown as BridgeMethodDeps;
    return new BridgeMethodRunner(deps).run("tab_read", { tabId: 1 });
  }

  test("fails when all the page ever showed was a notice about JavaScript, and quotes it", async () => {
    await expect(
      read("## JavaScript is not available.\n\nPlease enable it."),
    ).rejects.toMatchObject({
      code: "extract-failed",
      message: expect.stringContaining("JavaScript is not available. Please enable it."),
    });
  });

  test("fails when the page has no text", async () => {
    await expect(read("")).rejects.toMatchObject({ code: "extract-failed" });
  });

  test("returns a page that is merely short, labelled", async () => {
    expect(await read("A short post.")).toMatchObject({
      markdown: "A short post.",
      thin: { chars: 13 },
    });
  });
});
