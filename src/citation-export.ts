// ACM's citation export, read as the item an ACM tab files as.
//
// No ACM Digital Library page carries `citation_*` tags, so an ACM tab is filed
// from the export ACM's own Export Citation dialog fetches (#134). ACM answers
// that request with a bot check when the extension background makes it, and
// with the export when the tab's own page does (measured 2026-12-02), so the
// background injects `fetchInPage` (background.ts) into the tab, which POSTs
// `acmExportRequest(doi)` and later GETs the PDF, and hands the answers here.
// The export is `{ items: [ { "<doi>": { …CSL… } } ], … }`; the CSL item is
// mapped by `src/csl-item.ts`.
//
// Everything that comes back ran in the page's own world, so it is page-written
// data: shape-checked and capped here, and nothing in it chooses an address.
// The item's URL and both requests come from the tab's DOI. Pure, so it is
// tested against a captured export.

import { citationFromCsl } from "./csl-item.js";
import {
  paperHostName,
  sourceRemedy,
  sourceFailedVerdict,
  sourceResponseFailure,
  type CitationExportSource,
  type SourceResponse,
  type SourceVerdict,
} from "./paper-source.js";

/**
 * The item an ACM tab files as, or the sentence that says why not. An HTML
 * answer where JSON was asked for is a bot check: Cloudflare's interstitial is
 * the only HTML this endpoint was seen to serve. An export that parses and has
 * no item for the DOI is `not-a-paper`, the same as a landing page without a
 * title, so a `zotero` site rule can still file the tab as a web page.
 */
export function citationExportVerdict(
  source: CitationExportSource,
  response: SourceResponse,
  accessDate: string,
): SourceVerdict {
  const failure = sourceResponseFailure(source, response);
  if (failure) return sourceFailedVerdict(source, failure);
  const site = paperHostName(source.host);
  const body = response.text.trimStart();
  if (/html/i.test(response.contentType ?? "") || body.startsWith("<")) {
    return sourceFailedVerdict(source, "bot-check");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return {
      kind: "failed",
      detail: `${site}'s citation export for this paper could not be read, so Tabglutton left the tab open. ${sourceRemedy(source)}`,
    };
  }
  const citation = citationFromCsl(
    exportedItem(parsed, source.doi),
    { url: source.landingUrl, pdfUrl: source.pdfUrl },
    accessDate,
  );
  if (!citation) {
    return {
      kind: "not-a-paper",
      detail: `${site}'s citation export has no paper for ${source.doi}, so Tabglutton left the tab open.`,
    };
  }
  return { kind: "citation", citation };
}

/**
 * The CSL item exported for this DOI. DOIs compare case-insensitively, and an
 * item filed under any other key is not this paper, so it is not taken.
 */
function exportedItem(parsed: unknown, doi: string): unknown {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const items = (parsed as Record<string, unknown>).items;
  if (!Array.isArray(items)) return undefined;
  const wanted = doi.toLowerCase();
  for (const entry of items.slice(0, 50)) {
    if (typeof entry !== "object" || entry === null) continue;
    for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
      if (key.toLowerCase() === wanted) return value;
    }
  }
  return undefined;
}

/**
 * What `fetchInPage` hands back from the tab, shape-checked. `elsewhere` is a
 * tab that is no longer on dl.acm.org; `too-large` a body over the cap the
 * page was given; `error` a fetch that threw, and whether it timed out, the
 * only thing taken from the page's error, since its text is page-written.
 */
export type PageAnswer =
  | { kind: "response"; response: SourceResponse }
  | { kind: "elsewhere" }
  | { kind: "too-large" }
  | { kind: "error"; timedOut: boolean };

/** `null` when the result is not one `fetchInPage` could have produced. */
export function parsePageAnswer(raw: unknown, maxChars: number): PageAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  switch (answer.kind) {
    case "elsewhere":
    case "too-large":
      return { kind: answer.kind };
    case "error":
      return { kind: "error", timedOut: answer.name === "TimeoutError" };
    case "response": {
      const { status, finalUrl, mitigated, contentType, text } = answer;
      if (typeof status !== "number" || typeof finalUrl !== "string" || typeof text !== "string") {
        return null;
      }
      return {
        kind: "response",
        response: {
          status,
          finalUrl,
          mitigated: typeof mitigated === "string" ? mitigated : null,
          contentType: typeof contentType === "string" ? contentType : null,
          text: text.slice(0, maxChars),
        },
      };
    }
    default:
      return null;
  }
}

/**
 * The PDF's bytes from the base64 the page sent. Chrome hands `executeScript`
 * results back as JSON, so bytes cannot cross as a typed array on both
 * engines. `null` for anything that is not base64.
 */
export function bytesFromBase64(base64: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) return null;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
