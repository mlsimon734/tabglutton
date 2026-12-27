# Design

Visual system for Tabglutton. Captured from `popup/tokens.css` (the single source of
truth, imported by popup, Devour cockpit, and options). Edit tokens there, not per-surface.

## Theme

Warm editorial workshop — paper and ink. A heavy reader's tool that feels like a desk, not
a dashboard. Light and dark are both first-class via `prefers-color-scheme`; `color-scheme:
light dark` is set so form controls and scrollbars follow. The cockpit adds a very low
radial paper-grain wash; everything else sits on flat paper.

The surfaces are built in two layers. **Content** — tab rows, the inspector, every options
control — is opaque paper. **Navigation** — the header and action bars, the toast — is
translucent glass floating over it. That split is the whole discipline: glass is a material
for the layer above the reading, never a skin for the reading itself, which is also what
keeps the contrast the palette has been tuned for.

In the **cockpit** that navigation layer is _detached_: rounded capsules inset from every
edge, with the queue running past them on all sides. That detachment is the point, and it
was a second pass — the first shipped full-bleed translucent bars welded to the viewport
edge, which is a vibrant toolbar, something macOS has had since Yosemite, and it read as
almost no change at all. The material is also **reactive**: the header carries none at rest,
because the queue's top padding means nothing is behind it then, and a bar tinted over
nothing is exactly the old look. It arrives once rows are actually underneath
(`body.chrome-lifted`, set from scroll position in `devour.ts`). That behaviour is the most
characteristic thing here and the one no screenshot can show.

The **popup** keeps full-bleed bars. At 600×560 detached capsules would cost gaps it has no
rows to spare, and the scroll-under moment is weak when only six rows are visible. The
asymmetry is deliberate, not drift.

## Color

OKLCH not used today; palette is authored in hex/rgba. Warmth is carried by the accent and
ink, with a near-white paper substrate (intentional here — it is the "desk", and identity
is carried by type + accent, not a saturated body).

Light:

- `--bone` #f4efe6 (app backdrop) · `--paper` #fbf8f3 (surface) · `--paper-raised` #ffffff
- Ink ramp: `--ink` #1b1614 · `--ink-soft` #3a322d · `--muted` #6f6155 · `--muted-soft` #766a5d
- Hairlines: `--hairline` rgba(27,22,20,.10) · `--hairline-strong` rgba(27,22,20,.18)
- Hover: `--hover` rgba(27,22,20,.04) · `--hover-strong` rgba(27,22,20,.07) · `--focus-tint`
  rgba(122,74,44,.09), the row the keyboard is on: a step past hover and warmed by the accent,
  so focus and hover never read alike
- Accent (terracotta): `--accent` #7a4a2c · `--accent-ink` #fbf8f3 · `--accent-soft` 12% ·
  `--accent-ring` 32%
- Semantic: `--danger` #9b3a2b (+soft/ring) · `--success` #4f6a3a (+soft)

Dark:

- `--bone` #16110e · `--paper` #1d1814 · `--paper-raised` #241e19
- Ink ramp: #f0e6d6 / #d6c9b6 / #a3937f / #918372 · `--focus-tint` rgba(216,148,86,.10)

> Dark `--muted` was lightened (#9a8a7a → #a3937f) for the Digest panel's statuses and
> section notes, which sit on glass and hover fills: 5.0:1 on `--glass-dense`, 4.7:1 on
> `--hover-strong`, 5.9:1 on `--paper`. At #9a8a7a those were 4.5, 4.2 and 5.3.

- Accent warms to #d89456; danger #da7c67; success #a3b389. Danger was #d67560 and measured
  4.4:1 on its own `--danger-soft`, where failure reasons sit; it is 4.7 now.

Glass (navigation layer only):

- `--glass` — a **step deeper than the content it floats over** (warmer than `--bone` in
  light, lighter than `--paper` in dark), at ~72-75%. Tinted with `--paper` it was paper
  blurred over paper and the light theme was indistinguishable from no glass at all; a build
  with 28px blur and a 55% fill changed nothing, because the constraint was the missing value
  boundary, not the blur radius. · `--glass-blur` `saturate(180%) blur(20px)`
- `--glass-dense` / `--glass-blur-dense` — 90% fill, 30px blur, for **floating capsules**. A
  full-bleed bar reads as a surface at 75% and gets away with it; a small capsule with 13px
  row text crossing it at an arbitrary offset turns to mud. Colour still bleeds through,
  which is the part worth keeping.
- `--well` — the inset field on a glass bar (search). It steps _away_ from the bar, and which
  direction that is flips with the theme: `--paper` in light, `--bone` in dark. A
  substrate-agnostic `--hover-strong` darkening looked right and put the placeholder at
  3.3:1. Focus lifts to `--paper-raised`.
- `--glass-rim` specular highlight on the edge facing content · `--glass-edge` the separating
  hairline · `--glass-shade` the soft lift beneath. `.u-glass` + `.u-glass-top` /
  `.u-glass-bottom` in tokens.css compose them, so popup and cockpit cannot drift on the one
  thing that has to look identical.
- `--toast-glass` / `--toast-rim` — the toast inverts with the theme (dark pill on light,
  light pill on dark).
- Both `prefers-reduced-transparency: reduce` and `@supports not (backdrop-filter)` fall back
  to an **opaque** `--paper` and set `--glass-blur: none`. Dropping only the blur would leave
  a 72%-alpha bar over a scrolling list, which is unreadable.
- The tint is deliberately warm. Neutral gray-blue glass is the system default and reads as a
  macOS impression; the terracotta wash showing through is what keeps it Tabglutton.

Usage: accent is for primary actions, current selection, and state indicators only — never
decoration. Semantic colors mean one thing each. Avoid gray on colored backgrounds.

> `--muted-soft` was darkened (light #8f8478 → #7c6f62 → #766a5d; dark #756859 → #8a7c6b →
> #918372) so placeholder and deferred text clears AA on the darkest paper it sits on: 4.6:1
> on light `--bone`, 4.8 on dark `--paper`. It still falls under 4.5 on glass, so on the bars
> it is reserved for disabled controls, which AA exempts. Real favicons now carry a 1px
> `--img-ring` (pure black light / pure white dark) so they read crisp on paper.

## Typography

One bundled face, and it exists for one string.

- Display: **Young Serif** (OFL, single weight 400). The wordmark, and nothing else — popup,
  cockpit, settings and onboarding headers. Hearty wedge serifs carrying the appetite the
  product is named for; it is the one warm, human element against a chrome that is otherwise
  system sans on glass. Subsetted to Latin + common punctuation, **10 KB**. Declare and use
  weight 400: asking for 500+ would synthesise a bold.
  It replaced Vollkorn, a _text_ serif doing display work, which had also spread into section
  titles, empty states, inspector headings and the favicon letter fallback — 10px serif
  capitals inside an 18px circle, where the serifs are pure noise and the wordmark's one
  distinctive voice gets spent on a placeholder. Those are all sans now.
- UI: **the platform's own** — SF on macOS, Segoe UI Variable on Windows, via `--font-ui`.
  Ships zero bytes and renders the app in the same type as the browser around it, which is
  the point when the chrome is glass. It replaced Geist, which cost 70 KB and had become the
  house sans of AI-generated UI the same way Fraunces had become its house serif.
- Mono: system mono stack (`ui-monospace`, JetBrains Mono…). Counts, keycaps, URLs,
  frontmatter, file paths.
- **No global `font-feature-settings`.** It used to switch on Geist's `ss01 ss03 cv11 tnum`,
  which forced every display element to reset it — Vollkorn's `ss01`/`ss03` mean something
  else and silently substituted glyphs in the wordmark. The global `tnum` went with it:
  `font-variant-numeric: tabular-nums` is declared at each of the ten sites that actually
  hold an updating number, which is the only place it belongs.
- Scale (fixed px, product-appropriate): tiny 11 · small 12 · body 13 · lead 15
  · display 20 · hero 28. Headings that used to be serif carry 600 in the sans; body stays
  450–500.
- Tracking is tokenised, because it was the main tell that nobody owned the type. Display
  sizes tighten as they grow via `--track-lead` / `--track-display` / `--track-hero`.
- Page headers show the Tabglutton wordmark without a redundant surface label. The document title
  still identifies Settings or Devour where browser chrome needs that context.

## Layout

Both list surfaces are built the same way: **the list runs the full height of the viewport and
the bars float over it.** The chrome sits in two fixed stacks (`#chrome-top` = header +
warning banner, `#chrome-bottom` = Devour-failures panel + action bar) carrying `.u-glass`;
the scroll region pads itself clear of them, so rows genuinely travel underneath. That passage
is the only thing the glass is describing — `backdrop-filter` samples what is behind an
element _in the same document_, and an extension popup cannot blur the page beneath it, so
without content passing under a bar the effect would be decoration. It also replaces what the
cockpit used to be: three stacked opaque slabs (header / list / footer) that read as separate
blocks rather than as one tool.

The stacks' heights are not knowable from CSS — the warning and failures panels appear and
disappear inside them — so `trackChromeHeights` (`popup/lib.ts`) publishes them as
`--chrome-top` / `--chrome-bottom` via a `ResizeObserver`. Both sheets carry resting
fallbacks. In the popup those properties live on `body`, not `.surface`: the toast is a
sibling of `.surface` and would otherwise resolve `--chrome-bottom` to nothing. The scroll
region also sets `scroll-padding-block` from the same values, because keyboard nav scrolls
rows in with `block: "nearest"` and would otherwise park the focused row under the bar it
just travelled beneath.

- **Popup**: fixed 600×560. Top stack (title row, headline, search) / full-height scrolling
  list / bottom stack (failures, selection bar), which takes no space while both are empty. The headline (`popup/backlog.ts`) is one quiet
  line of counts — tabs, unloaded, untouched in a month — and one next-action button chosen
  in a fixed order: a waiting digest, duplicates to close, the last close while it is under
  ten minutes old, otherwise the full view. It replaced the resting "Select all · 0 of N
  chosen" row, the title-row Dedup and the bordered digest-ready strip; Select all and the
  selected count moved to the selection bar, where the selection is acted on. A waiting digest
  replaces the counts with a sentence, and the button only says Review. Plain text, not
  stat tiles.
- **Cockpit**: `.cockpit-main` is `position: absolute; inset: 0`. Main is **queue-only by
  default**; `body.inspecting` (set in `devour.ts`) opens the second column to
  `minmax(0,1.4fr) minmax(340px,0.75fr)`. The inspector exists only when it has something
  to say — a focused tab, or the no-vault setup prompt. Its old resting state held nothing
  but a restatement of the footer's old keyboard legend and reserved ~40% of the window to do
  it. It is opaque and sits _between_ the bars rather than under them; it is a content
  surface (frontmatter preview, save path) where glass would spend contrast to say nothing.
  The queue is capped at `max-width: 1000px` when the inspector is closed (uncapped when
  open) and **centred** — without the cap, rows stretched the full window and flung each
  group's count and Select button ~1400px from the host name they label; without the
  centring, a centred search bar sat over a hard-left list with ~600px of void beside it.
  `--edge` grows past 1620px so the whole app centres on `--content-max` (1500px) rather
  than the rows growing. Below 980px it collapses to one column, the scroll moves out to
  `.cockpit-main` so queue and inspector travel as one document. The header's
  middle column is a fixed measure between equal sides, so the view switch does not move when
  Digest or a selection count appears. The chrome stays fixed there too.
- **Settings**: single 640px-max centered column of setting rows. No glass — it has no
  navigation layer to put it in.
- Spacing scale: 4 / 8 / 12 / 16 / 20 / 24 / 32, plus `--pad` 14 and `--gap` 10.
- Radii: 3 / 6 / 9 / `--radius-float` 26 / pill. Keep nesting concentric (outer = inner +
  padding). Cards top out at ~9px; pill is for buttons/badges/search. `--radius-float` is for
  **floating chrome only** — a detached capsule needs a radius near concentric with the pill
  controls inside it, and 9px there reads as a card that happens to be translucent rather
  than as a floating control. It does not license bigger radii anywhere in the content layer.

## Components

Shared controls live in **`popup/controls.css`**, imported by the popup, the full view,
Settings and onboarding (the notice imports `tokens.css` alone: it is one pill and two buttons).
The form controls Settings and onboarding share (`.field`, `.switch`, `.radio-card`,
`.status-line`, `.text-link`) live there too, so neither page keeps a copy.
Each surface sets only its sizes through custom properties (`--btn-pad`, `--row-pad`, `--fav`,
`--age-col`, …); nothing in it is restated per surface.

Button system: pill buttons with 1px hairline border; variants `.primary` (accent fill),
`.danger`, `.icon` (square, borderless until hover), `.quiet` (borderless, muted). All have
hover / active / disabled / focus-visible (3px accent ring) states. **One disabled look for
every variant** — `--muted-soft` text, hairline border, no fill — where opacity used to give
three (a faded accent, faded ink that read as enabled, a faded pink). **One fill at a time:**
in the popup the headline's action is `.primary` only while nothing is selected, then Devour
takes the fill; in the full view Dedup is never filled.

- `.count-badge` — mono, tabular, pill, tinted by context.
- `.search` / `.header-search` — pill input with leading glyph; `/` reaches it and is named in its tooltip.
- Tab row (`.tab`, rendered by `popup/tab-rows.ts` for both surfaces) — a six-column grid:
  checkbox, favicon (letter fallback), title + address on one line, marks, age, actions.
  **At rest a row is its icon, title and marks:** checkbox, address, age and the group's Select
  are at zero opacity until hover or keyboard focus (all checkboxes show while `body.selecting`),
  and never hidden without a hover pointer. The address wraps out of sight rather than shorten
  the title. The last three
  columns are fixed or right-aligned and always present, so pins, `keep` pills and ages line
  up down the list. The age column says how long since the tab was last used, or opened
  where the browser reports no use (`7h`, `3d`, `2mo`), with a hollow dot when the tab is unloaded; an unloaded tab's favicon drops
  to 50%, its title never dims. Hover is a tint only; the 2px accent bar and `--focus-tint`
  belong to `.focused`, the row the keys act on, so the two never look alike. Marks are
  lowercase words on a tint with no border. A lone tab's group header is just its host.
- Section rules (`.section-head`) — **Duplicates** then **Everything else**, sentence case
  like the Digest's sections, no hairline. The Duplicates head carries **Dedup n** (default
  weight, `.section-dedup`) in the full view always, and in the popup whenever the headline
  leads with something else (`dedupInSection`). **Select n** appears beside it on hover or focus: it is how the
  extras get Devoured instead of closed. They exist because
  duplicate sets are lifted to the top of the queue as their own groups, and the list has to
  say where that section stops; the headers below it are hosts, not more duplicate sets.
- Duplicate group — same `.group` shape, headed by the canonical URL its copies share
  (`.group-key`: mono, cased, not an uppercase label, because it is an address) and an
  accent `×n` count. The surviving copy leads the set and carries a `keep` pill — accent, as
  a state indicator, not decoration.
- Inspector — sectioned preview (head with last-used / opened line, "Will save to" path,
  frontmatter `<pre>`, routing `<dl>`), sentence-case `--muted` labels. Paths and URLs wrap at
  a `<wbr>` after each separator, never mid-word unless one segment is wider than the pane.
- Settings — sections ordered by the task (where pages go, site rules, papers, the agent
  bridge, duplicates), each a heading over hairline-separated rows whose labels align with the
  heading. A label's explanation is an `.info-badge` beside it; only what is needed to fill the
  field in stays visible. Custom toggle `.switch`, `.radio-card` (selected = accent border + soft fill), text
  `.field` (6px radius). No pills and no chips for state: a status is a `.status-line`, one
  sentence after a 7px dot (accent when live, `--danger` text and dot on a fault, hollow while
  waiting or off), and every fault sentence carries its remedy.
- Agent bridge setup is an `ol.setup-steps`: numbered in hairline circles (token, save it
  where Gullet looks, add Gullet to your agent, check it connected), shown only while the
  bridge is on, in a `details` that starts folded when the bridge is already connected. The
  status line sits above it, so it never folds away. Port selection reuses `.radio-card`: **Automatic** is the recommended default;
  **Fixed port** reveals the numeric field. Status names the endpoint it found (`Connected on
  port 20317`) and never turns a skipped foreign candidate into a blocking error. The status
  sentences are `src/bridge-setup.ts`, pure and unit-tested.
- Onboarding — one card, the wordmark and a sentence-case stepper in its header (the current
  step in `--ink` over a 2px accent rule, done steps ticked; no chips, no caps line, no
  surface label). The steps are a list of keys (`src/onboarding-steps.ts`); the Obsidian one
  appears only for a vault destination. Shortcuts are read live from `commands.getAll`.
- Toast — glass pill, fixed bottom-center, with Undo; slide-up enter. It inverts with the
  theme and rides above `--chrome-bottom` rather than at a fixed offset, which the
  Devour-failures panel used to grow up behind. It was already floating over content, so
  glass costs it nothing structural.
- Duplicate notice (`notice/`) — the toast's shape placed on someone else's page: an
  extension-origin `<iframe>` pinned bottom-right, sized by the page to the pill inside it,
  with the mark in `--toast-accent` because out of context it has to say who is talking. Opaque
  `--ink` on `--paper` rather than `--toast-glass`: `backdrop-filter` samples the frame's own
  document, not the page beneath, so glass there would describe nothing. The frame is what
  makes the tokens reachable at all — an in-page shadow-DOM overlay gets either inline styles
  a strict `style-src` refuses or hand-copied hex. It never takes focus. After Dedup it says
  "Closed N" with Undo for the toast's own `TOAST_SECONDS`, drained by a hairline along its
  foot rather than a countdown in the button.
- Digest panel (`popup/digest-panel.ts`, the full view's **Digest** side of the `Tabs | Digest`
  seg) — a **desk**: the list beside a sticky preview pane for the focused row (`.desk`, two
  columns from 880px of the panel's own width via a container query; below that the pane
  becomes `.dk-expand` under the row, which leaves out what the row already shows). The Digest
  is wider than the Tabs queue (1240px against 1000px) and the pane holds at 26.5rem (its fate switch, at 9px per button, and Show on one line), so the
  extra room goes to the list in every lens; the verdict lens keeps the agent's reasoning to a
  24rem measure, so switching lens moves neither the head nor the pane. The head sits over the
  list, not over the pane, so the pane has the window's whole height and its fate buttons
  (sticky at its foot) start above the bar. It is the sitting's label, a `.seg.digest-lens`
  (Verdict | Site | Topic) and the Earlier select, then "N tabs · date"; where they came from
  and who reported them is behind the "i". The strip of fate counts shows only in the site and
  topic lenses, since the verdict lens's headings carry the counts. **Verdict lens:** rows
  tiered by section, Track rows with a 16:9 thumbnail, Read and Note rows two lines, Close and
  Leave open rows one line: title and, in the wider half, the agent's reason. The host shows on
  the row pointed at or focused, as a tab row's address does. A row drags into any section on screen (`.is-drop`); the fates without one wait as
  `.fate-bucket`s in a small `.fate-rail` to the right of the list, level with the lifted row, over the preview pane
  (`popup/fate-drag.ts`), so sections are a move up or down and buckets a move across. Below the
  desk width the rail lies over the list's right edge, or its left when the row was taken near
  the right; it never opens within 64px of the pointer unless the window is too small for that. **Site and topic lenses** (`src/digest-lens.ts`): one line per row ending in its
  fate (`.dk-fate`, a dot and the name), on one column grid for the whole lens (`.lens-grid`,
  rows are subgrids) so host, status and fate line up down every group; the title takes the
  free space and truncates first, the host column fits an ordinary domain (8rem) and clips only
  a long one from the end, an ordinary status ellipsizes and a failed or held one wraps; and the head of the group being worked in (focused,
  hovered or holding focus) swaps its counts for "All N to" and five `.group-move-btn`s, by
  opacity only. **The expected case is silent.** What explains the
  panel (what a section's button does, who reported the digest, that a save to a reading app is only
  the agent's word) sits behind an `.info-badge`, an "i" in a circle that shows its text on
  hover and keyboard focus; what the user may act on (a failure, a row held open, a result)
  stays visible. A row waiting for its first write, or one the user moved, has no status. **Statuses are text, never chips:** `.dk-status` is quiet `--muted`;
  `.st-held` (ink, 550) only for a row Close will leave open, `.st-failed` (`--danger`) only
  for a failed line, `.st-done` (`--success`) for "moved to top". Section titles are sentence
  case with a plain count. Fate names come from one table (`FATE_NAME`): Track, Read,
  Note, Close, Leave open. The strip colours are accent / success / `--muted` /
  `--muted-soft` / hairline, so Close is not red. **Two voices, visibly apart:** upright text and
  images are the page's own (recorded by the extension), italic text behind a dashed rule
  labelled "Agent" is the agent's claim; a quote that only repeats the description is not
  shown. **One Approve:** the floating bar (`#digest-bar`, the Tabs side's action bar in the same
  place) says what pressing it does and does it for every section. A section's own button
  (`.digest-act`) is `quiet` and shows while the section is pointed at or holds focus. Once
  nothing is left to press the list gives way to `.digest-end`: "Done." (or "Nearly done." with
  the reason and Try again), what closed and stayed, the notes by name, then Undo and Show the
  list as `quiet` buttons. It is the only screen with nothing on it to decide, so it carries no
  colour and no picture. Show the list brings the rows back with the same Undo in the bar, and
  the bar keeps offering it after a row is moved. `u` and ⌘/Ctrl+Z press it, as they would a toast's. **The line that will be written is the user's to edit:** in the pane a Note or
  Track row carries it in a field, with the note's name below (`.dk-note`) and no caption. It
  is italic while it is still the agent's words and upright once edited; `e` goes to it, Enter
  or leaving keeps the edit, Escape drops it, and characters are counted only near the limit. A row moved out of Close has no line to
  start from (the agent argued for the opposite), so its field is empty and asks "Why keep it?". The section's button says what it will do:
  **Write and close** / **Write and move to top** while a line is pending, plain **Close** /
  **Move to top** when none is. A failed line says why on its row (`.st-failed`). Compact rows pop B's hover card (`.dk-peek`) after 350ms, never on the focused row,
  below the desk width, or without a hover pointer. A missing image is the favicon tile, not
  a blank. Fate sections reuse `.section-head`; **Approve** is `.primary`, the only fill
  on the page, and after a section's own action its head carries the result line
  and a `.quiet` Undo; the result is said there and in the toast, nowhere else. After Close
  the closed rows fold into one `.dk-fold` line that only offers to show them. A strip of
  fate bars under the provenance line jumps to each section. The popup announces a waiting
  digest as its headline's action ("42 tabs. An agent has sorted 22." and **Review**) until it is acted on (something
  closed or moved to top).
- Toast timer — `.toast-timer`, a 2px `currentColor` hairline at 35% that drains over the
  toast's life (`--toast-ms`), `aria-hidden`. It replaced a "8s" countdown that read as a
  count beside "Undo".
- Chrome stacks — `.chrome` positions and insets; in the **popup** the stack owns the
  material (`.u-glass` + `.u-glass-top` / `.u-glass-bottom`), in the **cockpit** the capsules
  inside it do (an all-round rim, since a detached object shows all four edges). Either way the bars dropped the `background: var(--paper)` and hairline
  borders they used to draw themselves.
- Selection bar — `[Devour · Copy URLs | Close]`, one floating capsule in the cockpit and the
  footer in the popup, shown only with a selection or a Devour running (`showSelectionBar`), so
  at rest the list has the full height. Close sits behind an `.action-divider` and is last in the
  DOM. What needs no selection lives elsewhere: Dedup on the Duplicates head, Group in the
  header. **`.action-bar` is `pointer-events: none` with its capsule `auto`** — it still
  spans the full width while only the capsule is visible, and would otherwise swallow every
  click on the rows behind that empty space. Detaching chrome means its box stops matching
  what you can see of it, and anything else added there needs the same treatment.
- `.queue` carries a `mask-image` fade at both ends. Detached chrome means content is visible
  above the header and below the actions, and a 12px band of a half-drawn row there reads as
  a rendering fault rather than as depth. The bottom fade spans the action bar itself, not
  just the gap beneath it: a 20px fade let row text show between and under the capsules.
- Keyboard help (`.key-help`) — the keys the pane answers, as `kbd` + word, in a panel behind the
  header's `?` (button or key; Escape or a click elsewhere closes it). The Tabs pane shows `b` only
  while the focused row is an X post.

## Motion

- Tokens: `--easing` cubic-bezier(.2,.8,.2,1) (ease-out), `--easing-soft`; durations
  fast 120 / base 180 / slow 320.
- Patterns: surface fade-in on open; staggered group-in on first load (~20–24ms step);
  hover/selection background transitions; devour progress via a `::before` width fill;
  toast slide-up. No bounce, no decorative motion, with one exception, the wordmark.
- **The wordmark may play.** When the pointer reaches it or the mark beside it, the word opens
  into toothed jaws and snaps shut on a tab, once, in 1.35s (`src/wordmark.ts`, styles in
  `controls.css`). At rest it is plain text. Each tooth is one of the letters' own strokes,
  sharpened as the mouth opens: teeth anywhere else hang in the gaps between strokes and look
  pasted on. The tab is already moving when the mouth starts to open, so the jaws never hold
  open waiting for it. It starts only on hover, blocks nothing, and does not play under
  reduced motion.
- A row must not change size on hover. The cockpit used to unclamp a truncated `.tab-title`
  to a full wrap on `:hover`, which grew the row and shoved every row below it out from under
  the cursor — in a list built for fast keyboard triage, the one place a layout must not
  move. The inspector already shows the whole title, and the row keeps its tooltip.
- `prefers-reduced-motion: reduce` zeroes animations/transitions globally in tokens.css.

## Iconography

Inline SVG, 1.4px stroke, round caps/joins, `currentColor`, 16-unit viewBox for UI glyphs
(settings, cockpit-expand, search). Brand marks: the in-UI wordmark mark `logo-mark.svg` is a
browser tab — a rounded trapezoid handle rising off the body, with a chocolate chip inside the
handle where the favicon would sit — with a scalloped cookie bite munched out of the top-right
corner and chocolate-chip flecks across the body (monochrome `currentColor` body with dark-brown
chip accents, fetched into the popup/cockpit/settings headers). The toolbar icon
`icon-chomp.svg` is still the terracotta page-stack + bite (PNGs rasterized from it for Chrome).
NOTE: the two concepts now diverge (tab vs page-stack) — unify by redrawing `icon-chomp.svg`
and regenerating its PNGs if full mark consistency is wanted. Keep one icon family per surface.
