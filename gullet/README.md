# Gullet

The sidecar half of Tabglutton's agent bridge — the pipe tab content passes through on its
way to a coding agent. One side is an **MCP server over stdio**, spawned by whatever agent
harness you use; the other is a **WebSocket server on loopback** that browsers running
Tabglutton dial into.

Architecture, trust boundary, and phasing live in
[`docs/BRIDGE.md`](https://github.com/mlsimon734/tabglutton/blob/main/docs/BRIDGE.md).
This file is the setup guide.

```
Claude Code ──MCP (stdio)──► Gullet ──WebSocket (automatic loopback port)──► browsers
```

Zero dependencies: it runs on Bun's built-ins alone. Install Bun, then let your MCP client
launch the published package with `bunx tabglutton-gullet`; no checkout is required.

**Two names, one product.** "Gullet" is the internal name for this sidecar; everything a
user or an agent sees says **Tabglutton**. So the MCP server registers as `tabglutton`, the
tools appear under that namespace, and the token is `TABGLUTTON_TOKEN`. `GULLET_TOKEN` and
`GULLET_PORT` still work as aliases.

## Setup

1. **Turn the bridge on in the browser.** Tabglutton → Settings → _Agent bridge_ → enable,
   then **Generate** a token and copy it. The bridge is off until you do this, and no
   socket is opened while it is off.

2. **Write the global token file.** The settings page renders a shell command with your
   token filled in. _Copy setup command_ and run it once. It creates the directory privately
   and writes the secret to `~/.config/tabglutton/token` with mode `0600` (under
   `$XDG_CONFIG_HOME` instead when set). The token does not go into an MCP config.

3. **Register Gullet with your agent.** In Claude Code and Codex, the plugin adds the server
   and the `/digest` skill together. Bun still has to be installed.

   ```sh
   # Claude Code
   claude plugin marketplace add mlsimon734/tabglutton
   claude plugin install tabglutton@tabglutton

   # Codex
   codex plugin marketplace add mlsimon734/tabglutton
   codex plugin add tabglutton@tabglutton
   ```

   If you registered Gullet by hand before, remove that entry first (`claude mcp remove
   tabglutton --scope user`, or the `[mcp_servers.tabglutton]` table in Codex's config), or
   the agent sees every tool twice.

   To register only the server, or for any other client, pick the shape it accepts.

   Claude Code, for every project:

   ```sh
   claude mcp add --scope user tabglutton -- bunx tabglutton-gullet
   ```

   Codex CLI and Codex desktop, in `~/.codex/config.toml`:

   ```toml
   [mcp_servers.tabglutton]
   command = "bunx"
   args = ["tabglutton-gullet"]
   startup_timeout_sec = 30
   tool_timeout_sec = 240
   ```

   Claude Desktop/Cowork and clients that accept the standard JSON shape:

   ```json
   {
     "mcpServers": {
       "tabglutton": { "command": "bunx", "args": ["tabglutton-gullet"] }
     }
   }
   ```

   `npx -y tabglutton-gullet` is also supported when a client already standardizes on
   `npx`; the package still requires Bun because its executable uses Bun's runtime.

   To run an unpublished checkout while developing, replace the command with:

   ```sh
   bun --no-env-file --config=/dev/null /path/to/tabglutton/gullet/gullet.ts
   ```

   Keep both flags. Clients start Gullet in the project you are working in, and without them
   Bun loads that project's `.env` and `bunfig.toml`, which can run commands as you. The
   published package sets them itself.

   `bunx` and `npx` run a project's own `node_modules/.bin/tabglutton-gullet` if it has one.
   If you open projects you don't trust, install the package once with
   `bun add -g tabglutton-gullet` and use the full path of the installed command (in the
   folder `bun pm bin -g` prints) in place of `bunx tabglutton-gullet`.

4. **Start a session.** The agent spawns Gullet, which attaches to the background hub —
   starting one on an approved port if none is running yet (see _The background hub_ below).
   The browser is usually connected to it already; if it is not, its reconnect loop finds it
   within a few seconds while its extension page is awake, worst case ~30 seconds when the
   page had suspended. The toolbar badge shows a terracotta dot while the connection is live.
   When the session ends its Gullet exits, and the hub stays listening for the next one.

There is no app to launch and no per-session step. Multiple browsers can be connected at
once — a Zen window and a Chrome profile, say — and each tool call picks one with the
`browser` argument.

## The `/digest` skill

The tools let an agent work your tabs; the `/digest` skill, which ships in this package, is
what teaches it to triage them the way Tabglutton is built for: keep a tab only for a reason
it can check, settle most tabs from facts before reading any, ask you a few questions per
run about the rest, and hand you a route for every tab with `digest_report`. It reads and
appends to one file of yours, an `Interests.md` note in your Obsidian vault or in `~/Tabglutton`, and only with
your own answers, shown to you first; it asks where that note is when it cannot find
exactly one.

The plugin in step 3 installs it. Ask for a digest of your tabs, or run `/tabglutton:digest` in
Claude Code. For an agent without plugins, copy
[`skills/digest/SKILL.md`](https://github.com/mlsimon734/tabglutton/blob/main/gullet/skills/digest/SKILL.md)
to wherever it looks for skills.

## Configuration

Gullet reads settings from `${XDG_CONFIG_HOME:-$HOME/.config}/tabglutton/config.json`.
The file is safe to keep in a dotfiles repository because Gullet rejects an inline
`"token"` key; it may contain only settings and a pointer to the secret.

```jsonc
{
  "port": "auto",
  "tokenFile": "token",
}
```

`tokenFile` defaults to `${XDG_CONFIG_HOME:-$HOME/.config}/tabglutton/token`. Relative
paths are resolved from the directory containing `config.json`. To read from a secret
manager instead, use `tokenCommand` in place of `tokenFile`:

```jsonc
{
  "port": "auto",
  "tokenCommand": "op read op://Private/Tabglutton/token",
}
```

The command runs through `sh` from the config directory and its trimmed stdout is the
token. Gullet bounds each attempt at five seconds. A timeout or nonzero exit is reported
to the MCP client with stderr attached while the process keeps retrying with backoff;
unlocking the secret manager heals the same MCP session.

Resolution is additive, so existing setups keep working. The first configured token wins:

```text
--token -> TABGLUTTON_TOKEN / GULLET_TOKEN
        -> tokenCommand -> tokenFile -> the default global token file
        -> ./.env
```

`./.env` is consulted **last**, and only when the global token file is not there at all. It
is the one source read out of a directory you did not choose — an MCP host sets this
process's working directory to whatever project your agent session started in, so a cloned
repository can ship a `.env` naming a token its author knows. Last means it can supply a
token nothing else had, and can never silently replace the one the setup command wrote.
It answers only when the global file is absent — a file that exists and is empty is a
half-finished setup, and reports itself as one rather than handing the realm to a `.env`.
(It previously outranked the global file; the move landed with the wire-protocol-3 release.)

Port selection uses `--port`, then `TABGLUTTON_PORT` / `GULLET_PORT`, then the global
config, then automatic discovery. A fixed number must match the browser's fixed-port
setting. Process arguments are visible to other local users, so `--token` is best kept for
temporary diagnosis; prefer the global file, a secret-manager command, or the environment.

Automatic mode uses the ordered candidate set shared with the extension: `4589`, `20317`,
`17483`, `27613`, and `24193`. It discovers an existing same-token hub before binding, so
multiple Claude Code and Codex sessions converge even if an earlier candidate later frees up.

Each `digest_report` is also written as a markdown note, by Gullet, straight to disk:
into `Digests/`, named `<date> <feed hosts>.md`. That folder is in the Obsidian vault Tabglutton
files clips into, or in `~/Tabglutton` when clips go to Markdown files. A vault that cannot be
found is reported, never swapped for `~/Tabglutton`. The note is written once — a re-sent report finds its own note by
the `digest_id` in its frontmatter — and never overwrites a note that is already there.
`digestMirror` in `config.json` turns it off or moves it; an absolute `folder` is used as it is, with or without a vault:

```jsonc
{
  "digestMirror": { "enabled": true, "folder": "Digests" },
}
```

A digest's lines go to the same place, but only after you approve them. In the Digest panel
you can edit each line and the note it goes to; Approve, or one section's own button, then has
Gullet write them. A Note row's line goes to its topic note (`Routes/<topic>.md`, created if it is new), a
Track row's to the tracker note (`Routes/Tracker.md`), and a Read row's to `Routes/Reading.md`
when the reading list in Tabglutton's settings is a note: a link to the page and the one-line
reason, a checkbox for "to try", for reading and for tracked items (with the due date),
and a block id such as `^tg-0123456789ab-4` that lets Gullet find its own line again, to
replace it when you edit it or take it out when you move the row. A line you changed yourself is left alone. Lines are built from the report's checked fields with every markup character
escaped, never from markdown the agent wrote, and a topic that is not a bare note name is
refused, and so is a `note` topic that is the tracker note's name. Gullet tells the extension which lines it wrote, and a Note or Read row in the Digest panel closes only once its line
is written. Approving needs a running Gullet: the background hub below stays
up for six hours after your last agent session, and until one runs the rows say so and stay
open. An extension older than 0.6.0 has no approval step, so for it Gullet still writes the
lines as the report arrives. `routes` follows `digestMirror`: `enabled` and `folder`
mean the same, in the same place, and `tracker` names the tracker note:

```jsonc
{
  "routes": { "enabled": true, "folder": "Routes", "tracker": "Tracker" },
}
```

With `routes.enabled: false` nothing is appended, and Note rows stay open with the reason.

If the reading list is **Readwise**, the Read section's button has Gullet save each page there,
with its line as the page's note, and the tab closes once Readwise confirms. This needs no vault.
Connect it in Tabglutton's settings with a token from
[readwise.io/access_token](https://readwise.io/access_token). Gullet checks the token, then keeps
it in `~/.config/tabglutton/services/readwise` (mode `0600`); the browser does not store it. A page
already in Readwise counts as saved and keeps the note it has. Readwise takes about 50 pages a
minute, so a long list can need a second press: the pages left over stay open and say so.

If it is another app, your agent saves pages there with its own tools and says so in the report
(`savedTo`). Gullet cannot check that, and the panel says "not checked". `tabs_list` tells the
agent which of these you chose.

Diagnostics go to **stderr**; stdout is the MCP transport and carries nothing else.

### The background hub

The process your agent harness spawns does not talk to the browser itself. The first one to
find no hub running starts a small **detached hub** and attaches to it; every session after
that attaches to the same one. The point is the browser's side of it: with a hub always
listening, the browser holds a connection that already exists when your session starts,
instead of one that has to be discovered and dialled each time — which is where this bridge
has historically lost its first tool call.

It stays out of the way by design. It exits by itself after six hours with no session
attached, it stands aside when a newer Gullet arrives, it keeps your browser's background
page awake only while a session is actually attached, and it holds nothing beyond the same
loopback port, token, and origin check every other part of the bridge uses. Its log is
`${XDG_STATE_HOME:-$HOME/.local/state}/tabglutton/hub.log`, rewritten each time a hub
starts.

Pass `--no-detach` (or `"detach": false` in `config.json`) to serve the browser from the
session process instead, which is the older behaviour and the easier one to debug — the
hub's diagnostics then come out on that process's stderr with everything else.

## Tools

| Tool                | What it does                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabs_list`         | Metadata for every open tab — id, title, url, `lastAccessed`, `discarded`, `pinned`, `active`, window, and `hidden` on Firefox/Zen; `dupOf` on a duplicate (the copy Dedup keeps), `clipped`, and `openedAt` / `openedFrom` when known. `domain` pulls one site exactly; `groupBy: "domain"` counts per site. No page content, so it stays cheap across hundreds of tabs. |
| `tabs_load`         | Reloads discarded tabs so they can be read, ≤20 per call, a few at a time. Off by default — see below.                                                                                                                                                                                                                                                                    |
| `tab_read`          | Extracts one loaded tab as clean markdown via Defuddle, up to 50,000 characters by default (`maxChars`). A paper PDF on arXiv, OpenReview, ACL Anthology or PMLR answers with its abstract page.                                                                                                                                                                          |
| `tab_clip`          | Files a tab exactly as the popup's Devour does — into Obsidian or as a markdown file, per your setting. Reports which, and who confirmed it. Optionally closes it after.                                                                                                                                                                                                  |
| `tabs_close`        | Closes tabs. Records the batch first and returns a `batchId`.                                                                                                                                                                                                                                                                                                             |
| `undo_close`        | Reopens a recorded batch.                                                                                                                                                                                                                                                                                                                                                 |
| `digest_report`     | Hands Tabglutton a route for every tab of a sitting (track / read / note / close / could not read), at most 150 tabs a report. Stored and shown in the full view's Digest panel; nothing is closed on receipt. Gullet writes the digest as a note and the approved lines (above).                                                                                         |
| `zotero_attach_pdf` | Attaches the PDF a Zotero item lacks, from its address or DOI on arXiv, OpenReview, ACL Anthology, PMLR or ACM (ACM needs the paper loaded in a tab). Never adds a second PDF or opens a tab. Needs Route papers to Zotero on.                                                                                                                                            |

Deliberately absent: navigate, click, type, evaluate. The agent can read what you already
chose to open, file it, and clean up — it cannot act as you. Adding anything richer means
revisiting the prompt-injection posture in
[`docs/BRIDGE.md`](https://github.com/mlsimon734/tabglutton/blob/main/docs/BRIDGE.md)
first.

`tabs_load` is the one tool that acts on a page rather than observing it, so it has its own
switch — **Agent bridge → "Let agents load unloaded tabs"** in Tabglutton's settings — and
enabling the bridge does not enable it. Until it is on, the tool answers `not-enabled` with
that instruction, so an agent can tell you what to flip. Even on, all it does is reload a
tab you already opened; the URL never comes from the agent.

`tabs_list` with no `browser` argument fans out across every connected browser and tags
each tab with its origin. The tab-scoped tools refuse to guess between two browsers, since
tab ids only mean something within one.

## Suggested workflow

Triage on metadata first. In a 300-tab backlog most tabs are discarded (unloaded), and
`tab_read` cannot reach those. Cutting on title, URL, and age before reading anything is
what makes triaging that many tabs affordable in tokens — and it also keeps the survivors
few enough to be worth waking.

Then wake the survivors in batches: one `tabs_load` per 20 tabs, not one per tab. Loads run
three at a time under a fixed budget per call, so a batch is bounded by the slowest few
pages rather than by their sum, and each tab comes back `ready`, `pending` (still loading,
or not reached — ask again), or `failed` (gone, or not an http(s) page). Read the `ready`
ones. With loading switched off, `tab_read` fails with `tab-discarded` instead and those
tabs are yours to open by hand.

## Troubleshooting

**Several agent sessions at once.** Supported, and nothing needs configuring. Sessions
attach to the shared background hub described above and proxy through it, so every session
sees the same tabs. You may see more `tabglutton-gullet` processes than you have sessions —
some MCP clients spawn more than one, and one of them is the hub, which is meant to outlive
all of them.

**A Gullet process that will not go away.** That is the hub, and it is doing its job:
holding the browser's connection open between your sessions. It exits on its own after six
idle hours, retires when a newer Gullet attaches, and takes a `SIGTERM` if you want it gone
now. `--no-detach` keeps every future session's hub inside the session process instead.

**"No browser is connected."** The bridge is off in Tabglutton's settings, no token has
been generated, fixed-port settings do not match, or the browser has not re-dialled yet — a first
call waits up to 45s for the browser's backstop alarm (30s cadence, on Firefox too) to
fire and the dial to land, so this answer normally means configuration, not timing. The
settings page shows live connection status. A browser with no session attached deliberately
lets its background page suspend, so it is _usually_ but not always connected between
sessions; the wait covers that gap.

**Tool calls cancelled by the client.** A first call can legitimately hold for the 45s
connect wait, and a slow method holds for its own 45s request budget after that — ~90s
for most tools. `tab_clip` and `zotero_attach_pdf` get 180s instead, since filing a paper
waits on Zotero and its PDF download, so one of those can hold ~225s. Most MCP clients
default to a 60s deadline (the MCP TypeScript SDK and Codex both do); give your client at
least 240s or a slow-but-healthy call surfaces as a bare cancellation instead of an answer. Claude Code: `MCP_TOOL_TIMEOUT`
(milliseconds). Codex: `tool_timeout_sec` per server — this repo's `.codex/config.toml`
sets it to 240.

**The browser dials but nothing reaches Gullet.** If the extension's console shows a
WebSocket close code of **1015** and Gullet logs nothing at all, the extension CSP is
upgrading `ws://` to `wss://` and Gullet is being handed a TLS ClientHello. `manifest.json`
must declare `content_security_policy.extension_pages` explicitly — Firefox's MV3 default
includes `upgrade-insecure-requests`, which does this to loopback WebSockets as well.

**Discovery takes minutes instead of seconds.** If the extension only connects long after
Gullet started — or not at all — inspect the extension's background console via
`about:debugging#/runtime/this-firefox` → Tabglutton → _Inspect_ (its `[tabglutton]`
lines do not appear in the Browser Console). `bridge dial timed out after 120000ms`
repeating against a Gullet that answers `curl` instantly means the browser itself cannot
complete a loopback WebSocket: verified live in a ~1,050-tab Zen where dials sat two full
minutes without a SYN ever reaching the wire, while the Browser Console (Cmd-Shift-J)
showed Firefox's own Push service failing with
`PushServiceWebSocket … NS_ERROR_SOCKET_CREATE_FAILED`. The bridge is not misconfigured
and no setting fixes it — restart the browser.

**"Token mismatch."** `TABGLUTTON_TOKEN` and the token in Tabglutton's settings differ.
Regenerating the token in settings invalidates any sidecar still holding the old one.

**Every candidate is unavailable.** Gullet reports one summary and keeps retrying with
backoff. A same-token Gullet is joined automatically; markerless services, incompatible
versions, and different-token realms are skipped. Freeing any candidate heals the running
MCP session. If policy requires one known endpoint, select **Fixed port** in Tabglutton and
pass that number with `--port`.

**Nothing in the logs.** Gullet writes to stderr, which most agent harnesses hide. Run it
by hand to watch it:

```sh
TABGLUTTON_TOKEN=<token> bunx tabglutton-gullet
```

Then poke the selected socket directly (stderr prints the chosen port; `4589` is shown here):

```sh
bunx wscat -c ws://127.0.0.1:4589 -H 'Origin: moz-extension://test'
```

You should get a `challenge` frame back. Without the `Origin` header the upgrade is
refused with 403 — that check is what stops a hostile web page from opening the socket
from inside your browser.

## Development

```sh
bun run typecheck:gullet   # from the repo root
bun test                   # protocol, config, selection, MCP, and a live-socket hub test
```

The wire contract lives in
[`src/bridge-protocol.ts`](https://github.com/mlsimon734/tabglutton/blob/main/src/bridge-protocol.ts)
and is imported by both halves, so extension and sidecar are typechecked against one definition.

### Releasing

The npm package is built by Bun and published by `.github/workflows/release.yml` when a
`v*` tag is pushed, using npm **trusted publishing** — a short-lived OIDC credential minted
for that one run, so no npm token exists in the repository. That job is switched off until
the repository variable `PUBLISH_GULLET_TO_NPM` is set to `true`, because a sidecar must
never reach npm ahead of the extension carrying the same `BRIDGE_PROTO`: there is no
downgrade path, and an early publish breaks the handshake for every installed user. The
order to turn it on, and the npm-side configuration it needs, are in
[`docs/STORE.md`](https://github.com/mlsimon734/tabglutton/blob/main/docs/STORE.md) §6.
