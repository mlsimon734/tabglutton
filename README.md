<div align="center">

# Tabglutton

**Follow your curiosity without the tab backlog.** Your agent reads what you left open and
says what it would do with each tab, and why. You move what it got wrong, approve once, and
can undo it. What you keep lands in plain files you own. With no agent it still closes
duplicates and saves pages as Markdown.

For Firefox based browsers like [Zen Browser](https://zen-browser.app/) and Chromium browsers like [Helium](https://helium.computer/).

[![ci](https://github.com/mlsimon734/tabglutton/actions/workflows/ci.yml/badge.svg)](https://github.com/mlsimon734/tabglutton/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![firefox add-ons](https://img.shields.io/amo/v/tabglutton?logo=firefoxbrowser&logoColor=white&label=add-ons.mozilla)](https://addons.mozilla.org/firefox/addon/tabglutton/)
[![chrome web store](https://img.shields.io/chrome-web-store/v/dlploljcggbdcjcaiigmoagonmehglhi?logo=googlechrome&logoColor=white&label=chrome%20web%20store)](https://chromewebstore.google.com/detail/dlploljcggbdcjcaiigmoagonmehglhi)
[![npm](https://img.shields.io/npm/v/tabglutton-gullet?logo=npm&logoColor=white&label=gullet)](https://www.npmjs.com/package/tabglutton-gullet)
[![zen](https://img.shields.io/badge/Zen%20Browser-supported-F76F53)](#scope)
[![bun](https://img.shields.io/badge/built%20with-Bun-000000?logo=bun&logoColor=white)](https://bun.sh)
[![mcp](https://img.shields.io/badge/MCP-server-8A63D2)](#agent-bridge)
[![no telemetry](https://img.shields.io/badge/telemetry-none-4f6a3a)](#privacy)

</div>

---

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/demo-still.png">
  <img alt="Reviewing a digest: a reason beside every tab, one row dragged from Close to Read, a line typed for the note, then one Approve closes 41 tabs" src="docs/media/demo.gif">
</picture>

<sub>The tabs and sites are invented. The verdicts and reasons are from a real Claude run, replayed for the recording.</sub>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/cockpit-dark.png">
  <img alt="Tabglutton's full view: open tabs grouped by host, with duplicates detected" src="docs/media/cockpit-light.png">
</picture>

## The problem

An interesting link should not become another decision you owe your browser. Tabglutton
is for people who open blog posts, threads, articles, and repos out of curiosity, then
find themselves spending attention on the trail of unread tabs.

The job is triage you do not have to do yourself: drop the low-signal stuff — clickbait,
empty promotion — keep what matters for your current work, and file useful-but-not-now
material into Obsidian, where it waits without becoming required reading and without
occupying a tab.

## What it does

### 1. Dedup

The toolbar badge counts duplicate tabs in scope. Open the popup or the full view and they
are the first thing on the list: a **Duplicates** section, one group per canonical URL,
with the copy that survives marked `keep` and every other copy sitting under it — so the
badge's number is something you can read before you act on it. The keeper is chosen by
`lastAccessed`, then `active`, then `pinned`.

Close them all with **Dedup**, a whole set with its **Select extras** button, or the lot
with **Select all _n_** on the section rule — the last two put the copies in the normal
selection, so they can be devoured into Obsidian instead of just closed. A toast offers
Undo for ten seconds and restores tabs to their original positions.

If you would rather be told than check the badge, Settings → Duplicates has an optional
notice: once the count reaches a threshold you pick, a small Tabglutton pill appears in the
corner of the page you are on with the count, a **Dedup** button, and the same Undo. It is
in-browser UI, not a system notification, and it announces each pile once — it returns only
after the count has dropped below the threshold and climbed back, at most every 30 minutes.
Off by default.

URLs are canonicalized first (`src/normalize.ts`): lowercased host, `www.` and trailing
slash stripped, tracking params (`utm_*`, `fbclid`, `gclid`, `si`, …) dropped, remaining
params sorted, and optionally the `#fragment` removed.

### 2. Devour → Obsidian

Select tabs and hit **Devour**. Each one is read through
[Defuddle](https://github.com/kepano/defuddle) — the same extractor behind Obsidian's own
Web Clipper — formatted as markdown with frontmatter (title, source URL, author, site,
published date), filed into your vault under `Clippings/`, and closed.

> [!NOTE]
> You can include the Clippings directory in your main vault, or put it in a secondary
> agent-managed vault (LLM-wiki style) so agent-driven synthesis never pollutes your
> primary vault with noise. Either way it is a reference collection, not a reading list:
> nothing there is owed a second look.

**Markdown files** is the other destination: the same note saved into your browser's
download folder, for when there is no Obsidian. Pages that carry citation data, such as arXiv
or a journal's article page, can go to Zotero with their PDFs instead.

The popup opens on one line: how many tabs you have, how many are unloaded, how many nobody
has touched in a month, and one button for the next thing worth doing — review a waiting
digest, close duplicates, undo the close you just made, or open the full view.

The **full view** (`Alt+Shift+D`) is the workspace for triage: tabs grouped by host, an
inspector previewing exactly where each note will land, and keyboard triage throughout —
`j`/`k` to move, `space` to select, `d` to devour, `x` to close, `u` to undo, `/` to filter.
Its three views are **Tabs**, **Digest** (an agent's verdicts, below) and **Recent**: the last
seven days by day, each close with who made it and an Undo while it can still be undone, each
run of clips with where it went, and what came of each digest.

Every close can be undone — yours, Dedup's, Devour's, a site rule's and an agent's alike.

### 3. Agent bridge <a id="agent-bridge"></a>

This is the part in the recording above.

Tabglutton ships **Gullet**, a local MCP server. Turn the bridge on in settings, run its
one-time token setup command, and point Claude Code or Codex at
`bunx tabglutton-gullet`; your agent can then work your actual open tabs:

| Tool                | What it does                                             |
| ------------------- | -------------------------------------------------------- |
| `tabs_list`         | Metadata for every tab in scope — cheap across hundreds  |
| `tab_read`          | Full Defuddle extraction of one page                     |
| `tabs_load`         | Wake tabs the browser unloaded, so they become readable  |
| `tab_clip`          | File a tab where Devour files it, optionally closing it  |
| `tabs_close`        | Close a batch, returning a `batchId`                     |
| `undo_close`        | Reverse any batch                                        |
| `digest_report`     | Hand you a route for every tab to review; closes nothing |
| `zotero_attach_pdf` | Attach the PDF a paper in your Zotero library lacks      |

So "go through my 400 tabs, drop the noise, keep what matters for my current work, and
file the useful references for later" becomes a thing you can actually ask for. The agent
triages on metadata first, reads only the survivors, and judges them against the goals you
gave it — Tabglutton has no content classifier of its own, so the triage is only as good
as your agent and its instructions. You set the scope, and every close is a logged batch
you can undo.

An agent that should not close anything on its own sends a **digest** instead: each tab gets
one of five fates, which you review in the full view's Digest, moving any row you disagree
with, before anything closes. The lines it would add to your notes are yours to edit. One
Approve then does the lot, and one Undo reopens every tab it closed.

- **Track** — a deadline, or something in progress. It stays open, and once you
  approve it Gullet adds a line to a tracker note, with the due date when there is one.
- **Read** — something to read or watch start to finish. It goes to your reading list: a
  checklist note, Readwise, or another app your agent can save to. For Readwise, Gullet saves
  the page once you approve it, and the tab closes when Readwise confirms. Tabglutton can't
  check a save your agent makes, so there the tab closes only if the agent says it made one.
- **Note** — something you might need again. Once you approve it, Gullet appends one
  line to a running note for its topic, and the tab closes only when that line is written.
- **Close** — nothing worth keeping.
- **Leave open** — the agent could not read it, or you took it out of Close.

Gullet writes the digest itself to `Digests/` when it arrives, and the approved lines to
`Routes/`. Both folders are in your Obsidian vault, or in `~/Tabglutton` if you save pages as
Markdown files. The `digestMirror` and `routes` keys in Gullet's `config.json` move them or
switch them off.

The agent half is a skill, `/digest`, that ships with Gullet. It teaches the agent to keep
tabs for a reason it can check against your projects, to settle most tabs from facts before
reading any, and to ask you a few batched questions about the rest, remembering your answers
in an `Interests.md` note in your vault. The plugin adds the skill and Gullet to your agent
together:

```sh
# Claude Code
claude plugin marketplace add mlsimon734/tabglutton
claude plugin install tabglutton@tabglutton

# Codex
codex plugin marketplace add mlsimon734/tabglutton
codex plugin add tabglutton@tabglutton
```

Then ask for it: "digest my tabs", or `/tabglutton:digest` in Claude Code.

**It is deliberately hard to make this dangerous.** The bridge is off until you enable it.
It binds loopback only, authenticates with a shared token that never crosses the wire
(both ends prove knowledge of it against a nonce the other side chose), and checks the
extension origin. Waking tabs is a _second_, separate opt-in, because it's the only method
that acts on a page rather than reading one. Nothing is ever closed that the undo log
couldn't put back — if a tab can't be recorded, it's left open and reported as skipped.

Setup lives in [`gullet/README.md`](gullet/README.md); the design rationale, wire protocol,
and a long list of hard-won browser quirks are in [`docs/BRIDGE.md`](docs/BRIDGE.md).

## Install

**Firefox and Zen** — [on addons.mozilla.org](https://addons.mozilla.org/firefox/addon/tabglutton/).
**Chrome and Chromium** — [on the Chrome Web Store](https://chromewebstore.google.com/detail/dlploljcggbdcjcaiigmoagonmehglhi).

Two ways to run it from source:

**From source** (either browser):

```bash
bun install
bun run build              # → dist-firefox/ and dist-chrome/
```

- **Firefox / Zen** — `about:debugging` → This Firefox → Load Temporary Add-on → pick any
  file in `dist-firefox/`. For an install that survives restarts, see
  [signing](#dogfooding-a-signed-build).
- **Chrome** — `chrome://extensions` → enable Developer mode → Load unpacked →
  `dist-chrome/`. Chrome ignores the manifest's suggested shortcuts, so bind
  `Alt+Shift+G` (popup) and `Alt+Shift+D` (full view) yourself at
  `chrome://extensions/shortcuts`.

**Dev loop:**

```bash
bun start                  # build + launch Zen with the extension loaded
bun run start:firefox      # same, against regular Firefox
bun run start:chrome       # same, against Chromium
bun run check              # typecheck + format + lint + test — run before committing
```

## Scope

Zen has no workspace API for extensions, so "active workspace" is a heuristic:
`tab.hidden === false`. Current Zen leaves other workspaces' tabs out of the tab list
altogether, so in practice the scope is the active workspace. If it ever spans more than you
expect, switch to "This window" in Settings. Regular Firefox has no workspaces, so the same
setting counts every window's tabs there; Chrome counts the current window.

## Privacy

No analytics, no telemetry, no remote server, no account. Page content is extracted
in-page and goes exactly two places: where you file it (your Obsidian vault, your download
folder, or Zotero), and — only if you turn the bridge
on — a loopback socket to an MCP server running on your own machine. Anything an agent
reads over that socket goes wherever _that_ agent sends it, typically its model provider;
the bridge is how you hand pages to a tool you already trust, not a channel of ours. If you
connect Readwise, Gullet sends it the address, title and note of each page you approve. The
extension requests no permissions beyond what dedup and clipping need.

## Settings

Right-click the toolbar icon → Manage Extension → Preferences.

- **Where pages go** — Obsidian vault (the vault name is required) or Markdown files in the
  download folder, the clippings folder, and how notes are handed to Obsidian.
- **Site rules** — per-site subfolders, keep-open, close-without-saving, send-to-Zotero and
  tab-group rules, first match wins.
- **Papers** — send papers to Zotero, and the collection they land in.
- **Agent bridge** — off by default. Switching it on makes a token if there is none, then
  walks through saving it, adding Gullet to your agent, and checking it connected.
  Optionally lets an agent load unloaded tabs. Also where a digest puts your reading: a note,
  Readwise, or another app your agent can save to.
- **Duplicates** — ignore the part after `#` (default on), extra query params to ignore,
  which tabs count (this workspace or this window), and the optional duplicate notice.

## Dogfooding a signed build

To run on your real profile so it survives restarts, sign through Mozilla AMO's _unlisted_
channel (signed, not publicly listed). Create an AMO account, generate JWT credentials,
then:

```bash
cp .env.sample .env        # fill in WEB_EXT_API_KEY / WEB_EXT_API_SECRET
bun run sign               # builds, uploads, signs → web-ext-artifacts/*.xpi
```

Drag the `.xpi` onto `about:addons`. Upgrades are in-place and preserve extension storage.
Versions are `major.minor.patch.build`; bump the release triple normally and let
`bun run sign:dev` own the fourth part.

## Architecture

TypeScript compiled by Bun into `dist-firefox/` and `dist-chrome/` from one shared source
tree. `manifest.json` describes the Firefox shape and is patched in memory for Chrome;
`src/target.ts` is the single compile-time switch. Chrome additionally gets
`webextension-polyfill` inlined into a bundled service worker.

| Path                                         | Role                                                    |
| -------------------------------------------- | ------------------------------------------------------- |
| `src/background.ts`                          | Event wiring, badge, tab readiness                      |
| `src/dedup.ts` · `src/normalize.ts`          | Duplicate planning and URL canonicalization             |
| `src/clip-current.ts` · `src/clip-format.ts` | Defuddle extraction → markdown → `obsidian://`          |
| `src/bridge-*.ts` · `src/undo-log.ts`        | Agent bridge client, wire protocol, reversible closes   |
| `gullet/`                                    | MCP server + loopback WebSocket hub (zero dependencies) |
| `popup/` · `options/` · `onboarding/`        | UI surfaces, sharing one token system                   |

Contributor notes are in [`AGENTS.md`](AGENTS.md) and the guides it links — including a fairly brutal catalogue of
cross-browser behaviours that cost real debugging time (Chrome minting new tab ids on
discard, Gecko's failed-WebSocket reconnect penalty, CSP silently upgrading `ws://` to
`wss://`, and more).

## Acknowledgements

Page extraction is powered by [Defuddle](https://github.com/kepano/defuddle) by Steph Ango
([@kepano](https://github.com/kepano)), MIT licensed. Type is
[Young Serif](https://github.com/noirblancrouge/YoungSerif) by the Young Serif Project
Authors, under the SIL Open Font License. Both licenses ship with the packaged extension
under `THIRD_PARTY_LICENSES/`, beside the Chrome build's
[webextension-polyfill](https://github.com/mozilla/webextension-polyfill) license (MPL 2.0).

## License

[MIT](LICENSE) © Michael Simon
