# End-to-end checks and screenshots

```sh
tests/e2e/run-all.sh                 # all fourteen scripts, on both Chromium builds
tests/e2e/run-all.sh touch theme     # only scripts whose name contains a word
CHROMIUM_PATH=/path/to/chrome tests/e2e/run-all.sh   # one build only
```

`run-all.sh` runs each script below once per build, one at a time (so the fps numbers
aren't skewed), with `CHROMIUM_PATH` and `SHOT_TAG` set to the build (`newest` = the
newest Playwright Chromium, `c106` = Chromium 106 at `~/.cache/deckwall/c106`, when
present). Each run's output goes to `tests/e2e/out/logs/<script>-<build>.log`. It prints
PASS/FAIL per run with the ok/FAIL counts, then a summary with the perf-glass fps lines,
and exits non-zero if any run failed.

| script | checks |
|---|---|
| `screenshot.mjs` | the demo end to end (below) |
| `chrome-touch.mjs` | the drawer, card sheet and Back gestures with real touch input emulated over CDP: edge-swipe unfocus, tap-outside unfocus, drawer open/close by swipe, theme quick-pick, hide until tomorrow |
| `theme-editor.mjs` | the theme picker and editor: duplicate Midnight, edit `--card-bg`, `--card-style: glass` and an album background, save, and the dashboard follows within 2 s |
| `cues.mjs` | update cues on a `static` source and a table card with `cues`, with `AudioContext` stubbed to record oscillator starts: no cue on load; a new row gets `.cue-tint` and one sound, and the highlight ends after its `for`; on another dashboard the sound plays and the highlight is held until the card shows again; the same with the screen off (`document.visibilityState` overridden to `hidden`, plus a `visibilitychange`); no cue after a reload. Then a table with `options.sort` (by `since` as time, newest first, across UTC offsets): rows render newest first with `data-item` still the source index, and a tap on the first visual row toasts that row's own item and opens its detail right under it |
| `counters.mjs` | the `counters` view: four cards on an 8×4 landscape / 4×8 portrait grid (1280×800 and 800×1280). A narrow card has one column of tiles; a wide one has several and its tiles fill the width; tiles in a card are equal and inside its body; no count overflows its tile (`scrollWidth <= clientWidth`), including an unabbreviated `123456789012`; abbreviation (`1k`, `123B`), the tooltip and the dash; each tile's layout follows its shape (icon beside the count from 3:2, else stacked and centred). Then the K88's real Unread placement at its CSS viewport (601×961, DPR 1.33; `[0,29,4,3]` of `[8,32]`), also with `123456789012` as one count: both tiles in one row, icon beside count, counts at least 24 px and lined up across the tiles, nothing overflowing. Card screenshots go to `$COUNTERS_SHOTS` (default `out/`) as `counters-<card>-<orientation>-<build>-v2.png` |
| `table-focus.mjs` | table options and the card `focused` overlay on a Jira-like `static` source, at the K88's work-dashboard placement (601×961 portrait `[4,12,4,13]` of `[8,32]`, 961×601 landscape `[13,5,7,7]` of `[20,12]`, DPR 1.33) and at 1280×800. Compact (`header: false`, an `icon` column for the status category, the key `strong`, the summary `ellipsis`): no header row, every row one line tall, the long summary cut short (`scrollWidth > clientWidth`), nothing overflowing the card, the mapped icons and their labels. Focusing the card (`POST /api/screen` `focus`) shows the overlay's header, full status and summary, `Updated` as `ago` from a `-05:00` timestamp, and the overlay's title; unfocusing restores the compact table. A second card's overlay switches `list` to `table` and back. Card screenshots go to `$TABLE_SHOTS` (default `out/`) as `jira-compact-<size>-<build>.png` and `jira-focused-<size>-<build>.png` |
| `table-drop.mjs` | the table column option `drop` on a `static` source of session-like rows and one card (status, name `strong` + `ellipsis`, host `drop: true`, an `icon` column, updated `ago`, with a header) spanning half of an `[8, 8]` grid, so the viewport sets its width (DPR 1.33). At 820 px: no Host header and no host cell shown, no gap between the name and the next column, no name cut short, nothing overflowing the card, and forcing the host cells back would cut a name (so the drop was needed). At 1400 px: the Host header and every host cell are back, no name cut. Narrow, wide, narrow, wide flips it each time; a `PUT` of the source (a third row, then two again) keeps the decision at either width; focusing the card shows the `focused` overlay's own columns (Name, Project, Host, Updated) even when narrow, and unfocusing drops the host again. No console or window errors (a `ResizeObserver` loop error included). Card screenshots go to `$TABLE_SHOTS` (default `out/`) as `drop-<narrow\|wide>-<build>.png` |
| `unread.mjs` | the generic `sources` shape (docs/satellites.md) on an Unread card, at the K88's portrait CSS viewport (601×961, DPR 1.33) on its Unread placement `[0,29,4,3]` of `[8,32]`: compact `counters` with `each: "data.sources"` and a `focused` `stack` of headerless tables, on a `static` source with 2 and then (after a `PUT`) 3 sources. Compact: one tile per source with its count. Focused: one section per source, headers `<label> ∙ <count>`, an `hr.stack-divider` between sections only, rows newest first across UTC offsets, no sideways overflow, the empty third source showing its `empty` text; a tap on section 2's first row toasts that row's own id and url; a tap on its ✓ (`action` column) POSTs `mark-read` with that row's `id` and `kind` (to an http action on a local stub that answers after 1.5 s), runs no row rule and dims the row, and a failing one (500) toasts and undims; each section's last row has no bottom border. Card screenshots go to `$UNREAD_SHOTS` (default `out/`) as `unread-<compact|focused>-<2|3>-<build>.png` |
| `calendar.mjs` | the Outlook calendar cards on `static` sources holding the m365 plugin's `what: calendar` shape (built around the real clock), at the K88's CSS viewports (601×961 portrait and 961×601 landscape, DPR 1.33), three cards on one dashboard. Day (`table`, `header: false`, `empty`): rows in time order, the in-progress meeting's `state` icon `circle-half` in the accent colour and the others hollow, online/in-person icons, the long subject cut short, every row one line, no sideways overflow; an unfocused tap on a row focuses the card and expands nothing; focused, a tap shows that row's detail right under it (organizer, invitees and notes line by line, `Join`, `online`; `calendar-day-detail-<size>-<build>.png`); the detail's link opens the meeting in the local page viewer, and so does a focused long-press on another row (urls answered by a route); after a `PUT` without `notes` (as with `previews: false`) the detail has no notes; a focused tap on a week row shows its detail too; after a `PUT` with no meetings, the `empty` text and `Today ∙ 0`. Week (`stack` over `data.days`): 7 sections Monday to Sunday with `<label> ∙ <count>` headers, each day's meetings, empty days with their `empty` text. Month (`calendar`, `maxPerDay: 2`): a Monday-first weekday header, 4–6 rows of 7 cells, today alone ringed (inset accent shadow), today's first 2 meetings as lines and `+2`, the lines and `+2` inside the cell's height, nothing sticking out of any cell sideways, the grid fitting the card; a tap on a meeting line (today's second, then another day's) toasts that meeting's id and url. Card screenshots go to `$CALENDAR_SHOTS` (default `out/`) as `calendar-<day\|week\|month>-<portrait\|landscape>-<build>.png` |
| `overflow-fade.mjs` | the overflow fade on four one-cell cards of a 4×4 grid, at the K88's portrait CSS viewport (601×961, DPR 1.33) and at 1280×800: a `text` card with 40 lines has `fade-bottom` on its `.card-body` and a gradient computed `-webkit-mask-image`; scrolled to the end the class and mask go, scrolled back up they return; a one-word card never has it; a `logtail` card's own `<pre>` starts at the bottom without it and fades once scrolled up (its card body doesn't); a long card with `--fade-size: 0` has no mask; after a `PUT` of the static source with short content the fade goes, and returns with long content. Card screenshots go to `$FADE_SHOTS` (default `out/`) as `fade-long-<size>-<build>.png` |
| `magnify.mjs` | card `focus` (`"magnify"`, `false`, and the `expand` default) on a `clock` card (`magnify`), a `text` card with `focus: false` and a plain `text` card, at the K88's CSS viewports (961×601 and 601×961, DPR 1.33) and at 1280×800. Expand: the plain card fills the focus box, which matches the zoom rule (inset by max(5vw/5vh, `focus.margin`)). Magnify, by a real touch tap and by `POST /api/screen` `focus`, after the focus-in animation: the card is centred (±2 px), keeps its grid aspect ratio (±1%), touches the box on one axis (±2 px) and fits in it, has an inline `scale` > 1 and its grid layout size, and its title, big time and zone rows sit at the same places relative to the card (no re-layout). Unfocus (a tap on the backdrop, or `focus: null`): back to the grid rect (±1 px), no `magnify` class or inline size/scale/radius left. A tap on the `focus: false` card focuses nothing and pushes no history entry. Rotation while magnified (the viewport swaps orientation): centred again, fitting the new box with the new grid rect's shape. `focus.mode: "fullscreen"` (`PATCH /api/config/settings`): the magnified card fits the whole viewport. Card screenshots go to `$MAGNIFY_SHOTS` (default `out/`) as `magnify-<viewport>-<build>.png` and `magnify-<viewport>-fullscreen-<build>.png` (to check text stays sharp when scaled) |
| `edit-layout.mjs` | layout edit mode on the user's fine `work` grid, with real touch over CDP. At the K88's portrait CSS viewport (601×961, DPR 1.33) with the portrait layout `[32, 128]` (`ado-builds [0,0,32,20]`, `jira-mine [0,20,27,23]`, `m365 [27,20,5,23]`, `today [0,43,18,23]`, `claude-status [0,66,18,29]`, `world [18,75,14,20]`) on plain `text` cards: every row track is > 0 px and every card inside the viewport; long-press `world` and drag ✥ so its top-left lands 0.3 cell past a target cell, once in the upper half (`[18,43]`) and once near the bottom (`[0,100]`): the snap preview (`.edit-snap`) shows the target while dragging and is hidden after, the saved place is that cell, and every card is still on screen; `claude-status`'s bottom edge dragged into `world`, wiggling ±1–2 cells across its top, with a config `PUT` mid-drag (a full re-render): the height never returns to its start, and the edge stops at `world` (`[0,66,18,34]`). Then: a long-press whose finger drifts 8 px during the hold and jitters ±3 px after it fires moves nothing; on an overflowing autoflow dashboard (`flow`, no layout yet) a config `PUT` mid long-press move leaves the card under the finger and the drop lands where previewed; a bare autoflow dashboard's rows are `--auto-row` tall; rotating mid-edit ends edit mode and shows the landscape layout. At 1280×800 and 961×601 on a landscape `[20, 12]`: card rects equal (±0.5 px) the old grid-gap formula (left = g + c(W − g)/n, width = k(W − g)/n − g). Screenshots: `edit-layout-<portrait\|moving\|moved\|resized\|landscape>-<build>.png` |
| `settings-forms.mjs` | the schema-driven source form (Data sources → Advanced → Sources), with a local plugin `echo` (text, number, bool, select and an advanced option), a paired satellite that is offline and a local HTTP stub. A new `http` source built with the form only (kind, URL, an `Accept` header, `every`); the JSON tab shows the same object; a JSON edit (`pick`) shows in the form; invalid JSON keeps the JSON tab open with the parse error until fixed; Save, then `GET /api/config/sources/<id>` equals the form's object and a reload shows it; Test shows the stub's picked value and that the header was sent; kind → `plugin` + `echo`: its OPTIONS show as a text field, slider, switch and select, and the JSON tab matches; the offline satellite as `node`: JSON options with a "Couldn't list the plugins" note, the options kept; the plugin source saves as shown; a source with an unknown key keeps it through a form edit and save ("Other fields (1)"); an invalid save (`http` without a URL) shows the 422 on the URL field and saves nothing; no horizontal scroll at the K88's 601 px portrait width. The shared editors (Phase 2): a source's `every` gets rules (an invalid `when` shows its parse error and blocks Save, naming the field; fixed, the rule list saves); `cues.enabled` as a rule (a quiet-hours row, the "now" mark on the row that applies at this hour, Save, reload); `gestures` (a new swipe-up-from-the-bottom rule whose toast template keeps its leading space, Save). The card form (Phase 3, Cards → Advanced → Cards): a new `table` card built with the form only (view, source, title, header off, a bold column, a `drop` column, an `action` column with a toast, a sort), a focused overlay with its own columns ("Copy the card's columns", one removed, one renamed, header on), Basic update cues, one Save: the API has exactly that card, every edit fired a `configchange` event with the whole card, and a reload shows it; the card renders on a dashboard (3 rows in sort order, no header, 3 action buttons); a stack card's section columns edited (a string column kept a string); an invalid chip `when` blocks Save, naming the field. The other kinds (Phase 4), with forms only and no JSON box on the way: a new dashboard (two cards, the second moved up, title, theme, bare), a dashboard's layouts shown read-only (a map per orientation, the card not placed named) and "Show it on the screen" switching the screen; a new menu (a plain item and a `from` item with its source action and an argument); a new webhook (URL, a When from the event list, PUT, a header, a text body previewed against a sample event; a bad When blocks Save); `server.allowedHosts` and `open.command` saved from their lists, `nodes` read-only; a new theme (a variable, its CSS, the picker tile's accent). Screenshots: `settings-forms-<desktop\|portrait>-<build>.png`, `settings-rule-<desktop\|portrait>-<build>.png`, `settings-gesture-<desktop\|portrait>-<build>.png`, `settings-cardform-<table\|stack>-<desktop\|portrait>-<build>.png`, `settings-<dashboard\|menu\|webhook>-<desktop\|portrait>-<build>.png`, `settings-theme-desktop-<build>.png` |
| `perf-glass.mjs` | the 4 presets at 1280×800 (`preset-<id>-<build>.png`), and `requestAnimationFrame` fps over 3 s during a slideshow crossfade for midnight, glass over a photo, and glass with `--glass-blur: 0px` |

Every script fails on any console error and exits non-zero on a failed check. Each can
also run alone, e.g. `node tests/e2e/chrome-touch.mjs` (theme-editor and perf-glass loop
over both builds themselves when `CHROMIUM_PATH` is unset).

## screenshot.mjs

What it does:

1. Starts a tiny stub HTTP server (inside the script) that answers for the demo's
   network sources: `btc`, `weather`, `iss`, `joke`, plus the `hackernews` plugin.
2. Copies `examples/demo` to a throwaway temp dir. It rewrites every `http` source URL to
   `http://127.0.0.1:<stub>/<source id><original path>`, and points the hackernews plugin's
   `base` option at the stub. It also turns off UDP discovery. Screenshots are therefore
   deterministic and nothing touches the network. (The plan called this
   `DECKWALL_STUB_NET=1`; the rewrite is always on here, so no env var is needed.)
3. Boots `scripts/serve-demo --port <free> --host 127.0.0.1` with
   `DECKWALL_DEMO_DATA=<temp dir>`. It uses Python 3.8 (`~/.pyenv/versions/3.8.20`) unless
   `PY` is set. It pins the `main` dashboard, because the demo shows `photos` at night.
4. Drives Chromium through playwright-core and checks:
   - every card on `main` has content, in landscape (1280×800) and portrait (800×1280);
   - the `work` dashboard's world-clock card (`clock` view, `strftime`) renders its 3
     zone rows and the big local time;
   - `/?fps=1` shows the fps overlay, and a page without the flag has none;
   - focusing the todo card and tapping item 1 toggles it, as seen by `GET /api/values`;
   - `POST /api/show` brings up the overlay, and a tap dismisses it;
   - settings: the stored JSON; "why?" for value rules (`theme`: one element "wins"),
     merge rules (`menuIcon.style` and card `style`: every match is "merged"), the
     held-manual-dashboard override note, and "no rules" for an empty spec; inline 422
     details; and the source Test panel (raw vs picked);
   - albums: thumbnails, creating an album, uploading two photos (one request each,
     with per-file status), and the zip link;
   - with a PIN set: the login box comes first. A 401 mid-session prompts for the PIN and
     then retries the write. A settings save re-reads the stored settings before it
     retries;
   - **zero console errors**. Errors a step causes on purpose (the 422, the 401s) are
     filtered by exact pattern, only during that step.
5. Writes PNGs to `tests/e2e/out/` (gitignored). The browser, server (SIGTERM, then
   SIGKILL after 5 s), stub and temp data dir are cleaned up on every exit path,
   including Ctrl-C and SIGTERM.

Exits 0 when every check passes.

## Environment overrides

| var | default |
|---|---|
| `CHROMIUM_PATH` | the newest `~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome` |
| `PLAYWRIGHT_CORE` | `~/git/github.com/shitchell/playlite/node_modules/playwright-core` |
| `SHOT_TAG` | (none): appended to PNG names, e.g. `settings-c106.png` |
| `PY` | Python 3.8.20 from pyenv, if installed |

## Chromium 106 (stand-in for the K88's WebView 106)

```sh
mkdir -p ~/.cache/deckwall/c106 && cd ~/.cache/deckwall/c106
curl -sO https://commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/1036826/chrome-linux.zip
unzip -q chrome-linux.zip            # chrome-linux/chrome --version -> Chromium 106.0.5249.0
cd - && CHROMIUM_PATH=~/.cache/deckwall/c106/chrome-linux/chrome SHOT_TAG=c106 node tests/e2e/screenshot.mjs
```

Branch position 1036826 is the 106.0.5249 branch point. The current playwright-core
(1.62) can still drive it over CDP.

