# x-bookmarks

A small command-line tool that bookmarks X posts by URL or id and lists your bookmarks, through
the official X API with your own OAuth login. It exists so a tab sweep can bookmark the x.com
post tabs it finds with Tabglutton and then close them.

It is deliberately separate from the Tabglutton bridge. The bridge never clicks, types or acts as
you in a page, and Gullet holds no credentials (`docs/BRIDGE.md` §Trust boundary, §Security
model). This tool acts as you on X, so it lives outside that boundary: neither the extension nor
Gullet imports it, and only this tool reads its token.

## What the token can do

The login asks X for five scopes and no others:

| Scope            | Why                                              |
| ---------------- | ------------------------------------------------ |
| `bookmark.read`  | list your bookmarks                              |
| `bookmark.write` | add and remove bookmarks                         |
| `tweet.read`     | required by the bookmark endpoints               |
| `users.read`     | required by the bookmark endpoints; find your id |
| `offline.access` | a refresh token, so you log in once              |

The token cannot post, reply, like, follow or read or send DMs. That matters because a sweep
feeds an agent untrusted page text, and any agent with a shell can read a token file. The app is
a public client ("Native App"), so there is no client secret anywhere.

The token is stored at `~/.config/x-bookmarks/token.json` (`$XDG_CONFIG_HOME` replaces
`~/.config`), mode `0600`, and is refreshed automatically. To revoke it, remove the app under
x.com → Settings → Security and account access → Apps and sessions → Connected apps, and delete
the file.

## Setup (once)

1. Sign in at [console.x.com](https://console.x.com) with your X account and create a Project
   and an App.
2. Buy credits under Billing. Bookmarking costs $0.005 per request, and one request carries up
   to 25 posts, so a 35-post sweep is two requests ($0.01). Listing your own bookmarks is an
   "Owned Read" at $0.001 per post. There is no free tier, but a new account's first credit purchase with a saved credit or debit card earns a one-time $20 of free credits, which expire after 3 months ([free credits](https://docs.x.com/x-api/getting-started/free-credits)). Prices from
   [docs.x.com pricing](https://docs.x.com/x-api/getting-started/pricing), December 2026.
3. Put the app on the Pay-per-use package in Production: Apps → Manage apps → your app → Move to
   package → Pay-per-use, then move it to the Production environment. Without this, X has been
   reported to answer `client-not-enrolled` even after a successful login.
4. In the app, open User authentication settings (Set up, or Edit if already set up):
   - App permissions: **Read and write** (bookmarking is a write; DMs are not needed).
   - Type of App: **Native App**.
   - Callback URI / Redirect URL: **`http://127.0.0.1:8975/callback`**
   - Website URL: anything, for example this repository's URL.
5. Copy the **OAuth 2.0 Client ID** from the app's Keys and tokens tab. It is not a secret.
6. From the repository root, run:

   ```sh
   bun x-bookmarks/x-bookmarks.ts login --client-id <CLIENT_ID>
   ```

   The authorize page opens in your browser (the URL is also printed). Click Authorize. The
   command prints your username and `"missingScopes": []` when the token has everything it
   needs. If port 8975 is taken, register another callback and pass it with
   `--redirect-uri http://127.0.0.1:<port>/callback`.

## Commands

Every command prints JSON on stdout and exits 0 only when everything it was asked to do
succeeded.

```sh
bun x-bookmarks/x-bookmarks.ts bookmark <url|id>...    # bookmark posts, 25 per request
bun x-bookmarks/x-bookmarks.ts unbookmark <url|id>...  # remove bookmarks, one request each
bun x-bookmarks/x-bookmarks.ts list -n 50              # newest bookmarks first (default 20)
```

`bookmark` accepts `x.com` and `twitter.com` status URLs (`/<user>/status/<id>`,
`/i/status/<id>`, `/i/web/status/<id>`, with or without `/photo/1`, query strings and so on) or a
bare id, and reports one result per argument:

```json
{
  "ok": false,
  "done": 1,
  "failed": 1,
  "results": [
    { "input": "https://x.com/jack/status/20", "id": "20", "ok": true },
    { "input": "https://x.com/home", "id": null, "ok": false, "error": "not an X post URL or id" }
  ]
}
```

If X refuses a whole request (a rate
limit, an expired login), every post from that request on is reported failed with X's message,
including when the rate limit resets, and nothing after it is sent.

`list` returns `{ id, url, text, createdAt, author: { id, username, name } }` per bookmark.

## Sweep recipe: bookmark the x.com tabs, then close them

1. Find the post tabs with Tabglutton, without reading them: `tabs_list` with
   `groupBy: "domain"` to see how many x.com tabs there are, then `tabs_list` with
   `query: "x.com"` (and `"twitter.com"` if any). Keep the tabs whose URL contains `/status/`.
   The URL is all this tool needs, so discarded tabs need no `tabs_load` or `tab_read`.
2. Bookmark them all in one call, passing every URL:
   `bun x-bookmarks/x-bookmarks.ts bookmark <url> <url> ...`
3. Close only the tabs whose result has `"ok": true`, with one `tabs_close` call over their tab
   ids. A failed bookmark leaves its tab open; report it with its error.
4. Report the `batchId` from `tabs_close`; `undo_close` with it reopens the tabs.

To see what has been bookmarked (in a later session, or to check a sweep), run
`bun x-bookmarks/x-bookmarks.ts list -n 50`.

## Development

Tests stub the HTTP layer (`tests/fake-fetch.ts`) and cover URL parsing, token refresh and
request shaping. `bun run typecheck` includes this directory through `x-bookmarks/tsconfig.json`,
and `bun test` picks up `x-bookmarks/tests/`.
