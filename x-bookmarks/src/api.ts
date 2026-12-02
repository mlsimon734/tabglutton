// The four X API v2 calls this tool makes. The HTTP layer is injected so tests can
// check the exact requests without touching the network.

import type { Fetch } from "./oauth.js";
import { postUrl } from "./post-id.js";

export const API_BASE = "https://api.x.com";

/** POST /2/users/:id/bookmarks takes at most 25 ids, billed as one request. */
export const BOOKMARK_BATCH = 25;

/** GET /2/users/:id/bookmarks returns at most 100 per page. */
const LIST_PAGE_MAX = 100;

export class XApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface BookmarkResult {
  id: string;
  ok: boolean;
  error?: string;
}

export interface Bookmark {
  id: string;
  url: string;
  text: string;
  createdAt?: string;
  author?: { id: string; username: string; name: string };
}

interface ApiProblem {
  title?: string;
  detail?: string;
  message?: string;
  tweet_id?: string;
}

function problemText(problem: ApiProblem): string {
  return (
    [problem.title, problem.detail ?? problem.message].filter(Boolean).join(": ") || "unknown error"
  );
}

export class XClient {
  constructor(
    private readonly fetch: Fetch,
    private readonly accessToken: string,
  ) {}

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.accessToken}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await this.fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const reset = response.headers.get("x-rate-limit-reset");
    const resetNote = reset
      ? ` (rate limit resets ${new Date(Number(reset) * 1000).toISOString()})`
      : "";
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new XApiError(
        response.status,
        `${method} ${path} answered ${response.status} with a non-JSON body${resetNote}`,
      );
    }
    if (!response.ok) {
      const problem = json as ApiProblem & { errors?: ApiProblem[] };
      const message = problem.errors?.length
        ? problem.errors.map(problemText).join("; ")
        : problemText(problem);
      throw new XApiError(
        response.status,
        `${method} ${path} answered ${response.status}: ${message}${resetNote}`,
      );
    }
    return json;
  }

  async me(): Promise<{ id: string; username: string }> {
    const json = (await this.request("GET", "/2/users/me")) as {
      data?: { id: string; username: string };
    };
    if (!json.data) throw new XApiError(200, "GET /2/users/me answered without data");
    return { id: json.data.id, username: json.data.username };
  }

  /**
   * Bookmarks `ids` in batches of 25 and reports each id. An id the response neither
   * confirms nor rejects is reported as not confirmed. A batch the API refuses
   * outright (a rate limit, an expired token) stops the run: every id from there on
   * carries that error and is not sent.
   */
  async bookmark(userId: string, ids: readonly string[]): Promise<BookmarkResult[]> {
    const results: BookmarkResult[] = [];
    for (let start = 0; start < ids.length; start += BOOKMARK_BATCH) {
      const batch = ids.slice(start, start + BOOKMARK_BATCH);
      let json: { data?: unknown; errors?: ApiProblem[] };
      try {
        json = (await this.request("POST", `/2/users/${userId}/bookmarks`, {
          tweet_ids: batch,
        })) as typeof json;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const id of ids.slice(start)) results.push({ id, ok: false, error: message });
        return results;
      }
      results.push(...readBatch(batch, json));
    }
    return results;
  }

  /**
   * Removes bookmarks one request at a time (the endpoint takes one id). As with
   * `bookmark`, a refused request stops the run and every id from there on carries
   * that error unsent.
   */
  async unbookmark(userId: string, ids: readonly string[]): Promise<BookmarkResult[]> {
    const results: BookmarkResult[] = [];
    for (const [index, id] of ids.entries()) {
      let json: { data?: { bookmarked?: boolean } };
      try {
        json = (await this.request("DELETE", `/2/users/${userId}/bookmarks/${id}`)) as typeof json;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const rest of ids.slice(index)) results.push({ id: rest, ok: false, error: message });
        return results;
      }
      results.push(
        json.data?.bookmarked === false
          ? { id, ok: true }
          : { id, ok: false, error: "the response did not confirm the bookmark was removed" },
      );
    }
    return results;
  }

  /** The `limit` most recent bookmarks, newest first, following pagination as needed. */
  async list(userId: string, limit: number): Promise<Bookmark[]> {
    const bookmarks: Bookmark[] = [];
    let next: string | undefined;
    do {
      const query = new URLSearchParams({
        max_results: String(Math.min(LIST_PAGE_MAX, Math.max(1, limit - bookmarks.length))),
        "tweet.fields": "created_at,author_id",
        expansions: "author_id",
        "user.fields": "username,name",
      });
      if (next) query.set("pagination_token", next);
      const json = (await this.request("GET", `/2/users/${userId}/bookmarks?${query}`)) as {
        data?: Array<{ id: string; text: string; created_at?: string; author_id?: string }>;
        includes?: { users?: Array<{ id: string; username: string; name: string }> };
        meta?: { next_token?: string };
      };
      const users = new Map((json.includes?.users ?? []).map((user) => [user.id, user]));
      for (const post of json.data ?? []) {
        const author = post.author_id ? users.get(post.author_id) : undefined;
        bookmarks.push({
          id: post.id,
          url: postUrl(post.id, author?.username),
          text: post.text,
          createdAt: post.created_at,
          author,
        });
      }
      next = json.meta?.next_token;
    } while (next && bookmarks.length < limit);
    return bookmarks.slice(0, limit);
  }
}

/** Reads either response shape the endpoint documents: a single verdict, or a list plus errors. */
export function readBatch(
  batch: readonly string[],
  json: { data?: unknown; errors?: ApiProblem[] },
): BookmarkResult[] {
  const confirmed = new Set<string>();
  const failed = new Map<string, string>();
  if (Array.isArray(json.data)) {
    for (const entry of json.data as Array<{ tweet_id?: string; bookmarked?: boolean }>) {
      if (entry.tweet_id && entry.bookmarked) confirmed.add(entry.tweet_id);
    }
  } else if (
    batch.length === 1 &&
    (json.data as { bookmarked?: boolean } | undefined)?.bookmarked
  ) {
    confirmed.add(batch[0]);
  }
  for (const problem of json.errors ?? []) {
    if (problem.tweet_id) failed.set(problem.tweet_id, problemText(problem));
  }
  return batch.map((id) => {
    if (confirmed.has(id)) return { id, ok: true };
    return { id, ok: false, error: failed.get(id) ?? "the response did not confirm this bookmark" };
  });
}
