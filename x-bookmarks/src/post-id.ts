// Turns what a tab sweep has in hand (an x.com status URL, or a bare post id) into
// the numeric post id the X API wants. Anything else is refused rather than guessed.

const POST_ID = /^[0-9]{1,19}$/;

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

/** The post id in `input`, or null when it is not an X post URL or id. */
export function parsePostId(input: string): string | null {
  const trimmed = input.trim();
  if (POST_ID.test(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!X_HOSTS.has(url.hostname.toLowerCase())) return null;

  // /<user>/status/<id>[/photo/1 …], /i/status/<id>, /i/web/status/<id>
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  const status = segments.indexOf("status");
  if (status < 1) return null;
  const id = segments[status + 1];
  return id !== undefined && POST_ID.test(id) ? id : null;
}

/** The canonical x.com URL of a post, with the author's handle when it is known. */
export function postUrl(id: string, username?: string): string {
  return `https://x.com/${username ?? "i"}/status/${id}`;
}
