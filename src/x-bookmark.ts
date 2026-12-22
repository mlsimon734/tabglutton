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

/** What the page reported, after the click or instead of one. */
export type XBookmarkPageState =
  | "bookmarked"
  | "already"
  | "signed-out"
  | "no-button"
  | "no-post"
  | "unconfirmed";

export type XBookmarkFailure =
  | "not-a-post"
  | "tab-gone"
  | "not-loaded"
  | "no-access"
  | "signed-out"
  | "no-button"
  | "no-post"
  | "unconfirmed";

export type XBookmarkOutcome =
  | { ok: true; already: boolean }
  | { ok: false; reason: XBookmarkFailure; detail?: string };

export type BookmarkXPostMessage = { type: "bookmark-x-post"; tabId: number };

const PAGE_STATES: ReadonlySet<string> = new Set([
  "bookmarked",
  "already",
  "signed-out",
  "no-button",
  "no-post",
  "unconfirmed",
]);

/** The injected function's result is page-influenced, so it is shape-checked. */
export function readPageState(raw: unknown): XBookmarkPageState | null {
  return typeof raw === "string" && PAGE_STATES.has(raw) ? (raw as XBookmarkPageState) : null;
}

export function outcomeFromPage(state: XBookmarkPageState | null): XBookmarkOutcome {
  switch (state) {
    case "bookmarked":
      return { ok: true, already: false };
    case "already":
      return { ok: true, already: true };
    case "signed-out":
    case "no-button":
    case "no-post":
    case "unconfirmed":
      return { ok: false, reason: state };
    case null:
      return { ok: false, reason: "unconfirmed" };
  }
}

export function xBookmarkFailureText(outcome: XBookmarkOutcome & { ok: false }): string {
  const base = ((): string => {
    switch (outcome.reason) {
      case "not-a-post":
        return "This tab is not an X post.";
      case "tab-gone":
        return "That tab is gone.";
      case "not-loaded":
        return "The post did not finish loading.";
      case "no-access":
        return "Tabglutton could not reach this tab.";
      case "signed-out":
        return "This browser is not signed in to X, so X never showed the post. Sign in to X, then try again.";
      case "no-button":
        return "X showed no bookmark button for this post.";
      case "no-post":
        return "The post never appeared on the page. It may have been deleted.";
      case "unconfirmed":
        return "Clicked bookmark, but X did not confirm it. Check the tab.";
    }
  })();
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
