// Which Zotero collection a path such as `Vision/Diffusion` names. Pure, so the
// matching rules are pinned by tests without a Zotero to ask.
//
// A path cannot simply be split on `/`, because a collection's own name can
// contain one: a library can hold a top-level `A/B` beside a top-level `A` with
// a child `B` (measured on Zotero 10.0.9, docs/ENGINEERING.md §Zotero). So a
// path is matched level by level, trying every child whose name is a prefix of
// what remains, and only an answer that is the one complete match counts.

/** One collection as the library lists it. `parent` is null at the top level. */
export interface ZoteroCollectionEntry {
  key: string;
  name: string;
  parent: string | null;
}

/** One branch a missing path got furthest along: its names, and the names that exist below it. */
export interface CollectionPathReach {
  matched: string[];
  available: string[];
}

export type CollectionPathResolution =
  | { kind: "found"; key: string; names: string[] }
  /** Every branch tied for the furthest progress through the path. */
  | { kind: "missing"; reached: CollectionPathReach[] }
  /** Each candidate is the chain of names from the top level down. */
  | { kind: "ambiguous"; candidates: string[][] };

/** How many names a refusal lists, so a large library cannot flood an agent's context. */
export const COLLECTION_NAMES_LISTED = 20;

/**
 * Zotero stores a name trimmed and NFC-normalized, so a path typed or pasted in
 * decomposed form is compared in the same form.
 */
function comparable(text: string): string {
  return text.trim().normalize();
}

/**
 * Resolve a path against the library's collections. Names are compared exactly
 * and case-sensitively once trimmed and NFC-normalized, and a separator may
 * carry spaces around it, so `Vision / Diffusion` names the same collection as
 * `Vision/Diffusion`.
 */
export function resolveCollectionPath(
  collections: readonly ZoteroCollectionEntry[],
  path: string,
): CollectionPathResolution {
  const children = new Map<string | null, ZoteroCollectionEntry[]>();
  for (const entry of collections) {
    const siblings = children.get(entry.parent) ?? [];
    siblings.push(entry);
    children.set(entry.parent, siblings);
  }

  const wanted = comparable(path);
  const complete: Array<{ key: string; names: string[] }> = [];
  // Progress is measured in characters of the path consumed, not in levels: a
  // literal `A/B` gets further through `A/B/C` than `A` does, in one level.
  let furthest = -1;
  let frontier: Array<{ names: string[]; parent: string | null }> = [];

  // Every step consumes at least one character of a non-empty name, so this
  // ends even over a library whose parent links were somehow circular.
  const walk = (parent: string | null, rest: string, names: string[]): void => {
    const consumed = wanted.length - rest.length;
    if (consumed > furthest) {
      furthest = consumed;
      frontier = [];
    }
    if (consumed === furthest) frontier.push({ names, parent });
    for (const child of children.get(parent) ?? []) {
      const name = comparable(child.name);
      if (!name || !rest.startsWith(name)) continue;
      const after = rest.slice(name.length);
      if (after === "") {
        complete.push({ key: child.key, names: [...names, name] });
        continue;
      }
      // A prefix counts only where it ends at a separator, so `Vision` is not
      // taken as the first level of `Visionary`.
      const separator = /^\s*\/\s*/.exec(after);
      if (separator) walk(child.key, after.slice(separator[0].length), [...names, name]);
    }
  };
  walk(null, wanted, []);

  const [only, ...others] = complete;
  if (only && others.length === 0) return { kind: "found", key: only.key, names: only.names };
  if (only) return { kind: "ambiguous", candidates: complete.map((c) => c.names) };
  const reached = frontier.map(({ names, parent }) => ({
    matched: names,
    available: (children.get(parent) ?? [])
      .map((entry) => comparable(entry.name))
      .filter((name) => name !== "")
      .sort((a, b) => a.localeCompare(b)),
  }));
  return { kind: "missing", reached };
}

function chain(names: readonly string[]): string {
  return names.map((name) => JSON.stringify(name)).join(" › ");
}

function listed(names: readonly string[]): string {
  const shown = names.slice(0, COLLECTION_NAMES_LISTED).map((name) => JSON.stringify(name));
  const more = names.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

/**
 * The sentence for a path that names no single collection. It says what exists
 * where the path stops, so the agent can ask the user rather than guess again,
 * and that nothing was created, because nothing ever is for a per-call
 * collection.
 */
export function collectionPathRefusal(
  path: string,
  resolution: Exclude<CollectionPathResolution, { kind: "found" }>,
): string {
  const tail = "Nothing was filed, and a collection is never created for one call.";
  if (resolution.kind === "ambiguous") {
    // Two siblings may share a name, and then their chains read identically.
    const matches = [...new Set(resolution.candidates.map(chain))];
    return (
      `The Zotero collection path ${JSON.stringify(path)} matches more than one collection: ` +
      `${matches.join("; ")}. ${tail} Ask the user which one they mean, or to rename one in Zotero.`
    );
  }
  const branches = resolution.reached.map(({ matched, available }) => {
    if (matched.length === 0) {
      return available.length === 0
        ? "The library has no collections."
        : `The top-level collections are ${listed(available)}.`;
    }
    return available.length === 0
      ? `${chain(matched)} has no subcollections.`
      : `The subcollections of ${chain(matched)} are ${listed(available)}.`;
  });
  return `No Zotero collection matches ${JSON.stringify(path)}. ${branches.join(" ")} ${tail}`;
}
