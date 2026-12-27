# Changelog

All notable changes to Tabglutton are documented here.

## [0.6.2](https://github.com/mlsimon734/tabglutton/compare/v0.6.1...v0.6.2) (unreleased)

Quieter screens, and a digest that ends. Controls that had nothing to act on are out of the way
until they do. The bridge protocol and the manifest's permissions are unchanged. Update Gullet too:
it writes the line of a tab you rescued without a reason.

### Changes

- **One Approve for a whole digest.** The bar says what it will do ("Write 18 lines, close 48 tabs,
  keep 2 open") and does it in one press. Each section's own button is still there when you point at
  the section.
- **A digest finishes on a Done screen:** what closed, what is still open and which notes got a line,
  with one Undo for all of it. Anything that could not be done is named, with Try again.
- **Every Close row says why the agent would close it,** without opening the preview. Its site shows
  when you point at the row.
- **Tab rows are one line: the icon and the title.** The checkbox, address, age and a group's
  Select show when you point at a row or reach it with the keyboard. Every checkbox shows once
  something is selected, and a touch screen always shows everything.
- **The bar of actions appears with a selection.** Devour, Copy URLs and Close are hidden until you
  select a tab. In the full view, Dedup is now on the Duplicates heading and Group is in the header.
- **The full view's key hints are behind `?`,** the button or the key. They now also open in narrow
  windows, which never showed them.
- **The popup says what a waiting digest is in a sentence:** "42 tabs. An agent has sorted 22.",
  with Review beside it.
- **Settings says less.** Explanations are behind an info icon beside each label, and the bridge's
  setup steps start folded when it is already connected. Its status is above them.

- **Recent shows each site's own icon** beside the pages it lists, where it used to show the site's
  first letter. The icons are kept on your computer for about a week, starting with tabs closed
  after this update, and never for private tabs.

### Fixes

- A tab you move out of Close no longer takes the agent's reason for closing it into your notes. Its
  line starts empty, and is just the link if you leave it so.
- Moving a row in a digest keeps your place in the list, and the preview stays on the row you moved.
- The preview's buttons are in reach at every scroll position and never under the bar.
- Emptying a digest line leaves it empty. It used to bring back the agent's words; Reset does that.
- Pressing a section's button again no longer closes a page you had opened again yourself.
- After Undo, two copies of one page can be closed again; they used to be left as "ambiguous".
- The full view's action bar no longer runs off both sides of a window about 1040px wide.
- The view switch and search box stay put when Digest appears or you select a tab.
- The full view no longer lists or counts its own tab.
- "No matches" in the full view has a Clear filter button, as the popup does.
- The pointer stays an arrow over the Tabglutton name.

## [0.6.1](https://github.com/mlsimon734/tabglutton/compare/v0.6.0...v0.6.1) (2026-12-26)

Digests no longer assume you use Readwise or Obsidian, and if you do use Readwise, they can save
to it directly. Update both the extension and Gullet to get everything here. If only one is
updated, digests still work, but Read rows cannot go to a note or straight to Readwise yet. The
bridge protocol and the manifest's permissions are unchanged.

### Features

- **Choose where your reading goes.** The digest's Readwise section is now **Read**, and
  Settings → Agent bridge has a **Reading list**. ([#163](https://github.com/mlsimon734/tabglutton/issues/163))
  - **A note:** the section's button adds each page to a checklist called `Reading`, and the tab
    closes once its line is written. You can edit the line first, as you can for Note and Track.
    This is the default for new installs.
  - **Readwise:** paste your Readwise token once. The section's button then saves each page to
    Readwise, with the line you approved as its note, and closes the tab once Readwise confirms
    it. Nothing is saved before you press the button, and a page Readwise does not take stays
    open and says why. A page that was already in Readwise is not changed, so its note there is
    left alone. Gullet keeps the token in `~/.config/tabglutton/services/readwise`, readable only
    by you. It is not stored in the browser, and Disconnect deletes it.
  - **An app your agent can save to:** name it, and the agent saves there with its own tools.
    Tabglutton can't check that, so the tab closes only if the agent says it saved it. If you
    are updating, this is already set to Readwise, so nothing changes for you until you pick the
    direct Readwise choice above.
- **Digests work without Obsidian.** If you save pages as Markdown files, Gullet now writes
  digests and their lines to `~/Tabglutton`. Before, it wrote neither unless you gave
  it a folder in `config.json`. A folder you set there is still used, and a vault that cannot be
  found is still reported rather than replaced.
- **The Tabglutton name bites.** Hover over it in the popup, the full view, Settings or the
  walkthrough and it opens its teeth and eats a tab. It stays still if your system asks for
  reduced motion.

### Changes

- `digest_report` takes the fate `read`, with `savedTo` naming the app the agent saved to. The
  old `readwise` fate is still accepted. `tabs_list` tells the agent which reading list you chose.
  When Tabglutton does the saving, that is `readingList: { direct: "Readwise" }`, and the agent
  leaves those pages alone.
- Digests you already have are carried over, with their Readwise rows under Read.

### Fixes

- **Security: a project can no longer run commands through Gullet.** Gullet starts in the folder
  your agent is working in, and Bun loaded that folder's `.env` and `bunfig.toml` before Gullet
  ran. An untrusted project could use them to run a shell command as you when the session
  started, or to replace your bridge token. Gullet now ignores both. Update Gullet; if you
  start it from a checkout, use the new command in its README.
- Editing a digest line no longer risks losing it. The old line is taken out only once the new
  one is written or the page is saved, so a failed save or write leaves it in your note.
- A topic changed only in its capitals keeps its line in the note it already has.

## [0.6.0](https://github.com/mlsimon734/tabglutton/compare/v0.5.5...v0.6.0) (2026-12-23)

The lines a digest adds to your Obsidian notes are now yours to edit, and nothing is written
until you approve it. This needs both the extension and Gullet at 0.6.0. With an older Gullet
the digest still opens and its Close and Readwise rows still work, but Note rows stay open and
say to update Gullet. The bridge protocol and the manifest's permissions are unchanged, and no
running hub has to be stopped: a 0.6.0 Gullet retires an older one when it arrives.

### Features

- **Edit a digest's note lines before they are saved.** Focus a Note or Track row and press
  `e`, or click its line, to change the words and the name of the note it goes to. The
  section's button writes the lines: **Write and close** for Note, **Write and move to top**
  for Track. Before you press it, nothing is added to your topic notes or your tracker.
  - A row you move out of Note or Track leaves no line behind. If its line was already
    written, it is taken out again, unless you have changed it in Obsidian since.
  - A row you move into Note gets a line too, so it can close. It goes to a note called
    `Inbox` unless you name another.
  - A line that could not be written says why on its row, and a Note row's tab stays open.
    A Track tab still moves to the top, because it stays open either way.
  - Gullet has to be running when you press the button. It stays up for six hours after your
    last agent session.
- **Drag a digest row to another section.** Pick up a row and drop it on any section you can
  see. While you drag, the sections you cannot see wait as small buckets to the right of the
  list, level with the row, so you never have to scroll with a row in hand. Holding a row still
  shows them too. Escape puts the row back, and the message after a drop has Undo. It works when
  the digest is grouped by site or topic as well.

### Changes

- **Gullet no longer writes topic and tracker lines when a digest arrives.** It waits for you.
  The digest's own note in `Digests/` is still written on arrival. Digests you already have
  keep the lines that were written, and the rest wait for your approval.
- **The digest is quieter.** What a section does, who reported the digest and what its verdicts
  are worth now sit behind an info badge that opens on hover or keyboard focus. Rows show a
  status only when there is something to know: a failure, a tab left alone, a line written.
- **Close rows in a digest have no checkbox.** Drag the row to Leave open, or press `5`; `4`
  puts it back in Close. The `x` key, which ticked the box, does nothing in the digest now.

### Bug Fixes

- **An agent's reads no longer time out in batches.** A page stuck loading used to hold its
  `tab_read` until Gullet gave up after 45 seconds, and several very long pages read at once
  could all fail though each was readable alone. A stuck page now fails after 20 seconds and
  says it is still loading, three pages are extracted at a time, and each gets its full time.
  Reading one tab twice at once works too.
- **On Firefox, `tabs_load` no longer calls a tab ready while it is still blank.** Reading a
  freshly woken tab could fail with "Only http and https pages can be read". Devour, which wakes
  tabs the same way, gets the fix too.
- **A page that has just loaded is read once it has something to say.** X posts and other pages
  that draw themselves with JavaScript could answer with nothing, or with "JavaScript is not
  available". `tab_read` and `tab_clip` now read such a page again for up to about ten seconds,
  and `tab_read` fails clearly if no text ever appears. A genuinely short page takes about four
  seconds the first time, and no extra time once it has been open for fifteen.

## [0.5.5](https://github.com/mlsimon734/tabglutton/compare/v0.5.4...v0.5.5) (2026-12-22)

A digest now routes every tab to where it belongs, and the agent gets a `/digest` skill that
produces one the way Tabglutton is built for: keep a tab only for a reason it can check, settle
most tabs from facts, ask you a few questions, and remember the answers. Around it, every close
can now be undone, the full view gains a week of history, and the popup leads with your backlog
and works from the keyboard. The bridge protocol and the manifest's permissions are unchanged.
No running hub has to be stopped: a 0.5.5 Gullet retires an older one when it arrives. The new
digest needs both the extension and Gullet at 0.5.5, and the skill now comes with a plugin for
Claude Code and Codex.

### Features

- **Every tab in a digest leaves with a route, not just a verdict.** An agent's digest now
  sorts tabs into five sections, and each says where the tab goes:
  - **Track**: a deadline, or something in progress. It stays open, Move to top still brings
    these tabs to the front of their window, and Gullet adds a line to a tracker note in your
    vault, with the due date when there is one.
  - **Readwise**: something you will read or watch start to finish. The agent saves it to
    Readwise with its own Readwise tools, and the row closes only if the agent says it did.
    The panel shows this as "agent says saved", the agent's claim, because Tabglutton never
    sees your Readwise account.
  - **Note**: something you might need again for what you already do. Gullet appends one line
    to a running note for that topic (one note per topic, never one per tab), with a checkbox
    when it is something to try. The row closes only once Gullet has written the line, and it
    shows which file the line is in.
  - **Close** works as before, and **Leave open** is what used to be Could not read.

  Moving a row into Note or Readwise yourself leaves it open, since no line was written and
  nothing was saved, and the panel says so; moving a row out of Note leaves its line where it
  is and tells you which note it is in. Lines go to `Routes/` beside your `Digests/` folder,
  and Gullet's `config.json` takes a `routes` key to move or switch them off. An agent can now
  send a big sitting as several reports, each one honest group of at most 150 tabs. Keys `1`
  to `5` move the focused row between the sections and go on to the next row, so a list is
  worked from the top; `x` ticks a row in or out of Close and stays on it, so `x` `x` undoes.

  Digests you already have are kept: Worth your time becomes Track and File becomes Note. Those
  Note rows have no line in any note, so they stay open until you move them to Close. A current
  Gullet refuses to send a digest to an older extension, and says how to fix it.

- **The `/digest` skill keeps tabs for a reason.** The skill an agent
  follows to digest your tabs was rewritten around what the by-hand runs found: agents keep too
  much and close well. A tab is kept only when the agent can check its link to something you
  already do, and the reason says what it checked; a tab that is merely new to you becomes a
  question. Questions come a few per run, one per cluster of related tabs, and your answers are
  kept as dated lines in an `Interests.md` note in your vault, shown to you before they are
  written, so the same question is not asked twice. Duplicates, already-clipped pages, X posts
  and tabs opened from a feed post are settled from facts before anything is read, and a tab
  used in the last day is left for tomorrow. A note
  topic that is the tracker note's name is now refused rather than mixing its line into the
  tracker.
- **A digest can be reviewed by site or by topic, and a whole group moved at once.** The
  Digest panel's head has a Verdict | Site | Topic switch (`l` steps through it). Grouped by
  site or topic, each row is one line whose host, status and fate line up in columns down
  every group, and the group you are in offers "All N to" each
  fate; `⇧1` to `⇧5` do the same from the keyboard for the focused row's group, and `J`/`K`
  jump between groups. Rows with no topic share one group called "No topic". A group move is
  one change, counted once per row that actually moved, and it never takes a row whose tab
  a Close already took. Close and Move to top are still the only acts on tabs, and
  the route rules still decide what Close takes.
- **Every close can be undone, not just an agent's.** Closing a row, Close on a selection
  (`x` in the full view), Dedup, Devour and an auto-close site rule now record what they close
  in the same undo log an agent's closes go to, and each says so in a toast with an Undo:
  click it, press `u`, or ⌘Z / Ctrl+Z, for ten seconds. Devour's toast also carries the run's
  result ("Clipped 12, 2 failed"), which used to flash on the button and vanish. The duplicate
  notice after Dedup gives the same ten seconds (it was six), with a thin line along its foot
  in place of a countdown. The log keeps far more than before (3,000 tabs, was 500), and an
  agent's `undo_close` with no batch id now reopens only what an agent closed, never your own
  closes.
- **The full view has a Recent view: what happened to your tabs this week.** A third segment
  after Tabs and Digest (`v` steps through them) lists the last seven days by day, newest first:
  each close with who made it (you, Dedup, Devour, a site rule, an agent, or a digest's Close)
  and an Undo while it can still be undone, each run of clips with where it went, and what came
  of each digest. `j`/`k` move, Enter opens a close or a clip run to its tabs, `u` undoes the
  close you are on. A clip is "Clipped", with a tick only where Tabglutton saw the note land;
  it never says a page is in your vault. Times read "9:16 PM".
- **The popup leads with your backlog and one next step.** Above the list, one line says how
  many tabs there are, how many are unloaded and how many nobody has touched in a month, and
  one button offers the next thing worth doing: review a waiting digest, close duplicates,
  undo the close you just made, or open the full view. It replaces the "Select all · 0 of N
  chosen" row, the Dedup button in the title bar and the digest strip, so the list starts
  higher. Select all and the selected count moved to the bottom bar. Dedup stays one press
  away even when something else leads: the Duplicates section carries its own Dedup button, and
  the full view shows one Dedup button.
- **Rows show when a tab was last used and whether it is loaded.** Each row in the popup and
  the full view ends in a short age (`7h`, `3d`, `2mo`), with a hollow dot for an unloaded tab,
  and the full view's inspector says when the tab was last used and opened, and from where.
  Pins, keep marks and ages line up in fixed columns.
- **The popup works from the keyboard.** Tab into the list, then `j`/`k` move, `J`/`K` jump a
  group, space selects, `a` selects everything shown, `↵` switches to the tab, `d` Devours, `x`
  closes the selection (or the focused tab), `⇧D` closes duplicates, `/` filters and `esc`
  clears the selection. The full view's Tabs pane answers the same keys, so `↵` there now
  shows the tab, as it does in Digest, instead of selecting it; space selects. Screen readers
  hear the focused row with its state, the row buttons are named after their tab, and Devour's
  progress and result are announced. Focus stays on a row through every close, Dedup, Devour,
  Undo and `v`, moving to the next row when its own row goes.
- **The Digest panel reads at a glance.** The headline is the sitting's name and times read
  "4:57–9:04 PM". Each row says where it stands in plain text: "line in LLM evals.md",
  "agent says saved", "moved to top". Only what needs you stands out: a row held open is in
  bold, a failed line in red, and nothing else uses red or looks like a button. Section heads
  are in sentence case with one short line about what happens to the section. Below 880px the
  expanded row no longer repeats its title, status and the agent's reason.
- **A digest stays announced until you act on it.** The popup's offer to review a digest and
  the full view's Digest count used to go quiet once the panel was opened; they now stay until
  something is closed or moved to top, and an opened digest becomes "Finish digest".
- **The first-run walkthrough introduces Tabglutton as it is now.** Four short steps: what
  happens to a tab (kept, noted, saved or closed, with every close undoable and listed in
  Recent), where saved pages go and which folders they land in, the Obsidian prompt only if you
  chose Obsidian, and where to find the popup and the full view, with your own shortcuts read
  from the browser and a link into the agent bridge setup. The header is just the wordmark and
  a plain stepper; the "Setup" label, the capital step chips and the "STEP 1 — WELCOME" line
  are gone.
- **Settings follow the order you set Tabglutton up in.** Where pages go comes first, then
  site rules, papers, the agent bridge and duplicates. The bridge is four numbered steps shown
  only while it is on: your token (made for you when you switch the bridge on without one),
  the command that saves it where Gullet looks, the line that adds Gullet to Claude Code or
  Codex, and a status that says what to do when it is not connected, such as "No Gullet found.
  Start an agent session that has it (step 3), or run `bunx tabglutton-gullet` in a terminal."
  The page names Gullet once as Tabglutton's agent connector and no longer says "sidecar" or
  "hub". The scope choice loses its hint about a workspace heuristic that no longer exists, and
  the page says where the digest and routes folders are set (Gullet's `config.json`).
- **An agent knows which tabs are duplicates, and which copy stays.** Each duplicate in an
  agent's tab list names the tab Dedup would keep in its place, worked out over every tab with
  the same rule Dedup uses, so an agent no longer proposes closing a "group of duplicates" that
  has no copy left to keep. The per-site summary also counts pinned and already-clipped tabs.
- **An agent can list one site's tabs exactly.** `tabs_list` takes a `domain`, matched against
  the host the way the per-site summary names it, so `x.com` no longer pulls in netflix.com and
  dropbox.com the way a `query` of `x.com` does, and `github.com` is not gist.github.com. Gullet
  asks for it only from an extension that supports it.
- **Tabglutton remembers when a page was opened, and from where.** From now on, each page
  opened in a new tab is recorded with when it was first opened and the tab it was opened from,
  such as the feed a post came from. An agent's tab list shows both, so a tab opened days ago
  and glanced at today no longer looks new, and a post can be read together with the feed it
  came from. Pages that were already open, and restored tabs (at startup or reopened later),
  show nothing rather than a guess, and a tab's age is the browser's own record of its last
  use whenever it keeps one. Nothing new is asked of the browser. ([#81](https://github.com/mlsimon734/tabglutton/issues/81))
- **An agent's read of a very long page no longer fills its context.** `tab_read` returns at
  most 50,000 characters of markdown by default, cut on a paragraph or line break, and says so
  with `truncated` and the page's full length; an agent that wants the whole of one page passes
  a larger `maxChars`. A typical page still arrives whole. Before, a long YouTube transcript
  arrived whole too.
- **An agent can attach the PDF of an ACM Digital Library paper.** When the paper's page is
  open and loaded in a tab, Tabglutton fetches the PDF from inside that tab and attaches it to
  the item in Zotero. With no such tab, the agent is told to open the paper's page and try
  again. Tabglutton never opens, wakes or reloads a tab for this.
- **Claude Code and Codex can install the agent half in two commands.** The repository is now a
  plugin marketplace, and its one plugin adds Gullet and the `/digest` skill together. Settings
  shows the commands, and [`gullet/README.md`](gullet/README.md#setup) has the rest. Turning the bridge on in the browser and
  writing the token are unchanged.
- **The full view keeps up with your tabs.** Open, close, move, or retitle a tab anywhere and the
  list follows within about a quarter of a second, with no reload. Your scroll position, selection,
  and inspected tab stay where they were. The full view also now always lists its own window when
  scoped to the current window, rather than whichever window was focused last.
- **The popup can suggest what to clear, if you ask it to.** Two switches in Settings, both off.
  One offers to close X posts you have not touched for a week, once there are 10 or more. The
  other finds your biggest sitting, tabs last used close together more than a day ago, and copies a
  prompt that has your agent digest them; it needs the agent bridge. Suggestions appear only
  when you open the popup and are worked out from what the browser already knows, with no model.
  Look lists just the tabs one is about, closes can be undone, and × turns that suggestion off.

### Fixes

- **The popup no longer keeps showing closed tabs on Zen.** With window sync on, closing a tab
  left its copy from another window in the list until the popup was reopened.
- **Dedup keeps the copy you meant to keep.** A pinned tab (a Zen essential among them) is now
  always the copy that survives, then the tab you are looking at, then the copy without
  `utm_source` or other tracking params, and only then the one used most recently. Before,
  a pinned tab was closed whenever a loose copy of it had been used since, and the tracked copy
  of a page could be kept over the clean one. The popup's "keeps" pill follows the same order.
  ([#92](https://github.com/mlsimon734/tabglutton/issues/92))
- **On Zen with two windows, the blank copy of a page is no longer offered for closing.** Zen
  shows every page in every window, and the copy in a window not showing the page reads
  `about:blank`. Closing that copy closed the page itself, and Undo brought back a blank tab.
  The popup, the full view and an agent's tab list now leave these copies out, and an agent
  asking to close one is told to close the page from the window that shows it.
  ([#117](https://github.com/mlsimon734/tabglutton/issues/117))
- **On Zen with two windows, an agent sees each page once.** A pinned, unloaded or grouped
  page's copy in the other window carries the page's real address, so an agent's tab list
  showed it twice, counted it twice, and could take the copies for duplicates, when closing
  either closes the page in both windows. Copies that agree on their address are now one row;
  a page whose copies disagree is still listed per copy.
- **Devour wakes a few unloaded tabs at a time.** It used to reload every unloaded tab in the
  selection at once, so a large selection could swamp the browser and time pages out. Now four
  load at a time, and the results still arrive in the order you selected the tabs.
- **An agent's clip to Zotero no longer reports a timeout while the paper is still being filed.**
  Gullet waited 45 seconds for `tab_clip`, less than a paper's PDF download may take, so an
  agent could be told the clip failed while Zotero went on to file it. `tab_clip` now gets the
  same three minutes `zotero_attach_pdf` has.
  ([#143](https://github.com/mlsimon734/tabglutton/issues/143))
- **A Zotero that stops answering no longer stalls every later paper.** Each request to Zotero
  now gives up after 30 seconds (a minute for a PDF upload) and reports that Zotero did not
  answer. Before, one request that never got an answer held up every paper filed after it until
  Tabglutton was reloaded. Connecting to Zotero still waits as long as you take to answer its
  dialog.
- **An agent reading a PDF tab is told what it is.** A paper's PDF on arXiv, OpenReview, ACL
  Anthology or PMLR now reads as the paper's title, authors, date and abstract, taken from its
  abstract page and marked as the abstract rather than the paper's text, whether the tab is
  loaded or not. Any other PDF fails with a message saying the browser's PDF viewer cannot be
  read, instead of one that suggested a missing permission.
  ([#95](https://github.com/mlsimon734/tabglutton/issues/95))
- **Zen is called Zen.** An agent's connection list and Copy diagnostics now name Zen, with its
  version, instead of Firefox. The popup's "workspace heuristic looks broken" warning is gone:
  it never appeared on current Zen, and on Zen it would have appeared for everyone.
  ([#123](https://github.com/mlsimon734/tabglutton/issues/123))
- **An agent's tool descriptions say what the tools do.** `tab_read` told agents a discarded
  tab needed the user, while its error said to wake it with `tabs_load`; `includeHidden`
  promised other Zen workspaces' tabs, which are absent rather than hidden; `digest_report`
  still said the user groups the shortlist; and `tabs_close` explained `skipped` only as "still
  loading". A clip whose close did not happen now always says why in a sentence under
  `closeSkipped`, where it used to be a sentence, a list of ids or a bare `true`.
- **The full view shows its Digest segment as soon as it opens.** The digest list was fetched
  only once the Digest view was shown or the page came back from the background, so a full view
  opened on Tabs hid the segment and its unread badge until then.
- **The Digest panel's result is said once.** After a Close, the section head shows the
  result and Undo, the toast carries the same Undo, and the folded line only offers to show the
  closed rows; "none of these are open in this workspace" no longer replaces a result. The
  toast's remaining time is a thin line that drains, not a number that read as a count.
- **A long site name no longer prints over the title in a digest row**, and Move to top no
  longer changes the height of the rows it moved.
- **The keyboard stays on the row you are on.** `j`/`k` move real focus in Digest, and a change
  of fate keeps focus on the row, or on the next one when the row leaves its section.
- **A screen reader hears the Undo toast once.** Its countdown was part of the announced text,
  so the whole toast was read out again every second.
- **Buttons look disabled the same way everywhere.** A disabled Devour used to be a faded
  accent, a disabled Close a faded pink and a disabled Copy URLs nearly enabled; all three are
  now plain grey. Only one button is filled at a time.
- **Failure messages say what to do.** "Couldn't read the page — open it, then Retry", "No
  vault — set one in Settings" and so on, instead of a bare reason. Devour's tooltip names
  where clips go, from your destination setting. The popup says "selected", "Settings",
  "Devouring" and "Clipped 12" where it said "chosen", "Options", "Clipping" and "Saved 12".
- **Row text no longer shows between and under the full view's bottom buttons**, and the
  inspector wraps long paths at slashes instead of mid-word.
- **Placeholder and failure text meet AA contrast in both themes.**

## [0.5.4](https://github.com/mlsimon734/tabglutton/compare/v0.5.3...v0.5.4) (2026-12-02)

One feature: bookmarking X posts from the full view, so a sweep through a pile of x.com tabs no
longer means finding and bookmarking each one by hand. The bridge protocol and the manifest's
permissions are unchanged, so no running hub has to be stopped. Gullet moves to 0.5.4 only to
keep its version equal to the extension's.

### Features

- **Bookmark X posts from the full view.** Each x.com post row has a bookmark button (or press
  `b` on the focused row). Tabglutton wakes the tab if needed, clicks the post's own bookmark
  button in your signed-in session, and closes the tab once X shows the bookmark as on. A post
  that could not be bookmarked stays open, with the reason. `b` moves on to the next row, and
  presses queue, so you can work down the list without waiting. No X API or account setup
  is involved, and agents cannot do this through the bridge.

## [0.5.3](https://github.com/mlsimon734/tabglutton/compare/v0.5.2...v0.5.3) (2026-12-02)

One thread: clearing a backlog of paper tabs into Zotero. PDF tabs on arXiv, OpenReview, ACL
Anthology and PMLR, and ACM Digital Library pages, now file with their PDFs. An agent can name
the collection for each paper, is told when a paper is already in the library, and can attach a
missing PDF afterwards. The bridge protocol and the manifest's permissions are unchanged, so no
running hub has to be stopped; the agent-facing parts need Gullet 0.5.3 as well.

### Features

- **PDF tabs from arXiv, OpenReview, ACL Anthology and PMLR now file to Zotero.** With Route
  papers to Zotero on, Tabglutton reads such a paper's details from its abstract page and saves
  it with the PDF you had open, even when the tab is unloaded. If the site answers with a bot
  check, the tab stays open and the message tells you to open the abstract page once and try
  again; that includes an OpenReview tab left sitting on its "Verifying your browser" page, which
  no longer falls through to your notes. A PDF from any other site still stays open, as before
  ([#120](https://github.com/mlsimon734/tabglutton/issues/120)).
- **ACM Digital Library papers now file to Zotero.** With Route papers to Zotero on, an ACM
  paper tab (its abstract or full-text page) is saved as a full item with its PDF, read from
  ACM's own citation export through the tab itself, because ACM turns away requests that do
  not come from its own page. Devour loads an unloaded ACM tab first. A PDF that the browser
  shows in its own viewer cannot be read this way: the tab stays open and the message gives
  the paper's page to clip instead. If ACM answers with a bot check, reload the paper's page in
  the tab, finish any check it shows, and clip again ([#134](https://github.com/mlsimon734/tabglutton/issues/134)).
- **An agent can choose the Zotero collection for each paper.** `tab_clip` takes an optional
  `collection`, a name or a path such as `Vision/Diffusion`, for that call only, and reports
  the collection the paper was filed into. It must name a collection that already exists; a
  missing or ambiguous one files nothing and leaves the tab open. Your default collection in
  settings is unchanged, and Devour keeps using it
  ([#135](https://github.com/mlsimon734/tabglutton/issues/135)).
- **A paper already in your Zotero library is no longer filed twice.** Before saving, Devour
  and agent clips look for the paper by DOI, arXiv id, address, or title and first author. A
  match writes nothing, the tab closes as for a new save, and Devour's summary says how many
  were already there ([#136](https://github.com/mlsimon734/tabglutton/issues/136)).
- **Agents can attach a missing PDF to a paper already in Zotero.** The new `zotero_attach_pdf`
  bridge tool finds the PDF from the item's address or DOI on arXiv, OpenReview, ACL Anthology
  or PMLR, downloads it with your browser session, and attaches it, filling an attachment
  whose upload never arrived. It never adds a second PDF, never takes a PDF address from the
  agent, and fetches from no other site. ACM papers are not covered, because ACM serves its
  PDFs only inside its own tabs; Zotero's Find Available PDF, or dragging the file onto the
  item, adds those ([#137](https://github.com/mlsimon734/tabglutton/issues/137)).

## [0.5.2](https://github.com/mlsimon734/tabglutton/compare/v0.5.1...v0.5.2) (2026-11-02)

Three threads. Route papers to Zotero now saves straight into Zotero 10 and no longer needs a
patched Zotero Connector; if you ran the patched one, swap it for the stock Connector and press
**Connect to Zotero** in settings. A digest now keeps a receipt of what you did with
it. And Dedup stops closing pages on Zen when more than one window is open. The bridge protocol
and the manifest's permissions are unchanged, so no running hub has to be stopped.

### Features

- **Route papers to Zotero now works with the Zotero you already have.** Tabglutton saves a
  paper straight into Zotero 10's local API instead of asking a patched Zotero Connector, which
  upstream declined to support. A page counts as a paper when it carries citation data (arXiv,
  OpenReview, journals, conference proceedings); the item is filed into a collection you name,
  with its PDF attached, and read back from your library before the tab closes. Turn on Zotero's
  "Allow other applications on this computer to communicate with Zotero", then press **Connect
  to Zotero** in Tabglutton's settings and choose **Always Allow**. The Connector extension ID
  field is gone, and standalone PDF tabs no longer route to Zotero. `tab_clip` routes the same
  way and now says whether the PDF was attached. The manifest's permissions and the bridge
  protocol are unchanged; on Chrome, turning routing on asks for the same local access the
  bridge uses ([#113](https://github.com/mlsimon734/tabglutton/issues/113)).
- **A digest keeps a receipt of what you did with it.** Once its Close has run, the Digest
  panel's header says how many tabs it closed and how long after you first opened the
  digest, how many of those pages you opened again within 48 hours (Undo is counted on its
  own, never as a reopen), and how many rows you moved out of the agent's sections. "Copy
  diagnostics" lists the same counts per stored digest, with no page, feed, or agent text,
  so a digest's track record can be shared without its contents.

### Fixes

- **Dedup no longer closes pages on Zen when you have more than one window open.** Zen's
  window sync gives every window its own copy of each page, and closing any copy closes the
  page everywhere. Dedup counted those copies as duplicates of each other, whether they
  showed as blank tabs, under the page's address, or under an address the page had already
  left, so one press could close pages that had no duplicate, and Undo could bring them back
  blank or on the old address. On Zen, Dedup now counts a page's copies as one tab and skips
  a page whose copies disagree about its address. The badge, the duplicate notice and the
  popup count the same way.

## [0.5.1](https://github.com/mlsimon734/tabglutton/compare/v0.5.0...v0.5.1) (2026-10-19)

Two threads. The Digest panel becomes a desk: a list beside a preview of the row you
focus, with what the page itself said kept visibly apart from what the agent claims, and
its shortlist action changes from Keep in a group to Move to top. Separately, Shift-click
selects a range of tabs in the popup and the full view. The bridge protocol and the
manifest's permissions are unchanged, so no running hub has to be stopped.

### Features

- **The Digest panel is a desk: a list beside a preview.** The shortlist gets a thumbnail
  and two lines of the agent's reasoning, filed items one line and where Devour would file
  them, and close rows one line with a checkbox. The row you focus opens beside the list
  with the page's own image and description, the agent's full reasoning, and Show and the
  section keys; in a narrow window it opens under the row instead. Hovering a compact row
  pops a small preview card. After Close, the closed rows fold into one line.
- **What the page said and what the agent claims now look different.** Upright text and
  images come from the page, recorded by Tabglutton when the agent read the tab: its
  og:image (kept as a small thumbnail, so the panel never loads anything from the site), its
  description, site, author, date, and favicon, plus a video's length or a thread's comment
  count when the page states them. The agent's reasoning is italic behind a dashed rule
  labelled "Agent", and its quote is dropped when it only repeats the page's description.
  None of this can be supplied by the agent's report.
- **Untick a close row to leave its tab open.** The row moves to "Could not read / leave
  open", and ticking it there puts it back. `x` ticks the focused row.
- **Shift-click selects a range of tabs.** In the popup and full view, click a checkbox,
  then Shift-click another to select or deselect the rows between them. Ranges follow
  the displayed order and skip tabs hidden by filters.

### Changed

- **Move to top replaces Keep in a group.** The shortlist's tabs move to the top of their
  own window's tab list, right after your pinned tabs, in the digest's order. Nothing is
  grouped, pinned tabs are never touched, and **Undo** puts every moved tab back where it
  was.

## [0.5.0](https://github.com/mlsimon734/tabglutton/compare/v0.4.1...v0.5.0) (2026-09-26)

Digests move into the extension. An agent that reads a batch of tabs now hands its verdicts
to Tabglutton through a new `digest_report` bridge tool, and you keep, close, and undo from a
Digest panel in the full view, while Gullet writes the matching note to your vault. This
release also folds in the never-tagged 0.4.2 work: an optional in-page duplicate notice,
YouTube transcripts in clips, a design polish pass, and a fix for row closes that lagged or
needed a second click. The bridge protocol is unchanged, so no running hub has to be stopped,
but `digest_report` needs this version of both the extension and Gullet.

### Features

- **Digests land in Tabglutton, and you act on them there.** An agent running the digest
  skill (it ships with Gullet) now reads a sitting's tabs and reports its verdicts through a
  new `digest_report` tool instead of writing notes and closing tabs itself. The full view
  gains a **Tabs | Digest** switch: the Digest side shows the report in four sections (worth
  your time, file for reference, close, could not read), each row with the agent's reason.
  **Keep in a group** puts the open shortlist into a "Worth your time" tab group in its
  window; **Close** closes the close section as one batch, and **Undo** brings it back, from
  the toast or later from the section head. Move a row between sections with 1–4 before
  acting. Pinned, active, and hidden tabs are left alone, and a row whose tab has changed or
  can't be told apart from another copy is refused rather than guessed at. The popup shows a
  **Digest ready** line until you have opened it. Nothing about the report is trusted: the
  panel shows who says they reported it, and renders every word as plain text.
- **Gullet writes each digest's note to your vault.** One markdown note per digest, in
  `Digests/` of the vault you clip to (or any folder, with `digestMirror` in Gullet's
  config), written straight to disk and exactly once however often the agent retries.
  Agent text in it is escaped, so a hostile page title cannot become a link, an embed, or a
  Dataview query. Turn it off with `"digestMirror": { "enabled": false }`.
- **An optional notice when duplicates pile up.** Switch it on under Deduplication in
  Settings and pick a threshold, and once the badge count reaches it a small Tabglutton pill
  appears in the corner of the page you are on — the count, a **Dedup** button, and Undo
  after it — then takes itself down after fifteen seconds if left alone. It is a piece of the
  extension's own UI inside the browser, never a system notification. One notice per pile: it
  comes back only after the count has dropped below the threshold and climbed past it again,
  at most every thirty minutes, and restoring closed tabs with Undo counts as keeping them.
  Off by default. On Chrome the switch asks for site access, since the pill is placed on the
  page; the manifest now lists the notice page under `web_accessible_resources` so a page
  can embed it.
- **YouTube clips carry the transcript.** The extractor now runs Defuddle's async path, which
  fetches a video's caption track instead of stopping at the description: two talks that
  clipped as 24 and 153 words now clip as 15,189 and 8,847, with timestamps. The same path
  reads a Reddit comments page from its feed and a logged-out x.com status through oEmbed when
  the page itself has nothing rendered, and falls back to the page as before when those
  fetches fail. Everything else extracts exactly as it did.

### Changed

- **Update both halves together.** `digest_report` needs this version of the extension and of
  Gullet; the skill tells the user to update when the extension doesn't know the tool. The
  bridge protocol is unchanged, so no running hub has to be stopped.
- **Design polish.** The full view at narrow widths (under 980px) now stacks the inspector
  under the queue instead of squeezing both into two columns. The Obsidian handoff page
  follows the theme instead of flashing white, and says what it is doing, with a link to open
  the note by hand if the launch is blocked. Off toggles in Settings are visible (3:1 against
  the page and the track in both themes), its buttons take the same pill shape as everywhere
  else, and the Gullet link stops rendering in default blue. The duplicate notice's **Dedup**
  button takes the accent, and the pill keeps its edge on pages the same colour as it. Long
  duplicate URLs in the popup end in an ellipsis instead of being cut off. Setup no longer
  calls Dedup "exact-duplicate", shows a literal `{URL}` on Chrome, or says a rules editor is
  still to come. The window title and button labels say "full view" rather than "cockpit".

### Fixed

- **Closing a tab from its row is immediate, and never needs a second click.** The row
  used to stay until the whole list had been rebuilt — about a quarter of a second on a
  backlog of a few thousand tabs — and on Firefox and Zen a click that landed while that
  rebuild ran was lost. The row now goes as soon as the tab has closed, and the list never
  rebuilds while the mouse button is down, in both the toolbar popup and the Devour page.

## [0.4.1](https://github.com/mlsimon734/tabglutton/compare/v0.4.0...v0.4.1) (2026-08-29)

Two threads, and a fix from the security audit. Site rules stop being a built-in pair and
become a system the user writes: editable and ordered, carrying a disposition beyond a
subfolder — never devour, close without saving, always Zotero — and able to write their
matches into the browser's own tab strip. Separately, Tabglutton now remembers what it has
clipped, so a page already filed is marked wherever it turns up again and an agent stops
paying to re-read it. Tab grouping needs the new `tabGroups` permission, which browsers do
not surface in the install prompt.

### Features

- Site rules are user-editable on the options page — add, edit, remove, and reorder them;
  the old built-in GitHub/Social entries are now just the seed, and first match (top to
  bottom) wins. Patterns run through the same URL canonicalizer as Dedup and can pin a
  path (`reddit.com/r/rust`), not just a host.
- A rule can carry a disposition beyond a subfolder: never devour (the tab is kept open and
  reported, never clipped — the agent bridge respects this too), close without saving (with
  the same undo toast a dedup close gets), or always send to Zotero (skipping the
  Connector's detection, whether or not detection-based routing is on).
- Rule dispositions are visible before they act: matching tabs carry a pill in the popup
  and the Devour cockpit, and the cockpit inspector names the rule, its disposition, and
  the folder it files into.
- A rule can also carry a tab-group name and colour, and the cockpit's new Group button
  writes that grouping into the browser's own tab strip — preview first, always: nothing
  moves that the preview did not show. Unmatched tabs are left alone (no fallback
  clustering), pinned tabs are excluded because grouping silently unpins them, a skip
  list parks sites that must never be reordered, and grouping never moves a tab between
  windows. Needs the new `tabGroups` permission, which browsers do not surface in the
  install prompt.
- **Tabglutton remembers what it has clipped.** Every successful clip — Devour, the bridge's
  `tab_clip`, Obsidian, a markdown file, or a Zotero save — is recorded under the same
  normalized URL dedup uses, so a page filed from a newsletter link is still recognised when
  it turns up from a group chat. The Devour cockpit marks those rows and can filter the list
  down to either half, and `tabs_list` carries a `clipped` field so an agent stops paying to
  re-read pages already filed. The mark says **clipped**, never "in your vault": a `launched`
  clip means the handoff was made, and only `verified` means something that can see the
  filesystem saw the note — the browser watching a download complete, or Gullet finding the
  note in the vault, which it now tells the extension about. Neither is a claim about what is
  on disk now; notes get moved and deleted. The memory holds 5000 pages, dropping the
  least recently clipped first.
- **A "Copy diagnostics" button on the options page**, under a new Troubleshooting heading.
  One click puts a paste-ready block on the clipboard: extension version and build target,
  engine and its full version, platform, tab and duplicate counts, the scope and clip
  destination, which of the three optional permissions are actually held, the bridge's state,
  and the last ten bridge failures with the ones that repeated collapsed into a count. It
  carries no bridge token, no page addresses and no tab titles — the block is assembled from
  a fixed set of counts and enum values rather than from a settings object, so there is
  nothing in it to redact. The bridge error log is session-scoped, which on Chrome means it
  is empty after the service worker has idled out.

### Changed

- Devour now dispatches up to three Zotero Connector saves at once instead of one at a time. That
  is the save step only — waking each tab and asking the Connector to identify it are unchanged
  and usually dominate a backlog run — and the speedup is reasoned from the serial timings rather
  than measured against a live Connector. Everything the run reports is unchanged: same counts,
  same per-tab failures, same order. The Obsidian handoff stays strictly serial, because it
  borrows the OS clipboard.

### Fixed

- **Gullet's clip verification stays inside the vault.** The note path `tab_clip` reports comes
  off the browser connection, and it was joined onto the vault directory unchecked — so a
  `../`-laden path had Gullet list a directory elsewhere on disk, stat and read any note by that
  name in it, and report a verdict on what it found: a weak existence oracle for anything holding
  that connection (`SECURITY-REVIEW.md` §7). A path that resolves outside the vault now answers `unknown` before
  anything is read, the same soft contract every other "cannot check" in that module follows.
  No in-vault clip verdicts differently.
- **A clip that extracts almost nothing now keeps its tab instead of filing junk and closing
  it.** Waking a backlog is the traffic pattern most likely to draw a bot check, and a
  challenge served at the parked URL has no translator, so it fell past the Zotero route and
  Defuddle's extraction of "Just a moment…" counted as a successful clip. Anything under 512
  characters of extracted text is refused: the tab is kept, and the popup's failure row reads
  "too little content" with the character count and what to do about it. Where a known
  interstitial signature matches too, the message says so outright. For agents, `tab_clip`
  refuses the page with a new `thin-content` error while `tab_read` — which files and closes
  nothing — still returns the text, with a `thin` note saying how little there was and
  whether it looks like a challenge. ([#49](https://github.com/mlsimon734/tabglutton/issues/49))
- **The agent bridge now obeys the "Route papers to Zotero" setting.** With that setting on,
  `tab_clip` saved papers into Obsidian anyway, so an agent clearing a backlog quietly filed them
  in the wrong place; it now runs the same routing the popup's Devour does, reports
  `destination: "zotero"`, and closes the tab only once the Connector confirms the save. A
  Connector that cannot take a routed tab fails that clip with `zotero-failed` and leaves the tab
  open rather than falling back to Obsidian. Naming a `vault` in the call still overrides
  everything, and the wire protocol is unchanged.
- **The scrollbar in the Devour cockpit and the popup now spans the list instead of the
  window.** It ran the full height of the viewport, starting level with — and behind — the
  floating header rather than at the first row; in full screen, with no browser chrome above
  it, it reached the top edge of the display. Both surfaces scroll a full-height container so
  rows pass under the glass, and no engine can inset a native scrollbar to a shorter band, so
  the native bar is now hidden on both and the thumb is drawn over the band between the
  header and the action bar. It follows the chrome when the warning banner or the failures
  panel changes its height, and it can be dragged. Scrolling by wheel, trackpad and keyboard
  is unchanged.

## [0.4.0](https://github.com/mlsimon734/tabglutton/compare/v0.3.1...v0.4.0) (2026-08-21)

Two threads. Devour no longer requires Obsidian — a clip can land as a plain markdown file
in the download folder, chosen on the options page or during onboarding. And the browser's
bridge connection now outlives the agent session that opened it, so starting a session is a
local attach rather than a fresh hunt for a socket. A third arrived late, from the audit
before Gullet's first npm publish: the bridge handshake had a relayable proof, and closing
it moves the wire protocol.

### Breaking

- **The bridge wire protocol is now 3, and the token proof is bound to the channel it is
  presented on.** Update the extension and Gullet together; there is deliberately no
  downgrade path. Protocol 2 hashed only the token and a nonce, in one function used in
  both directions, so the proof was a credential anyone could borrow: every honest client
  proves _first_ to whatever answers the marker probe, so a local process knowing no token
  could bind a free candidate port, wait to be dialled, forward the real hub's challenge as
  its own, and replay the answer to that hub as a peer. That yielded the full tool surface —
  list, read, clip, close every tab — plus enough to retire a detached hub and hold its
  port permanently. Proven against the live hub and re-run against the fix;
  `SECURITY-REVIEW.md` carries the exploit and the before/after. The proof now includes the
  role it is claimed under and the loopback port it is presented at, so a proof handed to a
  squatter is worthless at the real hub. No fallback and no negotiated downgrade: an
  attacker who can imitate the marker can also claim to be old.

  **Upgrading needs one manual step, once.** A background hub started by the previous
  version outlives the session that spawned it and keeps its port, and a protocol bump
  cannot ask it to stand aside — retiring requires proving the token, and the proof is
  itself protocol-shaped. If the bridge does not come back after updating, stop the old
  hub: `pkill -f "gullet.*--detached-hub"`. Tabglutton's settings now say **"Sidecar
  version mismatch — update both halves"** instead of sitting on "Waiting for a sidecar",
  and Gullet names the port and this command in its own error.

### Features

- **Devour can write plain markdown files instead of filing into Obsidian**
  ([#36](https://github.com/mlsimon734/tabglutton/pull/36)). Same frontmatter, the same
  `Clippings/<site subfolder>/` layout and the same note names, written to the browser's
  download folder. `downloads` is an **optional** permission, requested when you pick the
  destination rather than at install. It is a chosen mode and never an automatic fallback:
  the extension provably cannot tell a refused `obsidian://` handoff from a successful one,
  so anything shaped like "we noticed that failed, saving a file instead" would be a guess.
- **Onboarding asks where clips land, at step 2**
  ([#42](https://github.com/mlsimon734/tabglutton/pull/42)). Choosing markdown files hides
  the vault field and drops the `obsidian://` approval step out of the walkthrough entirely
  — a walkthrough that files to disk never needed it. Step 2 previously refused to advance
  without a vault name, putting the install gate #36 exists to remove straight back on first
  run.
- **The bridge's `tab_clip` obeys the same destination setting as the popup's Devour**
  ([#41](https://github.com/mlsimon734/tabglutton/pull/41)), with one stated exception: a
  `vault` override still names Obsidian for that call, because it is a destination the
  caller asked for outright. Before this the bridge read the vault directly and an agent
  clip failed with vault-missing for anyone in file mode.
- **Duplicates are shown, not just counted**
  ([#39](https://github.com/mlsimon734/tabglutton/pull/39)). The popup and the cockpit both
  open with a Duplicates section: one group per canonical URL, the copy Dedup keeps marked
  `keep`, and the cost of closing the rest. **Select extras** puts those copies into the
  normal selection, so duplicates can be devoured rather than only closed.
- **The browser connection outlives the agent session**
  ([#40](https://github.com/mlsimon734/tabglutton/pull/40),
  [#29](https://github.com/mlsimon734/tabglutton/issues/29)). The first Gullet to find no hub
  spawns a detached one and attaches to it as a peer, so session start is a local attach and
  the socket is won once per _browser_ session rather than once per agent session. The hub
  exits by itself after six idle hours, stands aside for a newer Gullet, and takes a
  `SIGTERM`; `--no-detach` keeps the old session-scoped shape. The extension arms its
  keepalive only while the hub reports at least one attached session, so a hub with nobody
  waiting no longer pins the event page.

### Changed

- **`tab_clip`'s result is a discriminated union, and two of its fields are no longer
  unconditional.** `destination` is `"obsidian"` or `"file"`; `vault` and `contentHash`
  exist only on the Obsidian variant, and `file` is absent exactly when nothing could
  confirm the write. `confirmedBy` — `"browser"`, `"gullet"` or `"nobody"` — names who
  proved the clip landed, replacing a boolean whose `false` meant "could not check" and
  read as "did not land". This shape needed no protocol bump of its own — Gullet is its
  only consumer and ships alongside the extension — though the handshake fix above moves
  the protocol anyway.
- **A bridge clip's destination follows the user's setting** rather than always being the
  vault. No existing install can notice the difference: file mode ships in this same
  release, so there is no state in which the old and new behaviour disagree.
- **Revoking the `downloads` permission is now handled instead of merely failing**
  ([#43](https://github.com/mlsimon734/tabglutton/issues/43)). The grant is optional and can
  be taken back from the browser's own add-on settings, and it is checked once per Devour
  run _before_ any tab is woken — with it gone, a run over 50 discarded tabs used to reload
  all 50 and then fail every one of them. The options page now re-checks it on load and, if
  it is gone, moves the destination back to Obsidian and says so. That revert is the fix,
  not the wording: re-selecting an already-checked radio fires no event, so the file
  destination previously had no way left to ask for the permission again. Onboarding
  already did this; the popup, the background page and the bridge now name a remedy the
  user can actually perform.
- **A clippings folder is sanitized the same way a note name is** in file mode. A base
  folder containing `: " < > ?` or a control character reached the downloads API unfiltered,
  where Chrome silently rewrote it and Firefox on Windows could refuse the call outright.
- **Gullet reads `./.env` last, below the global token file, instead of above it.** It is
  the only token source read out of a directory the user did not choose — an MCP host sets
  the sidecar's working directory to whatever project the agent session started in — so a
  cloned repository shipping a `.env` could silently replace the token the options page
  wrote, putting the session in a realm its author also knows. It can still supply a token
  when no global one exists, and it never answers for a global file that merely failed to
  read, so a locked secret manager still surfaces its own error and still heals on retry.
- **A hub's log can no longer be flooded by anything that can open a socket.** The refused-
  upgrade line carried the caller's raw `Origin`, which is unauthenticated input: one
  loopback client sustained ~480 MB/s into `hub.log`, a file the README calls small by
  construction. It is now one line a minute with a count of what it suppressed, and the
  origin is truncated.

## [0.3.1](https://github.com/mlsimon734/tabglutton/compare/v0.3.0...v0.3.1) (2026-08-12)

Identical to 0.3.0. That version went to AMO's self-distribution channel by mistake, and
AMO rejects a version number that already exists on the add-on — measured, not assumed:
uploading 0.3.0 to the listed channel answers "Version 0.3.0 already exists." A version's
channel cannot be changed after upload and a number is never freed, so the store release
of this code has to carry the next one.

The submission page is what makes this easy to get wrong. It states the current channel as
prose ("On your own.") with a small Change link, and the file picker sits directly beneath
it — the radio buttons live on a separate `/versions/submit/distribution` page, defaulting
to whatever was used last, which for this add-on is every `sign:dev` build ever signed.
Go to that page first: `?channel=listed` arrives preselected.

## [0.3.0](https://github.com/mlsimon734/tabglutton/compare/v0.2.0...v0.3.0) (2026-08-12)

Mostly about trusting the bridge on a real backlog: a clip is now confirmed on disk
before its tab is closed, and `tabs_list` is usable at the scale this product is for.

### Breaking

- **The bridge wire protocol is now 2, and mixed versions are refused rather than
  allowed to look successful.** Update the extension and Gullet together. A protocol-1
  Gullet would omit `tabs_list`'s limit and silently lose tabs; a protocol-1 extension
  would ignore `tab_clip`'s vault override and file the note somewhere the caller did
  not ask for. Neither is recoverable downstream and both would be reported as success.

### Features

- **`tabs_list` works on a large backlog.** Filter with a query, group by domain, and
  cap the result — and every answer reports `matched` and `truncated`, so a complete
  listing is distinguishable from a partial one. The tool description now pushes callers
  to triage on metadata before reading anything.
- **A clip is verified on disk before the tab closes.** Gullet runs beside the vault, so
  it can answer what the browser cannot: a refused `obsidian://` handoff is
  indistinguishable from a successful one from inside the extension. A note is matched by
  freshness, by the `source` it records, and by a SHA-256 of exactly the text handed to
  Obsidian — so a clip that never landed can no longer cost you the tab. Being unable to
  check is never treated as failure.
- **`tab_clip` can name its vault**, validated against Obsidian's own registry rather
  than trusted blindly.
- **Academic papers can route to Zotero** instead of Obsidian, opt-in and off by default,
  using the Zotero Connector's own classification rather than a hostname list. Requires a
  Connector exposing the external API — see `docs/ZOTERO_POC.md`.
- **Gullet is globally configurable and publishable.** Settings live at
  `${XDG_CONFIG_HOME:-$HOME/.config}/tabglutton/config.json`, which is deliberately safe
  to commit — an inline token is refused. Tokens resolve by an additive precedence chain
  ending at a `0600` file.

### Fixed

- **Obsidian handoffs no longer fail silently on Firefox.** The launch now goes through
  an extension-origin page, so the one-time external-protocol approval has a principal
  the browser can remember ([#18](https://github.com/mlsimon734/tabglutton/issues/18)).
- **A transient tab-read failure is retried** without masking a genuinely restricted page.
  Firefox reports both as `Missing host permission for the tab`, and a page on its
  restricted-domains list can never satisfy a retry, so those report the engine's own
  message instead of advice that cannot be followed.
- **The toolbar icon is the extension's own mark.** It had drifted to an unrelated
  drawing, unnoticed because the toolbar icon and the popup header are never in frame
  together; the copies are now pinned to each other by a test.
- **The cockpit's chrome floats over the list** rather than displacing it.

## [0.2.0](https://github.com/mlsimon734/tabglutton/compare/v0.1.2...v0.2.0) (2026-08-01)

First public release. Every earlier 0.1.x was an unlisted build signed for local
testing, so all of this is new to anyone installing from a store.

### Features

- **Dedup.** Finds duplicate tabs by canonicalized URL — fragments and tracking
  parameters stripped, with the strip list configurable — and closes all but one
  keeper. Scoped to the current window, or to visible tabs where the browser
  exposes that. Needs no access to page content.
- **Devour.** A full-screen cockpit over the open tabs, grouped by host with
  duplicates flagged and a per-tab inspector showing exactly where a clip will
  land. Every close is undoable from a toast.
- **Obsidian clipping.** Pages are extracted with Defuddle and filed as markdown
  with Web Clipper-compatible frontmatter, by clipboard handoff or `obsidian://`.
  Per-site subfolder routing and a configurable Clippings folder.
- **Chrome support** alongside Firefox and Zen, from one source tree.
- **Agent bridge.** An MCP sidecar (Gullet) exposing six tools — `tabs_list`,
  `tabs_load`, `tab_read`, `tab_clip`, `tabs_close`, `undo_close` — over a
  token-authenticated loopback WebSocket, so an agent can triage a tab backlog.
  Off until switched on. Several agent sessions share one browser connection,
  and nothing is closed that `undo_close` could not put back.
- **Automatic bridge port.** Both ends discover each other across a small
  ordered candidate set, so there is no port to configure and nothing to keep in
  sync. A fixed port remains available for advanced setups.
- **First-run onboarding**, and a settings page that opens in a tab or embedded
  in the Add-ons Manager.

### Changed

- Chrome asks for site access at first use rather than at install, so the
  install prompt no longer warns about reading data on all websites. Dedup — the
  default flow — never needs it.
- Note names are sanitized per platform (Windows, macOS, other) rather than
  applying the macOS rules everywhere, matching Obsidian Web Clipper on each.

## [0.1.1](https://github.com/mlsimon734/zen-map-reduce/compare/v0.1.1-alpha.1...v0.1.1) (2026-05-16)

## 0.1.1-alpha.1 (2026-05-16)
