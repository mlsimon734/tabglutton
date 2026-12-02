import { describe, expect, test } from "bun:test";
import { XClient, readBatch } from "../src/api.js";
import { fakeFetch } from "./fake-fetch.js";

const ids = (count: number, from = 1): string[] =>
  Array.from({ length: count }, (_, i) => String(from + i));

describe("bookmark", () => {
  test("sends ids in batches of 25 to the user's bookmarks with the bearer token", async () => {
    const all = ids(30);
    const { fetch, calls } = fakeFetch([
      { body: { data: all.slice(0, 25).map((tweet_id) => ({ tweet_id, bookmarked: true })) } },
      { body: { data: all.slice(25).map((tweet_id) => ({ tweet_id, bookmarked: true })) } },
    ]);

    const results = await new XClient(fetch, "tok").bookmark("42", all);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["POST", "https://api.x.com/2/users/42/bookmarks"],
      ["POST", "https://api.x.com/2/users/42/bookmarks"],
    ]);
    expect(calls[0]?.headers).toEqual({
      Authorization: "Bearer tok",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ tweet_ids: all.slice(0, 25) });
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({ tweet_ids: all.slice(25) });
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.map((result) => result.id)).toEqual(all);
  });

  test("a refused batch stops the run and marks every remaining id", async () => {
    const all = ids(30);
    const { fetch, calls } = fakeFetch([
      {
        status: 429,
        body: { title: "Too Many Requests", detail: "slow down" },
        headers: { "x-rate-limit-reset": "1800000000" },
      },
    ]);

    const results = await new XClient(fetch, "tok").bookmark("42", all);

    expect(calls).toHaveLength(1);
    expect(results).toHaveLength(30);
    expect(results.every((result) => !result.ok)).toBe(true);
    expect(results[0]?.error).toContain("429");
    expect(results[0]?.error).toContain("rate limit resets 2027-01-15T08:00:00.000Z");
  });

  test("a non-JSON error body still reports the status and the rate-limit reset", async () => {
    const fetch = async (): Promise<Response> =>
      new Response("<html>slow down</html>", {
        status: 429,
        headers: { "x-rate-limit-reset": "1800000000" },
      });
    const [result] = await new XClient(fetch, "tok").bookmark("42", ["1"]);
    expect(result?.error).toContain("429");
    expect(result?.error).toContain("rate limit resets 2027-01-15T08:00:00.000Z");
  });
});

describe("readBatch", () => {
  test("reads per-id successes and failures, and flags ids the response skipped", () => {
    expect(
      readBatch(["1", "2", "3"], {
        data: [{ tweet_id: "1", bookmarked: true }],
        errors: [{ tweet_id: "2", title: "Not Found Error", detail: "Could not find tweet" }],
      }),
    ).toEqual([
      { id: "1", ok: true },
      { id: "2", ok: false, error: "Not Found Error: Could not find tweet" },
      { id: "3", ok: false, error: "the response did not confirm this bookmark" },
    ]);
  });

  test("reads the single-post response shape", () => {
    expect(readBatch(["1"], { data: { bookmarked: true } })).toEqual([{ id: "1", ok: true }]);
    expect(readBatch(["1"], { data: { bookmarked: false } })[0]?.ok).toBe(false);
  });
});

describe("unbookmark", () => {
  test("deletes one post per request and confirms each from the response", async () => {
    const { fetch, calls } = fakeFetch([
      { body: { data: { bookmarked: false } } },
      { body: { data: { bookmarked: true } } },
    ]);
    expect(await new XClient(fetch, "tok").unbookmark("42", ["20", "21"])).toEqual([
      { id: "20", ok: true },
      { id: "21", ok: false, error: "the response did not confirm the bookmark was removed" },
    ]);
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ["DELETE", "https://api.x.com/2/users/42/bookmarks/20", undefined],
      ["DELETE", "https://api.x.com/2/users/42/bookmarks/21", undefined],
    ]);
  });

  test("a refused request stops the run and marks every remaining id unsent", async () => {
    const { fetch, calls } = fakeFetch([
      { body: { data: { bookmarked: false } } },
      { status: 429, body: { title: "Too Many Requests" } },
    ]);
    const results = await new XClient(fetch, "tok").unbookmark("42", ["1", "2", "3"]);
    expect(calls).toHaveLength(2);
    expect(results.map((result) => [result.id, result.ok])).toEqual([
      ["1", true],
      ["2", false],
      ["3", false],
    ]);
    expect(results[2]?.error).toContain("429");
  });
});

describe("list", () => {
  test("pages until the limit, asks only for what is left, and builds post URLs", async () => {
    const page = (from: number, count: number, next?: string) => ({
      body: {
        data: ids(count, from).map((id) => ({
          id,
          text: `post ${id}`,
          author_id: "7",
          created_at: "2026-12-01T00:00:00.000Z",
        })),
        includes: { users: [{ id: "7", username: "jack", name: "Jack" }] },
        meta: next ? { next_token: next } : {},
      },
    });
    const { fetch, calls } = fakeFetch([page(1, 100, "p2"), page(101, 20, "p3")]);

    const bookmarks = await new XClient(fetch, "tok").list("42", 120);

    expect(calls).toHaveLength(2);
    const first = new URL(calls[0]?.url ?? "");
    const second = new URL(calls[1]?.url ?? "");
    expect(first.pathname).toBe("/2/users/42/bookmarks");
    expect(first.searchParams.get("max_results")).toBe("100");
    expect(first.searchParams.get("expansions")).toBe("author_id");
    expect(first.searchParams.has("pagination_token")).toBe(false);
    expect(second.searchParams.get("max_results")).toBe("20");
    expect(second.searchParams.get("pagination_token")).toBe("p2");
    expect(bookmarks).toHaveLength(120);
    expect(bookmarks[0]).toEqual({
      id: "1",
      url: "https://x.com/jack/status/1",
      text: "post 1",
      createdAt: "2026-12-01T00:00:00.000Z",
      author: { id: "7", username: "jack", name: "Jack" },
    });
  });

  test("stops when the API has no next page", async () => {
    const { fetch, calls } = fakeFetch([{ body: { data: [{ id: "9", text: "t" }], meta: {} } }]);
    const bookmarks = await new XClient(fetch, "tok").list("42", 50);
    expect(calls).toHaveLength(1);
    expect(bookmarks).toEqual([
      {
        id: "9",
        url: "https://x.com/i/status/9",
        text: "t",
        createdAt: undefined,
        author: undefined,
      },
    ]);
  });
});
