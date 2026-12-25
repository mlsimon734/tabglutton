// Bookmarking an X post from its row in the full view. The user presses the
// button (or `b`); nothing on the bridge can, because the bridge never clicks in
// a page (docs/BRIDGE.md §Trust boundary). The click happens in the tab itself,
// in the user's own signed-in session, so no X API, token or account setup is
// involved. docs/ENGINEERING.md §X bookmarks.

/** The hosts a post URL may use; `*.x.com` also matches the bare domain. */
export const X_ORIGINS = ["*://*.x.com/*", "*://*.twitter.com/*"];

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

/**
 * The post id in an X post URL (`/<user>/status/<id>`, `/i/status/<id>`,
 * `/i/web/status/<id>`, with any trailing `/photo/1` and the like), or null.
 */
export function xPostId(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!X_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const match = parsed.pathname.match(
    /^\/(?:[A-Za-z0-9_]{1,15}|i|i\/web)\/status(?:es)?\/(\d{1,19})(?:\/|$)/,
  );
  return match ? match[1] : null;
}

/** What the page can report short of a bookmark. */
const PAGE_FAILURES = ["signed-out", "no-button", "no-post", "unconfirmed"] as const;
export type XBookmarkFailure =
  | "not-a-post"
  | "tab-gone"
  | "not-loaded"
  | "no-access"
  | (typeof PAGE_FAILURES)[number];

export type XBookmarkOutcome =
  | { ok: true }
  | { ok: false; reason: XBookmarkFailure; detail?: string };

export type BookmarkXPostMessage = { type: "bookmark-x-post"; tabId: number };

/** The injected function's result is page-influenced, so anything unlisted is `unconfirmed`. */
export function outcomeFromPage(raw: unknown): XBookmarkOutcome {
  if (raw === "bookmarked" || raw === "already") return { ok: true };
  return { ok: false, reason: PAGE_FAILURES.find((reason) => reason === raw) ?? "unconfirmed" };
}

const FAILURE_TEXT: Record<XBookmarkFailure, string> = {
  "not-a-post": "This tab is not an X post.",
  "tab-gone": "That tab is gone.",
  "not-loaded": "The post did not finish loading.",
  "no-access": "Tabglutton could not reach this tab.",
  "signed-out":
    "This browser is not signed in to X, so X never showed the post. Sign in to X, then try again.",
  "no-button": "X showed no bookmark button for this post.",
  "no-post": "The post never appeared on the page. It may have been deleted.",
  unconfirmed: "Clicked bookmark, but X did not confirm it. Check the tab.",
};

export function xBookmarkFailureText(outcome: XBookmarkOutcome & { ok: false }): string {
  const base = FAILURE_TEXT[outcome.reason];
  return outcome.detail ? `${base} (${outcome.detail})` : base;
}

/**
 * Runs in the tab's isolated world as a `scripting.executeScript` `func`, so it
 * is serialized and re-parsed there and may close over nothing. Finds the post's
 * own article (the one linking to its status id), clicks its bookmark button,
 * and reports `bookmarked` only once X has swapped it for `removeBookmark`.
 * X renders after `status: "complete"`, so it waits for the article first.
 */
export async function bookmarkPostInPage(id: string): Promise<string> {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const article = (): Element | undefined =>
    [...document.querySelectorAll('article[data-testid="tweet"]')].find((a) =>
      [...a.querySelectorAll('a[href*="/status/"]')].some(
        (link) => link.getAttribute("href")?.split("/status/")[1]?.split(/[/?#]/)[0] === id,
      ),
    );
  const button = (a: Element, testId: string): HTMLElement | null =>
    a.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

  let post: Element | undefined;
  for (let waited = 0; waited <= 10_000; waited += 250) {
    post = article();
    if (post && (button(post, "bookmark") || button(post, "removeBookmark"))) break;
    await sleep(250);
  }
  // Signed out, X renders no post at all, only a sign-in wall.
  if (!post)
    return document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')
      ? "no-post"
      : "signed-out";
  if (button(post, "removeBookmark")) return "already";
  const bookmark = button(post, "bookmark");
  if (!bookmark) return "no-button";
  bookmark.click();
  for (let waited = 0; waited <= 5_000; waited += 250) {
    await sleep(250);
    if (button(post, "removeBookmark")) return "bookmarked";
  }
  return "unconfirmed";
}
