// One segment of a file path, held to the naming rules every platform's vault
// imposes. Its own module so both ends of the bridge can use it: the clipper
// names notes with it, and the digest parser refuses a route topic it would
// change (`digestTopicProblem`).

function stripAsciiControlChars(value: string): string {
  return Array.from(value)
    .filter((char) => char.charCodeAt(0) >= 32)
    .join("");
}

/**
 * Which filesystem's naming rules a note name has to satisfy. `obsidian://` is
 * a local handoff, so the browser's platform is the vault's platform.
 */
export type FilePlatform = "win" | "mac" | "other";

/**
 * The character rules alone, without the substitution `sanitizeFileName` makes
 * when nothing survives them. A *folder* that sanitizes away is dropped by its
 * caller rather than invented as "Untitled", so the two need different answers
 * to the same empty string — and only a note is entitled to a fallback name.
 */
export function sanitizePathSegment(segment: string, platform: FilePlatform): string {
  // Obsidian's own reserved characters go on every platform; the rest is the host's.
  let sanitized = stripAsciiControlChars(segment).replace(/[#[\]|^]/g, "");
  if (platform === "mac") {
    sanitized = sanitized.replace(/[/:]/g, "");
  } else {
    // Windows' illegal set, applied on Linux and BSD too: those filesystems
    // accept most of it, but a vault synced to a Windows machine does not.
    sanitized = sanitized.replace(/[<>:"/\\?*]/g, "");
    if (platform === "win") {
      sanitized = sanitized
        // DOS device names, still unwritable, with or without an extension.
        .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, "_$1$2");
    }
  }
  sanitized = sanitized.replace(/^\.+/, "").trim().slice(0, 245);
  // Truncation can expose a trailing dot or space even when the original title
  // did not end with one. Windows silently drops both on write.
  if (platform === "win") sanitized = sanitized.replace(/[\s.]+$/, "");
  return sanitized;
}
