#!/usr/bin/env bun
// x-bookmarks: bookmark X posts by URL or id, and list your bookmarks, through the
// official X API with your own bookmark-only OAuth token. Standalone on purpose: the
// Tabglutton bridge never imports it and never sees the token. See README.md.

import { XClient } from "./src/api.js";
import {
  DEFAULT_REDIRECT_URI,
  authorizeUrl,
  challengeFor,
  exchangeCode,
  missingScopes,
  randomVerifier,
  type StoredToken,
} from "./src/oauth.js";
import { parsePostId } from "./src/post-id.js";
import { defaultTokenPath, validToken, writeToken } from "./src/token-store.js";

const USAGE = `usage:
  x-bookmarks login --client-id <CLIENT_ID> [--redirect-uri ${DEFAULT_REDIRECT_URI}]
  x-bookmarks bookmark <url|id>...
  x-bookmarks unbookmark <url|id>...
  x-bookmarks list [-n 20]`;

const LOGIN_TIMEOUT_MS = 5 * 60_000;

class UsageError extends Error {}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function flag(args: string[], ...names: string[]): string | undefined {
  const at = args.findIndex((arg) => names.includes(arg));
  if (at === -1) return undefined;
  const value = args[at + 1];
  if (value === undefined) throw new UsageError(`${args[at]} needs a value`);
  args.splice(at, 2);
  return value;
}

/** Waits for X to redirect the browser back with ?code=…&state=…. */
function awaitCallback(redirectUri: string, state: string): Promise<string> {
  const redirect = new URL(redirectUri);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.stop(true);
      reject(new Error("no login callback within 5 minutes"));
    }, LOGIN_TIMEOUT_MS);
    const finish = (outcome: () => void, page: string, status = 200): Response => {
      clearTimeout(timer);
      // Settle after the page has been sent: a rejection ends the process at once.
      setTimeout(() => {
        server.stop(true);
        outcome();
      }, 100);
      return new Response(page, {
        status,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    };
    const server = Bun.serve({
      hostname: redirect.hostname,
      port: Number(redirect.port || 80),
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname !== redirect.pathname) return new Response("not found", { status: 404 });
        // A request without this login's state is not X's redirect (a reloaded old tab,
        // a stray local request): refuse it and keep waiting for the real one.
        if (url.searchParams.get("state") !== state) {
          return new Response("State mismatch.", { status: 400 });
        }
        const error = url.searchParams.get("error");
        if (error)
          return finish(
            () => reject(new Error(`X refused the login: ${error}`)),
            `Login refused: ${error}`,
            400,
          );
        const code = url.searchParams.get("code");
        if (!code)
          return finish(() => reject(new Error("login callback had no code")), "No code.", 400);
        return finish(() => resolve(code), "x-bookmarks is logged in. You can close this tab.");
      },
    });
  });
}

async function login(args: string[], tokenPath: string): Promise<void> {
  const clientId = flag(args, "--client-id");
  if (!clientId)
    throw new UsageError("login needs --client-id (the OAuth 2.0 Client ID of your X app)");
  const redirectUri = flag(args, "--redirect-uri") ?? DEFAULT_REDIRECT_URI;

  const verifier = randomVerifier();
  const state = randomVerifier();
  const url = authorizeUrl({
    clientId,
    redirectUri,
    state,
    challenge: await challengeFor(verifier),
  });
  const callback = awaitCallback(redirectUri, state);
  process.stderr.write(
    `Open this URL to authorize x-bookmarks (bookmark scopes only):\n\n${url}\n\n`,
  );
  if (process.platform === "darwin")
    Bun.spawn(["open", url], { stdout: "ignore", stderr: "ignore" });

  const code = await callback;
  const grant = await exchangeCode(fetch, { clientId, redirectUri, code, verifier });
  const me = await new XClient(fetch, grant.accessToken).me();
  const scope = grant.scope ?? "";
  const token: StoredToken = {
    clientId,
    redirectUri,
    userId: me.id,
    username: me.username,
    ...grant,
    scope,
  };
  await writeToken(tokenPath, token);
  print({
    ok: true,
    username: me.username,
    userId: me.id,
    scope,
    missingScopes: missingScopes(scope),
    tokenFile: tokenPath,
  });
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  const tokenPath = defaultTokenPath();

  switch (command) {
    case "login":
      await login(args, tokenPath);
      return 0;

    case "bookmark":
    case "unbookmark": {
      if (args.length === 0) throw new UsageError(`${command} needs at least one post URL or id`);
      const parsed = args.map((input) => ({ input, id: parsePostId(input) }));
      const ids = [...new Set(parsed.flatMap(({ id }) => (id ? [id] : [])))];
      const byId = new Map<string, { ok: boolean; error?: string }>();
      if (ids.length > 0) {
        const token = await validToken(tokenPath, fetch);
        const client = new XClient(fetch, token.accessToken);
        const outcome =
          command === "bookmark"
            ? await client.bookmark(token.userId, ids)
            : await client.unbookmark(token.userId, ids);
        for (const result of outcome) byId.set(result.id, result);
      }
      const results = parsed.map(({ input, id }) =>
        id
          ? { input, id, ...byId.get(id) }
          : { input, id: null, ok: false, error: "not an X post URL or id" },
      );
      const failed = results.filter((result) => !result.ok).length;
      print({ ok: failed === 0, done: results.length - failed, failed, results });
      return failed === 0 ? 0 : 1;
    }

    case "list": {
      const raw = flag(args, "-n", "--limit") ?? "20";
      const limit = Number(raw);
      if (!Number.isInteger(limit) || limit < 1)
        throw new UsageError(`-n must be a positive integer, got ${raw}`);
      const token = await validToken(tokenPath, fetch);
      const bookmarks = await new XClient(fetch, token.accessToken).list(token.userId, limit);
      print({ ok: true, count: bookmarks.length, bookmarks });
      return 0;
    }

    default:
      throw new UsageError(command ? `unknown command: ${command}` : "no command given");
  }
}

// exitCode, not exit(): the process ends once stdout has drained, so a large JSON
// answer read through a pipe is never cut short.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    print({ ok: false, error: message, ...(error instanceof UsageError ? { usage: USAGE } : {}) });
    process.exitCode = error instanceof UsageError ? 2 : 1;
  },
);
