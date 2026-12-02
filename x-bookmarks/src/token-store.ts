// The token lives outside the repo, readable only by its owner, and is refreshed in
// place. Nothing else in Tabglutton (the extension, Gullet) reads this file.

import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { OAuthError, needsRefresh, refreshGrant, type Fetch, type StoredToken } from "./oauth.js";

const REREAD_ATTEMPTS = 5;

export function defaultTokenPath(env: Record<string, string | undefined> = process.env): string {
  const configHome = env.XDG_CONFIG_HOME?.trim() || (env.HOME ? join(env.HOME, ".config") : null);
  if (!configHome) throw new Error("neither XDG_CONFIG_HOME nor HOME is set");
  return join(configHome, "x-bookmarks", "token.json");
}

export async function readToken(path: string): Promise<StoredToken | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return JSON.parse(text) as StoredToken;
}

/** Written beside the target and renamed over it, so a reader never sees half a file. */
export async function writeToken(path: string, token: StoredToken): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(token, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

export class NotLoggedInError extends Error {
  constructor(path: string) {
    super(`no token at ${path}; run: bun x-bookmarks/x-bookmarks.ts login --client-id <CLIENT_ID>`);
  }
}

/**
 * A token whose access token is good for at least another minute, refreshing and
 * persisting it first if not. If the refresh is refused, another process may have
 * rotated the refresh token a moment ago: re-read the file and use its token if it
 * changed, rather than sending the user back through login.
 */
export async function validToken(
  path: string,
  fetch: Fetch,
  now = Date.now(),
  rereadDelayMs = 200,
): Promise<StoredToken> {
  const token = await readToken(path);
  if (!token) throw new NotLoggedInError(path);
  if (!needsRefresh(token, now)) return token;

  try {
    const grant = await refreshGrant(fetch, token.clientId, token.refreshToken, now);
    const refreshed: StoredToken = { ...token, ...grant };
    await writeToken(path, refreshed);
    return refreshed;
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    // The winning process may still be between its refresh and its write.
    for (let attempt = 0; attempt < REREAD_ATTEMPTS; attempt++) {
      if (attempt > 0) await Bun.sleep(rereadDelayMs);
      const reread = await readToken(path);
      if (reread && reread.refreshToken !== token.refreshToken && !needsRefresh(reread, now))
        return reread;
    }
    throw new OAuthError(`${error.message}; log in again with the login command`);
  }
}
