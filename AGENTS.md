# Repository Guidelines

The measured histories behind these rules live in `docs/ENGINEERING.md` (the `§` references below) and `docs/BRIDGE.md`. **Before touching bridge, clip, permission, icon, build, or release code, read the matching section there** — several of these rules exist precisely because a plausible simplification once undid the fix they pin.

## Project structure

Bun-powered TypeScript WebExtension ("Tabglutton") for Zen Browser, Firefox, and Chrome, plus `gullet/`, the agent-bridge sidecar (its own `AGENTS.md`).

- `src/` — `background.ts` wires browser events and owns `clipTab`/`ensureTabReady`; `dedup.ts` plans duplicate closures (`pickKeeper` lives here); `normalize.ts` canonicalizes URLs; `storage.ts` settings; `grouping.ts` and `site-rules.ts` rule-based grouping and user-editable site rules; `clip-current.ts` the Defuddle extractor injected by Devour; `clip-format.ts` Obsidian markdown + the `obsidian://new` URL; `clip-file.ts` the file destination, `path-segment.ts` the file-name rules it and digest topics share; `clip-guard.ts` the thin-extraction floor; `tab-extract.ts` the clocks and pool every extraction runs under, `read-settle.ts` the wait for a page to render; `clip-memory.ts` what has been clipped; `zotero.ts` the Zotero local API route, `zotero-item.ts` a page's citation tags mapped to an item; `permissions.ts` grant prompts and their user-facing sentences; `bridge-setup.ts` and `onboarding-steps.ts` the pure halves of Settings' bridge steps and the walkthrough; `serialize.ts` the queues; `diagnostics.ts` the "Copy diagnostics" vocabulary; `target.ts` exposes `IS_CHROME`. Bridge: `bridge-protocol.ts` (wire contract, shared with the sidecar), `bridge-client.ts` (loopback WebSocket client + alarm-driven reconnect), `bridge-methods.ts` (tool implementations). Closing: `tab-close.ts` (the one closer and its undo, for every surface), `undo-log.ts` (the batches, pure), `recent.ts` (the full view's Recent, a pure read of the undo log, clip memory and digests; `site-icons.ts` keeps its favicons, one per host; `popup/recent-panel.ts` draws it). `page-ledger.ts` is the pure page ledger, `page-ledger-store.ts` its listeners and storage.
- `popup/` (`lib.ts` builds the list model both the popup and the Devour cockpit render — duplicate sets lead it instead of appearing in their host groups, so every tab renders once; §Popup list model; async list rebuilds go through a press gate (`createPressGate`) and a closed tab's row drops in place before the rebuild, because a rebuild between mousedown and mouseup loses the × click on Gecko; every rebuilding list keeps focus through `createFocusClaim` and `focusSurvivor`, never on `<body>`; the full view also follows tab events on its own (`createCoalescer`, `rebuildInPlace`); §Row close; both surfaces render rows through `tab-rows.ts` and read keys through `listCommand`, so a key or row change lands in both; `backlog.ts` is the popup's headline, `suggestions.ts` what it offers to do once a switch in Settings is on (facts only, never a timer or a surface outside the popup); `controls.css` the one button, form and row system every page imports after `tokens.css`), `options/`, `onboarding/`, `redirect/` (the cross-browser `obsidian://` launch shim), `icons/`.
- `manifest.json` is the Firefox shape, patched in memory for Chrome by `build.ts` (`--target=firefox|chrome|all` → `dist-firefox/`, `dist-chrome/`). `dist-*/`, `.dev-profile*`, and `web-ext-artifacts/` are generated output. `scratch-chrome/` holds gitignored, local-only CDP harnesses — copy it across worktrees rather than reinventing it.
- Docs: `docs/BRIDGE.md` (bridge design, wire protocol, tool surface, open questions), `docs/ENGINEERING.md` (measured histories), `docs/STORE.md` (AMO/CWS listing; screenshots §5, credentials §7), `gullet/README.md` (sidecar setup, config, troubleshooting), `CHANGELOG.md`.

## Cross-browser build

- Sources stay shared: `src/target.ts` is checked in as `TARGET = "firefox"` and `build.ts` rewrites the compiled `dist-chrome/src/target.js`; sources are never mutated. Chrome uses `webextension-polyfill`, inlined into the `Bun.build` service worker and injected as `vendor/browser-polyfill.js` into the HTML pages, before the module script tag.
- Chrome manifest patches, all in `build.ts`: drop `browser_specific_settings`; `background.scripts` → `service_worker`; SVG icons → PNG (`icons/icon-chomp-{16,32,48,128}.png`); `minimum_chrome_version: "120"` (116-119 clamp alarms to one minute, which breaks the 30s reconnect alarm; §Chrome build); `host_permissions` → `optional_host_permissions`; `options_ui.open_in_tab: true`.
- **Icons are the extension's own mark, drawn twice** (`icons/icon-chomp.svg` duplicates `logo-mark.svg`; `docs/media/promo-tile.html` is a third copy; `tests/logo-mark.test.ts` pins them). Regenerate with `bun scripts/rasterize-icons.ts`, never all four sizes from one source — 16/32 come from `icon-chomp-small.svg`. AMO never reads the manifest `icons` key: the listing icon and screenshots are Developer Hub uploads. §Icons.
- Chrome has no `tab.hidden` or `getBrowserInfo`: `scope` defaults to `"current-window"`, the `hidden: false` query branch short-circuits, and options hides the scope radio group. Zen answers `getBrowserInfo` with `name: "Firefox"`; read `info.zen` (`isZen`, `browserName`), never the name ([#123](https://github.com/mlsimon734/tabglutton/issues/123)).
- Chrome rejects the Firefox-only `tabs.onUpdated` filter (aborting service-worker registration); register through `onTabUpdated`, which drops it on Chrome. §Chrome build.
- Chrome validates injected scripts with `base::IsStringUTF8`; `build.ts` escapes noncharacters and unpaired surrogates after bundling (`escapeChromeUnsafeCodePoints`). §Chrome build.
- `web-ext lint` is Firefox-only; `lint:ext` lints `dist-firefox/`. The Chrome zip is validated by the Web Store upload.
- `manifest.json` must keep its explicit `content_security_policy.extension_pages` — Firefox's default MV3 CSP adds `upgrade-insecure-requests`, which rewrites `ws://` to `wss://` and makes bridge dials fail invisibly with close code 1015. §Extension CSP.

## Nested guides

Read the one for the code you are about to touch; some agents load it on their own, others don't.

- `src/AGENTS.md` — clipping and destinations, Zotero, permissions and injection, tabs, the bridge's extension side, digests. Also read it before changing `popup/`, `options/`, `onboarding/`, `redirect/` or `notice/` behaviour that calls into those.
- `gullet/AGENTS.md` — the sidecar: config and token, clip verification, hub election, the detached hub.

## Build, test, and development commands

`package.json` is the reference. The ones that matter: `bun run check` (typecheck + format:check + lint + test — run before committing), `bun run typecheck` (extension via `tsconfig.test.json`, then gullet), `bun test` (`tests/` and `gullet/tests/`), `bun run build` / `build:gullet`, `bun run start` (build Firefox + launch Zen), `start:firefox`, `start:chrome`, `bun run package` / `package:gullet`. CI (`.github/workflows/ci.yml`) runs the same on every push and PR; `prek install` wires the fast format/lint hooks from `.pre-commit-config.yaml`.

## Coding style

TypeScript ES modules with explicit relative `.js` specifiers (`import "./normalize.js"`). Strict typing under `tsconfig.json`: no unused locals or parameters, no implicit `any`, no switch fallthrough. Two-space indent, double quotes, trailing commas in multiline calls, small exported functions. kebab-case filenames, camelCase identifiers. `bun fmt` formats; `.oxfmtrc.json` preserves the existing style without the oxfmt dependency. oxlint lints.

## Testing

`tests/` holds pure-module unit tests mirroring module names; browser-API surfaces (`background.ts`, `bridge-methods.ts`, `bridge-client.ts`, async `storage` helpers, the content script) are live-only via `bun run start*`. `gullet/tests/` follows the same split, with `hub.test.ts` as the one real-socket exception. Concurrency invariants are unit-tested (`serialize.test.ts`, `mcp.test.ts`). Test files typecheck through `tsconfig.test.json` and are excluded from `dist/`.

**`tsconfig.json` and `tsconfig.test.json` both restate the `include` list** (TypeScript replaces it on `extends`). Add a new directory to **both** — except a directory the build must never emit (`scripts/`), which goes in the test config only. §TypeScript configs.

## Version control

jj in colocated mode: default to plain `git` for everyday work. Reach for `jj` only for what it uniquely does (`jj op log` / `jj undo`, `jj split` / `jj absorb`, `jj describe`); never run `jj bookmark`, `jj rebase`, or other history rewriting without checking with the user first.

## Versioning

- **Patch** for anything the bridge protocol survives, features included; **minor** when `BRIDGE_PROTO` bumps or a new capability class lands. Gullet's version equals the extension's. §Versioning and releases.
- **Write the CHANGELOG section as work merges, under `## [<next>](compare-url) (unreleased)` — never `[Unreleased]`** (the extractor's regex needs a leading digit, and `release:bump` strands content below it). `scripts/release-notes.ts` fails `release.yml` on a version with no section.
- Versions are `major.minor.patch.build`; only the release triple goes in `package.json` / `manifest.json`. The fourth part belongs to `bun run sign:dev` alone — never commit it.
- **The pushed three-part `v*` tag cuts the GitHub release** (`release.yml` verifies it against `package.json`, runs `check`, packages, and publishes with the CHANGELOG section as the body). Tag on `main` after the squash merge; rerun the workflow manually to rebuild an existing tag.

## Commits and pull requests

Commit subjects are concise and imperative; squash-merge titles carry `(#NN)`. Let the subject run as long as the change needs. PRs describe the user-visible change, list verification commands, and mention manifest or permission changes.

**A PR touching markup or CSS under `popup/`, `options/`, `onboarding/`, or `redirect/` carries screenshots** — both themes when the change reaches the tokens — captured with the CDP harness (`scratch-chrome/shoot-store.ts` dark, `shoot-light.ts` light; `docs/STORE.md` §5), never an OS window grab. **Upload them to GitHub's attachment host, never commit them**: `POST https://uploads.github.com/user-attachments/assets?name=…&content_type=…&repository_id=…` with `Authorization: Bearer $(gh auth token)` returns a URL for `gh pr edit --body`. A fresh asset 404s to an anonymous `curl` until a body references it — verify with the token or after the edit. Keep a measured before/after table beside the pictures.

## Security and configuration

Keep `manifest.json` permissions minimal and justify new ones in the PR. Never commit generated profiles, packaged zips, or browser state; WebExtension tooling targets `dist-firefox/` / `dist-chrome/`, never source. `.env` holds **store credentials only** (`WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` for AMO; `CWS_*` for the Chrome Web Store V2 API, minted by `cws:auth`), all loaded through `scripts/sign-env.ts`; development, building, and `bun run check` work without any of them. `docs/STORE.md` §7.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project. Do not repeat what the codebase already shows; point to the authoritative file or command instead. A rule about one directory goes in that directory's `AGENTS.md`, with a `CLAUDE.md` symlink beside it. A rule is one or two lines; its measured history goes in `docs/ENGINEERING.md` under a section this file cites. Prefer rewriting or pruning existing entries over appending new ones.
