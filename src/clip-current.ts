// `browser` is global: native on Firefox; on Chrome the bundle entry loads the
// webextension-polyfill global first (see writePolyfillGlobal in build.ts). A
// bare "webextension-polyfill" import here would not set the global anyway.
import Defuddle from "defuddle/full";
import type { DefuddleResponse } from "defuddle/full";
import type { ClipPayload } from "./clip-format.js";
import { pageExtras, type PageSignals } from "./page-extras.js";

interface ClipResultMessage {
  type: "clip-current-result";
  requestId: string | undefined;
  ok: boolean;
  payload?: ClipPayload;
  error?: string;
  /** How long this document has had to render; see `src/read-settle.ts`. */
  documentAgeMs?: number;
}

declare global {
  interface Window {
    __tabDedupClipRequestId?: string;
  }
}

function htmlDocumentSnapshot(): Document {
  const html = `<!doctype html>${document.documentElement.outerHTML}`;
  const snapshot = new DOMParser().parseFromString(html, "text/html");
  removeMalformedJsonLd(snapshot);
  return snapshot;
}

function cleanJsonLd(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")
    .replace(/^\s*(\*\/|\/\*)\s*|\s*(\*\/|\/\*)\s*$/g, "")
    .trim();
}

function removeMalformedJsonLd(doc: Document): void {
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
  scripts.forEach((script) => {
    try {
      JSON.parse(cleanJsonLd(script.textContent || ""));
    } catch {
      script.remove();
    }
  });
}

function markdownFrom(result: DefuddleResponse): string {
  return result.contentMarkdown ?? result.content ?? "";
}

/**
 * What the Digest panel shows as the page's own voice beyond Defuddle's text
 * metadata: its image and a couple of site extras, read here because the tab
 * may be closed by the time anyone looks. Raw and page-controlled; the background validates and stores
 * them (`src/page-facts.ts`), and `tab_read` never returns them.
 */
function signalsFrom(result: DefuddleResponse): PageSignals {
  const extras = pageExtras({
    schemaOrgData: result.schemaOrgData,
    durationMeta: document.querySelector('meta[itemprop="duration"]')?.getAttribute("content"),
    commentCountAttr: document.querySelector("shreddit-post")?.getAttribute("comment-count"),
  });
  return {
    ...(result.image ? { image: result.image } : {}),
    ...(Object.keys(extras).length > 0 ? { extras } : {}),
  };
}

function payloadFrom(result: DefuddleResponse): ClipPayload {
  return {
    title: result.title || document.title || location.href,
    url: location.href,
    author: result.author || "",
    published: result.published || "",
    description: result.description || "",
    site: result.site || result.domain || "",
    wordCount: result.wordCount || 0,
    markdown: markdownFrom(result),
    page: signalsFrom(result),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

void (async () => {
  const requestId = window.__tabDedupClipRequestId;
  let msg: ClipResultMessage;
  try {
    const defuddle = new Defuddle(htmlDocumentSnapshot(), {
      url: location.href,
      markdown: true,
      separateMarkdown: true,
    });
    // `parseAsync`, not `parse`: the extractors that fetch only run on the
    // async path, and the snapshot above is a detached document (no
    // `defaultView`), so every extractor's "am I in a browser window" test says
    // no. That sends YouTube to its caption tracks (the point), Reddit comments
    // pages to old.reddit / the Atom feed, and x.com with no rendered tweet to
    // oEmbed; a fetch that throws falls back to the sync parse, and every other
    // site parses exactly as before. Measured: docs/ENGINEERING.md §Async
    // extraction.
    msg = {
      type: "clip-current-result",
      requestId,
      ok: true,
      documentAgeMs: Math.round(performance.now()),
      payload: payloadFrom(await defuddle.parseAsync()),
    };
  } catch (err) {
    msg = {
      type: "clip-current-result",
      requestId,
      ok: false,
      error: errorMessage(err),
    };
  }
  await browser.runtime.sendMessage(msg);
})();
