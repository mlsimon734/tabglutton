// OAuth 2.0 authorization code flow with PKCE, as a public client ("Native App" in the
// X Developer Console): no client secret exists, so there is none to store or leak.
// The token asks for the bookmark scopes and nothing else; that is the point of this tool.

export const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
export const TOKEN_URL = "https://api.x.com/2/oauth2/token";

/** Bookmark read/write, the two scopes those endpoints also require, and refresh. */
export const SCOPES = [
  "tweet.read",
  "users.read",
  "bookmark.read",
  "bookmark.write",
  "offline.access",
] as const;

export const DEFAULT_REDIRECT_URI = "http://127.0.0.1:8975/callback";

/** Refresh this long before the access token's stated expiry. */
const EXPIRY_SKEW_MS = 60_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface StoredToken {
  clientId: string;
  redirectUri: string;
  userId: string;
  username: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope: string;
}

export interface TokenGrant {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Absent when the response leaves it out, so a refresh keeps the stored value. */
  scope?: string;
}

export class OAuthError extends Error {}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function randomVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(48)));
}

export async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function authorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

async function tokenRequest(
  fetch: Fetch,
  body: Record<string, string>,
  now: number,
): Promise<TokenGrant> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new OAuthError(`token endpoint answered ${response.status}: ${text.slice(0, 300)}`);
  }
  const json = JSON.parse(text) as Partial<{
    access_token: string;
    refresh_token: string;
    expires_in: number;
    scope: string;
  }>;
  if (!json.access_token || !json.refresh_token || typeof json.expires_in !== "number") {
    throw new OAuthError(
      "token endpoint answered without an access token, refresh token and expiry (was offline.access granted?)",
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: now + json.expires_in * 1000,
    ...(json.scope ? { scope: json.scope } : {}),
  };
}

/** Exchanges the callback's code; X lets a code live only 30 seconds. */
export function exchangeCode(
  fetch: Fetch,
  params: { clientId: string; redirectUri: string; code: string; verifier: string },
  now = Date.now(),
): Promise<TokenGrant> {
  return tokenRequest(
    fetch,
    {
      grant_type: "authorization_code",
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      code: params.code,
      code_verifier: params.verifier,
    },
    now,
  );
}

/** X rotates the refresh token on every use, so the caller must persist the result. */
export function refreshGrant(
  fetch: Fetch,
  clientId: string,
  refreshToken: string,
  now = Date.now(),
): Promise<TokenGrant> {
  return tokenRequest(
    fetch,
    { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken },
    now,
  );
}

export function needsRefresh(token: StoredToken, now: number): boolean {
  return token.expiresAt - EXPIRY_SKEW_MS <= now;
}

/** Scopes this tool needs that the granted token lacks. */
export function missingScopes(granted: string): string[] {
  const have = new Set(granted.split(/\s+/).filter(Boolean));
  return SCOPES.filter((scope) => !have.has(scope));
}
