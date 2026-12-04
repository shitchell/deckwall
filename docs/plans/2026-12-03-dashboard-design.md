---
title: "deckwall — kiosk dashboard design (v0 target + future shape)"
description: Validated design for a device-agnostic photo + dashboard kiosk app — standalone server on the screen device, satellites, declarative cards + plugins, per-orientation grid layouts, `when` rules, Claude channel, events — with the decisions and his rationale quoted
tags: [design, dashboard, kiosk, architecture, decisions, k88]
---

# deckwall — kiosk dashboard design

Status: **design validated 2026-12-03** in a brainstorming session, section by section. Not yet planned or built.
Name: **deckwall** (provisional, chosen after the review; see §7). It appears only in human-facing strings, the CLI command and config, never in code identifiers, so a rename stays mechanical.

> "i would not name anything specific to the keighteight :p i don't want to name it __right__ now so as to not interrupt the planning; let's do that as a last step after this design review session"

## 0. Context

### What it is for

His original goal, from the handoff README:

> "i have a k88 tablet that is old and slow. i'd like to see if i can repurpose it as a minimal display for photos and a dashboard for work stuff, maybe light internet browsing if it's up to that as well. i'm super open to trashing the curent OS and setting something else up on there if that helps :)"

What he asked of the dashboard:

> "dashboard should be heavily customizable to support a wide range of things + a fallback shell sort of thing to show arbitrary text pulled from various sources. but yeah, jira, pipelines, server stats, teams/outlook stuff, api request results (formatted), stuff like that. might be nice to allow optional custom colors/backgrounds and chips/icons in corners to help give extra info to what cards are at a glance"

What he asked of photos:

> "we can just use some local photos under ~/Pictures/ to dogfood it. longterm they'd be local files. some way to easily upload/download new ones might be nice. it's got a microsd slot + card and usbc connection. i might support 2 (or since we're at it, just arbitrary multiple) dirs to choose from."

**The app is device-agnostic.** "k isn't the only target, just what i have." K88-specific material (adb helpers, removed-package list, Termux quirks) lives under `targets/k88/` (currently `tablet/`), never in the app.

### The first target device, as measured on 2026-12-03

| Fact | Value | Consequence |
|---|---|---|
| Device | ZTE K88 (AT&T Trek 2 HD), Android 6.0.1, kernel 3.10, Snapdragon 617, 1.9 GB RAM | — |
| System WebView | was **46** (2015); sideloaded **106.0.5249.126** (last Chromium for Android 6, per the [chromium-dev PSA](https://groups.google.com/a/chromium.org/g/chromium-dev/c/z_RvoPoIeoM)) | Modern JS, CSS Grid and custom properties are available. Nothing newer than Chromium 106 can ever be relied on. |
| Trust store | **No ISRG Root X1** (Let's Encrypt) in Android 6; installed it as a user CA (this required a screen-lock PIN) | Card data is fetched server-side regardless (§1). |
| Server runtime | Termux 0.119.0-beta.3 `apt-android-5` build, frozen repo `termux-main-21`, **Python 3.8.0** | Server code must be 3.8-compatible and stdlib-only (§4). |
| Kernel quirk | `/proc/meminfo` has no `MemAvailable` (needs ≥3.14) | Stats code must fall back. |
| Storage | 183 GB microSD at `/storage/542D-2B58`, writable via adb; Termux has storage permission | Albums live on the card. |
| Speed (throwaway POC, 10 cards polling every 3 s + crossfade slideshow) | Chrome 46: 40–45 fps, 38 ms worst frame. Fully + WebView 106: ~61 fps, 26 ms worst frame. **A full-size 4895×3749 JPEG decode: 10 fps, 892 ms worst frame.** | Stock Android is fast enough. Photos **must** be shrunk to screen size server-side. |
| CPU | Fully uses ~22% of the whole chip, ~78% idle; load average ~5 is display/GPU kernel threads, not CPU | Plenty of headroom for a Python server. |

How the device got here (bloat removal, sideloads, the Let's Encrypt fix) is recorded in the project `CLAUDE.md` and `tablet/removed-packages.txt`.

## 1. Architecture

```
┌──────────────── screen device (standalone) ─────────────┐
│  kiosk browser ── http://localhost:8088 ──► deckwall server │
│                                              │  │  │      │
│                     config/*.json ◄──────────┘  │  └► albums (SD card)
│                     plugins/*.py  ◄─────────────┘          │
└───────────────────────────│─────────────────────────────┘
                            │ LAN: UDP discovery + HTTP
            ┌───────────────┴────────────────┐
     satellite (e.g. work laptop)      any browser / the CLI
     same server, satellite role       settings, albums, API (optional PIN)
```

- **One server program, two roles.** On the screen device it is the **home** node: it serves the UI, owns config and albums, and runs sources. Elsewhere the same code runs as a **satellite**: it has no UI of its own and supplies card data from its own plugins (e.g. Outlook/Teams via the laptop's existing `o365` login) plus folder sync. Satellites announce over UDP broadcast and are approved once.
- **All data fetching happens server-side.** The browser talks only to its own server. This handles CORS, keeps credentials off the page, and avoids Android 6's certificate gaps.
- **Push, not poll.** The server runs each source on its interval and pushes changed results to the UI over **Server-Sent Events**.
- **"Point the UI at another server"** is a browser-side setting, used e.g. to build dashboards on the laptop and push them to the tablet.
- **Resilience:** the server starts at boot. The UI keeps the last data it received. A failing source or offline satellite greys out only its cards, with a timestamp.

## 2. Data model

Config is JSON files under `config/`. The UI edits them, and there is a raw editor for hand edits.

```jsonc
// sources/jira-mine.json : WHERE data comes from (runs on a node)
{ "id": "jira-mine", "node": "home", "kind": "http",
  "request": { "url": "https://x.atlassian.net/rest/api/3/search?jql=…",
               "headers": { "Authorization": "Basic {{secret:jira}}" } },
  "every": "60s", "pick": "$.issues[*].{key:key, title:fields.summary}",
  "actions": { "transition": { "method": "POST", "url": "…/issue/{{id}}/transitions", "body": { … } } } }

// cards/jira.json : HOW it looks and behaves
{ "id": "jira", "source": "jira-mine", "view": "list", "title": "My Jira",
  "chips": [ { "corner": "tr", "icon": "jira", "text": "{{count}}" } ],
  "style": [ { "--card-bg": "#1d2b4a" } ],
  "on": [ { "gesture": "tap", "do": "focus" } ] }

// dashboards/work.json : WHICH cards, WHERE
{ "id": "work", "theme": "midnight",
  "layouts": { "landscape": { "grid": [4, 3], "place": { "jira": [0,0,2,2], "photos": [2,0,2,3] } },
               "portrait":  { "grid": [2, 5], "place": { … } } } }
```

- **Sources.** Kinds: `http` (any method, headers, body), `command`, `file`, `static`, `album`, `playlist` (later), and `plugin`. `pick` reshapes results with a small JSON-path/projection syntax. Secrets are referenced as `{{secret:name}}` and stored separately.
- **Source actions.** Sources can declare named, server-side **actions**: http templates, built-ins such as `checklist.toggle`, or a plugin's `ACTIONS`. Cards invoke them. The UI updates optimistically and rolls back with an error chip on failure, and the source re-fetches afterwards. This is what makes interactive cards possible (tick a todo, re-run a pipeline, acknowledge an alert).
- **Cards.** Built-in **views**: big number, list (incl. checklist), table, key/value, text/markdown, log tail (the "fallback shell" for arbitrary text), image, slideshow, sparkline, plus **sandboxed HTML** (§5). Values feed templates. Per-card `style` sets CSS variables. `chips` place an icon or text in any corner. `on` maps gestures to actions: focus, refresh, a source action, open a URL, switch dashboard.
- **Dashboards.** A grid with a placement per orientation. When an orientation has no placement, cards auto-flow. A card can appear on several dashboards. A `bare` flag hides all chrome.
- **Themes.** Named sets of CSS variables (colour, type, radius, spacing, motion). Inheritance runs theme → dashboard → card. The CSS is variable-driven throughout.
- **Settings.** Everything global, standing rule: **if a behaviour would need a question to settle, it is a setting.**

### 2b. `when` rules everywhere

Any setting or override can be a **list of rules, each with an optional `when` expression; the last matching rule wins** (VS Code keybinding semantics).

```jsonc
"on": [
  { "gesture": "tap",                               "do": "focus" },
  { "gesture": "tap", "when": "card.focused && item", "do": { "action": "toggle", "args": { "id": "{{item.id}}" } } }
],
"style":        [ { "--card-bg": "#1b2130" }, { "when": "data.failing > 0", "--card-bg": "#4a1d1d" } ],
"theme":        [ "midnight", { "when": "time.hour >= 7 && time.hour < 19", "value": "daylight" } ],
"source.every": [ { "when": "!screen.on || time.hour < 6", "value": "10m" } ],
"dashboard":    [ "photos", { "when": "time.weekday && time.hour in 9..17", "value": "work" } ]
```

- A **small, safe expression language** (never `eval`): `&&`, `||`, `!`, comparisons, `=~`, `in` (lists and ranges), dotted keys. There are two implementations, JS for the browser and Python for the server, kept in step by **one grammar spec and one shared JSON file of test cases that both must pass**.
- **Context keys:**
  - Device: `orientation`, `screen.on`, `battery`, `charging`, `online`.
  - Time: `time.hour`, `time.weekday`, `time.date`.
  - UI: `dashboard.id`, `card.id`, `card.focused`, `item`.
  - Data: `data.*`, `source.state`, `node.<name>.online`.
- **Applies to:** card events, styles, chips, visibility, dashboard selection, theme, source intervals, and any global setting.
- **Evaluated where the context lives:** UI rules in the browser, source rules on the server.
- The settings UI shows rules in order and has a **"why is this value active?"** view naming the rule that matched.

### 2c. The UI itself is rule-driven (CSS, UI state, JS)

He wants the chrome (e.g. the menu icon) tweakable through the same rule system: "`opacity: 0` to start with, then if you swipe right the menu appears".

```jsonc
// settings: the menu icon is just another styleable element
"ui.menu-icon.style": [
  { "opacity": "0" },
  { "when": "ui.menu.revealed", "opacity": "0.8", "transition": "opacity .3s" }
],
// gestures can SET UI state; `for` auto-reverts it
"gestures": [
  { "gesture": { "type": "swipe", "dir": "right", "zone": "left-third" },
    "do": { "set": { "ui.menu.revealed": true }, "for": "5s" } }
]
```

- **Every chrome element** (menu icon, chips, countdown chip, banners, focus overlay) has a stable name and takes `style` rules exactly as cards do.
- **`set` actions** write `ui.*` state keys, which are ordinary context keys for `when` rules. `for` auto-reverts after a duration. This covers reveal-on-gesture, toggles and modes without code.
- **Gestures can be scoped** by `zone` (edges, thirds, corners, a card) and direction, so rebinding "swipe right" doesn't have to steal dashboard switching everywhere.
- **Raw CSS escape hatch:** a user stylesheet, plus rules carrying a `css` block with `when`.
- **`js` action escape hatch:** runs a user snippet in the page with a small helper API (`app.set`, `app.screen`, `app.api`). This is full page and API power, so it is **configurable only through settings or the API with the PIN** (when the PIN is on). It is never accepted from satellites and is unreachable from sandboxed HTML (§5).

## 3. UI

- **Normal view:** the active dashboard fills the screen and follows the current orientation; rotating switches arrangement live. A faint menu icon sits in a corner (position and opacity are settings).
- **Gestures** (all rebindable, all `when`-able):
  - **Tap a card** → focus it (grows to most of the screen, or fullscreen). Taps, scrolls and drags then happen inside it. Tap outside or press Back to return.
  - **Long-press a card** → that card's menu.
  - **Long-press empty space, or tap the faint icon** → global menu.
  - **Horizontal swipe on empty space** → next or previous dashboard. Swipes from the screen edges are left alone, because Android owns them.
- **Edit layout mode:** grid overlay, drag handles, resize corners, and a tray of unplaced cards. You edit the current orientation's layout, with a preview of the other orientation. Save, cancel and undo.
- **Settings** (`/settings`, any LAN browser, optional PIN):
  - Sources, with a **Test** button showing the raw response next to the `pick` result.
  - Cards, with a live preview against real data.
  - Dashboards and themes (colour pickers over the CSS variables).
  - Nodes, secrets (write-only), and general settings.
  - A raw JSON editor for everything.
- **Albums** (`/albums`): create, rename, upload (drag-and-drop or phone picker), download a photo or an album as a zip, delete. New files dropped on the SD card are picked up by a periodic scan.

### 3b. Photos — v0 and the future shape

A slideshow is a **media list** (from a source) rendered by the **slideshow view** (on a card).

- **Media sources:**
  - `album` (v0): multiple folders, recursion, filters, sort.
  - `playlist` (later): an m3u-like text file mixing paths from any album.
  - Others (satellite folder, date range, favourites) can come later without view changes.
- **Slideshow view:** `interval`, `transition` from a registry (`fade` in v0; `slide`, zoom/Ken Burns and others later), `duration`, `fit` (cover/contain), `order` (sequential/random/shuffle), and a caption template.
- **Standalone slideshow = a `bare` dashboard with one full-bleed card.** A `when` rule can switch to it at night, so no separate mode is needed.
- **Richer controls (later)** come through focus mode: a control strip with play/pause, previous/next, jump to album, info.
- **Server-side shrinking to screen size is mandatory** (the measured 892 ms decode). The server generates and caches screen-size copies in `.cache/` next to the albums. Originals are never touched.
- **v0 scope:** the `album` source over multiple folders, the slideshow view with fade, interval, duration, fit and order, shrinking, and the bare dashboard. Playlists, extra transitions and the control strip come later, and slot in without config-shape changes.

## 4. Server internals

All Python 3.8, standard library only. Small pure-Python dependencies only if vendored.

- `http`: asyncio HTTP. Serves the static UI, the JSON API and the SSE streams.
- `scheduler`: one task per **in-use** source. Applies the interval and its `when` rules, skips a run if the previous one hasn't finished, applies timeouts, and backs off on failure. Results are cached as `{value, at, state, error}`, and only changes are pushed. Sources no visible card uses are paused.
- `sources`: the built-in kinds and their actions.
- `plugins`: a `.py` file declaring `KIND`, an `OPTIONS` schema (which the settings UI renders as a form), `async def fetch(opts, ctx)`, and optional `ACTIONS`. `ctx` provides secrets, an HTTP helper, a logger and `emit()`. **Plugins are hot-reloadable:** the server watches `plugins/` and re-imports a changed module. A failed import keeps the old version running and shows the error.
- `nodes`: UDP announce and discovery, and one-time token pairing. The home node calls a satellite's `/api/sources/<id>/run` and caches the result. Satellites run their own plugins, and **plugins are never shipped between nodes**.
- `albums`: scans, the screen-size and thumbnail cache, zip download.
- `expr`: the `when` evaluator, sharing its test file with the JS version.
- `config`: schema validation per object type, atomic writes (temp file then rename), rolling backups (`deckwall config undo`), and secrets in a separate file only the server can read.
- `events`: the bus (§6).
- **Running on the device:** Termux:Boot starts a script that takes a wake lock and runs a restart-on-crash supervisor loop. Termux:Boot must be signed with the same key as the Termux build; the fallback is Fully's launch-on-boot plus a run command. Also `/api/health`, a UI banner if the server is unreachable for N seconds, and a rotating log viewable from settings.
- **Deploy:** a `deploy` script rsyncs code over adb or SSH and restarts the server. It never touches config or albums.
- **Testing:**
  - Unit tests: `expr` (shared vectors), `pick`, config validation, the scheduler.
  - An end-to-end test: boot a server with fixture sources and check the SSE output.
  - A screenshot check in headless Chrome at 1280×800 and 800×1280, because some defects here are only visible by eye.

## 5. API, CLI and the Claude channel

- **API-first.** The settings UI, the dashboard and the CLI are all clients of one API, so *every* function is reachable by the API, including the live screen (`POST /api/screen {dashboard, focus, toast}`, pushed over SSE).
- **CLI `deckwall`** wraps the whole API: `show`, `card`, `screen`, `get screen`, `config get/set/undo`, `sources test`, `action`, `albums put/get`, `nodes`, `events watch`. It finds the server by config file or UDP discovery, and uses an API token when the PIN is on.
- **Claude targets:** a reserved `claude` card (placeable on any dashboard) and a `claude` dashboard (a full-screen canvas). Both accept the built-in views with JSON data, sanitised markdown, or **sandboxed HTML**. Sandboxed HTML renders in an iframe with no access to the dashboard or the API, and gets the active theme's CSS variables.
- **`deckwall show` is temporary by default:** it takes over the screen with a countdown chip, then restores what was there before. `--pin` keeps it; tapping dismisses it. A short history of pushes can be paged back through.
- **Minimal context for Claude:** a short skill describing the CLI, and no MCP tool schemas. `deckwall get screen` answers "what's on the tablet?" cheaply.
- API config changes go through the same validation and rolling backups as the UI.

## 6. Events

- **One event bus.** Event types include `action.done`/`action.failed`, `card.tap`, `screen.changed`, `show.dismissed`, `source.changed`/`source.error`, `node.online`/`node.offline`, `config.changed`, `album.added`, and anything plugins `emit()`. Each event carries its context.
- **Filters use the same `when` language:** `deckwall events watch --when "type == 'action.done' && source == 'todo'"`.
- **Delivery:**
  - The SSE stream `/api/events?when=…`.
  - The CLI's `events watch` prints JSON lines, which a Claude Code session can tail with its Monitor tool.
  - **Webhooks:** named subscriptions in settings, e.g. forwarding to ntfy.
- **No missed events:** IDs increase monotonically and the server keeps a recent buffer, so subscribers reconnect with `since=<id>` / `--since` and get a replay.

## 7. Decision record

Rationale is quoted verbatim. Where none was stated, it is **TBD**. The option texts he picked were written by Claude and are *not* his rationale.

### Pursue Plan A (stock Android + kiosk browser) before Plan B (flash LineageOS)
* **Status**: Accepted
* **Context**: Plan B is blocked on a missing Nougat update zip and risks bricking the device.
* **Rationale**: "let's try plan a since it's quick and easy :p"

### Measure speed with a throwaway prototype before designing
* **Status**: Accepted (done, results in §0)
* **Context**: He interrupted the design questions to do this.
* **Rationale**: "i'd mostly like to check speed first before going too far down that road. i'd love to throw a quick prototype together that does basic api querying of soe random services freely available on the web and throws those in cards with frequent updates. say every ~3 seconds"

### Run the server on the screen device itself (standalone)
* **Status**: Accepted
* **Context**: Earlier he had chosen "mix, and the page should allow configuring a remote server so i can switch between my work laptop or another on a whim. some kind of discovery might be nice if possible"
* **Rationale**: "how easy might it be to make this local? throw a legit server on here with a few credentials  and serve the page locally so the tablet is standalone?"

### Sideload everything; no Play Store login
* **Status**: Accepted
* **Rationale**: "i haven't logged into the play store and would prefer to sideload if we can o avoid logging in"

### Remove all four bloat groups (carrier/3rd-party, update agents, unused Google apps, Play Services + Store)
* **Status**: Accepted (done, via `pm uninstall -k --user 0`, because `pm disable-user` is refused to the shell on this ROM)
* **Context**: His goal statement included "avoid any weirdness from constant pinging to update this or that"
* **Rationale**: "to improve performance on an old device and lightly for security/privacy if unnecessary"

### Update System WebView 46 → 106 by sideloading
* **Status**: Accepted (done)
* **Context**: WebView 46 lacks CSS custom properties (Chrome 49) and CSS Grid (Chrome 57), which themes and grid layouts need. 106 is the last version supporting Android 6.
* **Rationale**: "because the tablet asked us to? :p" (Fully Kiosk showed "Please update Android Webview (current ver. 46)")

### Install ISRG Root X1 as a user CA (accepting a screen-lock PIN)
* **Status**: Accepted (done)
* **Context**: Without it, every Let's Encrypt site fails in the WebView. Alternatives were ignoring SSL errors in Fully, or skipping browsing.
* **Rationale**: "because ignoring SSL errors looks meh, and idek what "skipping browsing" means as an option -- like using a different path for the UI? like a native app? because that would be a lot less portale" (clarification: "skipping browsing" meant not supporting general web browsing on the tablet; the dashboard itself was never affected, since cards are fetched server-side)

### Work in both orientations, with multiple switchable dashboards
* **Status**: Accepted
* **Rationale**: "i would rather it be able to work in both :) what i'd like for the webpage/webapp/dashboard is for it to generally be accomodating to portrait/landscape while also letting me create different dashboards / configurations so that i can further make sure -- if i want a particular orientation -- that my current layout fits what i'm looking for. ideally, i should be able to switch between layouts."

### Gestures: tap = card action, long-press = menus, plus a faint menu icon
* **Status**: Accepted
* **Context**: He weighed double-tap, a translucent icon, and a gesture-triggered bottom bar, then raised the conflict himself: "maybe you can tap a card to fullscreen it or update it or send a POST request or w/e. maybe you can interact with specific elements inside the card? scroll in a card, drag it around... maybe there are different conditions, like if you tap a card in normal dashboard mode it just fullscreens that card, and then when you tap again inside that fullscreen (zoomed, maybe not fs) card you can do different things interacting with it? but tha would make the double tap to show a menu icon largely untenable :p"
* **Rationale**: "long press won't interfere with quick taps/presses on cards; faint icon is a tradeoff between not covering the UI and being able to see the menu icon. i honestly would love, though, to let this be easily customized. wire in updating the css or maybe executing JS into our conditional language so that we can maybe tweak the rule as we go, e.g.: `opacity: 0` to start with, then if you swipe right the menu appears" (this produced §2c)

### Everything configurable; CSS variables and themes throughout
* **Status**: Accepted
* **Rationale**: "a lot of this should be configurable via a settings page. esp if you have to ask :p and while we're on that topic, very variable-ized css with themes :)"

### Cards: declarative by default, Python plugins for logic
* **Status**: Accepted
* **Rationale**: "sounded flexible for future stuffs"

### Layout: grid with a separate arrangement per orientation, auto-flow fallback
* **Status**: Accepted
* **Rationale**: "sounded the most modifiable without too much effort"

### Other machines: satellites by default, plus switching the whole UI to another server
* **Status**: Accepted ("Both")
* **Rationale**: "most flexible for data delivery and self-contained"

### Photos: web upload/download, plain USB/SD access, folder sync from satellites (not rsync/SSH)
* **Status**: Accepted
* **Context**: "some way to easily upload/download new ones might be nice. it's got a microsd slot + card and usbc connection. i might support 2 (or since we're at it, just arbitrary multiple) dirs to choose from."
* **Rationale**: (for leaving out rsync/SSH) "unnecessary and potentially meh on different tablets."

### Settings security: optional PIN
* **Status**: Accepted
* **Rationale**: "optional pin -- can trust the lan if wanted"

### Stack: Python 3.8 stdlib server, no-build ES-module UI, JSON config
* **Status**: Accepted
* **Context**: Termux's frozen repo ships Python 3.8.0; compiling pip dependencies on it is fragile.
* **Rationale**: "because old tablet"

### `when` rules throughout settings and cards
* **Status**: Accepted
* **Rationale**: "i rather like conditional settings? esp context-aware vscode style settings where certain settings only apply to certain contexts. i might look at adding that throughout, both in the normal settings and in the cards where it makes sense (e.g.: events) to satisfy things like "DO xyz ON tap IF card.is_fullscreen" or siilar (not that exact syntax but that effect/behavior). this could also extend to any of our other settings."
* **Note**: "last match wins" resolution was confirmed ("perfect :)").

### Slideshow: minimal v0, designed for a richer future
* **Status**: Accepted
* **Rationale**: "i haven't thoroughly fleshed out the slideshow bit, and it's not something i want to invest too much time into for v0. but we should design around the general future state that is yet to be fleshed out: a standalone slideshow mode separate from dashboard (or i might solve that by creating a single dashboard with a single card for a slideshow), a card that supports a gallery sort of thing with transitions (card options for directories to pull from + transition mode + transition duration), the full slide show should probably be a bit more feature rich like play/pause, maybe allowing text-file playlist sort of things that include paths from different dirs, more to be determined."

### Hot-reloadable plugins; full API coverage; CLI; Claude card and canvas
* **Status**: Accepted
* **Rationale**: "i might consider letting plugins be hotloadable / reloadable and perhaps even support sending them over the wire from a satellite via pickle? and on the API, i'd want basically all functionality (including changing settings or even updating the current view) to be manageable by the api. it would be nice if i could say "hey claude, can you show me XYZ" on the dashboard? to that end... now that i think about it... a general ability for having a dedicated card for claude to update + some dedicated view that claude can switch to and update for me would be nice (using minimal contet from claude). maybe a cli to compliment the api? ight be worth brainstorming that a bit"

### Do not send plugins between nodes
* **Status**: Rejected (plugin shipping, pickle or otherwise)
* **Context**: Pickle stores functions by reference, not code, and unpickling network data is arbitrary code execution.
* **Rationale**: "fair call on the pickle bit. i think let's just drop the addition of sending plugins over the wire. like you said, shouldn't be needed, satellites can just run the plugin theselves."

### Claude/API content may include sandboxed HTML
* **Status**: Accepted
* **Rationale**: "because easy and most flexible for claude" / "and richer outputs"

### Source actions (interactive cards)
* **Status**: Accepted
* **Context**: Found by walking his scenario through the design: "does our current design allow something like having a todo card, tapping it to show a full list, tapping a specific item to check it off as done, then returning the the main view through some gesture?" Sources were read-only, so ticking an item had nowhere to go.
* **Rationale**: the scenario above.

### Events / notifications API
* **Status**: Accepted
* **Rationale**: "can we also have a notifications api so that you can subscribe to specific events? the only thing i see really being relevant to a claude is soething like me checking off an item, but ore could coe alng"

### Device-agnostic app; name chosen after the design review
* **Status**: Accepted
* **Rationale**: "as a small note, k isn't the only target, just what i have. i would not name anything specific to the keighteight :p i don't want to name it __right__ now so as to not interrupt the planning; let's do that as a last step after this design review session"

### Name: deckwall (provisional)
* **Status**: Accepted, provisional ("picked, may still change", not "settled")
* **Context**: He rejected Latin names ("i don't think i want to do latin for this :p cardash or cardiosk or custdash or something"). Of the checked candidates he preferred two: "awesome, i like cardrack and deckwall more :) let's go with one of those". Claude recommended deckwall over cardrack (a dashboard is a deck of cards, the screen lives on a wall, and cardrack can misread lowercase as "car-drack"); he left the final pick to that recommendation. Availability on 2026-12-03: PyPI and npm free, `deckwall.dev` had no DNS, `.com` taken, no same-name GitHub repo.
* **Rationale**: "awesome, i like cardrack and deckwall more :) let's go with one of those" (the choice between the two: TBD / delegated)

## 8. Next steps

1. ~~Name the app~~ — deckwall (provisional), 2026-12-03.
2. Write the implementation plan for v0, with the throwaway `poc/` kept separate (it is not evolved into v0).
3. Rationale follow-up done 2026-12-03 (answers quoted in §7).
