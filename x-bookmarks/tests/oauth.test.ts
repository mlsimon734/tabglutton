import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SCOPES,
  TOKEN_URL,
  authorizeUrl,
  challengeFor,
  missingScopes,
  type StoredToken,
} from "../src/oauth.js";
import {
  NotLoggedInError,
  defaultTokenPath,
  readToken,
  validToken,
  writeToken,
} from "../src/token-store.js";
import { fakeFetch } from "./fake-fetch.js";

const NOW = 1_800_000_000_000;

function token(overrides: Partial<StoredToken> = {}): StoredToken {
  return {
    clientId: "client-1",
    redirectUri: "http://127.0.0.1:8975/callback",
    userId: "42",
    username: "michael",
    accessToken: "access-old",
    refreshToken: "refresh-old",
    expiresAt: NOW + 3_600_000,
    scope: SCOPES.join(" "),
    ...overrides,
  };
}

describe("authorize URL", () => {
  test("asks for exactly the bookmark scopes, S256 PKCE, and no secret", () => {
    const url = new URL(
      authorizeUrl({
        clientId: "client-1",
        redirectUri: "http://127.0.0.1:8975/callback",
        state: "s",
        challenge: "c",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe(
      "tweet.read users.read bookmark.read bookmark.write offline.access",
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.has("client_secret")).toBe(false);
  });

  test("S256 challenge matches the RFC 7636 example", async () => {
    expect(await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("missingScopes names what a grant lacks", () => {
    expect(missingScopes(SCOPES.join(" "))).toEqual([]);
    expect(missingScopes("tweet.read users.read bookmark.read")).toEqual([
      "bookmark.write",
      "offline.access",
    ]);
  });
});

describe("token store", () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "x-bookmarks-"));
    path = join(dir, "x-bookmarks", "token.json");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("defaults under XDG_CONFIG_HOME, else ~/.config", () => {
    expect(defaultTokenPath({ XDG_CONFIG_HOME: "/cfg", HOME: "/home/m" })).toBe(
      "/cfg/x-bookmarks/token.json",
    );
    expect(defaultTokenPath({ HOME: "/home/m" })).toBe("/home/m/.config/x-bookmarks/token.json");
  });

  test("writes the token readable by its owner only", async () => {
    await writeToken(path, token());
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readToken(path)).toEqual(token());
  });

  test("a missing token says how to log in", async () => {
    const { fetch } = fakeFetch([]);
    await expect(validToken(path, fetch, NOW)).rejects.toBeInstanceOf(NotLoggedInError);
  });

  test("a fresh token is used without a request", async () => {
    await writeToken(path, token());
    const { fetch, calls } = fakeFetch([]);
    expect((await validToken(path, fetch, NOW)).accessToken).toBe("access-old");
    expect(calls).toHaveLength(0);
  });

  test("a token within a minute of expiry is refreshed as a public client and the rotation persisted", async () => {
    await writeToken(path, token({ expiresAt: NOW + 30_000 }));
    const { fetch, calls } = fakeFetch([
      {
        body: {
          access_token: "access-new",
          refresh_token: "refresh-new",
          expires_in: 7200,
          scope: "x",
        },
      },
    ]);

    const refreshed = await validToken(path, fetch, NOW);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(TOKEN_URL);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.Authorization).toBeUndefined();
    const body = new URLSearchParams(calls[0]?.body);
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "refresh_token",
      client_id: "client-1",
      refresh_token: "refresh-old",
    });
    expect(refreshed).toMatchObject({
      accessToken: "access-new",
      refreshToken: "refresh-new",
      expiresAt: NOW + 7_200_000,
    });
    expect(await readToken(path)).toEqual(refreshed);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("a refused refresh uses the token another process just rotated in", async () => {
    await writeToken(path, token({ expiresAt: NOW - 1 }));
    const rotated = token({
      accessToken: "access-other",
      refreshToken: "refresh-other",
      expiresAt: NOW + 7_200_000,
    });
    const fetch = async (): Promise<Response> => {
      await writeToken(path, rotated);
      return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
    };
    expect(await validToken(path, fetch, NOW)).toEqual(rotated);
  });

  test("a refused refresh waits for the other process's write to land", async () => {
    await writeToken(path, token({ expiresAt: NOW - 1 }));
    const rotated = token({
      accessToken: "access-other",
      refreshToken: "refresh-other",
      expiresAt: NOW + 7_200_000,
    });
    const fetch = async (): Promise<Response> => {
      setTimeout(() => void writeToken(path, rotated), 5);
      return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
    };
    expect(await validToken(path, fetch, NOW, 20)).toEqual(rotated);
  });

  test("a refresh that omits scope keeps the stored one", async () => {
    await writeToken(path, token({ expiresAt: NOW - 1 }));
    const { fetch } = fakeFetch([
      { body: { access_token: "a", refresh_token: "r", expires_in: 7200 } },
    ]);
    expect((await validToken(path, fetch, NOW)).scope).toBe(SCOPES.join(" "));
  });

  test("a refused refresh with nothing newer on disk asks for a new login", async () => {
    await writeToken(path, token({ expiresAt: NOW - 1 }));
    const { fetch } = fakeFetch([{ status: 400, body: { error: "invalid_request" } }]);
    await expect(validToken(path, fetch, NOW, 0)).rejects.toThrow(/log in again/);
  });

  test("a grant without a refresh token is refused (offline.access missing)", async () => {
    await writeToken(path, token({ expiresAt: NOW - 1 }));
    const { fetch } = fakeFetch([{ body: { access_token: "a", expires_in: 7200 } }]);
    await expect(validToken(path, fetch, NOW)).rejects.toThrow(/offline\.access/);
  });
});
