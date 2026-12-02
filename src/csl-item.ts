// A CSL-JSON item, the shape citation exports speak, as a Zotero item.
//
// ACM's Digital Library carries no citation tags, so routing reads its papers
// from the export its own Export Citation dialog fetches (#134), which answers
// CSL-JSON. This maps one such item to the same `ZoteroCitation` the Highwire
// mapping in `zotero-item.ts` produces, so the save path cannot tell them apart.
//
// Every value here was written by the site, so each one is type-checked and
// capped on its way in, as `parseCitationSnapshot` does for meta tags, and
// nothing in it is ever rendered as markup. Pure, so it is tested against a
// captured export.

import {
  bareDoi,
  MAX_ABSTRACT_CHARS,
  MAX_TITLE_CHARS,
  normalizeDate,
  type ZoteroCitation,
  type ZoteroCreator,
  type ZoteroItemData,
} from "./zotero-item.js";

const MAX_FIELD_CHARS = 500;
const MAX_CREATORS = 500;
const MAX_TAGS = 30;

/** Where the item points, decided by the caller from the tab's own address, never by the export. */
export interface CslItemUrls {
  url: string;
  pdfUrl: string;
}

/**
 * The item a CSL-JSON object describes, or `null` when it has no title. `type`
 * is matched case-insensitively with `_` and `-` treated alike, because ACM
 * writes `PAPER_CONFERENCE` where the CSL spec says `paper-conference`.
 */
export function citationFromCsl(
  raw: unknown,
  urls: CslItemUrls,
  accessDate: string,
): ZoteroCitation | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const csl = raw as Record<string, unknown>;
  const title = text(csl.title);
  if (!title) return null;

  const itemType = itemTypeFor(text(csl.type));
  const item: ZoteroItemData = {
    itemType,
    title: title.slice(0, MAX_TITLE_CHARS),
    creators: creators(csl.author),
    url: urls.url,
    accessDate,
  };

  const date = cslDate(csl.issued);
  if (date) item.date = date;
  const doi = field(csl.DOI);
  if (doi) item.DOI = bareDoi(doi);
  const abstract = text(csl.abstract);
  if (abstract) item.abstractNote = abstract.slice(0, MAX_ABSTRACT_CHARS);
  const language = field(csl.language);
  if (language) item.language = language;
  const publisher = field(csl.publisher);
  if (publisher) item.publisher = publisher;
  const place = field(csl["publisher-place"]);
  if (place) item.place = place;
  const pages = field(csl.page);
  // ACM writes page ranges with an en dash; Zotero's own field takes a hyphen.
  if (pages) item.pages = pages.replace(/\s*[‐-―]\s*/g, "-");
  const volume = field(csl.volume);
  if (volume) item.volume = volume;
  const container = field(csl["container-title"]);

  switch (itemType) {
    case "conferencePaper": {
      if (container) item.proceedingsTitle = container;
      const conference = field(csl["event-title"]) ?? field(csl.event);
      if (conference) item.conferenceName = conference;
      // ACM's short name for the proceedings ("CHI '23"), which Zotero's
      // ACM translator files as the series.
      const series = field(csl["collection-title"]);
      if (series) item.series = series;
      const isbn = field(csl.ISBN);
      if (isbn) item.ISBN = isbn;
      break;
    }
    case "journalArticle": {
      if (container) item.publicationTitle = container;
      const abbreviation = field(csl["container-title-short"]);
      if (abbreviation) item.journalAbbreviation = abbreviation;
      // ACM's export puts a journal's issue under `number` as often as `issue`.
      const issue = field(csl.issue) ?? field(csl.number);
      if (issue) item.issue = issue;
      const issn = field(csl.ISSN);
      if (issn) item.ISSN = issn;
      break;
    }
    default:
      break;
  }

  const keywords = text(csl.keyword) ?? "";
  const tags = keywords
    .split(/[;,]/)
    .map((tag) => tag.trim().slice(0, 100))
    .filter(Boolean);
  if (tags.length > 0) item.tags = [...new Set(tags)].slice(0, MAX_TAGS).map((tag) => ({ tag }));

  return { item, pdfUrl: urls.pdfUrl };
}

/**
 * Conference papers and journal articles are what ACM's library holds, and get
 * their own fields. Anything else is filed as a `document`, Zotero's type for
 * "a document of a kind we do not know": guessing a closer type would claim
 * something the export did not say. `pruneToSchema` drops whatever fields the
 * chosen type lacks.
 */
function itemTypeFor(type: string | undefined): string {
  switch (type?.toUpperCase().replace(/-/g, "_")) {
    case "PAPER_CONFERENCE":
      return "conferencePaper";
    case "ARTICLE":
    case "ARTICLE_JOURNAL":
      return "journalArticle";
    default:
      return "document";
  }
}

function creators(raw: unknown): ZoteroCreator[] {
  if (!Array.isArray(raw)) return [];
  const out: ZoteroCreator[] = [];
  for (const entry of raw.slice(0, MAX_CREATORS)) {
    if (typeof entry !== "object" || entry === null) continue;
    const name = entry as Record<string, unknown>;
    const lastName = field(name.family);
    const firstName = field(name.given);
    const literal = field(name.literal);
    if (lastName) {
      out.push(
        firstName
          ? { creatorType: "author", firstName, lastName }
          : { creatorType: "author", name: lastName },
      );
    } else if (literal ?? firstName) {
      // A lone `given` is still a name; dropping it would lose an author.
      out.push({ creatorType: "author", name: literal ?? firstName ?? "" });
    }
  }
  return out;
}

/** `{"date-parts": [[2023, 4, 19]]}` → "2023-04-19"; a `raw` or `literal` string as written. */
function cslDate(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const date = raw as Record<string, unknown>;
  const parts = Array.isArray(date["date-parts"]) ? (date["date-parts"][0] as unknown) : undefined;
  if (Array.isArray(parts) && parts.length > 0) {
    // Read in order and stopped at the first part out of range, so a bad month
    // never lets the day stand in for it: `[2023, 0, 19]` is "2023".
    const ceilings = [9999, 12, 31];
    const kept: string[] = [];
    for (const [index, part] of parts.slice(0, 3).entries()) {
      const value = Number(part);
      const ceiling = ceilings[index] ?? 0;
      if (!Number.isInteger(value) || value < 1 || value > ceiling) break;
      kept.push(String(value).padStart(index === 0 ? 4 : 2, "0"));
    }
    return kept.length > 0 ? kept.join("-") : undefined;
  }
  const written = field(date.raw) ?? field(date.literal);
  return written ? normalizeDate(written) : undefined;
}

/** A string or a number, whitespace collapsed; anything else is absent. */
function text(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed || undefined;
}

function field(value: unknown): string | undefined {
  return text(value)?.slice(0, MAX_FIELD_CHARS);
}
