# deckwall decision log

Every product, design and engineering decision made for deckwall so far (v0 and v0.1, 2026-12-03 to 2026-12-04), consolidated from the design docs, the plans, the review notes in `docs/STATUS.md` and the commit history. The source documents still hold the full context. This file is the index.

## How to read this

- **Rationale** is quoted verbatim only where the source docs already quote Shaun. Nothing here paraphrases his reasons. Where he gave none, it says **TBD**.
- In the design sessions, the option texts he picked were written by Claude. They are *not* his rationale.
- **Decided by** marks decisions that Shaun did not make himself. Most were made by the orchestrator (the Claude session running the build) or a reviewer, during a task review. For those, the reason given is the orchestrator's technical reason. Older entries add "user rationale: TBD"; since 2026-12-06 they don't, because the rationale is Claude's (Shaun: "i didn't make those decisions, so the rationale should be yours"; see CONTRIBUTING "Recording decisions").
- Superseded and rejected decisions are kept and marked.
- Abbreviations used under **Source**:
  - *design*: `docs/plans/2026-12-03-dashboard-design.md`
  - *v0 plan*: `docs/plans/2026-12-03-v0-implementation.md`
  - *v0.1 design*: `docs/plans/2026-12-04-v0.1-ui-design.md`
  - *v0.1 plan*: `docs/plans/2026-12-04-v0.1-implementation.md`
  - *STATUS*: `docs/STATUS.md` (including its history)

Format of each entry:

```markdown
### <title>
* **Status**: Accepted / Rejected / Deferred / Superseded by <x>
* **Context**: …
* **Decision**: …
* **Rationale**: …
* **Source**: <doc §/commit>
```

Contents: [Product and scope](#product-and-scope) · [Graphical config](#graphical-config-2026-12-08) · [Todo providers](#todo-providers-2026-12-09) · [Architecture](#architecture) · [Data model and rules](#data-model-and-rules) · [UI and gestures](#ui-and-gestures) · [Themes and visual](#themes-and-visual) · [Photos](#photos) · [Security](#security) · [Satellites](#satellites) · [CLI and Claude channel](#cli-and-claude-channel) · [Dates and times](#dates-and-times) · [Platform and device](#platform-and-device) · [Process](#process) · [Confirmed by the user](#decisions-confirmed-by-the-user-2026-12-04)

---

## Product and scope

### What deckwall is for
* **Status**: Accepted
* **Context**: This started from the K88 handoff README. The goal there was a photo display plus a work dashboard, built on an old tablet.
* **Decision**: deckwall is a photo slideshow plus a heavily customisable dashboard, with a "fallback shell" for arbitrary text. Its targets are Jira, pipelines, server stats, Teams/Outlook and formatted API results, with optional colours, backgrounds and corner chips.
* **Rationale**: "i have a k88 tablet that is old and slow. i'd like to see if i can repurpose it as a minimal display for photos and a dashboard for work stuff, maybe light internet browsing if it's up to that as well. i'm super open to trashing the curent OS and setting something else up on there if that helps :)" / "dashboard should be heavily customizable to support a wide range of things + a fallback shell sort of thing to show arbitrary text pulled from various sources. but yeah, jira, pipelines, server stats, teams/outlook stuff, api request results (formatted), stuff like that. might be nice to allow optional custom colors/backgrounds and chips/icons in corners to help give extra info to what cards are at a glance"
* **Source**: design §0

### Pursue Plan A (stock Android + kiosk browser) before Plan B (flash LineageOS)
* **Status**: Accepted. Plan B was never pursued; see [Plan B](#plan-b-flash-lineageos-141-via-edl).
* **Context**: Plan B is blocked on a missing Nougat update zip, and it risks bricking the device.
* **Decision**: Keep the tablet's stock Android 6.0.1, remove the bloat, and use a kiosk browser.
* **Rationale**: "let's try plan a since it's quick and easy :p"
* **Source**: design §7

### Measure speed with a throwaway prototype before designing
* **Status**: Accepted (done). Results are in design §0. The POC lives in `k88-tablet/poc/speed/` and was never evolved into v0.
* **Context**: He interrupted the design questions to do this.
* **Decision**: Build a throwaway POC: 10 public-API cards polling every 3 s, plus a crossfade slideshow.
* **Rationale**: "i'd mostly like to check speed first before going too far down that road. i'd love to throw a quick prototype together that does basic api querying of soe random services freely available on the web and throws those in cards with frequent updates. say every ~3 seconds"
* **Source**: design §7

### A device-agnostic app, with nothing named after the K88
* **Status**: Accepted
* **Decision**:
  - Nothing in the app is specific to the K88.
  - Device material (adb helpers, the removed-package list, the boot script) lives in the separate `k88-tablet` repo.
  - The product name appears only in human-facing strings, the CLI, `DECKWALL_*` env vars and config. Code identifiers and wire formats stay neutral, so a rename is a mechanical grep.
* **Rationale**: "as a small note, k isn't the only target, just what i have. i would not name anything specific to the keighteight :p i don't want to name it __right__ now so as to not interrupt the planning; let's do that as a last step after this design review session"
* **Source**: design §0, §7; v0 plan §0 (naming rule)

### Name: deckwall (provisional)
* **Status**: Accepted, provisional ("picked, may still change", not "settled")
* **Context**:
  - He rejected Latin names: "i don't think i want to do latin for this :p cardash or cardiosk or custdash or something".
  - Claude recommended deckwall over cardrack, and he left the final pick to that recommendation.
  - Availability on 2026-12-03: PyPI and npm free, `.com` taken.
* **Decision**: The name is deckwall.
* **Rationale**: "awesome, i like cardrack and deckwall more :) let's go with one of those" (the choice between the two: TBD / delegated)
* **Source**: design §7

### v0 scope: what was left out
* **Status**: Deferred. The theme colour-picker UI was later delivered in v0.1 (theme editor). The form-based editors are superseded by [Graphical config: schema-driven forms](#graphical-config-schema-driven-forms-replace-json-only-editing) (2026-12-08).
* **Decision**: These were out of scope for v0:
  - drag-to-arrange layout editing (layouts are edited as JSON);
  - form-based card and source editors;
  - a theme colour picker;
  - playlists, transitions other than fade, and the slideshow control strip;
  - folder sync from satellites.
* **Decided by**: orchestrator (Claude) when writing the v0 plan.
* **Rationale**: Orchestrator: keep the overnight v0 to what the design marked as v0. User rationale: TBD.
* **Source**: v0 plan §2

### v0.1 guiding constraint: keep it lightweight
* **Status**: Accepted
* **Decision**:
  - No new dependencies and no web fonts.
  - CSS-only effects, with no JS animation loops.
  - Respect `prefers-reduced-motion`.
  - The glass blur can be switched off (`--glass-blur: 0`).
* **Rationale**: "keep it lightweight for better performance on a wider range of devices, especially since old tablets seem a decent target for this sort of thing"
* **Source**: v0.1 design §5; v0.1 plan

### Everything configurable; if you'd have to ask, it's a setting
* **Status**: Accepted
* **Decision**:
  - The standing rule: **if a behaviour would need a question to settle, it is a setting.**
  - The CSS is driven by variables throughout, and themes are built on them.
* **Rationale**: "a lot of this should be configurable via a settings page. esp if you have to ask :p and while we're on that topic, very variable-ized css with themes :)"
* **Source**: design §2, §7

---

## Architecture

### Run the server on the screen device itself (standalone)
* **Status**: Accepted (running on the K88 since 2026-12-04)
* **Context**: Earlier he had chosen "mix, and the page should allow configuring a remote server so i can switch between my work laptop or another on a whim. some kind of discovery might be nice if possible"
* **Decision**: The screen device runs the full server (it is the **home** node). The browser loads `http://localhost:8088`.
* **Rationale**: "how easy might it be to make this local? throw a legit server on here with a few credentials  and serve the page locally so the tablet is standalone?"
* **Source**: design §1, §7

### One server program, two roles (home and satellite)
* **Status**: Accepted
* **Decision**:
  - The same code runs everywhere. The home node serves the UI and owns config and albums.
  - A satellite has no UI. It supplies source values from its own plugins.
* **Rationale**: "most flexible for data delivery and self-contained" (the "Both" answer: satellites plus switching the whole UI to another server)
* **Source**: design §1, §7

### Point the UI at another server (`serverUrl`)
* **Status**: Superseded: removed in the final v0 review. The UI always talks to the server that served it.
* **Context**: The design kept "point the UI at another server" as a browser-side setting, which was half of his "Both" answer.
* **Decision**:
  - The settings and albums pages are always same-origin. The dead `serverUrl` setting is gone, with a reset button for browsers that had one saved.
  - A dashboard-only opt-in remains unwired in `api.js`. It would also need CORS on the server.
* **Decided by**: orchestrator (Claude) during the final v0 review.
* **Rationale**: Orchestrator: the setting was dead code that wasn't wired end to end. Supporting it needs CORS, which conflicts with the Origin checks. User rationale: TBD. **This reverses part of an answer he gave, so it needs his confirmation.**
* **Source**: commits 97ed665, 2e56865; STATUS log 04:15; README limitations

### All data fetching happens server-side
* **Status**: Accepted
* **Decision**: The browser talks only to its own server, which fetches every source.
* **Rationale**: This is the technical reason stated in the design, which he validated section by section: "This handles CORS, keeps credentials off the page, and avoids Android 6's certificate gaps." User rationale: TBD.
* **Source**: design §1

### Push, not poll: Server-Sent Events
* **Status**: Accepted
* **Decision**:
  - The server runs each source on its interval and pushes only changed values over SSE (`/api/live`).
  - The UI keeps the last data it received. A failing source greys out only its own cards.
* **Rationale**: TBD (design, validated)
* **Source**: design §1

### Stack: Python 3.8 stdlib server, no-build ES-module UI, JSON config
* **Status**: Accepted
* **Context**: Termux's frozen repo ships Python 3.8.0, and compiling pip dependencies on it is fragile.
* **Decision**:
  - The server is Python 3.8 with the standard library only.
  - The UI is native ES modules with no build step.
  - Config is JSON files.
  - The UI must run on Chromium 106.
* **Rationale**: "because old tablet"
* **Source**: design §4, §7

### ImageMagick, not Pillow, for resizing
* **Status**: Accepted
* **Context**: He asked whether PIL was in the standard library. It isn't.
* **Decision**: Photos are resized with the ImageMagick CLI (`magick` or `convert`) through `subprocess`. It is optional: without it, the original is served.
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: keeps `app/` stdlib-only, and ImageMagick installs from Termux's repo without compiling. User rationale: TBD.
* **Source**: v0 plan §0, Task 7

### Cards are declarative by default, with Python plugins for logic
* **Status**: Accepted
* **Rationale**: "sounded flexible for future stuffs"
* **Source**: design §7

### Plugins are hot-reloadable, the API covers everything, plus a CLI and a Claude card and canvas
* **Status**: Accepted (plugin shipping: rejected, see below)
* **Decision**:
  - Plugins are watched and re-imported. A failed import keeps the old version.
  - Every function is reachable through the HTTP API.
  - A `deckwall` CLI wraps the API.
  - Claude gets a `claude` card and a `claude` canvas dashboard.
* **Rationale**: "i might consider letting plugins be hotloadable / reloadable and perhaps even support sending them over the wire from a satellite via pickle? and on the API, i'd want basically all functionality (including changing settings or even updating the current view) to be manageable by the api. it would be nice if i could say "hey claude, can you show me XYZ" on the dashboard? to that end... now that i think about it... a general ability for having a dedicated card for claude to update + some dedicated view that claude can switch to and update for me would be nice (using minimal contet from claude). maybe a cli to compliment the api? ight be worth brainstorming that a bit"
* **Source**: design §4, §5, §7

### Don't send plugins between nodes
* **Status**: Rejected (plugin shipping, by pickle or otherwise)
* **Context**: Pickle stores functions by reference, not their code. Unpickling network data is arbitrary code execution.
* **Decision**: Satellites run their own plugins.
* **Rationale**: "fair call on the pickle bit. i think let's just drop the addition of sending plugins over the wire. like you said, shouldn't be needed, satellites can just run the plugin theselves."
* **Source**: design §7

### One event bus, with `when` filters, replay and webhooks
* **Status**: Accepted
* **Decision**:
  - Event IDs increase monotonically and persist across restarts (`.event-seq`).
  - The server keeps a 2000-event buffer, so subscribers can reconnect with `since=`.
  - Events are delivered by SSE, by `deckwall events watch`, and by webhooks.
* **Rationale**: "can we also have a notifications api so that you can subscribe to specific events? the only thing i see really being relevant to a claude is soething like me checking off an item, but ore could coe alng"
* **Source**: design §6, §7; v0 plan §1.5

### Source actions make cards interactive
* **Status**: Accepted
* **Context**: Walking through his scenario showed that sources were read-only: "does our current design allow something like having a todo card, tapping it to show a full list, tapping a specific item to check it off as done, then returning the the main view through some gesture?"
* **Decision**:
  - Sources declare named server-side actions: http templates, `checklist.*` built-ins, or plugin `ACTIONS`.
  - The UI updates optimistically and rolls back on failure. The source re-fetches afterwards.
* **Rationale**: the scenario above.
* **Source**: design §2, §7

### A hand-written asyncio HTTP/1.1 transport
* **Status**: Accepted
* **Decision**: `app/httpd.py` is built on `asyncio.start_server`, with routing, keep-alive, chunked responses, SSE, hand-written multipart parsing (no `cgi`) and static mounting.
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: stdlib-only, plus SSE and streaming that `http.server` handles poorly. User rationale: TBD.
* **Source**: v0 plan Task 5

### Scheduler semantics (T10 review)
* **Status**: Accepted
* **Decision**:
  - One task per **in-use** source. A source no screen uses is paused after 30 s, which absorbs dashboard flips.
  - A config change cancels the in-flight run and wakes the task.
  - Settings and client-context changes wake tasks to re-evaluate their interval. Nothing is restarted.
  - Waits are anchored on the last run's start, with a 60 s recheck cap so `time.*` rules apply within a minute.
  - Errors back off by doubling, capped at 10 min.
  - `/api/live` sends values from the scheduler snapshot.
* **Decided by**: orchestrator (Claude) during the T10 review.
* **Rationale**: Orchestrator: correctness of `when`-driven intervals without restarts. User rationale: TBD.
* **Source**: v0 plan Task 10; commits a4d9f24, 0ef759a

### The live-stream contract (T13 review)
* **Status**: Accepted
* **Decision**:
  - `ping` every 15 s, and the client watchdog reconnects after 40 s of silence.
  - Reconnects pass `?last_event_id=N`, because EventSource can't set the header on a manual reconnect.
  - A reconnect always starts with a fresh snapshot.
* **Decided by**: orchestrator (Claude) during the T13 review.
* **Rationale**: Orchestrator, technical: stated in the plan. User rationale: TBD.
* **Source**: v0 plan §1.9; commit f05137d

### Upload body limit: `server.maxBodyMB`
* **Status**: 200 was superseded by **64**.
* **Context**: Uploads are held in memory at about twice their size, and the tablet has 2 GB of RAM.
* **Decision**: The default is 64 MB.
* **Decided by**: orchestrator (Claude) during the G2 (T5) review.
* **Rationale**: Orchestrator: "uploads are held in memory at ~2x; the tablet has 2 GB". User rationale: TBD.
* **Source**: commit dae2898; v0 plan §1.6

### Tablet memory and IO caps (final v0 review)
* **Status**: Accepted
* **Decision**:
  - `source.changed` events carry the value inline only up to 2 KB of JSON; above that they carry `value_omitted` and `size`.
  - One cached settings reader.
  - Remote reads are capped, with a negative cache.
  - At most 64 concurrent connections (503 with `Retry-After` beyond that).
* **Decided by**: orchestrator (Claude) during the final v0 review.
* **Rationale**: Orchestrator: a 2000-event buffer of large values and unbounded connections would pressure a 2 GB tablet. User rationale: TBD.
* **Source**: commit 7883901

---

## Data model and rules

### Sources, cards, dashboards, themes, settings as JSON objects
* **Status**: Accepted
* **Decision**:
  - Each object is one file under `config/`.
  - Writes are atomic (temp file, fsync, rename).
  - The last 100 changes are kept as backups, and `undo` restores them.
  - Validation errors return 422. Unknown references are warnings, not errors.
* **Rationale**: TBD (design, validated)
* **Source**: design §2, §4; v0 plan §1.6

### Settings raw/patch API; secret-ish values live in the secrets store (T6 review)
* **Status**: Accepted
* **Decision**:
  - `GET /api/config/settings` returns `{raw, effective, problems}`.
  - `PUT` replaces the settings, and `PATCH` deep-merges them (`null` deletes a key).
  - The PIN hash, API tokens and node tokens live under reserved `_` secrets (`_auth.pin`, `_auth.tokens`, `_node.token`, `_nodes.<n>.token`). They never appear in settings, backups or API responses, and writing them into settings gets a 422.
* **Decided by**: orchestrator (Claude) during the T6 review.
* **Rationale**: Orchestrator: secrets must not leak through settings reads or backups. User rationale: TBD.
* **Source**: v0 plan §1.6; commit fa9b9be

### `when` rules everywhere; the last match wins
* **Status**: Accepted
* **Decision**:
  - Any setting or override can be a list of rules, each with an optional `when`. The last matching rule wins (VS Code keybinding semantics).
  - Card `style`, chips and chrome styles merge every matching rule.
* **Rationale**: "i rather like conditional settings? esp context-aware vscode style settings where certain settings only apply to certain contexts. i might look at adding that throughout, both in the normal settings and in the cards where it makes sense (e.g.: events) to satisfy things like "DO xyz ON tap IF card.is_fullscreen" or siilar (not that exact syntax but that effect/behavior). this could also extend to any of our other settings." "Last match wins" was confirmed with "perfect :)".
* **Source**: design §2b, §7

### A small, safe expression language, with Python and JS kept in step by shared vectors
* **Status**: Accepted
* **Decision**:
  - The parsers are hand-written recursive descent: no `eval`, no `new Function`.
  - There is one grammar spec (`spec/expr.md`), and both implementations must pass one JSON vector file each (`expr`, `rules`, `template`, `pick`, `duration`, `registry`).
* **Rationale**: Design, validated. User rationale: TBD.
* **Source**: design §2b; v0 plan §1.1, Task 2

### Rule and expression clarifications (T2 review)
* **Status**: Accepted
* **Decision**:
  - A `null` spec means "no rules", while `[null]` is an explicit null.
  - `resolve_merge` merges an element's `value` when that value is an object.
  - The right-hand side of `=~` / `!~` must be a string literal compiled at parse time, so data can never supply a regex. Patterns use a portable regex subset.
* **Decided by**: orchestrator (Claude) during the T2 review.
* **Rationale**: Orchestrator: deterministic cross-language behaviour; no regex injection from data. User rationale: TBD.
* **Source**: v0 plan §1.2; commit d77587a

### `b64:` marker for Basic auth without code
* **Status**: Accepted
* **Decision**: In a rendered string, the first literal `b64:` base64-encodes everything after it. For example: `"Basic b64:{{secret:user}}:{{secret:pass}}"`.
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: Jira and ADO need Basic auth, and sources are declarative. User rationale: TBD.
* **Source**: v0 plan §1.3

### The UI chrome is rule-driven too (§2c)
* **Status**: Accepted
* **Decision**:
  - Every chrome element has a stable name and takes `style` rules.
  - `set` actions write `ui.*` keys, which `for` auto-reverts after a duration.
  - Gestures can be scoped by `zone`.
  - There is a raw CSS escape hatch and a `js` action.
* **Rationale**: "i honestly would love, though, to let this be easily customized. wire in updating the css or maybe executing JS into our conditional language so that we can maybe tweak the rule as we go, e.g.: `opacity: 0` to start with, then if you swipe right the menu appears"
* **Source**: design §2c, §7

---

## UI and gestures

### Work in both orientations, with multiple switchable dashboards
* **Status**: Accepted
* **Rationale**: "i would rather it be able to work in both :) what i'd like for the webpage/webapp/dashboard is for it to generally be accomodating to portrait/landscape while also letting me create different dashboards / configurations so that i can further make sure -- if i want a particular orientation -- that my current layout fits what i'm looking for. ideally, i should be able to switch between layouts."
* **Source**: design §7

### Layout: a grid per orientation, with an auto-flow fallback
* **Status**: Accepted
* **Rationale**: "sounded the most modifiable without too much effort"
* **Source**: design §7

### Gestures: tap = card action, long-press = menus, plus a faint menu icon
* **Status**: Accepted
* **Context**: He weighed a double tap, a translucent icon and a bottom bar, then raised the conflict with tap-to-interact himself.
* **Rationale**: "long press won't interfere with quick taps/presses on cards; faint icon is a tradeoff between not covering the UI and being able to see the menu icon."
* **Source**: design §3, §7

### Default dashboard swipes skip the screen edges and respect `ui.focused`
* **Status**: Accepted
* **Decision**: The dashboard swipe rules don't fire from a side edge or while a card is focused.
* **Decided by**: orchestrator (Claude) during the v0 build.
* **Rationale**: Orchestrator: Android owns the edges (design §3), and a focused card owns its swipes. User rationale: TBD.
* **Source**: commit c2e678f

### Back out of a focused card: edge swipe + tap outside
* **Status**: Accepted (rejected: a visible back button, pulling down on the title)
* **Context**: On the K88, the system Back button takes two gestures.
* **Decision**:
  - A swipe in from the left or right edge unfocuses.
  - So does a tap outside the card: the zoom margin is at least 48 px (`focus.margin`), over a dimmed backdrop.
* **Rationale**: "there's no standard way to back out of a card built-in. i can use the device back, which is great, except that with this particular device the back button is hidden until i swipe up from the bottom to show the back/home/menu buttons. so it becomes two gestures -- swipe from buttom + tap back. it would be nice if there was some built-in gesture." For choosing these two: "i like them lol"
* **Source**: v0.1 design §1, §5

### A slide-in drawer and a card bottom sheet replace the dialog menus
* **Status**: Accepted
* **Decision**:
  - The drawer comes in from the left. It holds the dashboards, a theme quick-pick, Photo frame, Settings, Albums, Refresh and node status.
  - The card sheet holds Refresh, Focus, "Hide until tomorrow" and Edit card.
* **Rationale**: "i would love the menu to slide in from the side, maybe material themed, and a full settings page and suchness."
* **Source**: v0.1 design §2

### The left-edge swipe also opens the drawer when no card is focused
* **Status**: Accepted. On the K88, Fully Kiosk currently intercepts it; see [Fully Kiosk's left-edge swipe](#fully-kiosks-left-edge-swipe).
* **Context**:
  - The left edge was already excluded from dashboard swipes.
  - It is the only quick way out of a bare photo-frame dashboard, where the menu icon is hidden.
* **Decided by**: orchestrator (Claude) during the U3 review.
* **Rationale**: TBD (it follows the drawer's "slide in from the side" behaviour)
* **Source**: v0.1 design §5; commit a1c33e8

### The theme quick-pick never silently replaces theme rules
* **Status**: Accepted
* **Decision**: If `settings.theme` is a rule list (e.g. by time of day), the drawer asks before replacing it with a single theme.
* **Decided by**: orchestrator (Claude) during the U3 review.
* **Rationale**: Orchestrator: a one-tap pick shouldn't destroy hand-written rules. User rationale: TBD.
* **Source**: v0.1 design §5

### Settings page: basic first, with an Advanced fold per section
* **Status**: Accepted (rejected: a single global toggle, a separate advanced page)
* **Rationale**: "we should separate simple/basic/common settings from everything else that would go under an advanced section". For per-section: "i could go either way... i think per-section keeps things a little more where i would expect to find them vs having theme in two places. i would tend to group things by category, not "advanced"ness"
* **Source**: v0.1 design §3, §5

### Common tasks count as "basic"
* **Status**: Accepted (orchestrator decision based on his stated intent; confirmed by the user 2026-12-04)
* **Context**: The first settings build left Data sources, Nodes, Security and System with nothing basic, so setting a PIN or pairing a node sat under "Advanced".
* **Decision**:
  - Common *tasks* are basic content: PIN set/clear, the source list and Test, node pairing, backups and undo.
  - Raw JSON editors, tokens, logs and plugins stay under Advanced.
  - A group with nothing basic opens its fold automatically.
* **Decided by**: orchestrator (Claude) during the U4 review.
* **Rationale**: "we should separate simple/basic/common settings from everything else that would go under an advanced section"
* **Source**: v0.1 design §5; commit 4ebd0fd

### Settings save on change, with Undo
* **Status**: Accepted
* **Decision**: Each control saves on change or blur through `PATCH /api/config/settings`, followed by a toast with Undo (`POST /api/config/undo`). Saves go through a queue.
* **Rationale**: TBD (v0.1 design, approved)
* **Source**: v0.1 design §3; commit b1f2a22

### Drag-to-arrange layout editing
* **Status**: Deferred (since v0). Layouts are edited as JSON.
* **Rationale**: TBD
* **Source**: v0 plan §2; design §3

---

### Dense ADO builds table: typed table columns (`status`, `ago`, `avatar`)
* **Status**: Accepted
* **Context**: The work dashboard's builds card on the K88 (portrait, limited space). The table showed Result and Status as two text columns, and a strip of ✓/✗ corner chips covered its last row.
* **Decision**:
  - The `table` view gains column `type`s: `status` (badge, CSS spinner while in progress), `ago` (relative time; the card ticks each minute), `avatar` (image, else initials on a per-name colour).
  - `ado-pipelines` adds `state` (result, else status), `when` (finish, else start, else queue time), `reason` and `who`.
  - The builds card: a nameless status column first, then Pipeline, Branch, Who, When. The ✓/✗ chip strip is dropped; the `latest:` chip stays.
  - Avatars load straight from ADO in the browser: they need no auth (checked 2026-12-04), and the K88 trusts the chain (DigiCert Global Root G2).
  - Builds "requested for" ADO's service identity (`Microsoft.VisualStudio.Services.*`) show ⏱ ("Scheduled") for `reason: schedule`, else ⚙ ("Azure DevOps").
* **Decided by**: Shaun (columns, order, names, spinner, avatar with initials fallback, keeping ⏱); orchestrator (Claude) for the generic column types, the field names and the formats.
* **Rationale**: "screen space is limited, so i'd like to maximize information density. we can collapse Result + Status into a single column (without a column name so that the column name doesn't expand the column) with a red X, green check, or some "in progress" sort of indicator (a loading gif or similar might be ideal, esp if we can achieve it with some css animation, but a gif is fine). we can then add in a relative timestamp (4h ago, 1h13m ago). i would also love to see some user info? if we can get the user's picture from ADO, that would be awesome, else just a little circle + their first/last initial" / "i would use "Who" and "When" for the new ADO column names" / "the nameless status + result column should be in the front :)" / on loading avatars directly: "way more convenient haha than downloading and serving locally :p" / on ⏱ for scheduled builds: "that's perfect". Orchestrator: the column types are generic so other tables (CI, checks) can reuse them. Dropping the chip strip: orchestrator (it duplicated the status column and covered the last row); user rationale TBD.

### The reserved `claude` dashboard fills the screen
* **Status**: Accepted
* **Decision**: The seeded `claude` dashboard has a 1×1 layout in both orientations, like `photos`. Existing installs need the layout set once (the seed never overwrites).
* **Decided by**: orchestrator (Claude), a bug fix found while previewing on the K88.
* **Rationale**: Orchestrator: with no layout, autoflow gave the claude card one grid slot (half the screen in portrait), cutting off content. User rationale: TBD.

### Big numbers shrink to fit; centred views overflow downward
* **Status**: Accepted
* **Context**: On the K88, the Bitcoin `bignum` overflowed its card (`49827.845 US…`), and the world clock's big time was clipped at the top.
* **Decision**:
  - `bignum` values use `fitFontSize`: `min(theme display size, 100cqw / (chars × 0.6), height cap)`, inside a `container-type: size` view. JS supplies only the character count; nothing is measured. Without cq units the declaration is dropped and the theme size applies.
  - `bignum` and `clock` centre with auto margins (a "safe center"), so overflow goes down and can scroll, never past the top.
* **Decided by**: Shaun asked for a general fit solution; orchestrator (Claude) chose container query units with a character estimate.
* **Rationale**: "some fields, like the BTC one, should probably have some sort of `font-size: 13em; max-font-size: 100% [parent width]` or something. i'm not familiar with an easy solution to "this size OR smaller to fit the parent" sort of thing outside JS, so maybe that's not the go, but some such general solution would be nice." Orchestrator: cq units follow resizes and rotation in CSS with no reflow on the tablet; `justify-content: safe center` needs Chromium 115.

### Outlook and Teams unread counters via the o365 CLI's sign-in
* **Status**: Accepted
* **Context**: The work dashboard on the K88. His Inbox had 2,344 unread (1,048 in Focused) on 2026-12-04.
* **Decision**:
  - A satellite plugin `m365-unread` (`what: mail | teams`) returns `{value, label, count, items}`. The cards show only the count (`bignum`); `items` carry names, a snippet, the time and a link, so richer cards need only card JSON.
  - Outlook counts unread in the **Focused** Inbox. Teams counts chats whose last message (from someone else) is newer than his read marker.
  - Auth reuses the o365 CLI's token file and config; the plugin refreshes and writes the token file back. No new app registration and no deckwall secrets.
  - The work dashboard drops BTC, ADO work items, weather and Todo. Portrait: Jira 2×3, Builds 2×3, Teams and Outlook 1×1 each, the world clock 1×2.
* **Decided by**: Shaun (counters, Focused, counts now with names/snippets later, data in reach of card JSON, which cards go, world clock 1×2); orchestrator (Claude) for reusing the o365 sign-in, the item fields, giving Jira and Builds the freed rows, and dropping Todo from the work layout.
* **Rationale**: "i'll want to look at Teams / Outlook unread counters" / "go ahead and keep outlook for now; i honestly do need to go through my inbox. but it should check unread in focused. it will still be crazy high; i need to clean it up :p" / "let's go with unread count for both for now, although i do want to leave open the door for names and maybe even a snippet for both. let's make that data accessible so that in the future we need only modify the card json as i decide what info to show" / "i don't want BTC on the work dashboard" / "we'll drop ADO work items. we don't use those" / "probably removing the weather thing" / "world clock gets smaller. i' thinking 1 wide, 2 tall." Orchestrator: the o365 CLI was already signed in with Mail.Read and Chat.Read. Jira/Builds taking the freed rows and Todo leaving: TBD (pending his review).

### World card: per-zone `extra` templates, `+0h · today` on every row, one source
* **Status**: Accepted
* **Context**: The work dashboard's world clock shrank to 1×2 on the K88; he wanted time and temperature per place.
* **Decision**:
  - A `clock` zone may carry `extra`, a template over the card's data, shown between the label and the time. The World card's source is one Open-Meteo call for all its cities (`data[i]` per city).
  - Hints always show an offset and a day, including `+0h · today` for the local zone.
  - The World card drops the big local time to fit three cities in 1×2.
* **Decided by**: Shaun (a World card with time and temperature, 1×2 even with weather, `+0h · today`); orchestrator (Claude) for the `extra` template design and dropping the big local time.
* **Rationale**: "i wouldn't mind a general "World" card that includes time + temp for different locations :p" / "i think even with the weather addition, it should stay 1 wide, 2 tall" / "for consistency in spacing and aesthetics, can we have Atlanta still show `+0 hours - today`?" Orchestrator: a template keeps the clock view source-agnostic (any field, any provider). Dropping the big local time: TBD (pending his review).

### Teams and Outlook share one 1×1 card (`kv` rows)
* **Status**: Accepted
* **Decision**: `m365-unread` gains `what: all` (`{teams, mail, value}`), and the `kv` view gains `rows` (labelled dotted paths) and `big`. The work dashboard shows one "Unread" card: Teams and Outlook counts.
* **Decided by**: Shaun (one 1×1 card); orchestrator (Claude) for `kv` rows rather than a new view.
* **Rationale**: "we can probably combine teams + outlook into one small 1x1 card?" Orchestrator: `kv` already shows labelled values; rows keep the items in the data for later cards.

### Bold leads, hard breaks, and a °C/°F toggle on the World card
* **Status**: Accepted; the World card's `ui.celsius` toggle is to be superseded in the K88 config by the `units` setting (`|temp`; see [the units entry](#system-wide-24h-clock-and-imperialmetric-through-one-formatter-units)). The `celsius`/`fahrenheit` filters and the `card-tl/tr/bl/br` zones stay.
* **Decision**:
  - `list` gains `lead`: a per-item template shown bold before the text (Jira: `{{item.key}}`). It is plain text, so issue titles never turn into markdown.
  - Markdown paragraphs honour hard breaks (two trailing spaces or `\`), and a markdown block has no outer margins. The Unread card is `Teams **n**` / `Outlook **n**`.
  - Template filters `celsius` and `fahrenheit` (JS and Python, shared vectors).
  - A clock zone's `extra` may be a value rule spec; a card whose options mention `ui.` re-renders when `ui` changes (others don't, so focusing a card doesn't restart slideshows).
  - Gesture zones `card-tl/tr/bl/br`: 64 px corners of the card under the finger. The World card shows a °F/°C chip; tapping that corner toggles `ui.celsius`.
* **Decided by**: Shaun (Unread and Jira formats, keep Backlog, a toggle between °C and °F); orchestrator (Claude) for `lead`, hard breaks, the filters, card-corner zones, and keeping the toggle in `ui` (per screen, resets on reload) rather than settings.
* **Rationale**: "for the unread, can we do "Teams <b>{n}</b>" and "Outlook <b>{n}</b>"?" / "for jira, yeah, issue keys in the lead. don't hide backlog. honestly, a JQL filter i can edit might be the easiest :p for now, we'll just add the keys. i think i'd like `<b>{key}</b> {summary}`" / "can we have an easy toggle to flip between celsius and farenheit?" / on the open tablet API: "i'm aware of the security implications. i'm going to leave it as-is for now while developing for ease." Orchestrator choices: TBD (pending his review).

### A home node's plugin options travel to the satellite (editable JQL)
* **Status**: Accepted
* **Context**: He wanted to edit the Jira filter from the tablet; the satellite holds the Jira credentials and the source.
* **Decision**:
  - When a satellite-backed source is a plugin source with `options`, the home node sends them with `POST /api/sources/{id}/run`; the satellite merges them over its saved options for a one-off, uncached run.
  - Only plugin options can be overridden; non-plugin sources answer 400. The call needs the node token, as before.
  - The tablet's `jira-mine` carries an explicit `jql`, so it can be edited there.
* **Decided by**: Shaun (an editable JQL on the tablet: "1. please :)"); orchestrator (Claude) for forwarding options rather than adding a JQL field elsewhere.
* **Rationale**: "honestly, a JQL filter i can edit might be the easiest :p" Orchestrator: generic for every satellite plugin; credentials never leave the satellite. User rationale for the mechanism: TBD.

### A local "Today" checklist on the work dashboard
* **Status**: Accepted
* **Decision**: A `today` file source (`today.md`, md-checklist, toggle action) and a 1×1 "Today" list card fill the free slot (portrait `[0,7]`, landscape `[4,2]`). The items are mock for now.
* **Decided by**: Shaun.
* **Rationale**: "i think a local today's items would be good :) for now, just a mock todo list is fine"

### Muted Teams chats are skipped by an `ignore` list
* **Status**: Accepted
* **Context**: After he cleared Teams, two muted group chats still counted as unread. Graph (v1.0 and beta) has no muted flag; a chat's viewpoint holds only `isHidden` and `lastMessageReadDateTime`.
* **Decision**: `m365-unread` takes `ignore`, a list of chat names or ids to skip. The tablet's `m365` source lists his two muted chats; since a home node's options travel to the satellite, the list is edited on the tablet.
* **Decided by**: Shaun (filter muted chats out); orchestrator (Claude) for a hand-kept list, as Graph can't detect mutes.
* **Rationale**: "ah, i have those chats muted, so they don't typically show up. can we filter such chats out?"

### Unread counters: a generic `counters` view, not an m365-specific card
* **Status**: Accepted
* **Context**: The Unread card was a markdown template (`Teams **n**` / `Outlook **n**`). Shaun asked that it stay aligned however large the counts get, spill into new rows as he resizes the card, and show icons instead of names (STATUS next-session item 5: "improve the unread counter to have less dead space and be more aligned").
* **Decision**: A new `counters` view: `items: [{icon, value, label, when}]`, where `value` is a template over the card context, plus `labels`, `abbreviate` and `zero` options. Nothing in it knows about m365; the Unread card is one configuration of it.
* **Decided by**: Shaun (the three asks); orchestrator (Claude) for a generic view.
* **Rationale**: Shaun: "for the unread counter, can we use a flex / grid thing with icons instead of names such that: 1. it always stays aligned, even if counts increase to arbitrarily egregious amounts 2. as i change the box dimensions, it spills over into new rows". Orchestrator (Claude's): a generic view is reusable for any set of counts (Jira, builds, alerts, Claude sessions) with card JSON alone, where an m365 card would need code for each new source.
* **Source**: this change (`app/ui/js/views/counters.js`)

### Counters: generic line icons, not brand logos
* **Status**: Accepted
* **Context**: The tiles show icons instead of names. deckwall had no icon set: chips' `icon` only sets a `data-icon` attribute, and the chrome uses text glyphs (☰).
* **Decision**: A small built-in set in `app/ui/js/icons.js` (`mail`, `chat`, `bell`, `ticket`, `build`, `calendar`, `alert`, `check`, `star`): original 24×24 stroke icons in `currentColor`, built with `createElementNS`. An unknown name renders as text, so an emoji or a short word works. No Teams or Outlook logos.
* **Decided by**: orchestrator (Claude) in the brief.
* **Rationale** (Claude's): brand logos are trademarks with their own colours, which would clash with the theme; a stroke icon in `currentColor` follows `--accent` in every theme. One shared module lets chips or menus use the same icons later instead of growing a second set.
* **Source**: this change

### Counters layout: icon above the count, tiles sized by the card
* **Status**: Partly superseded by "Counters layout v2: each tile's shape picks icon-above or icon-beside" (the icon-above-only layout and the 75cqh width cap)
* **Decision**:
  - Each tile stacks the icon over the count (and the label, with `labels: true`), centred.
  - The grid is `repeat(auto-fit, minmax(min(var(--counter-min), 100%, 75cqh), 1fr))` with `grid-auto-rows: minmax(0, 1fr)`, inside a size container. `--counter-min` (5.5em) is a registered theme variable a card can override in its `style`.
  - auto-fit rather than the brief's auto-fill.
  - The icon box and the count's line box have fixed heights relative to the tile, so counts sit at the same height in every tile. Counts use `fitFontSize` (from a per-character width estimate: letters such as `k`/`M` count wider than digits), then ellipsize.
  - Counts abbreviate by default (`1.2k`, `35M`, up to `T`), with the full, comma-grouped number in the tooltip.
* **Decided by**: implementer (Claude) during the counters task, within the orchestrator's brief (grid, `fitFontSize`, abbreviation, the zero modes).
* **Rationale** (Claude's):
  - Icon above: the count is the part that grows, so it gets the tile's full width; stacked tiles also stay narrow, so more of them fit in a row of a small card. Beside the icon, a 1×1 card on a 1280×800 or 800×1280 screen leaves the count about half the tile.
  - The 75cqh cap: at the K88's real Unread placement (portrait, 110×56 CSS px of body), a 5.5em minimum stacked the two tiles into 110×25 slivers with 8 px counts. With the cap, they sit side by side at 22 px. A tall, narrow card is unaffected.
  - Rows down to 0: a kiosk has no one to scroll, so a short card shrinks its tiles rather than overflowing.
  - auto-fit: with auto-fill, a wide card with six tiles left two empty tracks at the end; auto-fit widens the tiles to fill the row and wraps the same way.
  - Fixed boxes: without them, a text icon or a smaller (longer) count moved its count up or down, which broke the alignment the change was for.
* **Source**: this change; `tests/e2e/counters.mjs`

### Counters layout v2: each tile's shape picks icon-above or icon-beside
* **Status**: Accepted
* **Context**: Live on the K88, the Unread card at `[0,29,4,3]` of `[8,32]` (portrait) has a body of about 258×27 CSS px. Its two tiles (126×27) stacked icon over count, which left the counts about 9 px tall, with most of the width empty.
* **Decision**:
  - Each tile is a named size container (`container: counter / size`). Under `@container counter (min-aspect-ratio: 3/2)` its body runs as a row: the icon beside a left-aligned count that fills the tile's height. Taller tiles keep the centred stack.
  - The count sits in its own size container (`.counter-num`), sized by the layout. One inline `fitFontSize` rule (width per character, `92cqh`) fits it in either layout.
  - The 75cqh width cap from v1 is removed.
* **Decided by**: orchestrator (Claude) asked for shape-driven orientation and a reconsideration of the cap; implementer (Claude) for the 3:2 threshold, the nested container and removing the cap.
* **Rationale** (Claude's):
  - 3:2 threshold: with the icon beside it, a short count gets the tile's full height but loses width to the icon. For a 2–4 character count, that beats the stack from about 1.5:1 wide; a square tile is better stacked.
  - Nested count container: the count's box differs between the layouts, and an inline style can't change with a container query. A container around the count lets one font rule fit both. The query is named because that inner container is nearer and always wide.
  - Removing the cap: measured on both Chromium builds, it no longer helped. The old 110×56 K88 slot gets 23 px counts stacked in rows, against 22 px side by side with the cap; the 105×36 slot gets 13.6 px against 12.9 px. Without the cap, `--counter-min` works as its name says again.
  - Result at the real slot: 24.6 px counts (the tile is 27 px tall, so about 28 px would need a taller card), lined up across both tiles, and `123B` fits.
* **Source**: this change; `tests/e2e/counters.mjs`, `tests/js/counters.test.mjs`

### UX pass 1: Jira total, no menu icon, right-edge and circle gestures open the menu
* **Status**: Accepted
* **Decision**:
  - The Jira chip shows every match (`total: true` → `{items, total}` from `search/approximate-count`); `list`/`table` and tap-to-open accept `{items: [...]}`. Titles: "Jira", "To Do".
  - The tablet hides the menu icon (`menuIcon.style` `display: none`).
  - Defaults: a swipe in from the right edge opens the drawer (when nothing is focused), and a new `circle` gesture opens it from anywhere. Circles are tracked from touch events (the grid's `pan-y` makes the browser cancel pointer events mid-stroke) and draw a sparkle trail once the stroke has turned 90°; the canvas is hidden when idle.
* **Decided by**: Shaun (total count, titles, hide the icon, right-edge swipe, a circle with a glittery trail); orchestrator (Claude) for the touch-event tracker, the recogniser thresholds and the sparkle look.
* **Rationale**: "i agree on the jira chip count. can probably also reove the ": mine" from the title. I would switch "Today" to "To Do". i would like to look at a different gesture for the menu icon. maybe just hide it, and swipe in fro the right shows it? i was also thinking something like drawing a circle in the iddle of the screen with a glittery trailing effect around your finger which opens the menu would be cool :p"

### Two-finger swipes switch dashboards; a toast names the new one; dashboard titles
* **Status**: Accepted
* **Decision**:
  - Default dashboard switching moves from one-finger to two-finger swipes (`{"type": "swipe", "dir": …, "fingers": 2}`); one-finger drags are left to scrolling. Two-finger swipes are tracked from touch events (the pointer recogniser ignores multi-touch); a pinch doesn't count.
  - `settings.screen.dashboardSwitchToast` (`all` default, `manual`, `off`) toasts the new dashboard's title through the one existing toast (`chrome.toast`), including on rule-driven switches.
  - Dashboards take an optional `title` (menu and toast; default: the id).
  - A behaviour choice asked of Shaun becomes a setting (rule added to `CLAUDE.md`).
* **Decided by**: Shaun.
* **Rationale**: "can we detect a 2 finger swipe? that way scrolling (even future horizontal) is fine?" / "i would have toasts show on every switch, even automatic. but i'd say that any tie you have to ask, it should be a config, even if an advanced one." ("tie" = "time") / "and sure, i can dig titles :)" / naming: "call it dashboardSwitchToast, though?" and "they should be the same name".

### Long-press edit mode: resize by edges, move by ✥ with swap, ⋯ for the sheet
* **Status**: Accepted
* **Decision**:
  - The default long-press on a card runs `{"edit": "card"}`. The card gets a dashed frame with four draggable edges (resize, snapping to cells) and two buttons on its top edge: ✥ (hold and drag to move) and ⋯ (the card sheet, which long-press used to open). A tap outside ends it.
  - Each change saves the dashboard's layout for the current orientation (`PUT /api/config/dashboards/{id}`); an autoflow dashboard first gets a layout from its cards' on-screen positions.
  - A drop onto a card swaps the two when the result fits (`settings.layoutEdit.collision`: `swap` default, or `refuse`); a resize into another card is refused. `settings.layoutEdit.enabled` turns it off.
  - Any screen that shows the dashboard can edit, PIN or not; writes follow the API's normal auth.
  - No history entry: Back exits edit mode if the browser sends one.
* **Decided by**: Shaun (entry by long-press, edges to resize, ✥ to move, ⋯ for the sheet, swap, any screen); orchestrator (Claude) for save-on-each-change, refusing overlapping resizes, the autoflow freeze, and no history entry.
* **Rationale**: "long press on a card to allow moving/resizing" / "i'd go with (a). i like a blend of some android features i've seen: long press goes into edit mode with edge borders and two icons at the top for "move" and "context"; drag the edge borders to resize; press and hold/drag the "move" icon on the top edge to move the card around; tap the "context" icon on the top edge to show the existing sheet actions" / "4. swap" / "5. yeah, any screen that can see it, even with no pin set". Orchestrator choices: TBD (pending his review).
* **Follow-up (2026-12-04)**: on the K88, 19 of 20 drags failed and resizing never worked. A remote event log showed the WebView firing `pointercancel` 10–15 px into each drag, although `touch-action` read `none` (touch events kept coming). Fix: non-passive `touchstart`/`touchmove` listeners on the handles call `preventDefault()`. Also, the frame is no longer re-synced mid-move, which once threw it off the card. The demo's dad-joke card moved its "another joke" from long-press to a tap while focused, so long-press is edit mode everywhere. Desktop Chromium (the e2e) doesn't reproduce the cancel.

### The K88 is driven over the LAN: ssh deploys, self-reloading screens
* **Status**: Accepted
* **Context**: Development needed USB/adb for deploys, a shell, logs, screenshots and reloading Fully.
* **Decision**:
  - Termux runs sshd (:8022, keys only), started by the boot supervisor. `scripts/deploy --ssh` takes `$DECKWALL_SSH` (a wrapper with flags), uploads to the target's `$TMPDIR`, and restarts through the boot supervisor when present.
  - The `/api/live` snapshot carries `ui`, a fingerprint of the UI files; a page reloads when it changes on reconnect, so a deploy's UI reaches every screen without adb. `POST /api/screen/reload` forces a reload (a `reload` live frame).
  - Screenshots and starting Fully use adb over Wi-Fi (lost on reboot; USB once to restore). Reboot-proof screenshots are a follow-up.
  - The tablet's deckwall node is named `k88`, so the laptop finds it by discovery (it is on DHCP).
* **Decided by**: Shaun (LAN-only operation as an imminent priority, then "can you do the lan changes next? deploy, shell, etc...? that way i can unplug the tablet while development continues :)"); orchestrator (Claude) for the mechanisms.
* **Rationale**: as quoted. Orchestrator: the fingerprint survives the reconnect race that a one-off reload event would lose; sshd keeps working across reboots, adb over Wi-Fi does not.

### One dashboard-switch toast at a time (configurable)
* **Status**: Accepted
* **Decision**: `chrome.toast(text, {key})` replaces a showing toast with the same key (new text, timer restarted). The switch toast uses a key, so rapid switches show one toast naming the latest dashboard; `settings.screen.dashboardSwitchToastStack` (default `false`) brings back one toast per switch.
* **Decided by**: Shaun.
* **Rationale**: "can we have the dashboard switch toast be one and unique? if I rapidly switch, it presently shows stacking toasts. but let's also make it a config :)"

### A two-finger drag slides between dashboards (pager), only the neighbour rendered
* **Status**: Accepted
* **Decision**:
  - With `settings.screen.dashboardPager` (default `true`), a horizontal two-finger drag moves the shown dashboard with the fingers and pulls the neighbouring one in beside it; on release it commits past a third of the width or on a flick (0.5 px/ms), else springs back. Off, two-finger swipes switch at once through the gesture rules.
  - Only the shown dashboard is normally rendered. During a drag the neighbour renders into `#peek` with its own card elements (no ticker, no source reports) and is disposed afterwards (views destroyed, `display: none`), so at most two dashboards are live, and only while dragging.
  - Bare-dashboard card rules are scoped to the container (`#grid.bare`, `#peek.bare`).
  - *(Revised same day)* Looks vs speed are settings: `dashboardPagerBlur` (default on), `dashboardPagerBackground` (`keep` the wallpaper, default, or `solid`), `dashboardPagerSnapMs` (220 ms). The first version turned blur off and gave the peek a solid background, which hid the wallpaper mid-slide. Shaun: "the background seems to disappear mid-transition, too. was that intentional for performance? i'd love to test how well it works with the bakground intact + blur still on, with all of this modifiable as configs for performance"
  - Next/previous follow the dashboard on screen (rules included), in id order: one `neighbourDashboard()` for the pager and the `dashboard: next|prev` action.
* **Decided by**: Shaun (finger-following with a snap; `display: none` for off-screen dashboards); orchestrator (Claude) for the peek container, thresholds and blur-off.
* **Rationale**: "how hard would it be to have the two finger swipe slide the present dash out of view and the next dash into view? like they're multiple side-by-side views that I'm scrolling between" / "can we have display set to none for all dashboards except once they come into view? to reduce performance issues?" / "I kinda prefer B with a snap into place once your finger is removed. I'd be curious to see what the performance looks like". Orchestrator: `display: none` skips layout and paint; `visibility: hidden` still lays out, and `opacity: 0` still rasterises.

### Element actions: row gestures, menus, row details, where links open
* **Status**: Accepted
* **Context**: Designed with Shaun on 2026-12-05; full design and his quotes in `docs/plans/2026-12-05-element-actions-design.md`, plan in `docs/plans/2026-12-05-element-actions.md`.
* **Decision**:
  - Gestures bubble row (`card.items.on`) → card (`on`) → `settings.gestures`.
  - `menus` config kind; the card sheet is `menus/card`; `from` entries list a source action's results.
  - `expand` + `card.items.detail` (row details); ADO builds carry `failure` from the build timeline.
  - Source actions forward to satellites; Jira `transitions` / `transition`.
  - `links.openIn`: a local viewer or a satellite's browser (`POST /api/open`, `webbrowser.open` or `open.command`).
  - After the final review: per-action `refresh: false`; inline `from` errors; success `toast` on source actions; a failed send falls back to the local viewer; the ADO cache keys on build id + finish time; URLs with shell-unsafe characters are refused.
* **Decided by**: Shaun (the features and their shape, see the design doc); orchestrator (Claude) for the review fixes. User rationale for those: TBD.
* **Rationale**: see the design doc's quotes.

### Satellites open links on the active VT (`bin/deckwall-browser`); `open.command` waits
* **Status**: Accepted
* **Context**: "Send to libre" gave 502 "no usable browser": the satellite's systemd user service has no display in its environment, and Shaun moves between a Wayland VT and an fbterm/tmux VT.
* **Decision**:
  - `bin/deckwall-browser` is a drop-in `$BROWSER`. From a terminal it behaves like a normal browser: GUI in a graphical terminal, else a CLI browser in the foreground. With no terminal it looks at the active VT: your graphical session there → its GUI browser (xdg default, then a list), using that session's display; your tmux client there → a new tmux window with a CLI browser; else an error on stderr, exit 1. It never recurses through `$BROWSER`.
  - `open.command` now waits (≤ 15 s) and reports a non-zero exit with its last stderr line, so the tablet shows why. Commands must detach long-running browsers (`deckwall-browser` does; or `setsid -f`).
* **Decided by**: Shaun (the VT rules, a `$BROWSER` wrapper living in deckwall); orchestrator (Claude) for the detection mechanics.
* **Rationale**: "if the current VT has a graphical session, connect to that and launch the default graphical browser || the first available from a fallback list; if the current VT is non-graphical and has tmux running, open a new window and launch the default CLI browser || the first available from a fallback list; else print an error on the tablet" / "for the tmux bit, we could write our own wrapper and set $BROWSER to that :) just make sure it works correctly whether called at the CLI inside tmux, at the CLI outside tmux, or from a service. i.e.: that it doesn't break anything which would use $BROWSER expecting it to be a normal browser executable." / "we could make that wrapper which we set $BROWSER to live in deckwall so it's reusable"

## Themes and visual

### Hand-rolled Material 3 on deckwall's own variables
* **Status**: Accepted (rejected: vendoring Beer CSS, Material Web/Lit)
* **Context**: No build step, Chromium 106, a 2 GB tablet, and a theme editor that must control everything.
* **Rationale**: "maybe material themed". For hand-rolled: "keep it lightweight for better performance on a wider range of devices, especially since old tablets seem a decent target for this sort of thing"
* **Source**: v0.1 design §2, §5

### The registry is the single source of truth, with human labels
* **Status**: Accepted
* **Decision**:
  - `spec/registry.json` (served at `GET /api/registry`) gives every theme variable and setting a label, group, type, level and default.
  - The settings page and theme editor are generated from it.
  - Completeness tests fail when a CSS variable or setting has no entry, or when an entry's default differs.
* **Rationale**: "anything with a variable should show up as editable. might not be bad if we also had lables for all of those so it's not a css variable name shown :p some map."
* **Source**: v0.1 design §3, §5

### Glass cards via `backdrop-filter`, with the blur as a variable
* **Status**: Accepted
* **Context**: `backdrop-filter` has been in Chromium since 76, so glass does work on WebView 106.
* **Decision**: `--card-style: glass` uses `--glass-blur`, which can be 0. Browsers without `backdrop-filter` fall back to solid via `@supports`.
* **Rationale**: "a translucency effected called "glass" would be nice with a blur, even if this particular browser doesn't support it"
* **Source**: v0.1 design §2, §5

### No blur behind glass cards that hold opaque views
* **Status**: Accepted
* **Decision**: Glass cards showing `slideshow`, `image` or `html` render solid, with no backdrop blur.
* **Decided by**: orchestrator (Claude) during the U2 review.
* **Rationale**: Orchestrator: opaque full-bleed views hide the glass, so a blur there would re-run on every crossfade frame for nothing (comment in `app/ui/css/base.css`). User rationale: TBD.
* **Source**: commit 01e5ac9; `app/ui/css/base.css`

### Gradients use 2 or 4+ colour stops, never exactly 3
* **Status**: Accepted (2026-12-04)
* **Context**:
  - He found that the Glass preset's background gradient didn't show on the tablet. An earlier on-device check had reported it visible.
  - Diagnosed on the device: on the K88's GPU (Adreno 405, WebView 106), any gradient with **exactly 3 colour stops** renders wrong, with the first segment drawn in the middle colour.
  - The implicitly padded form `c 0, transparent 45%` also counts as 3 stops.
* **Decision**:
  - The built-in Glass preset uses 4 stops.
  - A guard test (`tests/test_themes.py`) rejects 3-stop gradients in the built-in themes.
  - Users are told to use 2 or 4+ stops. A theme-editor warning is a follow-up.
* **Decided by**: orchestrator (Claude) after on-device diagnosis.
* **Rationale**: Orchestrator: a GPU/driver quirk that can't be fixed from CSS, so it is avoided. User rationale: n/a (a platform limitation).
* **Source**: commit f3a8b88

### The background image sits in its own fixed layer
* **Status**: Accepted
* **Decision**: `--bg-image`, `--bg-dim` and `--bg-blur` are drawn by a fixed pseudo-element, so the background blur never re-rasterises the cards.
* **Decided by**: orchestrator (Claude) in the v0.1 plan.
* **Rationale**: Orchestrator: performance on the tablet's GPU. User rationale: TBD.
* **Source**: v0.1 plan U2

### Four built-in presets, read-only; editing one saves a copy
* **Status**: Accepted
* **Decision**:
  - The presets are Midnight, Daylight, Glass and High contrast, in `app/themes/`.
  - A `PUT` or `DELETE` of a preset id returns **409**, and the UI offers "Edit a copy".
* **Rationale**: TBD (v0.1 design, approved)
* **Source**: v0.1 design §3; v0.1 plan "Theme object"

### A user theme with a preset's id overlays the preset
* **Status**: Accepted
* **Context**: v0 data dirs (including the K88's) already contained `themes/midnight.json` and `themes/daylight.json`. A plain "user file wins" rule would have hidden every new v0.1 variable from them.
* **Decision**:
  - The user file's `vars` win over the preset's, its `css` is appended after the preset's, and its other keys replace the preset's.
  - The merged theme is served with `builtin: false`, `base` and `preset` (the bare built-in), so an editor can save only the user's changes.
  - Deleting the overlay brings the preset back.
* **Decided by**: orchestrator (Claude) during the U2 review.
* **Rationale**: Orchestrator: v0 data dirs keep working and pick up the preset's newer variables. User rationale: TBD.
* **Source**: commit 01e5ac9; `app/config.py` `overlay_theme`

### `--card-style` is read from `:root` only
* **Status**: Accepted (a known limitation)
* **Decision**:
  - The UI reads the resolved `--card-style` once per theme change and sets `data-card-style` on each card.
  - A per-selector value in a theme's `css` is ignored. A card's own `style` still works.
* **Decided by**: orchestrator (Claude) during the U2 review.
* **Rationale**: Orchestrator: avoids a `getComputedStyle` per card per render on the tablet. User rationale: TBD.
* **Source**: v0.1 plan U2; `docs/config.md` limitations

### An fps overlay for on-device measurement
* **Status**: Accepted
* **Decision**: `?fps=1` on the dashboard, or the advanced setting `debug.fpsOverlay` (off by default), shows a `requestAnimationFrame` rate readout.
* **Decided by**: orchestrator (Claude) in the v0.1 plan (U6).
* **Rationale**: Orchestrator: measure glass and blur cost on the real device rather than guess. User rationale: TBD.
* **Source**: v0.1 plan U6; commit 1b7b22d

---

## Photos

### Upload/download over the web, plain USB/SD access, folder sync from satellites (no rsync/SSH)
* **Status**: Accepted. Folder sync is still deferred.
* **Context**: "some way to easily upload/download new ones might be nice. it's got a microsd slot + card and usbc connection. i might support 2 (or since we're at it, just arbitrary multiple) dirs to choose from."
* **Decision**:
  - The `/albums` page handles upload, download (zip), create, rename and delete.
  - Files dropped on the SD card are picked up by a periodic scan.
  - The `album` source takes any number of albums.
* **Rationale**: (for leaving out rsync/SSH) "unnecessary and potentially meh on different tablets."
* **Source**: design §3, §7

### Photos must be shrunk to screen size on the server
* **Status**: Accepted
* **Context**: Measured on the K88, a full-size 4895×3749 JPEG decode gave 10 fps with an 892 ms worst frame.
* **Decision**:
  - Screen-size and thumbnail copies are generated and cached (`albums.screenMax` 1280, `thumbMax` 320, quality 85).
  - Originals are never touched.
* **Rationale**: the measurement above (design §0). User rationale: TBD.
* **Source**: design §0, §3b

### Slideshow: minimal v0, designed for a richer future
* **Status**: Accepted
* **Decision**:
  - v0 has the `album` source plus the slideshow view (fade, interval, duration, fit, order).
  - A standalone slideshow is a `bare` dashboard with one card.
  - Playlists, more transitions and the control strip come later, without config-shape changes.
* **Rationale**: "i haven't thoroughly fleshed out the slideshow bit, and it's not something i want to invest too much time into for v0. but we should design around the general future state that is yet to be fleshed out: a standalone slideshow mode separate from dashboard (or i might solve that by creating a single dashboard with a single card for a slideshow), a card that supports a gallery sort of thing with transitions (card options for directories to pull from + transition mode + transition duration), the full slide show should probably be a bit more feature rich like play/pause, maybe allowing text-file playlist sort of things that include paths from different dirs, more to be determined."
* **Source**: design §3b, §7

### Photo fit setting: fit/fill, plus letterbox options
* **Status**: Accepted (being implemented, 2026-12-04)
* **Context**: He asked for a setting choosing how photo cards fit pictures:
  - fit (contain) or fill (cover);
  - for fit, what fills the empty space: black, transparency, or a blurred copy of the image.
* **Decision**: As requested. The exact setting and option names are in `docs/config.md` once the work lands.
* **Rationale**: "can we have a setting to determine how photo cards fit pictures? i would like fit (contain), fill (cover), and then for fit have 3 options for what to do with any empty space -- fil with black, fill with transparency, or fill with blurred copies of the image"
* **Source**: the 2026-12-04 session; `docs/config.md`

### Album uploads are checked and contained
* **Status**: Accepted
* **Decision**:
  - The image format is checked by magic number, and the ImageMagick coder is forced, so a renamed file can't pick another decoder.
  - Resizes run with bounded concurrency.
  - Zips are streamed safely.
  - Symlinks are contained to the albums root, and traversal is rejected.
* **Decided by**: orchestrator (Claude) during the T7 review.
* **Rationale**: Orchestrator: uploads are untrusted input on a LAN-open server. User rationale: TBD.
* **Source**: commit 8878b9b

### A rename fallback when Python has no `os.link`
* **Status**: Accepted
* **Context**: This was found on the K88: Termux's Python has no `os.link` (Android forbids hard links), so photo upload returned 500.
* **Decision**: Uploads use `os.link` (atomic, and fails if the target exists) where it is available, and fall back to an existence check plus `os.rename`.
* **Decided by**: orchestrator (Claude) during the K88 deploy.
* **Rationale**: a platform limitation. User rationale: n/a.
* **Source**: commit 859f5a5

---

## Security

### Settings security: an optional PIN
* **Status**: Accepted
* **Decision**:
  - With a PIN set, every write, plus the secrets, logs and token lists, needs a session cookie or an API token. Without a PIN, the home node is open.
  - The PIN is stored as PBKDF2-HMAC-SHA256 with 200k iterations.
  - Sessions last 365 days.
* **Rationale**: "optional pin -- can trust the lan if wanted"
* **Source**: design §3, §7; v0 plan §1.9

### A home node without a PIN is open to the LAN
* **Status**: Accepted (by the owner's decision above). **Confirm the posture:** without a PIN, anyone on the LAN can run command sources, which means shell access as the server's user.
* **Decision**: The open-LAN posture stands. Browser-borne attacks are still blocked by the Host and Origin checks.
* **Rationale**: "can trust the lan if wanted"
* **Source**: v0 plan §1.9 (T11 security decisions); STATUS

### Satellites always require authentication
* **Status**: Accepted
* **Decision**:
  - Every satellite route except `GET /api/health` needs the node token as a Bearer, an API token, or a PIN session.
  - The node token is generated on first start.
* **Decided by**: orchestrator (Claude) during the T11 review.
* **Rationale**: Orchestrator: satellites hold work credentials and run plugins with them. "Can trust the lan" was said about the home node. User rationale: TBD.
* **Source**: v0 plan §1.9; commits 97fd94c, b0ecedd

### A Host allowlist (421) against DNS rebinding
* **Status**: Accepted
* **Decision**: `Host` must be an IP literal, `localhost`, the node name, `<name>.local`, or a name in `settings.server.allowedHosts`. Anything else gets 421.
* **Decided by**: orchestrator (Claude) during the T11 review.
* **Rationale**: Orchestrator: without it, any website could rebind a hostname to the tablet's IP and drive the API from the owner's browser. User rationale: TBD.
* **Source**: v0 plan §1.9; commit 97fd94c

### Origin and Content-Type checks (403/415) against CSRF
* **Status**: Accepted
* **Decision**:
  - A non-GET request whose `Origin` differs from `Host` gets 403, and so does `Origin: null`.
  - A non-JSON body gets 415. The only exception is multipart on the photo upload route.
* **Decided by**: orchestrator (Claude) during the T11 review.
* **Rationale**: Orchestrator: blocks cross-site writes and keeps sandboxed html cards off the API. User rationale: TBD.
* **Source**: v0 plan §1.9; commit 97fd94c

### Escalating, per-IP login throttling
* **Status**: Accepted
* **Decision**:
  - Attempts are reserved before hashing.
  - After every 5 wrong PINs, the IP is locked out for 30 s, then 60 s and so on, capped at 15 min, with 429 and `Retry-After`.
* **Decided by**: orchestrator (Claude) during the T11 review.
* **Rationale**: Orchestrator: a 4-digit PIN is brute-forceable without it. User rationale: TBD.
* **Source**: `docs/api.md`; commit b0ecedd

### Secrets are write-only, scrubbed, and never resolved from reserved names
* **Status**: Accepted
* **Decision**:
  - No endpoint returns a secret's value; only names are listed.
  - Resolved secrets are scrubbed from errors and from test output.
  - Reserved `_` secrets never resolve in templates.
  - `secret set` reads the value from stdin, never from argv.
* **Rationale**: Design constraint ("No secrets in logs or API responses"). User rationale: TBD.
* **Source**: v0 plan §0, §1.9; commit 8e74bc7

### HTML from Claude/API renders sandboxed
* **Status**: Accepted
* **Decision**:
  - HTML renders in `<iframe sandbox="allow-scripts" srcdoc>`, with no `allow-same-origin`, plus a CSP.
  - The server rejects `Origin: null`.
  - The `js` action exists only in settings. It is never accepted from show payloads, cards or satellites.
* **Rationale**: "because easy and most flexible for claude" / "and richer outputs"
* **Source**: design §2c, §5, §7; STATUS log 02:40

### Kiosk client reports stay unauthenticated but strict
* **Status**: Accepted
* **Decision**: `POST /api/client/state` and `/api/client/event` work without a login even with a PIN set, so the kiosk never needs one. Their bodies are validated strictly (fixed keys, sizes, at most 64 tracked clients).
* **Decided by**: orchestrator (Claude) during the T11 and final reviews.
* **Rationale**: Orchestrator: a wall kiosk shouldn't have to log in. User rationale: TBD.
* **Source**: `docs/api.md`; STATUS

### The demo binds 127.0.0.1 by default
* **Status**: Accepted
* **Decision**: `scripts/serve-demo` binds `127.0.0.1` unless `--host` is given. `deckwall serve` itself defaults to `0.0.0.0`.
* **Decided by**: orchestrator (Claude) during the final v0 review.
* **Rationale**: Orchestrator: the demo has command sources and no PIN. User rationale: TBD.
* **Source**: commit 2e56865

### CLI tokens are bound to their server
* **Status**: Accepted
* **Decision**: Tokens in `~/.config/deckwall/cli.json` are stored per server URL and never sent to a server found by LAN discovery.
* **Decided by**: orchestrator (Claude) during the T12 review.
* **Rationale**: Orchestrator: a spoofed discovery packet must not harvest tokens. User rationale: TBD.
* **Source**: commit ddc2013

### A generated node token goes to a file, not stderr
* **Status**: Deferred (a follow-up)
* **Context**: An agent printed a satellite's generated token while tailing its stderr. The token was rotated immediately.
* **Decision (proposed)**: `serve` writes the token to a mode-600 `DIR/node-token` and prints only the path.
* **Decided by**: orchestrator (Claude), proposed in the final review.
* **Rationale**: Orchestrator: stderr ends up in transcripts and logs. User rationale: TBD.
* **Source**: STATUS

### Satellite writes and browser launches need the kiosk or a credential
* **Status**: Accepted (pending user confirmation)
* **Context**: element actions (2026-12-05) let a home node forward source actions (e.g. Jira transitions) to a satellite and open URLs on a satellite's or its own desktop (`POST /api/open`). Without a PIN the home node's writes are open to the LAN.
* **Decision**: on a home node, the forwarding branch of `POST /api/sources/{id}/actions/{name}` and all of `POST /api/open` (forwarded or local) need a loopback client (the kiosk on the same device, `api.is_loopback`) or `auth.credentialed()` (PIN session or API token), else 403 `remote actions need the kiosk or a login`. Local source actions and satellite routes (node token) are unchanged.
* **Decided by**: orchestrator (Claude), from the element-actions code review.
* **Rationale**: Orchestrator: the brief's goal, "without a PIN, only loopback may trigger satellite writes and browser launches; with a PIN, a logged-in client may too". An API token also counts, since it is a deliberate credential. User rationale: TBD.
* **Source**: element-actions review fixes

---

## Satellites

### One `KIND` per plugin file
* **Status**: Accepted
* **Decision**: The ADO plugin is two files, `ado_workitems.py` (`ado-workitems`) and `ado_pipelines.py` (`ado-pipelines`). `jira.py` is `jira-search`. All three are read-only (no `ACTIONS`).
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: keeps the plugin contract simple. User rationale: TBD.
* **Source**: v0 plan Task 18

### Jira uses `/rest/api/3/search/jql`
* **Status**: Accepted
* **Decision**: The deprecated `/rest/api/3/search` endpoint is not used.
* **Rationale**: Technical: Atlassian deprecated the old endpoint.
* **Source**: `docs/satellites.md`

### ADO work-item links use each item's own project
* **Status**: Accepted
* **Context**: Found in the first live run: the default WIQL is org-wide, so links built from the default project were wrong.
* **Decision**: Each item's link is `{org}/{System.TeamProject}/_workitems/edit/{id}`.
* **Rationale**: a bug fix.
* **Source**: commit d8e11cc

### Satellites listen on 0.0.0.0 with token auth so the tablet can reach them
* **Status**: Accepted (live since 2026-12-04)
* **Context**:
  - The laptop satellite first ran on 127.0.0.1 next to a local stand-in home node.
  - The real tablet needs it on the LAN. The tablet reaches it by IP literal, which the Host allowlist always accepts.
* **Decision**: The satellite serves `--host 0.0.0.0 --port 8090`. Every route except health requires the node token; unauthenticated requests get 401.
* **Decided by**: orchestrator (Claude) during the K88 deploy.
* **Rationale**: Orchestrator: safe because satellites always require auth. User rationale: TBD.
* **Source**: STATUS log 07:30

### The default node name is the hostname
* **Status**: Accepted, with a follow-up open
* **Context**: A home node and a satellite on the same machine collide (both are `libre`).
* **Decision (proposed)**: Default to `<hostname>-<role>`. Until then, set `node.name` explicitly.
* **Decided by**: orchestrator (Claude), proposed in the final review.
* **Rationale**: Orchestrator: avoid the collision. User rationale: TBD.
* **Source**: STATUS

### The discovery tag is the one wire use of the product name
* **Status**: Accepted
* **Decision**: `DISCOVERY_TAG = "deckwall-node"` in `app/nodes.py`.
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: discovery packets must not collide with other apps.
* **Source**: v0 plan Task 11

### Satellite credentials are imported without being printed
* **Status**: Accepted (process)
* **Context**: An earlier credential-discovery agent printed work secrets into a transcript, because its masking regex failed. Those secrets still need rotating.
* **Decision**: Secrets files are inspected only through a parser that prints names and value lengths, never with grep/cat/sed. The satellite's secrets were imported from `~/.config/deckwall/staging-secrets.json` this way.
* **Decided by**: orchestrator (Claude) after the leak.
* **Rationale**: Orchestrator: grep-and-mask fails open. User rationale: TBD.
* **Source**: v0 agent brief; STATUS

---

## CLI and Claude channel

### Minimal context for Claude: a short skill over the CLI, no MCP
* **Status**: Accepted
* **Decision**:
  - `docs/claude-skill/SKILL.md` stays under 120 lines.
  - `deckwall get screen` answers "what's on the tablet?" cheaply.
  - `events watch` prints JSON lines for the Monitor tool.
* **Rationale**: "(using minimal contet from claude)" (from the hot-reload/API/Claude quote above)
* **Source**: design §5; v0 plan Task 12

### `deckwall show` is temporary by default
* **Status**: Accepted
* **Decision**:
  - A show takes over the screen with a countdown chip (default `15m`), then restores what was there before.
  - `--pin` keeps it, and a tap dismisses it.
  - `--canvas` uses the `claude` dashboard instead of an overlay.
* **Rationale**: TBD (design, validated)
* **Source**: design §5

### How the CLI finds its server
* **Status**: Accepted
* **Decision**: It tries, in order:
  1. `--server`
  2. `$DECKWALL_SERVER`
  3. `~/.config/deckwall/cli.json`
  4. a 3 s UDP discovery
  5. `http://localhost:8088`
* **Rationale**: TBD (design, validated)
* **Source**: design §5; v0 plan Task 12

---

## Dates and times

### Template filter syntax: `strftime:'FMT'`, not a parenthesised call
* **Status**: Accepted. The parenthesised syntax was dropped.
* **Context**:
  - He asked for an expression that puts the current date in a card's text, formattable with strftime, and sketched a parenthesised call syntax.
  - He then said it needn't use parens and should match the existing filter syntax.
* **Decision**: Every template context has `now` (epoch seconds). The new filters are `strftime:FMT`, `strftime_utc:FMT` and `tz:ZONE`, in the existing `name:arg` style.
* **Rationale**: the request: "as a small ask, could we also get some data or something expression that can go into a text string in a card which includes the current date?  possibly formattable using strftime formatting? i'm imagining something like `{{datetime|strftim(%Y-%m-%d %H:%M)}}`". On the syntax: "it doesn't need parens, it can be whatever matches what we already use :p"
* **Source**: commit 7dff400; `docs/config.md` templates

### A world clock card (`clock` view) with one shared ticker
* **Status**: Accepted
* **Context**: He asked for Claude's recommendation for a world clock, then asked for it to be added.
* **Decision**:
  - A `clock` view shows rows of `{label, tz}`, an optional big local time and date, and offset/day hints.
  - Cards whose templates use `now` re-render each minute, or each second for `%S`.
  - One shared timer drives them all, and it stops when nothing is visible.
* **Decided by**: orchestrator (Claude) designed it, and he approved adding it.
* **Rationale**: the ask: "whatwould your recco be for having a world clock sort of thing? where we can display the time in another timezone?"; approval of the recommended `tz` filter + `clock` view: "please add that :)". Rationale for the specific design: TBD.
* **Source**: commit 7dff400

### Local `%Z` renders as `GMT±h`, the same on both sides
* **Status**: Accepted
* **Decision**: For local time, `%Z` is `UTC` at +0, otherwise `GMT+8`, `GMT-5` or `GMT+5:30`. This holds in both Python and JS.
* **Decided by**: orchestrator (Claude) during the world-clock review.
* **Rationale**: Orchestrator: platform zone names differ between Python and browsers (and on Android), and shared vectors need one answer. User rationale: TBD.
* **Source**: commit 7dff400; `app/template.py`

### No silent UTC for unresolvable zones
* **Status**: Accepted
* **Decision**: An invalid zone, or an IANA name on the server (Python 3.8 has no `zoneinfo`), renders `""` and logs one warning per name. It is never guessed as UTC. Fixed offsets work on both sides. Times that fall in a DST gap are handled.
* **Decided by**: orchestrator (Claude) during the v0.1 cross-module review.
* **Rationale**: Orchestrator: a wrong time that looks right is worse than a blank. User rationale: TBD.
* **Source**: commit b2854d0

### IANA zones work in the browser only
* **Status**: Accepted (a known limitation)
* **Decision**: Cards, chips and toasts accept IANA names (`Intl`). Server-side templates (sources, actions, webhooks) need fixed offsets.
* **Rationale**: a consequence of the Python 3.8 stdlib constraint (no `zoneinfo`).
* **Source**: `docs/config.md` templates

---

### System-wide 24h clock and Imperial/Metric, through one formatter (`units`)
* **Status**: Accepted (2026-12-09, branch `feat/units`; for v0.10.0)
* **Context**: every surface formatted on its own: the `clock` view defaulted to `%H:%M`; templates used `strftime:FMT`, `celsius` and `fahrenheit`; the m365 plugin formats meeting times (`time: "09:00–09:30"`) and day labels on the satellite; the K88 World card switched °F/°C per screen with `ui.celsius`; the K88 weather card (an `html` card fed by a `command` source) formatted in Python.
* **Decision**:
  - Two settings, `clock` (`24h`/`12h`, default `24h`) and `units` (`metric`/`imperial`, default `metric`), basic, in the System group. Home node only (no satellite `roles`).
  - One formatter, `app/units.py` and `app/ui/js/units.js`, kept identical by `spec/units-vectors.json`. A registry of kinds (`time`, `date`, `temp`, `speed`, `precip`, `distance`) turns a raw value, its source unit and the prefs into text. Adding a metric is a `KINDS` entry plus vectors.
  - Data stays raw; only renderers format. An explicit format (`strftime:'%H:%M'`, a clock `format`) is kept. Unparseable input passes through.
  - Prefs resolve per key: a `stack` section's `options.clock`/`units` > the card's > the settings > the defaults.
  - Surfaces: template filters `time`, `date`, `temp`, `speed`, `precip`, `distance` (and format-less `strftime`); `settings.clock`/`settings.units` in every context, `prefs` in a card's; table column types of the same names with `from`, `variant` and `end`; the `clock` view (no `format`, `showDate`); the `calendar` view (start times, tooltip range, weekday header); `html` frames (`window.units`, `data-<kind>` attributes); the settings page's "last seen"/backup times; the updater's rate-limit message. Server-side templates use the home's settings (a satellite uses its own, in practice the defaults).
  - A guard test (`tests/test_units_guard.py`) fails on new ad-hoc time, date and unit formatting outside an allow-list with reasons.
  - **YMGNI scope** (Shaun's rule, below) put in: the per-card override; the `speed`, `precip` and `distance` kinds; the `date` kind. Left out: a per-screen override, rule-spec values for the two settings, locale languages.
* **Decided by**: Shaun: the ask, the defaults, the YMGNI rule, and two multiple-choice picks: scope **"Everything built-in"** (the clock view, calendar meeting times, template time and temperature filters, html cards such as the K88 weather card, and the World card's temperatures) and approach **"Central formatter"** (not typed values in data, not server pre-formatting). Orchestrator (Claude): the YMGNI estimates and in/out calls (approved by Shaun: "awesome :)"), and the plan's open questions below.
* **Rationale**: Shaun's:
  - the ask: "can we have a system-level setting for both 24H and Imperial/Metric?"
  - sent while the design was being explored: "and then make sure anywhere that uses time/temperature (or any future metric) uses some standard object / class / typing / functions so that it inherits the change automatically?"
  - defaults: "we'll use my preference for defaults :p 24H and metric :)"
  - scope (he replaced YAGNI with this rule): "i actually prefer YMGNI: look at the ratio of 1) how cheap it is now vs 2) how much future flexibility it buys us vs 3) how likely the future flexibility is to come up. something like `(effortSavedLater * probabilityOfNeedingFutureFlexibility) / effortNow`. if that ratio is big enough, then go ahead and add it now."
  - the scope and approach picks: TBD (picked from options Claude wrote; the option texts are not his rationale).

  Orchestrator's (Claude's), the YMGNI calls, as `(saved later × likelihood) / cost now`:
  - per-card override **in**: small now (every call already goes through one resolver), large later (every call site touched again), medium likelihood;
  - `speed`, `precip`, `distance` **in**: tiny each, medium saved, medium-high likelihood (wind and rain amounts are the next weather fields);
  - `date` **in**: small now, large later (date code spreads and the guard can't see it), medium likelihood (a date-order setting becomes one line);
  - per-screen override **out**: trivial to add later through the one resolver, small saving, low likelihood; rule-spec values for the settings **out**: small and low; locale languages **out**: large cost, very low likelihood.

  Orchestrator's (Claude's), the plan's open questions (`docs/plans/2026-12-09-units.md`), all accepted as recommended:
  1. Group `System`, no new "Region" group: the design names System, and a new group would add a rail entry for two settings.
  2. The frame global is `window.units`, not `deckwall.fmt`: the naming rule keeps "deckwall" out of identifiers, and a frame global is a contract card authors write against.
  3. A filter's one argument is comma-separated tokens, each a unit or a variant, in any order (`temp:F,unit`); an unknown token passes the value through. Filters take one argument; tables and html keep separate `from`/`variant`.
  4. `date` variants: default `Tue 9 Dec`, `long`, `short` and `weekday` (`Tue`), the last for the calendar header, so day labels go through `date` instead of an allow-listed name table.
  5. `time` `short` in 24h pads (`09`), like `%H`; 12h is `9a`/`12p`/`12a`.
  6. Rounding: `temp`, `speed` whole; `precip`, `distance` one decimal with `.0` dropped; half away from zero on the shortest decimal form (the `round`/`fixed` rule); `-0` shows `0`; imperial has no `ft`.
  7. A table column `end: "<key>"` (`09:00–09:30`): beyond the design, taken under Shaun's YMGNI rule (cheap now, likely for meeting-style tables). A meeting ending at midnight shows `00:00` / `12:00 AM`.
  8. The settings page's times and the updater's message go through `units` too, and the guard also catches `toLocaleString(`: the ask was "anywhere that uses time".
  9. Filters get the template context as a third argument; prefs come from `ctx.prefs`, else `ctx.settings`, else a module-level system value the app sets from its settings; views build sub-contexts through one helper (`subContext`). A context that forgets the prefs then still follows the system setting, never a hard-coded default.
  10. The card form's override: shared `pref.clock`/`pref.units` defs (empty = "System setting", advanced) referenced from every `options.<view>`, and `COMMON_OPTION_KEYS` in `views/index.js` for the form test.
  11. The visible change is accepted: the clock's date line becomes `Tue 9 Dec` (was `Tue 09 Dec`), one look with the calendar's day labels.
  12. One ISO/epoch parser, moved from `template` into `units` (DRY; the template vectors guard the move); `units` recognises a `tz` value by shape, so it imports nothing from `template`.
* **Source**: `docs/plans/2026-12-09-units-design.md` (f25d928), `docs/plans/2026-12-09-units.md` (fbe050e); commits 55ec2f9, e6334e8, 8fcd85c; `app/units.py`, `app/ui/js/units.js`, `spec/units-vectors.json`; `docs/config.md` ("Templates", "Views", "Settings")

## Platform and device

### Sideload everything; no Play Store login
* **Status**: Accepted (done)
* **Rationale**: "i haven't logged into the play store and would prefer to sideload if we can o avoid logging in"
* **Source**: design §7

### Remove all four bloat groups
* **Status**: Accepted (done, via `pm uninstall -k --user 0`, because `pm disable-user` is refused to the shell on this ROM)
* **Decision**: Remove the carrier/third-party apps, the update agents, the unused Google apps, and Play Services plus the Store. The list, and how to undo it, is in `k88-tablet/tablet/removed-packages.txt`.
* **Rationale**: "to improve performance on an old device and lightly for security/privacy if unnecessary"
* **Source**: design §7

### Update System WebView from 46 to 106 by sideloading
* **Status**: Accepted (done)
* **Context**: WebView 46 lacks CSS custom properties and Grid. 106 is the last version supporting Android 6.
* **Rationale**: "because the tablet asked us to? :p" (Fully Kiosk showed "Please update Android Webview (current ver. 46)")
* **Source**: design §7

### Install ISRG Root X1 as a user CA (accepting a screen-lock PIN)
* **Status**: Accepted (done)
* **Context**: Without it, every Let's Encrypt site fails in the WebView.
* **Rationale**: "because ignoring SSL errors looks meh, and idek what "skipping browsing" means as an option -- like using a different path for the UI? like a native app? because that would be a lot less portale"
* **Source**: design §7

### Chromium 106 is the browser floor and a test target
* **Status**: Accepted
* **Decision**:
  - UI code avoids anything newer than Chromium 106.
  - Every e2e script runs on both the newest Playwright Chromium and a real Chromium 106 (`~/.cache/deckwall/c106`).
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: 106 is the K88 WebView's engine and the newest an Android 6 device can get. User rationale: TBD.
* **Source**: v0 plan §0, Task 16; commit 20b9a01

### Start at boot: Termux:Boot only if its certificate matches Termux's
* **Status**: Accepted (done: the certificates matched, and Termux:Boot is installed)
* **Decision**:
  - `scripts/deploy --install-boot` installs Termux:Boot only after the signing certificates compare equal.
  - The supervisor script (`k88-tablet/tablet/deckwall-boot.sh`) takes a wake lock and runs a restart-on-crash loop.
* **Decided by**: orchestrator (Claude) in the v0 plan.
* **Rationale**: Orchestrator: a mismatched add-on can't share Termux's uid and fails to install. User rationale: TBD.
* **Source**: design §4; v0 plan Task 17; STATUS log 07:30

### Deploys never touch data
* **Status**: Accepted
* **Decision**:
  - `scripts/deploy` swaps the code atomically.
  - It seeds the data dir only when the dir doesn't exist, and never changes it after that.
  - Its health check accepts only a freshly started server.
* **Rationale**: Design: "It never touches config or albums." User rationale: TBD.
* **Source**: design §4; `docs/deploy.md`

### `scripts/deploy --worktree`
* **Status**: Accepted
* **Decision**: Ship the working tree (tracked plus untracked, not ignored files) instead of `git archive REF`.
* **Decided by**: orchestrator (Claude) during the v0.1 U6 deploy.
* **Rationale**: Orchestrator: deploy and measure on the device before committing. User rationale: TBD.
* **Source**: `docs/deploy.md`; STATUS log 10:20

### Fully Kiosk's left-edge swipe
* **Status**: Accepted, option 1 (turn off Fully's swipe menu); confirmed by the user 2026-12-04, setting change pending on the device
* **Context**: Fully takes left-edge swipes (at least 29 px in) for its own menu, so deckwall's left-edge swipe (drawer, Back) never reaches the page on the K88. The right edge, the ☰ icon and Android Back all work.
* **Decision**: Turn off Fully's swipe-to-open-menu (a Fully setting), the orchestrator's recommendation, rather than widening deckwall's edge zone.
* **Rationale**: confirmation: "go ahead and delete the secrets and confirm the decisions :)". A reason for the choice wasn't stated (TBD).
* **Source**: STATUS (K88 findings)

### Plan B: flash LineageOS 14.1 via EDL
* **Status**: Deferred (not pursued). Plan A met the goals: measured at about 61 fps on WebView 106.
* **Context**: It needs a stock Nougat update zip that is missing from every archive found, and the EDL tool "can render your device permanently unusable".
* **Rationale**: See Plan A above.
* **Source**: `k88-tablet/README.md`

---

## Process

### Throwaway POC kept separate from v0
* **Status**: Accepted
* **Decision**: `poc/` (in `k88-tablet`) was not evolved into deckwall. v0 was planned and built fresh.
* **Rationale**: Shaun's standing preference (global CLAUDE.md): "Don't evolve a POC into production — keep a clean line between the two."
* **Source**: design §8

### Subagent-driven build; agents don't commit; the orchestrator reviews, then commits
* **Status**: Accepted
* **Decision**:
  - Each task follows TDD, is black-formatted, and touches only its own files.
  - A reviewer (and the orchestrator) reviews it before the orchestrator commits through the git wrapper.
  - The "Decisions from the Tx review" blocks in the plans record what the reviews settled.
* **Rationale**: He asked: "would you mind moving forward with the implementation plan and then delegating the implementation to subagents overnight?" (Rationale beyond that: TBD.)
* **Source**: v0 plan §0, §4; v0 agent brief

### Every commit on the branch passes the tests (bisectability)
* **Status**: Accepted
* **Decision**: Before the v0.1 merge, intermediate commits that didn't pass on their own were folded together, so the history bisects.
* **Decided by**: orchestrator (Claude).
* **Rationale**: Orchestrator: `git bisect` needs green commits. User rationale: TBD.
* **Source**: commits 396eee8, 9feda8d

### Decision records quote rationale verbatim
* **Status**: Accepted
* **Decision**:
  - Use this file's format.
  - Quote only his words, or write TBD. Never paraphrase his reasons.
  - Label orchestrator decisions.
  - Keep superseded entries.
* **Rationale**: Shaun's global instruction: "Never infer, assume, or paraphrase rationale - misattributed or misinterpreted rationale can derail future planning"
* **Source**: global CLAUDE.md; design §7 preamble

---

### YMGNI replaces YAGNI for scope calls
* **Status**: Accepted (2026-12-09; a general rule for future work, first applied to the `units` scope)
* **Context**: while the `units` design was explored (`docs/plans/2026-12-09-units-design.md`), the "also in scope" list (per-card override, more kinds, a `date` kind, per-screen override, locale languages) was being cut with YAGNI. Shaun replaced that rule.
* **Decision**: decide whether to add flexibility now by the ratio `(effortSavedLater × probabilityOfNeedingFutureFlexibility) / effortNow`; if it is big enough, add it now. The estimates and in/out calls for each item are written down with the decision that uses them (as in [the units entry](#system-wide-24h-clock-and-imperialmetric-through-one-formatter-units)).
* **Decided by**: Shaun.
* **Rationale**: Shaun's: "i actually prefer YMGNI: look at the ratio of 1) how cheap it is now vs 2) how much future flexibility it buys us vs 3) how likely the future flexibility is to come up. something like `(effortSavedLater * probabilityOfNeedingFutureFlexibility) / effortNow`. if that ratio is big enough, then go ahead and add it now." Rationale beyond the rule itself: TBD.
* **Source**: `docs/plans/2026-12-09-units-design.md` ("The ask", "YMGNI scope review")

## Claude-sessions status, merge, and update cues (2026-12-06)

The full decision record, with Shaun's words quoted verbatim, is in
[`plans/2026-12-06-claude-status-and-cues-design.md`](plans/2026-12-06-claude-status-and-cues-design.md) → "Decision record". In short:
- Session state comes from hooks that write `state=` into `~/.claude/live` markers. A pid, comm and start-time check means a crashed or exited session is never counted.
- The `claude-sessions` plugin exposes counts and rows for JSON-configured cards.
- A generic `merge` source kind serves many scenarios.
- Update cues are rules on a diff, with a Basic preset. The sounds are synthesized. There are four highlight styles. When a card is off-screen, the sound still plays and the highlight is held.

The decisions below were made by Claude (the orchestrator, or a reviewer) during planning and
the task reviews, not by Shaun, so each rationale is Claude's own (Shaun, 2026-12-06: "i
didn't make those decisions, so the rationale should be yours"). The ones taken while
drafting the design are in its decision record.

### The Notification hook fires only for prompts that wait on the user
* **Status**: Accepted
* **Context**: Claude Code's `Notification` hook covers many notification types. The session state hook sets `needs-you` on it.
* **Decision**: The `Notification` hook entry's matcher is `permission_prompt|idle_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input`.
* **Decided by**: orchestrator (Claude) during the A1 review.
* **Rationale** (Claude's): other notifications, such as `agent_completed` or `auth_success`, arrive mid-turn, and would mark a session that is still working as needs-you.
* **Superseded in part** (2026-12-07): the matcher stands, but the event now means "the parent stopped" (`subagents` or `idle`); see "Claude status: three observable states".
* **Source**: dotfiles c5582b3; `~/.claude/settings.json`

### No hook marks a granted permission (accepted limitation)
* **Status**: Accepted
* **Context**: Plan "Changes from the design" (4). A permission prompt sets `needs-you`; no hook fires when it is approved.
* **Decision**: The state goes back to `working` at the tool's `PostToolUse`. A long tool run after an approval shows needs-you until it ends. Documented in `docs/satellites.md`.
* **Decided by**: orchestrator (Claude) during A1.
* **Rationale** (Claude's): acceptable compared with adding transcript parsing, which the design rejected as the state source.
* **Superseded in part** (2026-12-07): the prompt now sets `idle` (or `subagents`), so a long tool run after an approval shows `idle` until it ends; see "Claude status: three observable states".
* **Source**: plan "Changes from the design" (4); A1

### The liveness check allows 60 s, not 1 s
* **Status**: Accepted (supersedes the design's 1 s tolerance)
* **Context**: The `claude-sessions` plugin counts a marker only if its process started no later than the marker's `started=`, plus a tolerance.
* **Decision**: The tolerance is 60 s.
* **Decided by**: orchestrator (Claude) during the A2 review.
* **Rationale** (Claude's): `/proc/stat`'s `btime` is recomputed from the wall clock, so an NTP step after a session started made a live session look like it started after its marker, and it vanished at 1 s. `started=` is also truncated to the second. A pid reused within 60 s of a crash is implausible.
* **Source**: commit c8bed24

### The plugin's host label defaults to the hostname
* **Status**: Accepted
* **Context**: The design said the `host` option defaults to the node name.
* **Decision**: It defaults to `socket.gethostname()`.
* **Decided by**: orchestrator (Claude) during A2.
* **Rationale** (Claude's): the plugin `ctx` has no node name.
* **Source**: commit c8bed24

### Cue rules use `'f' in change.fields`, not a `changed('f')` function
* **Status**: Accepted (supersedes the design's `changed()`)
* **Context**: Plan "Changes from the design" (1).
* **Decision**: `change.fields` lists the changed fields; rules test one with the existing `in` operator. `expr` and its vectors are unchanged.
* **Decided by**: orchestrator (Claude) during planning.
* **Rationale** (Claude's): the `expr` language has no function calls. The `in` operator does the same job without a grammar change or new shared vectors.
* **Source**: plan "Changes from the design" (1); `spec/expr.md`

### Merge cycles and unknown inputs are run-time errors; only the merges on a cycle fail
* **Status**: Accepted (supersedes the design's "validation rejects cycles")
* **Context**: Plan "Changes from the design" (2).
* **Decision**: Validation rejects bad shapes and a merge listing itself. An unknown input or a cycle is found when the merge runs: the merges on a cycle get `state: error` (`merge cycle: a -> b -> a`); a merge that merely reaches a cycle shows that input as failed.
* **Decided by**: orchestrator (Claude) during planning and the B2/B3 reviews.
* **Rationale** (Claude's): `validate()` sees one object at a time, so it can't see other sources. Failing only the merges on the cycle is consistent with "a failed input doesn't fail the merge".
* **Source**: commit 3846ecf

### Merge output rules
* **Status**: Accepted
* **Context**: Details the design left open, settled in the B1 review.
* **Decision**:
  - Numeric fields are summed; strings are not merged.
  - A bare numeric input sums into `value`.
  - The innermost `_source` / `_label` are kept on rows of a merge of merges.
  - `groups[i].data` omits the rows already in `groups[i].items`.
  - The merge has a `pending` counter (inputs with no value yet; normally 0, since a merge waits for every input's first run, below).
  - The source-level `pick` applies to the merged output.
* **Decided by**: orchestrator (Claude) during the B1 review.
* **Rationale** (Claude's): there is no meaningful string merge, and titles come from templates. Summing bare numbers into `value` makes "Outlook + Teams" work with sources that return a number. Keeping the innermost tags means a merge of merges still knows each row's origin. Omitting rows from `groups[i].data` avoids three copies of every row. A source-level `pick` on the output is consistent with every other kind.
* **Source**: commit ad38525

### The source fingerprint includes the error text; a merge's ignores `groups[].at`
* **Status**: Accepted
* **Context**: A source publishes a new value (`source.changed`, which also reaches webhooks) only when its fingerprint changes.
* **Decision**: For every source kind, the fingerprint covers the value, the state and the error message, so a source whose error message changes emits `source.changed` even when its value and state don't. A merge's fingerprint also leaves out each group's `at`.
* **Decided by**: orchestrator (Claude) during the B3 review; reworded in the final review.
* **Rationale** (Claude's): a changed error message should reach the UI. A source whose error text changes on every run (a timestamp or request id in it) therefore announces on every run; that is accepted. Re-polling unchanged merge inputs must not emit a change, which would cause spurious cues and wake parent merges.
* **Source**: commit 3846ecf

### A merge publishes only once every input has a cache entry
* **Status**: Accepted
* **Context**: Final review. A merge task runs as soon as it starts, before its inputs' first runs. After a server restart it published `{items: [], pending: N}`, the client took that as the cue baseline, and every row then cued as `added` on each deploy.
* **Decision**: A merge run with an input that has no cache entry yet publishes nothing. Each input's first run (ok or failed) creates its entry and wakes the merge. A merge whose inputs all failed still publishes. `refresh` of a merge refreshes its inputs first; if an input is still missing and not running, it publishes with that group `pending`. An input that never runs (not in use) leaves the merge unpublished; the server always puts a merge's inputs in use.
* **Decided by**: orchestrator (Claude) during the final review.
* **Rationale** (Claude's): an empty first value is indistinguishable from "every row is new" to the cue diff; waiting for the inputs costs at most one input run of latency.
* **Source**: final review of feat/claude-status-cues

### Cue cards' sources stay in use while any client is connected
* **Status**: Accepted
* **Context**: Plan "Changes from the design" (3). The server polls only the sources of visible cards and pauses the others after 30 s.
* **Decision**: While any client is connected, the source of every card with `cues`, and recursively the inputs of every in-use merge, are in use.
* **Decided by**: orchestrator (Claude) during planning and B3.
* **Rationale** (Claude's): otherwise an off-screen card could never change, and so could never cue.
* **Source**: commit 3846ecf

### The diff of an `{items, total}` value compares rows only
* **Status**: Accepted
* **Context**: Values like `{items: [...], total: 5}` have rows and other keys.
* **Decision**: Only the rows are diffed; other top-level keys never cue.
* **Decided by**: orchestrator (Claude) during C1.
* **Rationale** (Claude's): cues are about rows. A card that cares about a scalar should use a scalar source.
* **Source**: commit 8828f12

### The cue baseline is the store's previous value
* **Status**: Accepted
* **Context**: The design's guards: no cue on a source's first value, a snapshot, a reconnect, a reload or a card config change.
* **Decision**: Each update diffs against the value the store held before it. Only a source's genuine first value, the `/api/live` snapshot (load or reconnect) and the first value after the card's config changes are silent.
* **Decided by**: orchestrator (Claude) during C6.
* **Rationale** (Claude's): "no cue on the first value the card sees" would swallow the first real change after every page load.
* **Source**: commit 0709ae6

### Screen off counts as not looking; held highlights merge
* **Status**: Accepted
* **Context**: The design held highlights for cards on another dashboard.
* **Decision**: With the screen off (page hidden), every card counts as off-screen, and its highlights are held until it shows. Held changes merge per card (the newest wins per row) rather than keeping only the newest update.
* **Decided by**: orchestrator (Claude) during the C6 review.
* **Rationale** (Claude's): a wall kiosk sleeps overnight, which is the main off-screen case. Showing only the newest held change would hide earlier ones.
* **Source**: commit 0709ae6

### Audio unlocks on pointerup; badges clear on a tap, not on swipes
* **Status**: Accepted
* **Context**: The UI resumes the `AudioContext` on a gesture (insurance; Fully needs none), and a tap clears a card's badges.
* **Decision**: The unlock runs on `pointerup`, retried until the context runs. Badges clear only on a tap: down and up on the same card, under 10 px apart.
* **Decided by**: orchestrator (Claude) during the C6 review.
* **Rationale** (Claude's): Chromium doesn't treat `touchstart` as user activation. Clearing on any touch would clear badges on pager swipes.
* **Source**: commit 0709ae6

### Card highlights are a `::before` overlay
* **Status**: Accepted
* **Context**: A whole-card `tint` or `field` highlight needs a wash over the card.
* **Decision**: The card's wash is a `::before` overlay that fades by opacity, not a `background-color` on the card.
* **Decided by**: orchestrator (Claude) during C5.
* **Rationale** (Claude's): cards have themed `background` shorthands, which a `background-color` fade would replace. `::after` is already the tap ripple.
* **Source**: commit f65bf7e

### View-level `sort` on table and list cards; the Claude table newest first
* **Status**: Accepted
* **Context**: Tables and lists showed rows in source order; only the `merge` source could sort (`{by, desc}`).
* **Decision**: `table` and `list` cards take `options.sort`, with the same rules as `merge`'s `sort` (`spec/sort.md`). The Claude table is to sort by its `since` column, newest first (the live config change is the orchestrator's).
* **Decided by**: Shaun.
* **Rationale**: the ask: "yeah, can you add a view level sort option? :) and then let's sort the claude table by the "since" column with the newest updates at the top". Rationale beyond the ask: TBD.
* **Source**: feat/claude-status-cues (view sort)

### `as: "time"` is explicit, and an offset is required
* **Status**: Accepted
* **Context**: Timestamps such as `since` arrive as ISO-8601 strings with different UTC offsets (`2026-12-06T15:59:42-05:00`, `2026-12-06T22:31:08.308Z`).
* **Decision**: A sort key reads values as instants only with `"as": "time"`; otherwise strings compare as strings. Times are parsed by one strict pattern in both languages (not `fromisoformat` or `Date.parse`), with any length of fraction and `Z` accepted. A string without an offset is unparseable and sorts last.
* **Decided by**: orchestrator (Claude) while building the view sort.
* **Rationale** (Claude's): ISO strings with different offsets don't sort correctly as strings, and guessing which strings are times is fragile (a version number or an id can look like a date). Python 3.8's `fromisoformat` rejects `Z` and fractions that aren't 3 or 6 digits, and `Date.parse` accepts non-ISO text and reads an offset-less time as local time, so the two sides would disagree; one pattern gives one answer. Requiring the offset follows "No silent UTC": a wrong order that looks right is worse than putting the row last.
* **Source**: `spec/sort.md`; `spec/sort-vectors.json`

### A sort is a list of keys, for tie-breaks
* **Status**: Accepted
* **Context**: `sort` was one `{by, desc}` key.
* **Decision**: `sort` is one key or a list of keys; each later key breaks ties left by the ones before. The sort is stable, so full ties keep source order. The single-key form is unchanged.
* **Decided by**: orchestrator (Claude) while building the view sort.
* **Rationale** (Claude's): a list gives tie-breaks such as "needs-you first, then newest", which one key can't express. Stability keeps a source's own order as the last tie-break, so rows don't shuffle between renders.
* **Source**: `spec/sort.md`

### One sort implementation, shared by views and merge through vectors
* **Status**: Accepted
* **Context**: The merge sort was Python-only (`merge.py` `_sort`); a view sort runs in the browser.
* **Decision**: `app/sorting.py` and `app/ui/js/sorting.js` implement `spec/sort.md` and both pass `spec/sort-vectors.json`. `merge` uses the Python one. Two details of the old merge sort changed to make the rules one: objects and lists now sort last (they were compared as their Python `str()`), and non-finite numbers sort last.
* **Decided by**: orchestrator (Claude) while building the view sort.
* **Rationale** (Claude's): one set of rules tested in both languages means the view sort and the merge sort can't drift, the same as `expr`, `rules` and `template`. `str()` of an object has no JS equivalent, and ordering objects by their text was never meaningful.
* **Source**: `spec/sort.md`; `app/sorting.py`; `app/ui/js/sorting.js`

### A sorted view keeps each row's identity
* **Status**: Accepted
* **Context**: Gestures map a row's `data-item` back to the source value by index (`gestures.js` `itemFromElement`); `expand` and update cues key on `data-key`.
* **Decision**: A view sorts only its display order. `data-item` stays the row's index in the source value and `data-key` its own `id`/`key`/source index, so taps, `expand`, details and cues act on the touched row. A malformed `options.sort` is ignored (source order); card options aren't validated per view anywhere, so it isn't validated in config either. A `merge`'s `sort` is validated (`sort_errors`).
* **Decided by**: orchestrator (Claude) while building the view sort.
* **Rationale** (Claude's): keeping the source index in `data-item` leaves the gesture lookup and the cue diff (which keys rows by source index) unchanged, so nothing that maps a row back needs to know about sorting. Ignoring a bad view sort matches how views treat other bad options: the card still renders.
* **Source**: `app/ui/js/views/table.js`, `list.js`; `tests/js/views.test.mjs`; `tests/e2e/cues.mjs`

### A card's `focused` overlay gives it a different view while focused
* **Status**: Accepted
* **Context**: A card had one `view` and one set of `options`. Shaun wanted the Jira card compact on the dashboard and complete when focused: "in the card view, let's keep it a simplified table with: `{statusCategoryIcon} | <b>{key}</b> | {summary}`, BUT with overflow hidden so that the summary trails off into an ellipsis if the card isn't wide enough to display it. and no column headers. in the focused view, i'd want it to show the full/actual status, key, and full summary." He asked: "what support do we have for fairly different views in different modes? can we support 100% different views? would it require having any hidden elements ... do we support built-in entirely different views?" and then: "can we also add the last updated time in the expanded/focused view? :)"
* **Decision**: A card may have `focused: {view?, title?, options?, chips?, items?, style?}`. While it is focused, the card shown is the card deep-merged with it (objects merge recursively; lists and scalars replace; the same semantics as `app/config.py` `deep_merge`). `id`, `source`, `size`, `visible` and `cues` can't be overridden, and config validation rejects them or any other key inside `focused`. One helper, `effectiveCard(card, focused)` (`app/ui/js/focused.js`), memoised per card object, is used by the card render (body, title, chips, style), the row gesture rules, `expand` and the card sheet's title. The cues manager keeps reading the base card from `config.cards`.
* **Decided by**: orchestrator (Claude), in answer to Shaun's question; the compact and focused Jira layouts are Shaun's.
* **Rationale** (Claude's): cards already re-render their body when focus changes (focus is in the body's cache key), so swapping in a different effective card gives fully different views with no hidden DOM: only the shown view is in the page. The `source` stays fixed, so the data, the in-use reporting and the scheduler don't change on a focus toggle; `size`, `visible` and `cues` stay fixed so a focus can't move the card, hide it, or reset the update-cue baselines. Memoising per card object keeps the effective card's identity stable, so bodies don't re-render needlessly.
* **Source**: `app/ui/js/focused.js`, `app.js`, `gestures.js`, `actions.js`, `chrome.js`; `app/config.py` `_validate_focused`; `tests/js/focused.test.mjs`; `tests/e2e/table-focus.mjs`

### Table `icon` columns reuse the counters icon set
* **Status**: Accepted
* **Context**: The compact Jira table shows the status category as an icon (Shaun's `{statusCategoryIcon}`).
* **Decision**: A table column `type: "icon"` maps each value to an icon from `app/ui/js/icons.js` (`icons: {value: name}`, optional `colors` and `fallback`), with the raw value as the tooltip and accessible name. Three icons were added for status categories: `circle` (hollow), `circle-half` (half filled) and `circle-check`. Table columns also gained `header: false` (no header row), `strong`, `nowrap` and `ellipsis`.
* **Decided by**: orchestrator (Claude). `nowrap` was added by the implementing agent (Claude), after a screenshot showed Jira keys breaking at the dash in the focused table.
* **Rationale** (Claude's): one icon set keeps the line icons the same everywhere and follows the theme (`currentColor`), as the counters decision intended ("One shared module lets chips or menus use the same icons later instead of growing a second set"). The status-category icons are simple, original 24×24 strokes; `circle-check` is a check in a hollow circle rather than a knocked-out disc, because an SVG presentation attribute can't take a theme variable for the knock-out colour. The ellipsis column uses the `max-width: 0; width: 100%` table trick, so it needs no `table-layout: fixed` and the other columns still shrink to their content.
* **Source**: `app/ui/js/views/table.js`, `app/ui/js/icons.js`, `app/ui/css/base.css`; `tests/js/views.test.mjs`; `tests/e2e/table-focus.mjs`

### The Jira plugin normalises `updated` to a `±hh:mm` offset
* **Status**: Accepted
* **Context**: Jira Cloud returns times like `2026-12-06T10:15:30.123-0500`. Shaun asked for the last-updated time in the focused view.
* **Decision**: `jira-search` requests `updated` and returns it with a colon in the offset (`2026-12-06T10:15:30.123-05:00`), alongside `category` (`statusCategory.key`) and `category_name` (`statusCategory.name`). Values already in that form, or ending in `Z`, pass through.
* **Decided by**: orchestrator (Claude).
* **Rationale** (Claude's): ISO-8601's extended form (`±hh:mm`) is what browsers reliably parse; `-0500` is outside the format `Date.parse` is specified to accept, so a table's `ago` column could show nothing on some engines. deckwall's own time sort accepts both (`spec/sort.md`), but normalising at the source makes every consumer (views, templates, other clients) see one form.
* **Source**: `examples/satellite-work/plugins/jira.py`; `tests/test_work_plugins.py`; `spec/sort-vectors.json`

### Unread: a generic `sources` shape, rendered by generic views (counters `each`, `stack`)
* **Status**: Accepted
* **Context**: The Unread card showed two fixed counters (`{{data.teams.count}}`, `{{data.mail.count}}`). The `m365-unread` plugin already returned names, snippets, times and links per channel, kept in reach of card JSON at Shaun's request ("let's make that data accessible so that in the future we need only modify the card json", in "Outlook and Teams unread counters via the o365 CLI's sign-in"). The card `focused` overlay could already swap in a different view.
* **Decision**:
  - Plugins that report several channels return `sources: [{id, label, icon, count, items: [{id, at, from, context, kind, text, url}]}]`, a convention documented in `docs/satellites.md` for any plugin, not m365 only. `m365-unread` emits one source per channel (Teams chats `{teams, "Chats", chat}`, then Focused-inbox mail `{mail, "Emails", mail}`), honouring `what`, `ignore` and `max`, and keeps its old `teams` / `mail` / `items` keys.
  - The compact view stays `counters`, now with `each: "data.sources"` (one tile per element; the default tile reads `icon`, `count`, `label`). The focused view is a new generic `stack` view: one section per element, a markdown header (`**{{item.label}}** ∙ {{item.count}}`) over a child view (a headerless table of the element's `items`), with an optional rule between sections and an `empty` text.
  - Rows inside a section resolve for gestures through a `data-scope` path on the section body (`data.sources.1.items`, `gestures.js scopeData`), so `items.on` and `items.detail` act on the touched row of the right section. The counters `each` grid carries one too, so a tapped tile's `item` is its source.
  - One level of nesting only: a `stack` section can't hold a `stack`.
* **Decided by**: Shaun (a focused view substantially different from the counters: one section per channel with its count, a headerless table of timestamp, sender/chat name and content, rules between sections; any number of sources, each supplying all the data both views use, in a generic, extensible format); orchestrator (Claude) for the field names, `counters.each`, the `stack` view and its `data-scope` gesture resolution.
* **Rationale**: Shaun: "in the expanded view, have it instead show a substantially different view which, instead of simple counters it instead shows something more like:
  ```
  <b>Chats</b> &#8729; {unreadChatCount}

  [[insert headerless table with columns for Timestamp, From / Chat name (whether 1:1, group, teams meeting, etc...), and content]]

  <hr />

  <b>Emails</b> &#8729; {unreadEmailCount}

  [[ditto]]
  ```" and "well, ideally, the unread plugin supports any arbitrary number of sources. the "2 sections" shouldn't be hardcoded, each source should supply all of the data used in both views in some generic, extensible format".
  Claude's: with the data generic and the views repeating over it, a new channel (a plugin adding Jira mentions, say) is a new element in `sources` and shows up as a tile and a section with no card change. `stack` and `counters.each` are generic views rather than an Unread-specific one, so any list-of-groups data can use them; the header goes through the safe markdown renderer, so Shaun's bold-label-dot-count layout needs no HTML. Encoding the section's data path in the DOM (`data-scope`), like `data-item` already is, keeps gesture resolution view-agnostic: `gestures.js` needs no knowledge of `stack`. One level of nesting covers the need without growing a layout engine.
* **Source**: `examples/satellite-work/plugins/m365.py`, `app/ui/js/views/stack.js`, `app/ui/js/views/counters.js`, `app/ui/js/gestures.js`; `tests/test_m365_plugin.py`, `tests/js/stack.test.mjs`, `tests/e2e/unread.mjs`; `docs/satellites.md` ("The `sources` convention"), `docs/config.md`

### `sources` item fields for chats and mail
* **Status**: Accepted
* **Context**: Shaun asked for "From / Chat name (whether 1:1, group, teams meeting, etc...)". Teams message bodies are HTML; Graph times end in `Z`, sometimes with seven fractional digits.
* **Decision**:
  - `context` is a chat's topic, else the other members' names; it is **empty for a 1:1 chat**, whose sender is its whole context. For mail it is the subject.
  - `kind` passes Graph's `chatType` through (`oneOnOne`, `group`, `meeting`), else `chat`; mail is `email`; `channel` is reserved. The recommended card maps kinds to icons (`user`, `users`, `video`, `hash`, `mail`; four icons added).
  - `text` is HTML stripped with `html.parser` (block tags and `<br>` become spaces, `<script>`/`<style>` content dropped, Teams' `<emoji alt>` kept as its alt, entities decoded), whitespace collapsed, cut at 200 characters with `…`. A `text`-typed body and mail's `bodyPreview` are plain text and only have their whitespace collapsed. The old `preview` fields use the same stripping.
  - `at` gets `Z` appended when Graph omits an offset. `from` falls back to the message's `from.user.displayName` when the sender isn't in the member list. No extra Graph requests or `$select` fields are needed beyond mail's `id`.
* **Decided by**: orchestrator (Claude).
* **Rationale** (Claude's): with the sender and the chat name in one cell, a 1:1 chat would otherwise read "Ada Lovelace / Ada Lovelace"; an empty `context` lets the view show the name once while the kind icon still says it's a 1:1. A real HTML parser handles attributes containing `>`, entities and script content that the old `<[^>]*>` regex got wrong, and plain-text bodies aren't parsed at all, so a literal `a <b> c` survives. Appending `Z` follows "No silent UTC" in reverse: Graph documents these times as UTC, so `Z` states a known offset rather than guessing one, and the `ago` column and `as: "time"` sort require an offset.
* **Source**: `examples/satellite-work/plugins/m365.py`; `tests/test_m365_plugin.py`; `app/ui/js/icons.js`

### Table `sub` and `lines` columns; the Unread message column wraps to 3 lines
* **Status**: Accepted
* **Context**: The focused Unread table needs a sender with its chat name or subject, and a message preview of up to 200 characters, on the K88's 601-CSS-px-wide focused card.
* **Decision**: A table column may take `sub: "<key>"` (that key's value as a muted, smaller second line under the cell's own; nothing when empty) and `lines: n` (the cell wraps but is clamped at `n` lines with `…`, the full text as its tooltip; `-webkit-line-clamp` on an inner div). The recommended Unread columns are time (`ago`, `nowrap`), kind (`icon`), sender (`strong`, `sub: "context"`) and text (`lines: 3`), in Shaun's order: timestamp, from / chat name, content.
* **Decided by**: orchestrator (Claude).
* **Rationale** (Claude's): two separate columns for sender and chat name would leave less than half the width for the message on a portrait tablet, and repeat the sender for 1:1 chats; a second line keeps "who" and "where" together, the way chat apps list conversations. For the content, one ellipsized line fits only about 45 characters at that width, too little to read a message; full wrapping lets one long mail push the next section off-screen. Three lines (about 130 characters) show most chat messages whole and keep every row a predictable height. Both options are generic table features, not Unread-specific.
* **Source**: `app/ui/js/views/table.js`, `app/ui/css/base.css`; `tests/js/views.test.mjs`; `tests/e2e/unread.mjs`

### `previews: false` keeps message text off the tablet
* **Status**: Accepted
* **Context**: Source values go to whatever node polls them; the tablet serves them on its open-LAN API (see "A home node without a PIN is open to the LAN"), as with the Claude sessions' `last_text`.
* **Decision**: `m365-unread` takes `previews` (default `true`); `false` leaves out `text` in `sources` items and `preview` in the old items. Counts, senders, subjects and links still go.
* **Decided by**: orchestrator (Claude), as asked in the task brief.
* **Rationale** (Claude's): message previews are the most sensitive part of the data, and the default only makes sense on a trusted LAN; an off switch mirrors `claude-sessions`' `last_message: false`, so the same privacy trade-off has the same kind of knob.
* **Source**: `examples/satellite-work/plugins/m365.py`; `tests/test_m365_plugin.py`; `docs/satellites.md`

### Card `focus`: `expand`, `magnify` or `false`
* **Status**: Accepted
* **Context**: Item 6 of the 2026-12-06 list in `docs/STATUS.md`. Shaun: "fixing some of the cards to not maximize if there is no benefit / adding a thing so that maximized cards zoom (e.g.: tapping on the world clock right now just fills the whole screen with a lot of dead space and a tiny clock; wouldn't be so bad if the clock zoomed in)". Focus expanded every card to the focus box and its view laid out again; clocks, bignums and small templates kept their size in a much bigger box.
* **Decision**:
  - A per-card `focus`: `"expand"` (default, the old behaviour), `"magnify"` or `false`. Validated in `app/config.py`; not overridable in the `focused` overlay.
  - `magnify` scales the card itself, like a picture: it keeps its grid size and layout and gets the largest `scale` that fits the focus box, centred. Asked "how should it grow?", Shaun picked **magnify** over **re-layout bigger** (each view re-sizing its content to the box).
  - The focus box is measured, not computed: `magnify.js` reads the card's computed size as an expanded focus and as a grid card, in one task, so `settings.focus.mode` and `focus.margin` apply unchanged. Size, `scale` and a compensated `border-radius` are set inline; the measure runs in a microtask after the grid's render and again when the viewport or the card's placement changes.
  - `false` is enforced in the `focus` action, so the global tap rule stays as it is.
* **Decided by**: Shaun (magnify over re-layout; the three values and the live card split as proposed); the mechanics are the orchestrator's (Claude's), and the e2e subagent's two fixes.
* **Rationale**: user rationale TBD (he picked the recommended option without giving a reason). Claude's, for recommending magnify: it works for every view with no per-view code (template cards are free-form HTML that can't be resized for them) and costs one GPU transform on the Adreno 405. Per the "ask → config" rule, the choice is a per-card setting rather than a hardcoded list. Measuring rather than computing the box keeps one source of truth for its geometry (`base.css` and `focusCss`). Computed sizes rather than `getBoundingClientRect`, because the focus-in animation starts at `scale(0.96)` and a rect includes it (the e2e caught cards 4% short of the box). The microtask defers the measure until every card has its new placement after a rotation (cards placed later could otherwise overflow into implicit tracks and squeeze this one).
* **Review fixes** (decided by: orchestrator (Claude), from code review). Claude's rationale, one per fix:
  - The measured values live in `el.__dwMagnify` and are written again on every `on` render, and `card.js` turns magnify off *before* `applyStyle`: both write inline properties on the card, so magnify must win while magnified and the card's own `style` must be what is left after an unfocus.
  - `resetCard` turns magnify off: a render that throws after the `focused` toggle would otherwise leave an error card scaled up.
  - A re-measure (rotation) sets inline `animation: none` for the rest of the focus: toggling `focused` to measure restarts `m3-focus-in`, which flashes the card at 0.6 opacity; the first measure keeps the animation.
  - The deferred measure and its frame retries also require `el.isConnected`, so a disposed card (the pager's peek) isn't measured or retried.
  - The card sheet hides "Focus" for a `focus: false` card (it would do nothing); an explicit `screen.focus` still focuses it, and "Unfocus" is still offered then.
  - The dashboard pager reads `store.focusedId()` (local `ui.focus`, else `screen.focus`), so a server focus also turns paging off, as a local one does.
  - `disposePeek` iterates a copy of `peek.children`: the live collection skipped every other card as `disposeCard` removed them.
* **Source**: `docs/plans/2026-12-06-focus-magnify-and-overflow-fade-design.md` §1; `app/ui/js/magnify.js`, `card.js`, `actions.js`, `app.js`, `chrome.js`, `store.js`, `app/ui/css/base.css`, `app/config.py`; `tests/js/magnify.test.mjs`, `tests/js/card-magnify.test.mjs`, `tests/js/chrome.test.mjs`, `tests/js/store.test.mjs`, `tests/js/actions.test.mjs`, `tests/test_config.py`, `tests/e2e/magnify.mjs`

### Overflow fade: a mask at the bottom of a card with more to scroll
* **Status**: Accepted
* **Context**: Item 7 of the 2026-12-06 list in `docs/STATUS.md`. Card bodies scroll (`overflow: auto`) with nothing showing there is more below. The K88 runs WebView 106 on an Adreno 405, which draws 3-stop gradients wrong; Chromium 106 has no scroll-driven animations, `:has()` is off-limits in critical paths, and unprefixed `mask-image` only arrived in Chromium 120.
* **Decision**:
  - A helper (`app/ui/js/overflow.js`) watches a scroller and toggles the class `fade-bottom` while `scrollHeight - clientHeight - scrollTop > 1`. It re-checks when the scroller or one of its direct children is resized (`ResizeObserver`), on scroll (passive, at most once per animation frame) and after each body render (which re-observes the current children).
  - `card.js` applies it to every `.card-body`, once per frame, and releases it in `disposeCard`/`resetCard`; `logtail` applies it to its own `<pre>`, which scrolls itself, and releases it in its `destroy`.
  - CSS: `-webkit-mask-image` (and the unprefixed `mask-image`) `linear-gradient(to bottom, #000 calc(100% - var(--fade-size)), transparent)`: exactly 2 stops.
  - A theme variable `--fade-size` (default `2em`; `0` turns the fade off), registered in `spec/registry.json`.
* **Decided by**: Shaun approved the orchestrator's (Claude's) design (mask, 2 stops, `-webkit-` prefix, JS overflow detection, `--fade-size`).
* **Rationale**: Shaun: "can you add one more todo for adding a fade at the bottom of containers where there is overflow content to be shown?" User rationale for the design: TBD.
  Claude's: a mask works on every card style, glass over photos included, unlike an overlay gradient, which must match the card background. The detection is in JS because Chromium 106 has no scroll-driven animations or `:has()`. Observing the direct children as well as the scroller catches rows added to a list or table whose scroller keeps its size, without a MutationObserver.
* **Source**: `docs/plans/2026-12-06-focus-magnify-and-overflow-fade-design.md` §2; `app/ui/js/overflow.js`, `app/ui/js/card.js`, `app/ui/js/views/logtail.js`, `app/ui/css/base.css`, `spec/registry.json`; `tests/js/overflow.test.mjs`, `tests/js/card-overflow.test.mjs`, `tests/e2e/overflow-fade.mjs`; `docs/config.md` ("Overflow fade")

### Cards are spaced by margins, not grid gaps; layout edit snaps to the real tracks
* **Status**: Accepted
* **Context**: Shaun, 2026-12-07: "when dropping a card, i usually have to hover a few pixels above where i actually want it to land. there's something off in how it's calculating the hover vs drop position OR in how it's displaying where a dragged card is \"at\"." / "esp with the grid sized increased to much larger (i increased it to 32x128 in portrait for work), i ran into extra issues: card sort of having a seizure sometimes when resizing -- the dragged edge will sometimes jump sporadically between a couple of wildly different sizes / sometimes a dropped menu/card will just... disappear, even though it's still in the JSON. a refresh does not fix it". His `work` dashboard's portrait layout is `[32, 128]` on the K88's 601×961 CSS viewport with `--gap: 10px`. A probe on Chromium 106 showed every row track computing to 0 px: 127 row gaps × 10 px = 1270 px is more than the 941 px content box, so `minmax(0, 1fr)` rows get nothing and each row advances by the gap alone. A card at row 110 was drawn at y = 1100, below the screen (`#grid` is `overflow: hidden`). The editor's `cellAt` assumed the gap-based pitch (7.43 px there) while the real one was 10 px, so a drop landed further down than the finger, the more so lower on the screen. On every grid, the move anchor was half a *column* in from the card's corner (for rows too, gaps ignored) plus `cellAt`'s half-gap bias, and nothing showed where the card would land. A resize whose new size overlapped a neighbour re-applied the start size, so finger jitter at a neighbour's edge flipped between the two.
* **Decision**:
  - `--gap` is the space between cards, made of margins: `#grid` and `#peek` have `gap: 0` and `padding: calc(var(--gap) / 2)`, and their cards `margin: calc(var(--gap) / 2)` (at class specificity through `:where()`, so `.card.focused` (`margin: 0`) and the bare rules win). Autoflow rows are `minmax(calc(var(--auto-row) + var(--gap)), 1fr)`, so a card's minimum height stays `--auto-row`. A card spanning k of n tracks is k(W − g)/n − g wide at g + c(W − g)/n either way, so every layout whose gaps fit is pixel-identical (e2e: ≤ 0.012 px at 1280×800 and 961×601 on `[20, 12]`; a probe of the demo's fixed, autoflow and bare dashboards on both builds: ≤ 0.01 px, same scroll height).
  - The editor uses the real tracks: the pitch is (size − 2 × padding) / tracks, with no gap term (`editlayout.js` `cellAt`, `layoutFromRects`, which now subtracts the card margin). A move snaps the dragged card's top-left (its margin box) to the **nearest** track boundary, clamped so the card stays inside the grid (`snapCorner`).
  - While ✥ is dragged, a dashed outline (`.edit-snap`, chrome) shows the place the card will drop into, red when the drop would be refused.
  - A resize clamps instead of reverting: past a neighbour or the grid's edge, the edge stops at the largest valid size (`resizeClamped`).
  - A resize in progress re-applies its placement after the app re-renders the grid (`editMode.reapply()` from `renderAll`). Any config or screen event re-rendered the whole grid from the stored layout, which snapped a card mid-resize back to its start size until the next move: found by the e2e, a second cause of the "seizure" on a live dashboard. Outside a resize, `reapply()` re-applies the edited layout (`state.place`, grid template included) whenever edit mode is on: an autoflow dashboard's frozen layout exists only in the editor until its first save, and the re-render restored autoflow, shifting a card mid-move under the finger (review finding, orchestrator). A failed save restores `state.place` as well as the store, so the unsaved layout can't come back. After a rotation (`store.context().orientation` no longer the edited one), `reapply()` leaves edit mode instead of applying the other orientation's grid.
  - Bare autoflow rows stay `minmax(var(--auto-row), 1fr)` (`#grid.bare.autoflow`, `#peek.bare.autoflow`): bare cards have no margins, so the `+ var(--gap)` would have made them a gap taller than on `main` (review finding).
  - The editor's card margin is the grid's padding (equal by construction, both 0 when bare), not a card's computed margin, which an inline style could skew; a drag measures the grid box once, at its start, not twice per pointermove (each a forced style recalc on the K88).
  - Shaun's existing portrait layout is left as it is: asked whether to rescale it, he said "Leave it".
* **Decided by**: orchestrator (Claude), approved by Shaun as proposed.
* **Rationale**: user rationale TBD. Claude's: CSS grid gaps are per track, so a fine grid's gaps alone can overflow the screen and its rows collapse to 0 px (the probe above); margins scale with the number of *cards*, not tracks, and give identical geometry for every layout that already fit, so nothing else moves. With gap-free tracks the editor's geometry is exact and simple (one pitch per axis), which removes the drift between the finger and the drop; nearest-boundary snapping plus a preview makes the landing place visible instead of inferred. Clamping keeps the edge monotonic under jitter, where reverting made it jump by the whole drag.
* **Source**: `app/ui/css/base.css` (`#grid`, `#peek`, `.card.focused`, bare), `app/ui/css/chrome.css` (`.edit-snap`), `app/ui/js/editlayout.js`, `app/ui/js/editmode.js`, `app/ui/js/app.js`; `tests/js/editlayout.test.mjs`, `tests/js/editmode.test.mjs`, `tests/e2e/edit-layout.mjs`; `docs/config.md` ("Dashboards")

### Long-press then drag moves a card; the edit tools stay on-screen for a top-row card
* **Status**: Accepted
* **Context**: Shaun, 2026-12-07: "it would be nice if i could long hold and instantly start dragging, not long hold, then grab/drag the move/drag icon at the top". Before this, a long-press entered edit mode and the finger had to lift and grab ✥ to move the card. Separately, a top-row card's ✥ / ⋯ tools sat above its frame, partly off the top of the screen.
* **Decision**:
  - A long-press whose finger is still down hands that pointer to edit mode. The recogniser's gestures carry `pointerId`, and a long-press fired by the timer (finger down) carries `held: true`; `ctx.gesture` gets `pointerId`, `x`, `y` and `held`. The `{"edit": "card"}` action passes `{pointerId, x, y}` to `edit.enter` only for such a long-press; other gestures and actions are unchanged.
  - Once that finger has moved `TAP_SLOP_PX` (10 px) from where it was when the long-press fired (the gesture's `cx`, `cy`; not where it landed, since it may drift up to 9.9 px during the hold, and on a 7.4 px row 1 px of jitter would then move the card a row: review finding, orchestrator), the card follows it exactly as a ✥ drag does, anchored at that same point (one shared `beginMove`; `moveDrop` in `editlayout.js`), with the snap preview, the same `movePlace` / collision rules and `save`. On release the card drops and edit mode stays open. Lifted without moving, it is plain edit mode. ✥ works as before.
  - The handed-over pointer is followed by document-level listeners, removed on drop, cancel or exit. A non-passive `touchmove` listener on `#grid`, installed once and gated by a flag, calls `preventDefault()` during that drag, for the K88 WebView's mid-drag `pointercancel` (see the 2026-12-04 follow-up above).
  - While a long-press's pointer is held, its stroke is not also a circle or part of a two-finger swipe (`gestures.js` `heldPointer`), and it draws no circle sparkle trail or burst (`bindCircle`'s `paused`).
  - A move drag ended by `pointercancel` drops nothing (it used to save the last preview).
  - A frame whose top is within 24 px of the viewport's top gets its tools just inside its top edge (`.edit-frame.tools-inside`).
* **Decided by**: Shaun (the ask); orchestrator (Claude) for the mechanics: the handoff, the slop, edit mode staying open after the drop, the cancel behaviour and the in-frame tools.
* **Rationale**: user rationale TBD. Claude's: handing the live pointer to the existing move drag gives the long-press-and-drag Shaun asked for without a second drag implementation, and the slop keeps a still long-press meaning "edit mode" as before. Leaving edit mode open after the drop lets a move be followed by a resize without another long-press.
* **Known cost**: the non-passive `touchmove` listener on `#grid` is always installed (Chromium picks a touch sequence's blocking listeners when it starts, so it can't be added mid-gesture), and it only calls `preventDefault()` during a handoff. Every scroll that starts on the grid (an autoflow dashboard, a scrolling card body) therefore waits for the main thread to run it before the compositor may scroll, even when edit mode is off. Not measured yet: check scroll-start latency by hand on the K88.
* **Source**: `app/ui/js/gestures.js`, `app/ui/js/actions.js`, `app/ui/js/app.js`, `app/ui/js/editmode.js`, `app/ui/js/editlayout.js` (`moveDrop`), `app/ui/js/circle.js` (`paused`), `app/ui/css/chrome.css` (`.tools-inside`); `tests/js/gestures.test.mjs`, `tests/js/actions.test.mjs`, `tests/js/editlayout.test.mjs`, `tests/js/editmode.test.mjs`, `tests/js/circle.test.mjs`, `tests/e2e/edit-layout.mjs`

### Claude status: three observable states (parent working, subagents working, idle)
* **Status**: Accepted (supersedes `needs-you` in "Claude-sessions status, merge, and update cues (2026-12-06)"). Amended 2026-12-07: a `needs-you` flag over these states, for questions and permission prompts only, and `needs_you` back in the plugin's output; see "Claude status: a needs-you flag for questions and permission prompts".
* **Context**: Shaun, 2026-12-07: "can we have two indicators for "working"? one to indicate "the parent session is doing stuff" and one to indicate "there are subagents doing stuff" for claude-status, ofc". Asked what to show for a parent whose turn has ended while its subagents still run: "\"needs you\" would be misleading. the parent *could* have asked a question (although less likely). i would avoid using that framing since we can't know unless we ask each session to emit something that indicates (in a parseable way) that they need something, and i don't feel like doing that right now lol. i only want what we can observe -- parent working, subagents working, or fully idle. if parent + subagents are working, then show parent working."
  Hook facts, verified live on Claude Code 2.1.319 (a `claude -p` probe logging each hook's stdin): hooks fired inside a subagent carry the **parent's** `session_id` plus `agent_id` and `agent_type`; in the main session `agent_id` is absent. So until this change a subagent's `PostToolUse` set the parent's marker to `working`. `SubagentStart` and `SubagentStop` fire per subagent with the parent's `session_id` and the subagent's `agent_id`; `SubagentStop` also carries the parent's `background_tasks`. The main session's `Stop` carries `background_tasks[]` (`{id, type, status, description, command?, agent_type?, ...}`: tasks still running in the background); it was `[]` with a foreground subagent. Nested subagents fire the same hooks. The `type` of a background subagent's entry was not observed.
* **Decision**:
  - The marker's `state=` is `working` (the parent is mid-turn), `subagents` (the parent's turn ended, subagents it started still run) or `idle`; `needs-you` is gone. The parent wins: parent working with subagents running is `working`. The marker also has `agents=`, the running subagents' `agent_id`s.
  - Hooks (dotfiles `session-live.sh state <event>`): `UserPromptSubmit` and `PostToolUse` → `working`, ignored when the payload has `agent_id`; `SubagentStart` → add the id, `idle` → `subagents`; `SubagentStop` → remove it, `subagents` with none left → `idle`; `Stop` and `Notification` → `subagents` if any are running, else `idle` (ignored with `agent_id`). `Stop` clears `agents=` when its `background_tasks` lists no running agent task (stale ids from a crash); it never adds ids. The old `state needs-you` argument still works, as `stop`.
  - The `claude-sessions` plugin returns `{total, working, subagents, idle, host, items}`; rows have `state`, `agents` (a count) and `status` `running` / `background` / `idle`. Legacy `needs-you`, missing and unknown states read as `idle`. Rows sort by most recent `since`; the needs-you-first sort is gone.
  - The table view's `status` column has a new kind, `background` (`background`, `backgrounded`, `delegated`, `subagents`): a dotted ring spinning at a third of `busy`'s speed. `idle` joins the `off` words (–).
* **Decided by**: Shaun: the three observable states and "parent wins". Orchestrator (Claude): the hook events, the `agents=` list, the `background` status word. Implementer (Claude, a subagent): the remaining mechanics listed under the rationale.
* **Rationale**: Shaun's: "we can't know unless we ask each session to emit something that indicates (in a parseable way) that they need something, and i don't feel like doing that right now lol. i only want what we can observe". Claude's, for the mechanics:
  - `needs_you` is dropped from the plugin's output, not kept at 0: a constant 0 would let a card's "need you" chip or cue silently never fire, while a missing key makes the card config's staleness obvious when it is updated. The merge source sums whatever numeric keys exist, so it needs no change.
  - A subagent's `PostToolUse` doesn't add its id to `agents=`: `SubagentStart` already does, and an id added there with no matching `SubagentStart` (say, a settings.json without the new hooks) would never be removed until a `Stop` reconcile.
  - Parsing `background_tasks` is liberal because its `type` for an agent is unverified: an entry is a running subagent when its `status` isn't a finished word (`completed`, `failed`, `killed`, ...) and its `type` mentions `agent`, it has an `agent_type`, or its `id` is one of ours. When `Stop` has no `background_tasks` key (an older Claude Code), nothing is reconciled.
  - A `/compact` re-entry (`SessionStart` for the same process) keeps `state=` and `agents=`: auto-compact runs mid-turn and leaves background subagents running. (`/clear` is believed to start a new `session_id`, and so a new marker; not checked live.) A stale id left behind is cleared by the next `Stop`.
  - The read-modify-write runs under `flock` on the live dir, because subagent hooks run concurrently with the parent's (a test with 16 concurrent `SubagentStart`s lost all but 2 or 3 ids without it). Without `flock` (Git Bash) it is last-writer-wins. Calls that change nothing take no lock and don't rewrite the file.
  - `idle` renders as `off`'s quiet – rather than a new glyph: an idle session is "nothing happening here", which is what – already means for skipped or cancelled work.
  - The `background` spinner differs from `busy` by shape (dotted) and pace (2.7 s per turn) rather than colour alone, and animates only `transform`, for the K88's Adreno 405. No new CSS variable, so no registry entry.
* **Source**: dotfiles `packages/claude/.claude/hooks/session-live.sh` (+ `session-live.test.sh`); `examples/satellite-work/plugins/claude_sessions.py`, `tests/test_claude_sessions_plugin.py`; `app/ui/js/views/table.js`, `app/ui/css/base.css`, `tests/js/views.test.mjs`; `docs/satellites.md`, `docs/config.md`

### Background work is a pulsing two-squares mark; the busy spinner is calmer and themable
* **Status**: Accepted
* **Context**: The `background` status kind (a Claude session's subagents) was a slower dotted spinner, too close to `busy`'s. Asked whether the two differ only by speed, Shaun: "yeah, i think a different glyph entirely. i can dig the one you proposed :) i might have it pulse some color? and honestly, i might do that for the parent agent. or at least slow down the current \"parent is working\" indicator. its speed gives me anxiety xD"
* **Decision**: `background` draws two overlapping accent squares (like U+29C9 ⧉, in CSS) fading between full and 30% opacity every `--pulse-duration` (1.6s). `busy` keeps its ring but turns once per `--spin-duration`, default 2s (was 0.9s). Both are registered advanced theme variables (Motion).
* **Decided by**: Shaun (a different glyph, a colour pulse, a slower spinner); the drawing and the defaults are the orchestrator's (Claude's).
* **Rationale**: Shaun's, quoted above (the old spinner's speed "gives me anxiety"). Claude's: the glyph is drawn in CSS because Android 6's fonts lack U+29C9 (other symbols already show as empty boxes on the K88); the pulse animates opacity only, so it stays on the compositor; the speeds are theme variables per the "ask → config" rule, so either can be tuned without code.
* **Source**: `app/ui/css/base.css` (`.view-table .status.busy`, `.status.background`, `:root`); `spec/registry.json`; `app/ui/js/views/table.js` (comment)

### Unread: a ✓ column marks a message read; no rule under a table's last row
* **Status**: Accepted
* **Context**: Shaun, 2026-12-07, on the focused Unread card: "on the unread full/focused view, it'd be nice to have a little left-most (or right-most?) column where i can mark a message as read :)" and "can we skip the border-bottom on the last row of the table? since we're using an `<hr />` to separate the sections, the last border-bottom on the last row in the table kinda doubles up against the `<hr />` between sections". The signed-in o365 token already has `Mail.ReadWrite` and `Chat.ReadWrite`.
* **Decision**:
  - The `m365-unread` plugin gets a `mark-read` action, `{id, kind}` → `{id, kind, read: true}`: `email` is `PATCH /me/messages/{id}` `{"isRead": true}`; a chat kind is `POST /chats/{id}/markChatReadForUser` with `{user: {id: <me>, tenantId}}`, the tenant from the o365 config when it is a GUID, else from `GET /organization` (cached). `kind` must be a known kind and `id` must look like Graph's id for it (a chat `19:<id>@<domain>`, a message id URL-safe base64, at most 512 characters), checked before any request.
  - A generic table column type, `action` (`{type: "action", icon?, label, do}`): a `<button>` in each row. A tap on it runs the column's `do` with the row's context, instead of the row's rules; the hit-test is in `gestures.js` (`columnAction`), and the table keeps the column specs on its element (`__colActions`), so it works the same inside a `stack` section. The row is dimmed (`pending`) while the action runs, stays dimmed after a success until new data re-renders it, and is undimmed after a failure, which toasts as before. For this, `actions.run` takes `failFast`: a failure still toasts, but the rest of an action list is skipped and `run` rejects.
  - The ✓ is the **left-most** column of the Unread table.
  - No table draws a bottom rule under its last row (`.view-table tbody > tr:last-child > td`); an expanded last row's detail ends the table without one too.
* **Decided by**: Shaun: the ✓ column, left-most (as recommended), and dropping the last row's rule. Orchestrator (Claude): the action's shape and the generic `action` column, the dimming and the long-press behaviour; implementer (Claude, a subagent): the mechanics below.
* **Rationale**: user rationale TBD for the ✓ column and its side. For the border, Shaun's: "since we're using an `<hr />` to separate the sections, the last border-bottom on the last row in the table kinda doubles up against the `<hr />` between sections". Claude's, for the mechanics:
  - A generic column type, not an Unread-specific view: any table over a source with an action (a checklist's done, a Jira transition) can use the same button, and the m365 plugin stays the only Microsoft-specific code.
  - Left-most: it sits away from the message text, which a tap opens, so a mis-aimed tap on the ✓ side doesn't open the chat and a mis-aimed tap on the text doesn't mark it read; the time column next to it is narrow, so the ✓ stays visible on a portrait tablet.
  - The specs stay on the table element rather than being looked up again from the card config, because the table already holds the exact options it rendered (a `stack` section's, a `focused` overlay's); a second lookup would have to repeat `effectiveCard` and the stack's `section.options` and could disagree with what is on screen.
  - Only a tap belongs to the button. A long-press or a swipe that starts on it is the row's (and the card's), so the button never makes the row harder to scroll, long-press or swipe; a long-press on a ✓ has nothing natural to do.
  - The row stays dimmed after a success rather than being hidden: the source refresh that follows every action (the server waits up to 5 s for it) removes the row when Graph agrees, and if Graph still lists it the row comes back, which is the truth. Undimming on failure, with the existing toast, shows nothing happened.
  - `failFast` keeps one failure path (the existing toast) and stops an action list at a failed step, so a list such as `[mark-read, refresh]` doesn't carry on after a failure.
  - No `refresh` in the card's `do`: the API route already refreshes the source after an action, on the home node (which re-runs it on the satellite), so a second one would only re-poll Graph.
  - Ids are validated against Graph's own character sets, and percent-encoded anyway, so a crafted id can't reach another Graph path (`../`, `?`, `/`).
  - An empty 2xx (Graph's 204) counts as success, like the Jira transition.
* **Source**: `examples/satellite-work/plugins/m365.py`, `tests/test_m365_plugin.py`; `app/ui/js/views/table.js`, `app/ui/js/gestures.js`, `app/ui/js/actions.js`, `app/ui/css/base.css`; `tests/js/views.test.mjs`, `tests/js/gestures.test.mjs`, `tests/js/actions.test.mjs`, `tests/e2e/unread.mjs`; `docs/config.md`, `docs/satellites.md`

### Claude status: a needs-you flag for questions and permission prompts
* **Status**: Accepted (amends "Claude status: three observable states")
* **Context**: Shaun, 2026-12-07: "ooh, we do actually maybe want an exclamation mark "needs you" sort of indicator when there is a question (via AskUserQuestion) or a permission prompt :3". Earlier the same day he had dropped "needs you" because "we can't know unless we ask each session to emit something that indicates (in a parseable way) that they need something ... i only want what we can observe". A question and a permission prompt are observable: `PreToolUse` fires for `AskUserQuestion` before the tool shows the question, and `Notification` fires with `permission_prompt` (and `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`). `AskUserQuestion` is always removed from subagents, so a question only ever comes from the main session.
* **Decision**:
  - A flag over the state, not a fourth state: the marker gains `needs=<origins>`, a comma-separated set of who is waiting (`main`, or a subagent's `agent_id`). While it is non-empty the shown state is `needs-you`; `state=` is still maintained underneath, so clearing the flag reveals the right state.
  - Set (`session-live.sh state needs-you`, which until now was a legacy alias of `stop`): `PreToolUse` matcher `AskUserQuestion`, and `Notification` matcher `permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input`. Origin = the payload's `agent_id`, else `main`. `idle_prompt` moves to `state stop`: it means "stopped", not "asking".
  - Clear: an origin's next `working` event (the main session's `PostToolUse` clears `main`; a subagent's `PostToolUse` clears its own id and still leaves `state=` alone), `Stop` (clears `main`), `SubagentStop` (clears that agent), and `UserPromptSubmit` (clears every origin).
  - `state_at` is when the shown state last changed: setting or clearing the flag moves it; a change of `state=` while the flag is set does not. There is no separate `needs_at=`.
  - The `claude-sessions` plugin: a row's `state` is `needs-you` while `needs=` is non-empty (else the underlying state), with `status` `warn` (the table's amber `!`); totals `{total, working, subagents, idle, needs_you, host, items}`, a flagged row counting only in `needs_you`; `agents` unchanged; the sort unchanged (most recent `since` first). A legacy `state=needs-you` marker still reads as `idle`.
  - Known limit: Claude Code has no "permission granted" hook, so after an approval the flag stays until that tool's `PostToolUse` (or the next `Stop`).
* **Decided by**: Shaun: the indicator, and what sets it (a question or a permission prompt). Orchestrator (Claude): the mechanics (a separate flag, a set of origins, what clears it, `state_at` following the shown state, `idle_prompt` → `stop`, `warn`). Implementer (Claude, a subagent): the details listed under Claude's rationale.
* **Rationale**: Shaun's: these two are observable ("i only want what we can observe"; "when there is a question (via AskUserQuestion) or a permission prompt"). Claude's, for the mechanics:
  - A flag rather than a state: the underlying `working` / `subagents` / `idle` keeps moving while a prompt is up (a parent can stop while a subagent waits on a permission), and the row must fall back to the right state the moment the prompt goes.
  - A set of origins rather than one slot: with parallel subagents the row needs you while any of them waits, and one origin clearing (its tool ran) must not hide another that is still waiting.
  - `state_at` follows the shown state because its readers do: the plugin's `since` and a card's cue diff show and compare `state`, which is `needs-you` while flagged. A separate `needs_at=` would leave `since` saying the row has been `needs-you` since the last underlying change.
  - `UserPromptSubmit` is detected from the payload's `hook_event_name` (a bash regex, no subprocess on the hot path), so the settings need no new event name for it.
  - `warn` is an existing status word whose glyph is `!`, so the table view needs no change.
* **Source**: dotfiles `packages/claude/.claude/hooks/session-live.sh` (+ `session-live.test.sh`); `examples/satellite-work/plugins/claude_sessions.py`, `tests/test_claude_sessions_plugin.py`; `docs/satellites.md`

### Claude status: a shell-running indicator, red when a loop-prone command runs long
* **Status**: Accepted (amends "Claude status: three observable states" and "Claude status: a needs-you flag for questions and permission prompts")
* **Context**: Shaun, 2026-12-07: "i think i might also want a "Shell running" indicator :p if there is some background shell command running. i had a session just now that looked idle -- parent not doing anything, no subagents... but it was waiting on the results from a background shell script checking some stuffs. BUT, my only concern there, is that it's not uncommon for `grep` and `while` commands to be incorrect and loop forever, so i'd have a condition where any shell command that runs for >5m AND contains grep/while/for/othersuspiciouserrorpronestuff flips the shell indicator to red". Asked whether the red check covers foreground shells too, he chose "Both"; asked where red ranks, he chose that red wins over working and subagents, and only needs-you beats it.
  Hook facts, verified live on Claude Code 2.1.319: a background Bash call (`tool_input.run_in_background: true`) fires `PreToolUse` and then `PostToolUse` as soon as it starts, not when it ends. `Stop`'s `background_tasks` lists it while it runs (`{"id": "b3nx19unf", "type": "shell", "status": "running", "description": ..., "command": ...}`), and when a background shell exits Claude Code wakes the session, so a later `Stop` carries the updated list. `PreToolUse` / `PostToolUse` carry `tool_name`, `tool_input` and `tool_use_id`.
* **Decision**:
  - The marker gains one `shell=<key>\t<first_seen>\t<fg|bg|bgp>\t<origin>\t<command>` line per running shell. `fg` (key `tool_use_id`): added by a new `PreToolUse` matcher `Bash` hook (`state shell-start`), removed by the `PostToolUse` / `PostToolUseFailure` with that id; `UserPromptSubmit` and `Stop` drop the main session's (an Esc-interrupted command never gets a `PostToolUse`) and those of untracked subagents; `SubagentStop` drops that subagent's. `bg` (key = the background task id): rebuilt at each `Stop` from `background_tasks`' running shell tasks, keeping `first_seen` for known ids. These lines never change `state=`, `needs=` or `state_at`.
  - The `claude-sessions` plugin: options `shell_stuck_after` (300 s) and `shell_stuck_pattern` (a whole-word regex of `grep while for until tail -f watch sleep read find yes`); a shell is stuck when it has run longer than the first and its command matches the second, foreground or background. Shown state, highest first: `needs-you` > `shell-stuck` > `working` > `subagents` > `shell` > `idle`; new status words `stuck` and `shell`; rows gain `shells`, `shells_bg`, `shell_stuck`, `stuck_command` (option `commands: false` leaves the text out); totals gain `shells` and `stuck`.
  - The table's `status` column: kind `shell` (`shell`, `background-shell`) is an ASCII `>_` in the accent colour with no badge and no animation; kind `stuck` (`stuck`, `shell-stuck`, `hung`) is the same `>_` in white on `--bad`, like the ✗ badge.
* **Decided by**: Shaun: the indicator, the red condition (over 5 minutes AND a loop-prone command), that it covers foreground shells too, and that red outranks working and subagents (only needs-you beats it). Orchestrator (Claude): the mechanics (marker lines keyed by `tool_use_id` / task id, a `PreToolUse` Bash hook for the start, `Stop`'s `background_tasks` for background shells, the options and their defaults, the state order below red, the status words, the `>_` glyph). Implementer (Claude, a subagent): the details listed under Claude's rationale.
* **Rationale**: Shaun's: background shells made a busy session look idle ("it looked idle -- parent not doing anything, no subagents... but it was waiting on the results from a background shell script"), and loop-prone commands sometimes never end ("it's not uncommon for `grep` and `while` commands to be incorrect and loop forever"). Claude's, for the implementation details:
  - The command is stored as the payload's JSON string literal (still escaped, quotes included), not base64 as first briefed: a JSON string can't hold a raw tab or newline, so it is already safe in a tab-separated line; it needs no `base64` fork on the hot path (`PreToolUse` Bash runs on every Bash call) and no tool that might be missing on a machine; and Python decodes it with `json.loads`. It is cut to 2048 characters, dropping a cut escape so it stays valid JSON.
  - An origin field (`main` or the `agent_id`), beyond the briefed four fields: a parallel subagent's foreground shell must survive the parent's `Stop`, and be dropped by its own `SubagentStop`.
  - A pending `bgp` line at a background call's `PreToolUse`, matched by command when the task id first appears at `Stop`: the shell is timed from its real start, so a loop started early in a long turn turns red at that `Stop`, not 5 minutes after it. `bgp` lines are not counted, because the shell may finish before the turn ends (the immediate `PostToolUse` says nothing about that); that would otherwise risk a false red mid-turn. It costs one marker rewrite per background call and a string comparison at `Stop`.
  - `UserPromptSubmit` drops `fg` lines of the main session and of subagents not in `agents=`, not every `fg` line: a background subagent keeps running across a new prompt, and its shell is still running.
  - The `shell` badge doesn't animate: a session waiting only on a shell is calm, and a still glyph keeps it distinct from the pulsing `background` mark and costs nothing on the K88's GPU.
  - The default regex uses `(?<![\w-])` / `(?![\w-])` rather than `\b`, so words inside flags (`--read-only`, `--find-links`) don't count; it is case-sensitive, as shell commands are.
* **Source**: dotfiles `packages/claude/.claude/hooks/session-live.sh` (+ `session-live.test.sh`); `examples/satellite-work/plugins/claude_sessions.py`, `tests/test_claude_sessions_plugin.py`; `app/ui/js/views/table.js`, `app/ui/css/base.css`, `tests/js/views.test.mjs`; `docs/satellites.md`, `docs/config.md`

### Stuck-shell keywords don't match inside paths; grey shell, dark-red stuck
* **Status**: Accepted
* **Context**: Shaun (colour blind) saw `farm-pm` on `work` shown as a stuck shell: "i think i have a red shell on a session which has a watch.sh script running but no grep or while". The default `shell_stuck_pattern` matched `watch` inside `.../job-monitor/watch.sh` (only word characters and `-` counted as part of a word). He also asked: "can we switch to pulsing grey for normal shells and then dark red for the bad ones? :p"
* **Decision**: the default pattern's lookarounds also treat `.` and `/` as part of the word (`(?<![\w./-])...(?![\w./-])`), so a keyword inside a path or file name (`watch.sh`, `./grep.py`, `notes/for/x`) doesn't count, while `watch -n 5`, `| grep`, `; while` and `(sleep` still do. The `shell` mark is a grey `>_` pulsing with `--pulse-duration`; the `stuck` badge is white `>_` on `--status-stuck-bg` (#8b1414, new advanced theme variable).
* **Decided by**: Shaun (the colours); the pattern fix is the orchestrator's (Claude's), from his report.
* **Rationale**: Claude's: `\b` (Shaun's first suggestion, "something like a `watch\b`") treats `.` as a boundary, so it would still match `watch.sh`. For the colours, Shaun's ask; Claude's: the two shell marks differ in brightness and shape (no background vs a solid dark badge), not only in hue, which matters for a colour-blind viewer.
* **Source**: `examples/satellite-work/plugins/claude_sessions.py` (`OPTIONS.shell_stuck_pattern`), `tests/test_claude_sessions_plugin.py`; `app/ui/css/base.css`; `spec/registry.json`

### Claude status: context full, compacting and errored
* **Status**: Accepted (amends "Claude status: a shell-running indicator, red when a loop-prone command runs long")
* **Context**: Shaun, 2026-12-08 (the session name and host are replaced with placeholders here, because this repo is public): "can you check on the `<session>` session on the `<host>` work laptop? it reached its context limit, and now it's compacting. i'd be curious to have icons for both of those". Asked where the two rank, he chose context full 2nd and compacting 4th. Asked whether other failed turns should get a mark, he chose yes, an "errored" mark ranked with context full. Hook facts, from that session's transcript (Claude Code 2.1.319): at the limit the turn failed with an API error (assistant text `Prompt is too long`, `error: "invalid_request"`), which fires the `StopFailure` hook (`error`, optional `error_details`, `last_assistant_message`). `/compact` fires `PreCompact` (`trigger` `manual`, or `auto`), then `PostCompact` when done (about 75 s there), and `SessionStart` re-fires with `source: "compact"`.
* **Decision**:
  - The marker gains `failure=<kind>` (`context`, else the `StopFailure` `error` value) and `compacting=<trigger>`. New hook events: `state stop-failure` (`StopFailure`), `state compact-start` (`PreCompact`), `state compact-end` (`PostCompact`; also the `SessionStart` `compact` re-entry). Parent session only.
  - Shown state, highest first: `needs-you` > `context-full` = `errored` > `shell-stuck` > `compacting` > `working` > `subagents` > `shell` > `idle`. Status words `full`, `bad` (the ✗) and `compacting`; rows gain `failure` and `compacting`; totals gain `context_full`, `errored` and `compacting`.
  - The table's `status` column: kind `full` (`full`, `context-full`) is a small gauge, one solid bar; kind `compacting` (`compacting`, `compact`) is the gauge outline with a grey fill squeezing (`transform: scaleX`, `--pulse-duration`). The `bad` kind also accepts the word `bad`.
* **Decided by**: Shaun: the two marks, the errored mark, and their ranks. Orchestrator (Claude): the mechanics (marker lines, hook events, clearing rules, status words, the gauge). Implementer (Claude, a subagent): the details under Claude's rationale.
* **Rationale**: Shaun's: TBD (his ask is quoted above; he gave no reason for the ranks). Claude's:
  - `stop-failure` also ends the turn the way `Stop` does (state, `needs=`, foreground shells). A turn that fails may not get a `Stop`, so without this the row would read `working` under the failure, and `working` again once a prompt clears it.
  - `Stop` keeps `failure=`: `Notification` `idle_prompt` maps to `stop` and can come after the `StopFailure` of the same turn end, so either order must leave the failure set.
  - `PreCompact` clears `failure=` (the brief had only `PostCompact` clear it). Context full ranks above compacting, so a failure kept through the compaction would hide the compacting mark for the whole compaction. That is the case Shaun asked about: full, then `/compact`. If the compaction itself fails, the next turn's `StopFailure` sets the failure again.
  - A main-session `working` event (prompt or tool call) clears `compacting=` as well as `failure=`. Nothing runs in the session during a compaction, so a tool call proves it is over, and a missed `PostCompact` can't leave the mark on. The `SessionStart` `compact` re-entry applies `compact-end` (it clears `failure=` too) for the same reason.
  - Context full is told apart by the error text, only when `error` is `invalid_request` or missing. Then `max_output_tokens` and the rest keep their own kinds even if their text mentions a limit. "context" with "limit" or "window" is accepted too, in case the wording changes.
  - Subagent payloads (`agent_id`) are ignored for these events: the row is the session, and a subagent's failure or compaction is reported back to the parent by its own result.
  - `state_at` follows the shown state, flags included, so `since` and a card's cue diff see "became full" and "started compacting" as changes. The shell states stay out because they turn on the plugin's clock.
  - The gauge reads by shape: full is one solid bar (the fill meets the outline); compacting keeps a gap between the outline and a darker grey bar, so the two differ in a still frame and in greyscale, on light and dark cards (rendered in Chromium 106 and the newest Chromium: `tests/e2e/out/status-marks-*.png`). The outline is `--card-fg`, so it contrasts on any card. The compacting fill rests at about half, so with reduced motion (m3.css cuts animations short) it never looks full. No new theme variable: it uses `--card-fg`, `--warn`, `--muted` and `--pulse-duration`; the terminal nub is a 2-stop gradient (the Adreno 405 renders 3 stops wrong).
  - The word `bad` was added to the `bad` kind because the plugin emits `bad` for `errored`, and `ok` and `warn` already name their own kinds.
* **Source**: dotfiles `packages/claude/.claude/hooks/session-live.sh` (+ `session-live.test.sh`); `examples/satellite-work/plugins/claude_sessions.py`, `tests/test_claude_sessions_plugin.py`; `app/ui/js/views/table.js`, `app/ui/css/base.css`, `tests/js/views.test.mjs`; `docs/satellites.md`, `docs/config.md`

### Outlook calendar: a `calendar` mode in the m365 plugin; day table, week stack, month grid
* **Status**: Accepted
* **Context**: Shaun (2026-12-08): "i think i want to show my outlook calendar meetings for the day :) it should be configurable to show the week, month, day, and an option to exclude any meetings past or show meetings from today even if they've passed already. for my initial run, i'd want it to show the day view and hide past meetings". Asked how the week and month should look, he chose: "group for week view, calendar grid for month" (the day being a simple list). The `m365-unread` plugin already signs in to Graph on the work satellite with the o365 CLI's token, which has `Calendars.Read`. Then, while it was being built: "oh, can we have it show any meeting agenda notes + invitees + organizer details in the focused / expanded view?"
* **Decision**:
  - `m365-unread` gains `what: "calendar"` (one plugin, one sign-in; the loader allows one `KIND` per file) with options `range` (`day` default, `week` Monday to Monday, `month` 1st to 1st), `past` (`hide` default: drop meetings whose end has passed, keep one in progress; `show`), `declined` (`false`; cancelled meetings always dropped) and `max` (200 by default here, up to 500, so a busy day isn't cut at the mail default of 5).
  - It calls `GET /me/calendarView` with `Prefer: outlook.timezone="UTC"`, converts to the satellite's local zone with `datetime.astimezone()` (no `zoneinfo` in Python 3.8), reads all-day meetings as floating local dates, follows `@odata.nextLink` for up to 10 pages and only on the same Graph base URL, and drops meetings outside the range even if Graph sends them.
  - Output `{value, label, range, today, start, end, count, items, days}`: the flat list is **`items`** (not `events`), so the existing `table`/`list` views read it with no new option; `days` has every day of the range (empty days included) with `{date, label, count, items}`, a meeting listed on each day it covers. Meetings carry `time` (`09:30–10:00`, `23:30–00:30` across midnight — the end's weekday was dropped 2026-12-08 at Shaun's request: "can you remove the day from the end time? ... i'm tight on space, and i think i can make out that a meeting from `22:30-01:00` must span into the next day" — `all day`), `now`, and a `state` string (`now`/`upcoming`/`past`) so a table `icon` column can mark the meeting in progress with existing icons; `past` only with `past: show`. Bodies are never requested.
  - Cards: day = a headerless `table` (state icon, time, subject, online/in-person icon; tap opens `url`, the Teams join link else Outlook on the web); week = a `stack` over `data.days`, a table per day with an `empty` text; month = a new generic `calendar` view (`weekStart`, `maxPerDay` with `+N`, `titles: false` for counts), its meeting lines scoped per day with `data-scope` like `stack`.
  - The `table` view gains `empty` (text instead of the table when there are no rows), for "No more meetings today".
  - Details (the second ask): each meeting also carries `organizer` `{name, email}`, `attendees` `[{name, email, type, response}]` (organizer left out; required, optional, resources, each by name; Graph's `tentativelyAccepted`/`notResponded` as `tentative`/`none`), a display-ready `attendees_text` (one line per person, `Rosalind Franklin (accepted)`), `where` (location and/or `online`), `url_label` (`Join` or `Open in Outlook`) and `notes`: the body as plain text, line by line, blank-line runs collapsed, cut at Outlook's Teams join block (a line of underscores) and at 1500 characters. `previews: false` leaves `notes` out and doesn't request `body` at all; invitees still go.
  - On the day and week cards, a tap on an unfocused card focuses it; once focused, a tap on a meeting expands its row detail (`items.detail` + `"do": "expand"`): the Join/Open link, time and place, organizer, invitees, notes. Opening the meeting moves to the link in the detail **and** a focused long-press. The month grid has no row details (the `calendar` view renders no `items.detail`; a cell is too small), so a focused tap there opens the meeting.
  - A new `breaks` template filter (Python and JS, shared vectors) turns each newline into a markdown hard break, so `attendees_text` and `notes` keep their lines in the detail. Links in card markdown and row details get the theme's `--accent` colour.
* **Decided by**: Shaun (the feature; day/week/month and hide/show past as options; the day view with past hidden for the first run; "group for week view, calendar grid for month"; notes, invitees and organizer in the focused / expanded view); orchestrator (Claude) for the mechanics: the plugin mode, field names, `items` over `events`, `state`, the `calendar` view's design and options, the table `empty` option, the detail fields and template, tap-to-expand with link + long-press to open, `attendees_text`, the `breaks` filter and the link colour.
* **Rationale**: user rationale TBD (he stated the wants and picked the week/month layouts without giving reasons). Claude's: one plugin keeps one token refresh path and one place for Graph quirks. Each choice Shaun was asked about is an option defaulting to his answer (`range: day`, `past: hide`; the week and month layouts are card configs), per the "any time you have to ask, it should be a config" rule. Naming the flat list `items` follows the mail/teams shapes and the table view's existing `{items: [...]}` convention, where `events` would have needed a new view option or a server-side `pick`. A `state` string, rather than only the boolean `now`, gives an icon column a value for every row (a `false` would render as the text "false"). The month grid is a generic view (any `{days: [{date, items}]}`), not an m365 one, and drops the start time in cells narrower than 7.5em because on the K88 a month cell is about 75 CSS px wide and the subject is the more useful half; "+N" shares the day number's line so two meeting lines fit a portrait cell's height. Times come from the satellite's clock and zone, which is where the calendar's "today" is meant. For the details: the existing row-details mechanism (as on the ADO builds card) shows them without a new view. Tap-to-expand when focused follows the Unread and ADO cards (an unfocused tap focuses; rows act only once focused), but the Unread card's focused tap opens the link, which the details now need; so opening moves to a visible link in the detail (discoverable, and labelled Join when the meeting is on Teams) plus a long-press as a shortcut, the Jira card's "second gesture" slot (there it opens a menu). The long-press is limited to a focused card so an unfocused long-press still enters layout edit mode. `attendees_text` exists because templates can `join` strings but have no loop or map to format objects. `breaks`, rather than markdown in the plugin's data, keeps `notes` and `attendees_text` plain text for any other view, and is a generic filter (two lines per language). Cutting the notes at the Teams join block drops a dozen lines of boilerplate every Teams invite carries; 1500 characters matches the Claude card's `last_chars`. Not fetching bodies with `previews: false` keeps the agenda off the satellite's own cache too. The default link colour (#0000EE) was unreadable on dark cards.
* **Source**: `examples/satellite-work/plugins/m365.py`, `examples/satellite-work/config/sources/calendar.json`, `tests/test_m365_plugin.py`; `app/ui/js/views/calendar.js`, `app/ui/js/views/table.js`, `app/ui/css/base.css`, `app/template.py`, `app/ui/js/template.js`, `spec/template-vectors.json`, `tests/js/calendar.test.mjs`, `tests/e2e/calendar.mjs`; `docs/satellites.md` ("Outlook calendar"), `docs/config.md` ("Calendar cards")

### Tables: a `drop` column option hides a column whole when the table lacks room
* **Status**: Accepted
* **Context**: Shaun, 2026-12-08, about the Claude status card's compact table (status, name with `ellipsis`, host, an icon, updated): "in the claude-status box, can we hide the entire host column in card view only if there is not enough space? not ellipsis, just straight up remove it". The card is placed at several sizes on the K88 (portrait and landscape), from narrow to wide, and its `focused` overlay has its own full column list.
* **Decision**:
  - A generic per-column option `drop`: `true`, or a number (a priority; `true` = 1). A droppable column is hidden whole (header and every cell, class `col-dropped` = `display: none`, so no width is left behind) while the table lacks room, and shown again when there is room.
  - "Lacks room" is measured, not a breakpoint: with every droppable column shown, the table's container scrolls sideways (`scrollWidth > clientWidth`), or the table does, or any `ellipsis` cell is cut short (`scrollWidth > clientWidth`). Then droppable columns are hidden one at a time, lowest number first (ties: rightmost first), until it fits or none are left (`columnsToDrop`, a pure function taking the columns and a "fits?" callback).
  - Re-measured after every render and data update, when the container's width changes (a `ResizeObserver` on the view's container, only when the table has droppable columns) and once when fonts load. Each pass starts from all shown and runs synchronously, so nothing paints half-done. The observer is kept across updates and disconnected by the view's `destroy` (or when a render has no droppable columns, or shows the `empty` text).
  - The `claude-status` card's compact host column becomes `{"key": "host", "drop": true}`; the `focused` overlay's columns don't set `drop`, so it always shows Host.
* **Decided by**: Shaun: hide the host column whole, only when there isn't room, in the card (compact) view only. Orchestrator (Claude): the mechanics (a generic `drop` option with priorities, the measured "lacks room" test, the re-evaluation triggers, a class rather than inline styles). Implementer (Claude, a subagent): the details under Claude's rationale.
* **Rationale**: Shaun's: TBD (he gave no reason). Claude's:
  - A column option, not a claude-status special case: any compact table (Jira, unread, calendar) can mark its least useful column the same way, and the `focused` overlay keeps its own full list, which is exactly "card view only".
  - Measured, because the same card is placed at different widths per orientation and dashboard, and the room it needs depends on the data (name and host lengths) and the font. A breakpoint would be wrong for some placement or some data.
  - Counting a cut-short `ellipsis` cell as "no room" is what makes the host go before the names get `…`: an ellipsis column never overflows the table, it just shrinks, so overflow alone would never trigger. The consequence: a name too long to fit even without the host (at any width) also drops the host. That is the trade the ask implies (the name matters more than the host); a minimum-width test would be the alternative if it reads badly.
  - Ties drop rightmost first, the usual order of importance in a row read left to right.
  - The observer acts only when the container's width changed since the last pass: hiding a column changes the table, not the container's width, so it can't feed back into a `ResizeObserver` loop; a height-only change (rows added) is covered by the after-render pass instead.
  - Toggling a class on the cells the render already holds (kept by column index) is cheaper than inline styles and leaves nothing to clean up on the next render, which builds a fresh table anyway.
* **Source**: `app/ui/js/views/table.js` (`columnsToDrop`, `watchDrop`), `app/ui/css/base.css` (`.col-dropped`); `tests/js/views.test.mjs`, `tests/e2e/table-drop.mjs`; `docs/config.md` (the `table` row)

## Graphical config (2026-12-08)

### Graphical config: schema-driven forms replace JSON-only editing
* **Status**: Accepted. Supersedes "form-based card and source editors" in [v0 scope: what was left out](#v0-scope-what-was-left-out) and STATUS "Deferred by design". Phase 1 (foundation and sources) built 2026-12-08, phases 2 (shared editors), 3 (cards) and 4 (the rest) 2026-12-09; phase 5 (the audit) 2026-12-09, with its fixes in the final audit note below.
* **Context**: Every object kind (sources, cards, dashboards, menus, webhooks, a theme's `css`), the `rule` and `json` settings and the parts inside cards and sources could only be edited as JSON in `/settings`. Shaun asked:
  > "can we look at one extra thing: easier graphical config modification for things :p basically everywhere where i presently have to edit settings using only JSON, i'd like a graphical way to edit those settings :p"

  On order and preview:
  > "idc order. i won't check it along the way unless you ask me to. in which case i'll check whatever you ask. whatever order you prefer, and it won't be done until everything that currently requires modifying json is replaced with a graphical settings changer."

  > "save to see, but let's leave the door open for future live preview"
* **Decision**:
  - Every place that requires JSON gets a graphical editor; raw JSON stays as an explicit JSON tab, never the only way (decided by Shaun).
  - Save to see, with the door left open for a live preview: the form keeps one plain object and emits a change on every edit (decided by Shaun).
  - Architecture (decided by the orchestrator, Claude): a schema per object kind, source kind and view in `spec/schemas/*.json`, served at `GET /api/schemas`; one generic renderer (`app/ui/js/schemaform.js`: object, list, oneOf, map, showIf, levels) whose leaves are `registry.control()`; the schema format extends the registry entry; unknown keys are kept and shown as "Other fields"; Form / JSON tabs in step; the server's 422 details mapped onto fields; plugin `OPTIONS` normalised to the registry vocabulary, and a paired satellite's plugins listed through the home node (`GET /api/nodes/{name}/plugins`). Phase order: foundation and sources, shared editors (rules, templates, actions, pickers), cards, the rest, audit.
* **Decided by**: Shaun (the goal, save-to-see and the open door for a preview); the orchestrator (Claude) for the architecture and phases, in `docs/plans/2026-12-08-graphical-config-design.md`.
* **Rationale**: Shaun's, for the goal: the quotes above. Claude's, for the architecture: there are dozens of structures, and one renderer keeps them consistent; a new view or plugin gets a form by adding a schema (or `OPTIONS`), not UI code. Extending the registry entry reuses the one form-control factory and its checks, so a leaf behaves the same in a schema form as on the settings page. Keeping unknown keys and the JSON tab means a form can never lose data the schema doesn't describe yet. Validation stays in `app/config.py`, so the schemas describe forms only and can't drift into a second rule set.
* **Phase 1 review decisions** (decided by the orchestrator, Claude, from the review of 6232a25; the rationale is Claude's):
  - A leaf only takes values its control accepts, so while an input shows a rejected edit the form reports it (`invalid()`) and Save and Test refuse, naming the field. *Rationale:* otherwise Save sent the old value and said "saved".
  - A settings duration typed as a bare number is seconds, as `parse_duration` reads it; an optional number can be emptied (its key removed).
  - A 422 for a field hidden by `showIf` shows at the top, and hidden fields that still have a value are listed with a Remove button. *Rationale:* a kind switch can leave e.g. `node` on a merge, which the server rejects, on a field the user can't see.
  - The schema checker allows only known keys per type and checks cross-references (select defaults, `showIf` names, `pluginOptions.plugin`). *Rationale:* a typo like `showif` silently did nothing.
  - A `node` that isn't paired lists no plugins (an error), rather than this node's.
  - Switching to another object with unsaved edits asks in the page (not `confirm()`, which an Android WebView may not show).
  - A satellite's plugin list has a total deadline (3 s) and concurrent requests share one.
  - m365 `max` has no single default (5 for mail/Teams, 200 for the calendar), so the form shows a placeholder instead of a value it wouldn't use.
* **Phase 2 decisions (shared editors)** (2026-12-09):
  - *Decided by the orchestrator (Claude), in the Phase 2 brief:* the shared editors (`expr`, `template`, `rule`, `mergeRule`, `action`, `gesture`, `sort` and the `icon`/`dashboard`/`card` pickers) are reusable widgets the renderer dispatches by schema type, each taking part in `invalid()`; a template field is never trimmed and is syntax-checked by a helper with a Python twin and vectors; the rule editor replaces the Phase 1 rule-as-JSON, and a plain value stays one control until "Add rule…"; the action editor is kept in step with `actions.js` by a test; rule-type settings name their editor with a `schema` key in `spec/registry.json`, checked by the registry lint; testing a source whose `node` is a satellite runs it on that satellite. *Rationale (the orchestrator's, from the design doc, Architecture 2 and 5):* the hard parts get widgets a schema names, so every editor that needs a rule or an action reuses one; validation runs as you go with the existing JS twins; a satellite-backed source's Test used to fail with "unknown plugin", since the plugin lives on the satellite.
  - *Decided by the implementer (Claude) during Phase 2; the rationale is Claude's:*
    - **The widgets live in `app/ui/js/editors.js`** and build through a small toolkit the form hands them (get/set, `build`, `leaf`, `check`, `watch`). *Rationale:* `schemaform.js` stays the arranger, and a widget's nested fields are ordinary form fields, so `invalid()`, 422 mapping and "Other fields" work inside rules and actions with no extra code.
    - **`registry.control()` gained `trim`, `validate` and `liveErrors` options** rather than the editors building their own inputs. *Rationale:* one form-control factory (CONTRIBUTING "DRY"); a `when` shows its parse error while typing, as the brief asks, and a rejected value never reaches the object.
    - **A setting with an editor has its own Save and Revert**; the other settings still save on commit. *Rationale:* a rule takes several edits (add a row, then its condition, then its value); saving each would store half-built rules (a row with no condition matches always) and leave one undo entry per step.
    - **The "why?" view stays** next to rule settings. *Rationale:* it also reports overrides the editor can't see (a held manual dashboard, a dashboard's own theme); the editor's "now" marks answer only "which row applies".
    - **A new rule row is `{value}`, and a typed `when` becomes its first key.** *Rationale:* an untouched row doesn't store `"when": ""`, and saved JSON reads like the docs (`{"when": …, "value": …}`).
    - **Gesture rules' `when` has no "now" mark.** *Rationale:* those conditions need a gesture and a card under the finger, which the settings page doesn't have, so it would always say false.
    - **Template previews** use `{now, source: {id}}` in the source form and the `when` context in settings; secrets show as `‹secret:NAME›`. *Rationale:* those are what each template is rendered with; secrets never reach the browser.
    - **Added beyond the brief's list:** a `sourceAction` type (a source's `actions` values: built-in, HTTP request or plugin action), needed to replace that Phase 1 stand-in; `theme` and `menu` pickers, needed by the `theme` setting and the `menu` action. The schema format's `todo` key is gone, as nothing uses it now.
    - **Test forwarding:** the draft goes to the satellite's own `POST /api/sources/{id}/test` without `node`, as sent (the satellite's saved copy isn't merged in; a saved source mirrors a real run since the review, below); an unreachable or refusing satellite is an `error` in the result, never a 5xx, as a failed fetch is; the home node scrubs its token for that node from the result; and forwarding needs the kiosk or a login, as the other satellite writes do (see "Satellite writes and browser launches need the kiosk or a credential"). *Rationale:* a draft is arbitrary config, e.g. a command, run with the satellite's credentials, so it is a satellite write; the result shape stays what the Test panel already shows.
* **Phase 2 review decisions** (decided by the orchestrator, Claude, from the review of 58d7d69; the fixes' details by the implementer, Claude; the rationale is Claude's):
  - **Half-built values never save.** `invalid()` also reports a required (or a widget's key) field holding `""` while shown, `""` as a typed rule row's value, and a `sort` that `sorting.js` `sortErrors` (a new twin of `app/sorting.py` `sort_errors`, with vectors) rejects. A required key that is simply absent is still left to the server, so the Phase 1 behaviour (the server's 422 on its field) stands. *Rationale:* `required` was only a style, so `{theme: ""}` or `{by: ""}` saved, against the docs.
  - **A `{when, ...keys}` row's keys accept only an object without `when`/`value`.** *Rationale:* a number or list dropped every key with Save still allowed, and a `when`/`value` key silently changed the row.
  - **The `js` action's code is a new `code` type** (a multi-line text box, no template check or preview), and a template whose value has a newline edits in a text box. *Rationale:* `runJs` doesn't render templates, valid JS like `'{{'` was refused, and a single-line input dropped newlines (a heredoc `cmd` had lost them since Phase 1).
  - **A saved satellite source's Test mirrors a real run**: the satellite's own copy with the home copy's plugin options merged (a test body of only `{"options"}`, as `/run` takes); a draft is still tested as sent. The basic source list's Test sends no draft. *Rationale:* Test should show what the screen will get; the editor's Test is about the draft being edited.
  - **A merge-rule number stays a number**, and a settings save that a PATCH merge would reorder (a renamed key moves to the end) is sent as a whole-settings PUT, read fresh first. *Rationale:* `{opacity: 0.5}` became `"0.7"`, and key order is what the user arranged.
  - **A lone `{when, value}` is a one-row rule** (rules.js reads it so), and the template preview masks every `{{secret:…}}` tag, filters included.
* **Phase 3 decisions (cards)** (2026-12-09):
  - *Decided by the orchestrator (Claude), in the Phase 3 brief:* a card schema (`spec/schemas/cards.json`) with the common fields and a schema per view's `options`; table columns with every type and option (`icons`/`colors`, `action` `do`, `drop` as true or a number); stack sections reusing the per-view schemas; a `focused` overlay editor over the same schemas, sparse, with a hint that lists replace and a "copy the card's columns" button; the hand-written cues form folded into the card form, keeping Basic/Advanced, with one card object and one Save; the card editor emits a change on every edit for a later preview; every demo card and every tablet card (as placeholder fixtures) round-trips. *Rationale (the orchestrator's, from the design doc, Architecture 1, 3 and 7):* one renderer for every structure; a form never loses data; the door stays open for a live preview.
  - *Decided by the implementer (Claude) during Phase 3; the rationale is Claude's:*
    - **The card is a plain `object` with a `view` select, and `options` is a `ref` to `options.{view}`, not a `oneOf` by view.** *Rationale:* a `oneOf` puts its discriminator and the variant's fields before the common fields (Title and Source would come after the options) and deletes the old variant's keys on a switch; a ref keeps the field order of the card, and a view switch keeps every option (those the new view doesn't use show under "Other fields"), which is safer and lets list ↔ table keep `sort` and `empty`.
    - **`defs` and `ref` in the schema format.** *Rationale:* the per-view options appear three times (the card, the focused overlay and a stack section), and the column schema in each; writing them once keeps them from drifting. `refRoot` gives the overlay its "defaults to the card's view" without special code.
    - **A string column round-trips through an object `shorthand`** (one field while it is a string, "More options…" to make it an object), not a `oneOf` string|object. *Rationale:* the renderer's `oneOf` edits objects only; a shorthand is a small generic rule that also keeps an untouched `"key"` byte-identical.
    - **`drop` is a new generic `boolOrNumber` type** (a switch, then an optional priority). *Rationale:* `drop: true` is the common case; the number is a refinement, so it appears only once the switch is on, and emptying it goes back to `true`.
    - **Select options may be booleans** (`focus: false`). *Rationale:* `focus` is `"expand"`, `"magnify"` or `false`; as a string select it would have saved `"false"`, which the server rejects.
    - **Overlay fields show the card's value while unset** (a switch shows the card's `header: false`; a select's empty choice is "Same as the card (Table)"), but not through lists. *Rationale:* the overlay is deep-merged, so the card's value is what applies while unset; showing the view's default instead would lie (the header switch would read "on" for a headerless card), and a user setting "header on" for focus would have to click twice. Lists replace on the merge, so their items have no card value to show.
    - **The cues editor is a widget of its own (`app/ui/js/cardeditor.js`) that edits only the key a control owns**; Advanced's rules are rows (a `when` field and the effects), no longer a JSON box. A card's first cue edit makes a minimal object (`{"sound": "ping"}`, no `mode`/`on`). *Rationale:* rebuilding `cues` from the controls (as the old form's Save did) adds `mode` and `on` to an untouched object and rewrites a numeric `for`, so "edit one field" would change others; the schema leaves give `invalid()`, 422 mapping (`cues.rules[0].when`) and "Other fields" for free. `mode` and `on` default to Basic and `any`, so the minimal object means the same.
    - **The highlight is its own small widget** (style, with None removing the key, then For). *Rationale:* `highlight` absent means none while `{}` means a tint, which plain object fields can't express.
    - **The "Rules (as saved)" view stays** under the card form, and the form's "now" marks and template previews use the edited card's context (`store.cardContext`). *Rationale:* the e2e and users rely on the "why?" view for `style` and `visible`; the marks answer only "which row applies".
    - **Every view module exports `OPTION_KEYS`** (and nested lists such as `COLUMN_KEYS`), and a test checks them against the schema, the `o.X` the code reads and the `options.X` the header comment documents. *Rationale:* a list in the module is exact where grepping prose is not, and checking the code too catches an option added without a form field.
    - **The editor's change event is a DOM `configchange` event** (detail `{kind, id, value}`) dispatched from the editor box on every form edit and every valid JSON edit, for every kind. *Rationale:* a preview pane can listen without the editor knowing about it, as principle 7 asks.
    - **Display order of the card form:** Title, View, Source, Options, Size, Chips, Style, Gestures, Rows, While focused, Update cues; Focusing and Visible under Advanced. *Rationale:* what a card shows comes first; `focus` and `visible` are rarely changed.
    - **The `html` view's options form is empty** (with a note), and the reserved `claude` card shows its view as "Custom: claude". *Rationale:* `html` has no options; `claude` isn't a registered view (card.js maps it), and listing it would invite choosing it for other cards.
* **Phase 3 review decisions** (decided by the orchestrator, Claude, from the review of b56a743; the fixes' details by the implementer, Claude; the rationale is Claude's):
  - **Switching cues to Advanced never replaces rules already there.** A Basic cues may carry `rules` left from an earlier Advanced (the server allows it); switching keeps them as they are, and keeps Basic's keys too (shown under "Other fields", with a note). *Rationale:* the old switch compiled Basic's rule over them, silently losing a hand-written rule; keeping everything is lossless and lets the user see the rules as rows.
  - **On a card without cues, the mode buttons only change what shows**; nothing is stored until a cue is set (Advanced's own "Add rule" makes `{mode: advanced, rules: [{}]}`). *Rationale:* looking at Advanced shouldn't add `cues` to a card.
  - **An overlay or `cues` that an edit leaves empty is removed**, the overlay deep (an emptied `focused.options` too), unless it was already empty when loaded. *Rationale:* `focused: {}` and `cues: {}` mean nothing and clutter the card; one loaded that way is kept, so an untouched card still round-trips.
  - **Inside an overlay, an unset `{key}` of a ref reads the card's value at the same path.** *Rationale:* after "Copy the card's columns" on a stack card, the overlay's section had no `view` of its own, so its options showed as JSON while its View select said "The card's (Table)".
  - **A ref nested deeper than 12 shows as JSON, and both checkers reject static ref cycles** (outside list items and map values, through which a tree is finite). *Rationale:* a def that contains itself crashed the page with a stack overflow.
  - **Long lists fold:** a list with `summary` (table columns, chips, counters tiles, clock zones, kv rows) shows each row as a summary line and builds its form on first open. *Rationale:* every column built ~315 nodes, hidden fields included (the 5-column builds card: 2,341 nodes; 30 columns plus an overlay: 9,782), and a structural edit re-renders the whole form; on the Adreno 405 tablet that is several hundred ms. Folded: 736 and 842 nodes.
  - **The JSON tab updates the form 300 ms after typing stops** (at once when the Form tab is shown), and **the card's context is computed once per edit**, not per widget. *Rationale:* both re-did work per keystroke (a full form re-render; 13 context builds).
  - **`onChange` runs before the widgets' watchers.** *Rationale:* the card editor derives the "now" marks' and previews' context from the object `onChange` hands it, so marks lagged one edit behind (a new Source showed the old source's data).
  - **A set overlay leaf has "Use the card's"; a set `blank` string (a column header) has "Use the default"**; both remove the key. *Rationale:* otherwise a header set to `""`, or an overlay's `header`, could only go back through the JSON tab.
  - **The reserved `claude` card's view is read-only** (a new `readOnlyIf` key). *Rationale:* `claude` isn't a view the user can choose; changing it breaks the card the server writes.
  - **The flag keys (`refRoot`, `readOnly`, `blank`, `multiline`) must be booleans**, checked in both checkers; the banned-API tests no longer ban `structuredClone` and `.at()`, which Chromium 106 has.
  - **The view-option tests check both ways:** nested lists (`COLUMN_KEYS`…) equal their schema's fields; the code's reads of the variables holding a column, section, tile, zone or row, destructured options, and `photo.js`'s reads are all covered.
* **Phase 4 decisions (the rest)** (2026-12-09):
  - *Decided by the orchestrator (Claude), in the Phase 4 brief:* schemas and Form/JSON tabs for dashboards, menus, webhooks and themes; a dashboard's `layouts` shown read-only with a way to edit mode, never a grid editor in the form; a webhook's `when` parsed client-side and on save (as cues are); a theme's `css` as a multi-line code field and its `preview` as a form; a `schema` for every `json` setting; the settings JSON panel and "Other rules" kept as labelled advanced views; an inventory of what is edited where (`docs/graphical-config-audit.md`). *Rationale (the orchestrator's, from the design doc's definition of done):* nothing that needs JSON today should still need it; layouts already have a graphical editor (edit mode), and a second one in a form would drift from it.
  - *Decided by the implementer (Claude) during Phase 4; the rationale is Claude's:*
    - **Three new widgets in `editors.js`: `layouts`, `themeVars`, `textOrJson`.** `layouts` draws each orientation's grid as a small map of positioned boxes (plain DOM), names the cards not placed, and offers **Show it on the screen** (`POST /api/screen {dashboard}`, so the kiosk shows it, held as a manual choice) plus a link to the dashboard. *Rationale:* edit mode is entered by a long-press on the dashboard and there is no URL for it; putting the dashboard on the screen is the step the user needs before the long-press, and the map answers "what does it look like" without leaving the form.
    - **`themeVars` reuses the style-rule property rows** (`propertyMap`), restricted to `--` names: a registry variable gets its registry control, any other `--name` a text field. *Rationale:* the theme editor (Appearance) shows all ~60 variables grouped, which suits designing a theme; the kind form edits the theme as served, and reusing the rows keeps one implementation.
    - **A webhook's `body` is a `textOrJson` (unset / Text / JSON).** *Rationale:* a string body is sent as text and is a template, so it gets the template editor (text box, check, preview against a sample event); an object or list body is data sent as JSON, legitimately JSON, with its strings rendered as templates. Switching converts (text that parses becomes JSON, JSON becomes its text), so nothing is lost by trying the other mode.
    - **The same `textOrJson` edits an http source's and a request action's `body`, and a new `textOrList` a command's `cmd`** (Text, run by the shell, or Program and arguments, a list of templates run without one; text without quotes splits on spaces when switched to a list). *Rationale (beyond the brief):* both had the same "string or JSON" meaning and showed a string body as a JSON-quoted string, and a list `cmd` (the safe, shell-free form) fell back to JSON; the brief asked for anything else JSON-only to be replaced. Quoted text isn't split, since splitting it right needs a shell parser and a wrong split would change the command.
    - **The settings `nodes` are shown read-only** (a new structural `readOnly`: every leaf disabled, no add/remove/reorder), pointing at Paired satellites. *Rationale:* a paired node is a URL here plus a token in secrets; the pairing flow validates the URL and stores the token, and unpairing deletes both. A form that added an entry would make a node with no token; one that removed an entry would orphan its token. A URL change is a re-pair, which also refreshes the token.
    - **`open.command` is a list of plain strings, not templates.** *Rationale:* its placeholder is `{url}` (single braces, replaced by `nodes.open`), not a `{{…}}` template; the template editor would check and preview syntax that isn't used, and suggest `{{url}}`, which would not be replaced.
    - **A schema may now sit on a registry `json` entry** (`rule` and `json`; the lint and both registry tests say so), and the tests require one on every `rule` and `json` setting. *Rationale:* the brief's definition of done, checked mechanically, so a new JSON-only setting fails the tests.
    - **An object may be `optional`** (an "Add …" button while unset, **Remove** while set; adding seeds its required text fields with `""`). Used by a menu item's `from` and a theme's `preview`. *Rationale:* both are absent unless wanted, and an always-shown empty fieldset would store `{}` (which the server rejects for `from`) on the first keystroke and give no way to take it out again. Seeding `""` makes `invalid()` name the missing source action instead of leaving it to a 422.
    - **A map may suggest keys (`keyOptions`, a datalist)**; `chrome` lists its ten UI parts. *Rationale:* the parts are a fixed list the user can't guess, but `chrome` accepts any name, so a select would refuse a name the renderer later gains.
    - **`expr` takes `now` and `snippets` in a schema file**, and a boolean `when` is shown as its text and kept a boolean until edited. *Rationale:* a menu item's `when` is tested on the card the sheet opens on and a webhook's on a bus event, so the browser's "now" would be wrong; snippets give both a list of conditions (the webhook's are the event types). `menus.js` accepts `when: true`, and showing it as JSON would break "nothing needs JSON" for a valid file.
    - **Menu items are folded rows** (summed up by their label); `from` sits under the item's Advanced fold. *Rationale:* the card sheet has six items, each with an action form; folded, the menu reads as its list of labels, as the panel does. `from` is rare and needs a source action, so it shouldn't crowd every item.
    - **The kind titles lose "(JSON)", and the whole-file panel is titled "Edit as JSON: all settings"**, with a note that every setting has its own field. *Rationale:* those labels told the user the kinds were JSON-only, which is no longer true; the whole-file view stays as the explicit advanced view.
    - **The registry text for `open.command` no longer shows a JSON list.** *Rationale:* the help is shown next to the form, which takes one argument per row.
* **Phase 4 review decisions** (decided by the orchestrator, Claude, from the review of a878203; the fixes' details by the implementer, Claude; the rationale is Claude's):
  - **A dashboard saved from the form keeps the server's current `layouts`** (read just before the PUT; none there, none sent). *Rationale:* the form shows layouts but never edits them, and edit mode on a screen may have saved new ones after the form loaded; sending the form's copy undid them.
  - **A theme overlay saved from the form stores only its differences from the built-in** (`overlayBody`, now in `themebody.js` and shared with the theme editor; it also keeps other keys, such as `preview`, where they differ). The server's bare `preset` now carries the built-in's `preview`. *Rationale:* GET serves an overlay merged with its built-in, so saving the form's object froze every built-in variable into the user file, and later changes to the built-in never reached it.
  - **Mode switches never lose or change a value.** A body's Text / JSON and a command's Text / List each remember the other mode's value, so switching back with no edit in between restores it exactly. Text that isn't JSON stays as typed in the JSON box, a rejected edit that blocks Save. A list becomes shell-quoted text; text becomes a list only when the shell would do nothing more than split it on spaces, else `["sh", "-c", text]`. *Rationale:* the first version turned non-JSON text into `{}` and split `a | b` into arguments, so trying the other mode changed what was sent or run.
  - **A `set` action's values have a type per row** (Text, Number, On / off, JSON; by default the value's own). *Rationale:* `night` had to be typed as `"night"`; only objects and lists are JSON by nature.
  - **An HTTP request action has its `timeout`** (a duration, as `http.py` reads it) and HEAD. **A picker tile added and left empty is not stored.** **"Open the dashboard" puts that dashboard on the screen first and asks before leaving unsaved edits.**
  - **A disabled webhook's `when` isn't parsed on save.** *Rationale:* a webhook with a bad `when` (from a hand-edited file) could not even be switched off; `webhooks.py` checks it again whenever it starts one.
* **Final audit (2026-12-09, on v0.9.0, branch `fix/final-json-gaps`)**. The audit (the orchestrator, Claude) found three things that still needed JSON, two data-loss bugs and one ignored setting; the fixes (the implementer, Claude) are listed in [`graphical-config-audit.md`](graphical-config-audit.md#gaps-closed-by-the-final-audit-2026-12-09). The rationale below is Claude's.
  - **Gaps closed:** the action editor's **Edit** offers `layout` as well as `card` (the editors test now also checks every `action.edit` target `actions.js` handles); a satellite's page has the Webhooks panel (a satellite runs webhooks on its own bus, which reversed the earlier "webhooks are home-only" in "Editing satellites from the home's settings page"); a command source's Text-mode `cmd` is always a multi-line box, so a heredoc can be started in the form.
  - **A dashboard's layouts edited in the JSON tab are saved as edited**, even from the Form tab: at Save, layouts that differ from those the editor loaded (or last saved) can only have come from the JSON tab, because the form never edits them. Otherwise the server's current layouts are sent, as before. *Rationale:* the earlier rule (always the server's) protected edit mode but silently discarded an explicit JSON edit after "main saved"; comparing against the editor's own baseline keeps both.
  - **"New" with an id that already exists opens that object** (with a toast: "<id> already exists: opened it"), for every kind. *Rationale (Claude's):* it is the only choice that can't lose data and still lands the user somewhere useful. The usual intent behind typing an existing id is to work on it, and the toast says what happened. Refusing would leave the user to find the id in the list, and an empty editor over the existing object (the old behaviour) replaced it on Save with no warning.
  - **`chrome["show-close"]` is applied** to the show overlay's close button, as the other UI parts are. A test mounts the chrome and checks every part the form offers.

### Editing satellites from the home's settings page
* **Status**: Accepted (built 2026-12-09 on `feat/graphical-config`).
* **Context**: A satellite serves no UI: it answers everything but `/api/health` with 401 without its node token, so its sources (`config/sources/*.json`) and settings (`open.command`, `server.allowedHosts`, `node.name`, `discovery.*`, `update.*`) were edited by hand over SSH or with `curl` and the token. That was the last place config needed JSON. Shaun's rule for the graphical-config work:
  > "it won't be done until everything that currently requires modifying json is replaced with a graphical settings changer."

  The home node already holds each paired satellite's node token and uses it for runs, actions, tests, plugin lists and updates.
* **Decision** (the orchestrator, Claude, for the mechanics):
  - **A proxy on the home node**, `/api/nodes/{name}/...`, mirroring the satellite's own config routes: `config` (GET), `config/settings` (GET, PUT, PATCH), `config/undo`, `config/backups`, `config/{kind}/{id}` (GET, PUT, DELETE), `secrets` (GET names) and `secrets/{secret}` (PUT, DELETE), `sources/{id}/test`, `schemas`, `registry`, `health` (`app/node_config.py`). Only a paired node; the URL and token come only from the stored pairing. Reads need what other protected GETs need (a session or API token under a PIN); writes and Test need the kiosk or a credential, like other satellite writes (which, without a PIN, anyone on the LAN can mint: see "Accepted risk" below). `node.role` and `auth` can't be changed through it (422), ids and secret names are checked before anything is sent, redirects are never followed, and a satellite's schemas must pass the home's checker. The satellite's status and JSON body pass through (422 details included) with the node token scrubbed and its plugins' file paths dropped; its 401/403 is a 502 ("pair it again"); a route it lacks (its router's bare 404/405) is a 501 with `"unsupported": true`; unreachable is a 502 with `"offline": true`.
  - **The same settings page edits it.** "Editing: this node (<name>) / <satellite>…" at the top; the choice lives in the hash (`#node=libre/sources/<id>`), and a banner says "Editing satellite libre". The page's API paths go through one function (`nodePath`) that maps them to the proxy and throws for anything else, so a satellite's page can't write the home's config by mistake. Every editor is the existing one: sources with Form / JSON and Test (which runs on the satellite), settings fields, secrets, the update panel, recent changes and undo.
  - **Which settings apply to a satellite is a registry flag**, `"roles": ["home", "satellite"]` (absent = home only), checked by `app/registry.py lint()` and its JS twin test. Marked: `sourceTimeout`, `node.name`, `discovery.enabled`/`port`/`every`, `open.command`, `server.port`/`maxBodyMB`/`allowedHosts`, `update.mode`/`every`/`prerelease`. Groups and panels that are home-only (Appearance, Dashboards, Cards, Photos, Gestures; pairing, discovery, PIN, tokens, logs; webhooks too until the final audit, see "Graphical config") are hidden, and the banner says where they live.
  - **Version skew:** the forms use the satellite's own `/api/schemas` (what it validates against), and its own `/api/registry` hides settings it doesn't know; when it serves neither (an older release, a 501), the home's are used and the banner says so. Labels, controls and the `roles` flags come from the home's registry.
  - **Same-id sources:** the satellite's source editor notes when the home has a copy with `node` set to it ("the home's copy passes options to this one", with a link), and the home's copy links to the satellite's.
* **Decided by**: the goal by Shaun (the quote above); accepting the no-PIN LAN risk by Shaun (below); the mechanics and the review fixes by the orchestrator (Claude) and the implementer (Claude).
* **Rationale**: Shaun's, for the goal: the quote above. Claude's, for the mechanics:
  - *A proxy, not a satellite UI:* the home already has the token, the pairing and the page; a satellite with its own UI would need its own login and would open a second editor to keep in step. Mirroring the satellite's routes one for one keeps the page a plain API client: the same code with a different path prefix.
  - *No SSRF:* nothing in a request picks a host or a path outside the list, so the proxy can only reach paired nodes, and only those routes.
  - *The same guard as other satellite writes, and what it is worth:* a satellite write can run code there (a `command` source, a Test), like the remote actions that already use `require_kiosk_or_login`. With a PIN it requires a login. Without a PIN it is not a protection, because `POST /api/auth/tokens` is open and any LAN client can mint the credential it asks for; see "Accepted risk". Reads follow the home's own protected GETs, so a PIN protects them as it protects the home's secrets list.
  - *Pairing only through pairing:* a settings write that changes `nodes` (422) would repoint a paired node's URL and send its node token wherever the URL says (the security review's probe did this with a PATCH). Only `POST /api/nodes/pair` and `DELETE /api/nodes/{name}` change it; reads keep it.
  - *`node.role` and `auth` fixed on the server, not only hidden in the UI:* "Edit as JSON: all settings" and the API could still send them; a PATCH that mentions them, or a PUT that changes them from the satellite's current file, is refused.
  - *Hardening from the review:* ids (`check_id`) and secret names are validated before forwarding (`..` would reach other routes); `HEAD` is sent as `GET`; node requests never follow redirects (urllib would carry the `Authorization` header along), for every node call, not just the proxy; a deeply nested answer is a 502, not a 500; the token is scrubbed as sent, URL-quoted, base64, upper, lower and hex (other transforms aren't: only someone who can already write the satellite's config could make it echo one); `schemaform.js` never walks `__proto__`, `constructor` or `prototype`; the page fixes the node an action writes to when it starts (a switch mid-request never redirects a save or an undo), waits for queued saves before switching, and asks before discarding unsaved edits.
  - *A `roles` flag, not a list in the UI:* the registry is where every setting is described, a new setting gets its roles where it is added, and the checker catches a typo. Hiding rather than greying out home-only groups keeps the satellite's page short; the banner explains it. `node.role` is left home-only on purpose: switching a satellite to a home from afar would leave it an open home node without a PIN after its restart; `auth.sessionDays` too, since a satellite has no login.
  - *The satellite's schemas first:* it validates what is saved, so its forms match what it accepts; an older satellite's forms simply lack newer fields, and unknown keys are kept, so nothing is lost either way. Hiding settings its registry lacks avoids saving keys that would do nothing there.
  - *A 501 for a missing route:* "update the satellite" is the fix, which a plain 404 (also "no such object") wouldn't say.
* **Accepted risk (decided by Shaun: "Accept the risk")**: on a home without a PIN, every device on the LAN can run commands on every paired satellite and read its config, through the home; set a PIN to require a login. No loopback-only gating was added; today's behaviour stays, documented plainly (`docs/satellites.md`, `docs/api.md`).
  * **Context**: on a home without a PIN, `POST /api/auth/tokens` is open, so any LAN client can mint an API token and then forward a `command` draft Test (possible before this work) or, through this proxy, save `command` sources, `open.command` and so on. Shaun confirmed the open-LAN no-PIN home on 2026-12-04 ("Decisions confirmed by the user"), and was told on 2026-12-09 that this includes command execution on the satellites; he chose "Accept the risk": keep the behaviour (the LAN is trusted) and document it.
  * **Rationale**: user rationale TBD.
* **Source**: `app/node_config.py`, `app/nodes.py` (`forward`), `app/ui/js/settings.js` (`nodePath`, `nodeRoute`, `SATELLITE_PANELS`, `enterNode`, `copyNote`), `spec/registry.json` (`roles`); `tests/test_node_config.py`, `tests/js/settings.test.mjs`, `tests/e2e/settings-satellite.mjs`; `docs/satellites.md` "Editing a satellite from the home node".

### Releases and auto-update: GitHub releases, tarball installs, auto by default with rollback
* **Status**: Accepted
* **Context**: Shaun asked: "we should add to the board some easy way to auto-update :p we should have this on github, and i wouldn't mind a quick/easy way to push and create a new release with auto updates that check or tags + pulls or something :p". The repo is public on GitHub with no tags or releases yet. Nodes run a `git archive` copy (`~/deckwall-app` on the tablet, where there is no git); satellites run under systemd user units with `Restart=on-failure`, and the tablet under the Termux:Boot supervisor, which restarts the server whenever it exits.
* **Decision**:
  - **Releases**: `scripts/release [patch|minor|major|X.Y.Z] [--dry-run]` bumps `VERSION`, prepends release notes (commit subjects since the last tag, grouped by conventional prefix) to `CHANGELOG.md`, runs `scripts/test`, commits `release: vX.Y.Z`, tags it (annotated), builds a `git archive` tarball and its `.sha256` **before** pushing, pushes the commit and tag, and runs `gh release create --repo shitchell/deckwall` with both assets. It refuses a dirty tree, a branch other than `main`, a `main` behind `origin/main` (after a real fetch, `--dry-run` too) or a `gh` pointed at another repo; a failure from the commit on prints the remaining commands and keeps its temp dir.
  - **Updates come from releases, as tarballs, never git pulls.** Each node polls `GET /repos/shitchell/deckwall/releases` (unauthenticated, ETag-cached, `User-Agent: deckwall/<version>`) every `update.every` (6 h), picks the highest semver release (prereleases only with `update.prerelease`), and compares it with `VERSION`.
  - **`update.mode` is `auto` by default** (`notify` and `off` are the others). Auto installs only **verified** releases (a `.tar.gz` asset plus its `.sha256`): re-fetch the release, download, verify the SHA-256, extract to `APP.new` (one expected top dir, capped at 5000 entries and 200 MB), sanity-check with the same interpreter (`bin/deckwall`, the version, `compileall` over the whole tree, the core modules import, `python -m app --help` runs), write the trial file, move `APP` to `APP.prev` (exactly one kept), move the new copy in, and exit 75 so the supervisor restarts it. A release without a checksummed asset is never installed automatically; only an explicit "Update now" installs GitHub's tag tarball, marked UNVERIFIED.
  - **No install during a trial**: while the running version is on trial (its trial file exists), every install, automatic or manual, is refused with that reason, and the first scheduled check comes no earlier than the healthy mark (120 s).
  - **Crash-loop rollback at startup**: the install writes `APP.trial.json` just before the swap (and removes it if the swap fails); `app/bootguard.py`, run first by `app/__main__.py` for `serve`, counts starts against it; the server deletes it after 120 s of serving. A second start while it still exists rolls back to `APP.prev`, records why in `APP.rollback.json`, and re-executes the command. A rolled-back version is never auto-installed again (a newer one is).
  - **Never a git checkout**: a code dir with `.git` (a directory, or a worktree's `.git` file) or an unwritable parent is never replaced; the status says why.
  - **Satellite plugins**: copies in `DATA/plugins/` are refreshed after a version change only when byte-identical to a copy some version shipped (hashes kept in `DATA/update/plugins-shipped.json`); changed copies are never touched.
  - **The update source is pinned in code**: the repo is the constant `shitchell/deckwall` and the API base `https://api.github.com`. Only the machine itself can override them, by the environment variables `DECKWALL_UPDATE_REPO` and `DECKWALL_UPDATE_API`, read once at startup. There is no `update.repo` setting: a settings write containing one is accepted with an `unknown setting 'update.repo'` warning and ignored, like any unknown key; no API route or CLI command can change either value.
  - **Pinned download paths**: at install time the release is re-fetched from the API (`/repos/<repo>/releases/tags/<tag>`); persisted URLs are never used. The asset and its `.sha256` must each be one file directly under `https://github.com/<repo>/releases/download/<tag>/` (case-insensitive), and the tag tarball exactly `https://api.github.com/repos/<repo>/tarball/<tag>`. `objects.githubusercontent.com`, `release-assets.githubusercontent.com` and `codeload.github.com` are accepted only as redirect targets (https, port 443). An asset anywhere else, including another repo on `github.com`, is refused. With `DECKWALL_UPDATE_API` set, the same paths are pinned on that base's origin.
  - **Recoverable renames**: the swap renames an older `APP.prev` away whole before reusing the name, and the swap and the rollback both rename the running copy away first, so a crash between their two renames leaves no `APP` and a complete `APP.prev`. Supervisors run `[ -d "$APP" ] || { [ -d "$APP.prev" ] && mv "$APP.prev" "$APP"; }` before each start (boot script, systemd `ExecStartPre=`).
  - **Who may install**: `POST /api/update/apply` and the home node's forwarding to satellites need the kiosk or a credential on a home node (the same rule as `POST /api/open`); a satellite's own routes need its node token. Manual checks are limited to one every 30 s and never wait for a running check or install. The unauthenticated status carries reason codes and messages, never local paths.
* **Decided by**: Shaun: wanting an easy release command and auto-updates (the ask above). Orchestrator (Claude): tags plus GitHub releases, tarball installs rather than git (there's no git on the tablet), auto by default with rollback, never replacing a git checkout; and, as a security call, the update source pinned in code with an environment override only. Implementer (Claude, a subagent): the trial-file mechanism, the plugin manifest, the kiosk-or-credential rule for installs, polling the release list rather than `/releases/latest`, ignoring (with a warning) rather than rejecting a written `update.repo`; and, from the security review of a8d9e07 (orchestrator's list), the pinned paths, no install during a trial, the trial file before the swap, the wider sanity check, fail-closed auto installs, the rename order and the release-script safeguards.
* **Rationale**: Shaun's: TBD (beyond the ask, quoted above). Claude's:
  - Tarballs, because the tablet has no git and every node already runs a `git archive` copy; a release asset with a checksum is the same artefact deploys ship today.
  - Auto by default, because the ask is for updates that happen without effort; the rollback is what makes that safe on a kiosk nobody watches.
  - The rollback has to live at startup, inside the new code's first module, because both supervisors only re-run the same command. `bootguard` imports nothing but `app.VERSION`. The sanity check compiles every file (so a syntax error in `app/__main__.py`, which would stop the guard from ever running, or in a lazily imported module is caught), imports the core modules and runs `python -m app --help`, all before the swap. That is not proof: a new version can still fail at run time (a bad import inside a function, a config it can't read), and only the trial window covers that, for 120 s.
  - No install during a trial, and the first check only after the healthy mark: an install then would move the unproven version into `APP.prev`, deleting the known-good copy, so a later rollback would land on the unproven one.
  - The trial file before the swap: written after it, a failed write would leave new code live with no rollback protection. Before it, a crash in between leaves a trial for a version that isn't running, which the old code drops.
  - Fail closed without a checksum in auto mode: nobody watches an automatic install, so it must not install something nothing verified; a person pressing "Update now" can accept that, and the status says it is unverified.
  - Counting starts rather than timing them: the trial file is deleted after 120 s of serving, so "a second start while it exists" is exactly "died within the window", whatever the supervisor's backoff. A clean stop by a signal resets the count, so restarting a node by hand during the window isn't taken for a crash; a deploy deletes the trial file.
  - Re-executing in place keeps the pid (systemd sees nothing) and avoids a second backoff on the tablet.
  - The release list rather than `/releases/latest`: one code path for both prerelease settings, and the highest version wins instead of the newest date.
  - Installs need the kiosk or a credential, because installing code is a bigger step than a config write, and without a PIN every LAN browser may write config.
  - Orchestrator (Claude), the security call: the repo decides what code runs, so it must not be settable over the network. As a setting, anyone on the LAN could repoint a home node without a PIN, and auto mode would install that code: remote code execution. Pinned in code, with an environment override, only someone who can already run commands on the machine can change it.
  - Implementer (Claude): a written `update.repo` is ignored with the existing `unknown setting` warning rather than rejected, because that is how every unknown settings key is handled, and rejecting one key would need a special case in the settings routes. The updater never reads it, so the effect is the same.
  - Pinning paths, not hosts: a host allowlist alone accepted any repo's assets on `github.com`. Pinned to `<repo>/releases/download/<tag>/` and re-fetched at install time, the persisted `state.json` (which a host check alone couldn't vouch for) no longer decides any URL; the checksum still comes from the same API answer as the tarball, so this guards against a wrong or stale URL, not against a compromised GitHub account.
  - The rename order: the second rename can't come first (a directory can't be renamed over a non-empty one), so the best order is the one whose half-way state is "no `APP`, complete `APP.prev`", which one `mv` repairs. A symlink layout (`APP` a symlink to a versioned dir, swapped by an atomic `rename` of a new symlink over it) would remove the half-way state altogether. It was tested on the K88 (Termux, kernel 3.10, Python 3.8.0: `os.symlink` + `os.replace` over an existing symlink works), but it changes the install layout and `scripts/deploy`, so it is proposed, not adopted (see the next entry).
* **Source**: `scripts/release`, `app/updater.py`, `app/bootguard.py`, `app/update_api.py`; `tests/test_updater.py`, `tests/test_release.py`; `docs/deploy.md` ("Releases", "Auto-update")

### Proposed: a symlink layout for atomic code swaps
* **Status**: Deferred (proposed, not adopted)
* **Context**: the security review of the self-update (a8d9e07) noted that a crash between the two renames of a swap or a rollback leaves no code dir; the fix for now is a recovery line in every supervisor (`docs/deploy.md` "Recovering from a crash mid-swap").
* **Decision**: proposed: install each version in its own dir (`APP.versions/X.Y.Z/`) and make `APP` a symlink to the current one. A swap or a rollback is then one atomic `os.replace()` of a new symlink over `APP`, so there is no half-way state and no recovery line is needed; `APP.prev` becomes "the previous symlink target". Not adopted yet: it changes the install layout, `scripts/deploy`'s install step and the boot script, and existing nodes need a one-off migration.
* **Decided by**: implementer (Claude, a subagent), at the orchestrator's request to propose it with evidence but not switch.
* **Rationale**: Claude's: evidence that it works where it matters most: on the K88 (Termux `apt-android-5`, kernel 3.10.84, Python 3.8.0), `os.symlink("v2", "app.tmp"); os.replace("app.tmp", "app")` over an existing `app -> v1` symlink left `app -> v2`, and reading through it gave the new content (2026-12-09, in Termux's `$TMPDIR`, cleaned up). Termux itself relies on symlinks throughout its prefix, and `rename(2)` over a symlink is atomic on Linux.
* **Source**: the a8d9e07 review; `docs/deploy.md`

### Layout edit mode gets a dashboard toolbar: place, remove, grid size, automatic layout
* **Status**: Accepted (2026-12-09)
* **Context**: an audit of what still needed JSON after the graphical-config work found three layout gaps. (1) A card in a dashboard's `cards` with no `place` in the current orientation's layout is not drawn (`layout.js` `computeLayout`), and edit mode refused it ("this card has no place on the dashboard"), so a card added to a laid-out dashboard through the new dashboard form could not be shown without editing JSON. (2) Edit mode kept the grid it started with. (3) There was no way to delete an orientation's layout or one card's place. Shaun's rule for the graphical-config work: "it won't be done until everything that currently requires modifying json is replaced with a graphical settings changer."
* **Decision**:
  - Edit mode gets a toolbar for the dashboard (`.edit-bar`, at the bottom; at the top when the selected card reaches under it, or with none selected when fewer cards are under the top; a tap on its empty strip flips it): **Cards *n*** (the tray of unplaced cards, and of Missing places), **Grid *c*×*r*** (steppers), **Remove** (the selected card's place), **Auto…** / **Create layout**, **Done**.
  - Edit mode can run with no card selected. A way in that needs no card: the drawer's **Edit layout** (`{"edit": "layout"}`, hidden when `layoutEdit.enabled` is false). Edit mode opens with the tray showing when the dashboard has unplaced cards. A tap through the scrim on a drawn, visible card selects it (it used to end edit mode); a tap on the selected card does nothing; a tap on empty space or Done ends it. A dashboard switch ends it too.
  - Placing: a tap puts the card at the first free spot, row by row, at its natural size (its `size` s/w/t/l in autoflow cells, i.e. `--auto-cols` columns and `--auto-row` + gap rows, converted to the grid's tracks), or, when nothing that big is free, the largest size that fits anywhere (by area, then height); a drag drops it centred on the finger with the snap outline, at the largest size up to the natural one that fits there; a drop on a card is refused and a drop on the toolbar cancels. On a tray long enough to scroll, a quick vertical swipe scrolls it (the chips are `touch-action: pan-y`) and a drag starts sideways or after a 250 ms hold; on a short tray any movement drags. The placed card is then selected (`editlayout.js` `naturalSpan`, `firstFree`, `placeAt`).
  - Grid size: places are kept as they are; new tracks are added at the right and bottom; a shrink that would cut a card, Missing places included, is refused with a toast naming it (`resizeGrid`). Not proportional scaling.
  - Automatic layout: an in-page prompt (not `confirm()`), which says it can be undone with Settings → System → Recent changes → Undo newest change while it is still the newest change; then `layouts.<orientation>` is deleted (and `layouts` when it was the last) and edit mode ends. On autoflow the button is **Create layout**, which saves the layout edit mode froze from the screen; the implicit freeze-and-save on the first move or resize stays.
  - Saves (Auto… included) are optimistic and go through one queue, one PUT at a time. Each PUT is the store's current dashboard with only this orientation's layout replaced, so another screen's change to the cards or the other orientation is kept. A failed PUT rolls the editor and the store back to the last layout the server confirmed, toasts, and drops the saves queued behind it (they were built on the failed one).
  - **Missing places** (review finding): places for ids not in `cards`, and places of cards in `cards` whose card was deleted, are listed in the tray under "Missing", each with a Remove; they count for a grid shrink. A card removed from `cards` mid-edit becomes Missing; added back, it gets its place again when that is free, else it goes to the tray. A place that can't be drawn counts as no place (the card is in the tray).
* **Decided by**: Shaun (the rule that nothing may need JSON); the orchestrator (Claude) for the gaps and the toolbar's contents, in the brief, and the review findings (the other orientation kept, rollback with overlapping saves, Missing places, hidden and selected cards, tray touch); implementer (Claude, a subagent) for the mechanics below.
* **Rationale**: user rationale: the quote above. Claude's (the implementer's):
  - *Keep places on a grid change, refuse a cutting shrink,* rather than scale proportionally: on fine grids such as `[32, 128]` rounding a proportional scale moves and resizes every card by a track or two and can create overlaps that then need resolving, so a single tap would rewrite the whole layout; keeping places changes nothing the user didn't ask for, is exact, and can never lose a card. Adding a row then makes room at the bottom, which is what placing another card needs. The cost: growing makes the existing cards a little smaller (tracks always fill the screen).
  - *The drawer's Edit layout* is the way in that needs no card: when every card is unplaced nothing can be long-pressed, and the drawer is where the screen's other whole-dashboard actions are. Opening the tray by itself covers the common case (a card just added in Settings) without a further tap.
  - *A tap on a card selects it* because with a toolbar edit mode is a place to work on the whole layout, and leaving and long-pressing again for each card is slow; Done and a tap on empty space still leave.
  - *Ending edit mode after Auto…*: the layout being edited no longer exists; re-entering freezes the automatic one again, which is what Create layout saves.
  - *Natural size from the autoflow cell* so a card placed from the tray looks about as big as it would in autoflow, on any grid.
  - *Missing places listed with a Remove, not dropped:* they are stored config the user may still want (a card taken off `cards` for a while keeps its spot), and dropping them on the first save would lose data silently; listing them makes the room they take visible and removable without JSON, and a refused shrink can name them.
  - *Queue and last-confirmed rollback, PUTs built from the store:* a rollback to "the state before this save" is wrong once saves overlap (two quick failures left the screen showing an unsaved grid that the next save then persisted), and a PUT of the dashboard as it was on entry reverted other screens' changes to the other orientation and the card list (review findings with probes, orchestrator).
  - The toolbar covers ~56 px at one edge; a tap on its empty strip flips it, so a card under it can always be reached.
* **Source**: `app/ui/js/editmode.js`, `app/ui/js/editlayout.js` (`cardAt`, `naturalSpan`, `firstFree`, `placeAt`, `resizeGrid`, `cleanPlace`), `app/ui/js/app.js` (`editing()`), `app/ui/js/actions.js` (`{"edit": "layout"}`), `app/ui/js/chrome.js` (drawer), `app/ui/css/chrome.css` (`.edit-bar`); `tests/js/editlayout.test.mjs`, `tests/js/editmode.test.mjs`, `tests/js/actions.test.mjs`, `tests/js/chrome.test.mjs`, `tests/e2e/edit-layout.mjs` (step 5); `docs/config.md` ("Dashboards"), `docs/USER-GUIDE.md` ("Arranging a dashboard")

## Todo providers (2026-12-09)

### Todo providers: a core `todo` kind, per-node providers, merged and routed across nodes
* **Status**: Accepted (built 2026-12-09/10 on `feat/todo`: f033e0f, 307ee89, 8de9fd0, b2b5ce8, cdd7f7e, plus the docs and `tests/e2e/todo.mjs`).
* **Context**: The K88's Todo card was a `file` source (`md-checklist`) with `checklist.*` actions on one file on the tablet. Shaun, after being shown that:
  > "oh, and as another todo: can we have the todo cards sort checked items to the bottom? and i need to figure out some easy way to update those cards :p where do they source the todo items from?"

  Then, answering "How would you like to update todo items?":
  > "can we have different todo sources? i would like if each satellite had a todo plugin that could merge items from different sources -- jira, a text file, a google keep note, whatever... each plugin should adhere to a sort of ABC that defines methods for reading and completing items. ideally, we could also define parents so that we could have nested checkboxes. to start with, i'd just have a text file on libre, a text file on the work laptop, and a text file on the tablet. my main dashboard would use the tablet + libre as sources for its todo list (merged), and the work dashboard would just use the work laptop's text file. configure those text files to live wherever you like, but the plugin should read a config to determine where any text files live. when addinxg new items in the browser for a card that is merging sources, i would have the card define a specific source for new todo items. not all todo sources need support new entries (e.g.: if we have the work laptop supplying jira as a source, it would be more than i card to tackle right now trying to figure out a sane way to add a new todo item and have it added to a board and add details... so something like `work:jira` would simply not be a valid target for new todo items. `work:text` would be -- it would add a new row to the text file). lastly: we need some way to remove items fro mthe list. idk if we want to start tracking timestamps (creation, checked, etc...) with a timer for when they get removed or just delete them from the source or what... i think timestamps would be ideal? but we need some way to remove them"
* **Decision**:
  - **Shape** (Shaun's pick, "Core todo kind + providers"): a core `todo` source kind and `app/todo/`: a `TodoProvider` base class (`read`, `set_done`; optional `add`, `remove`, `archive`; capability flags `can_add`, `can_remove`, `can_archive`), an `Item` model (`id`, `text`, `done`, `parent`, `created`, `done_at`, `url`, `provider`), and a built-in `text` provider (a markdown checklist, two-space nesting, `<!-- id: c: d: -->` metadata, atomic writes). Plugin providers export `PROVIDER = <subclass>`. Each node (satellites included) configures its own providers in a `todo` settings group (`todo.providers`, `todo.archiveAfter`), editable in `/settings`.
  - **Merging and routing:** a `todo` source with `from: ["<node>:<provider>", ...]` merges providers across nodes on the home; `addTo` names where new top-level items go and must be in `from` and able to add (checked on save against each node's `GET /api/todo/providers`); toggle, remove and sub-item adds go to the item's own provider, on its own node, through new `/api/todo/*` routes with the node token.
  - **Removal** (Shaun's pick, "Archive after a delay"): a finished top-level tree is archived `archiveAfter` (24 h) after its newest `d:`, into `<name>.done.md`; a provider that can't archive hides it instead. Remove (long-press → Remove, confirmed) deletes an item and its subtree.
  - **Nesting** (Shaun's pick, "Parent cascades, auto-completes"): checking a parent checks its descendants; checking the last open child checks the parent, recursively; unchecking a child unchecks its ancestors. Parents show `done/total` of their direct children.
  - **Adding** (Shaun's pick, "➕ row when focused"): the `todo` view has a ➕ row (a real `<input>`) while the card is focused; Enter adds to `addTo` and keeps the field open. Long-press → Add sub-item asks through a generic `input` action (`{"input": LABEL, "then": ACTION}`, `{{input}}`).
  - **Order:** open items first (file order; providers in `from` order), then done items, newest first, at every level of the tree. This answers "sort checked items to the bottom" for todo cards, so the generic sort `as: "bool"` first proposed for it was dropped.
  - **Scope by YMGNI** (the orchestrator's estimates, the table approved by Shaun): in: plugin providers (`PROVIDER = …`), `url` on items (Open in the menu), the generic `input` action; out: due dates and priorities (the comment has room for more `key:value`), editing an item's text on the tablet, two-way sync (each provider's business), drag reordering.
  - **Mechanics (the orchestrator's, plan open questions 1–15, all accepted as recommended):**
    1. New node routes (`GET /api/todo/providers`, `POST /api/todo/read`, `POST /api/todo/providers/{name}/{op}`) over the existing pairing, transport and node-token auth, rather than the `/run` route (which needs a source id on the satellite).
    2. A comment id is kept whatever happens to the text; a line without one gets `t` + 5 base36 chars of `sha1(text)` (`-2`, `-3` for repeats), written on the next deckwall write, never by a read; a duplicate comment id keeps the first; actions carry ids only; a stale id fails with `item not found (the list changed); refreshing`.
    3. Every write is read-modify-write under one process-wide lock shared with the `checklist.*` builtins (`FILE_LOCK`), then an atomic replace; other lines, line endings and a BOM are kept byte for byte. **An editor holding a stale copy can still overwrite the card's changes when it saves: documented, not prevented.**
    4. Archiving happens on read (no scheduler task); a done item without `d:` gets `d:<now>` on the first read, which starts its timer; those are the only writes a read makes.
    5. `c:`/`d:` are local time to the minute (`2026-12-09T22:00`); the wire carries epoch seconds, shown only through `units`; the one file-format `strftime` is allow-listed in `tests/test_units_guard.py`.
    6. Shape checks in `validate()`; the capability check (`can_add`) in the API's config save, which can reach other nodes (cached 30 s, 3 s timeout); an offline node saves with a warning.
    7. A remote add/toggle/remove needs the kiosk or a login, decided by the **target provider** (a todo source has no `node`); local providers follow the normal rules. Text is cleaned (no CR/LF or `<!--`/`-->`, ≤ 500 chars, non-empty), ids and provider names are pattern-checked, and the provider must be in the source's `from`.
    8. Views may export default row rules (`ITEM_ON`), placed before the card's `items.on` so a card's rule wins; a built-in `todo-item` menu is used when no `menus/todo-item` exists; the ➕ row asks `app.js` to run its action through a bubbling `card-action` event.
    9. The `input` action: `{"input": LABEL | {label, placeholder?, value?}, "then": ACTION}`, a bottom sheet with a real `<input>`; Cancel or empty text runs nothing; `then` sees `{{input}}`.
    10. Cascade within one provider only; **unchecking a parent leaves its children as they are** (tapping it again re-checks them); the base computes every `(id, done)` change and hands them to `set_done_many` (one write in the text provider).
    11. Progress counts direct children; order applies at every level; the archive unit is a finished top-level tree, aged by its newest `done_at`; remove deletes a subtree without archiving it.
    12. A plugin module is valid with `KIND` + `fetch`, with `PROVIDER`, or both; provider kinds are their own namespace (`text` reserved); a provider is instantiated per operation from the current module (hot reload).
    13. `DEFAULT_SETTINGS["todo"] = {"providers": {}, "archiveAfter": "24h"}`, both keys `roles: ["home", "satellite"]`, in a new `Todo` settings group shown on satellites too; a relative `path` is under the data dir.
    14. Migration of the three nodes after the v0.11.0 release (the orchestrator's to do; not part of this build).
    15. No shared JS rules: cascade, progress, archive and order run only in Python; the client's optimistic toggle flips only the tapped row, and the refresh brings the rest.
  - **Further calls made while building (the orchestrator's, in reviews):** the ➕ row sits at the **top** of the list; offline `addTo` makes it read-only (not disabled), so focus, keyboard and text stay; text typed in it travels as `{{input}}` so a typed `{{…}}` is stored literally; `home:x` and `<this node>:x` are one provider (naming both is refused; without `from`, `addTo` must be local); a remote read gives up after 8 s; a satellite's reply is validated as a tree (unique ids, known parents, no cycles, ≤ 2000 items, ≤ 16 levels) before it reaches the merge; fenced code blocks are skipped by the text parser.
* **Decided by**: Shaun: the ask; the four multiple-choice picks (Shape "Core todo kind + providers", Removal "Archive after a delay", Nesting "Parent cascades, auto-completes", Adding "➕ row when focused"); the design's sections 1–3 and the YMGNI table, each approved with "looks good :)" (section 2 carried the order that dropped `as: "bool"`). Orchestrator (Claude): the YMGNI estimates and in/out calls, the plan's open questions 1–15 (resolved 2026-12-09) including #3 and #10, and the further calls above.
* **Rationale**: Shaun's: the ask, quoted above. For the picks:
  - Shape: his words ask for providers behind a common interface ("each plugin should adhere to a sort of ABC that defines methods for reading and completing items") on each node ("i would like if each satellite had a todo plugin that could merge items from different sources"); why a core kind rather than a plugin: TBD.
  - Removal: "i think timestamps would be ideal? but we need some way to remove them"; why archiving after a delay rather than deleting: TBD.
  - Nesting: "ideally, we could also define parents so that we could have nested checkboxes."; why cascading and auto-completing parents: TBD.
  - Adding: the `addTo` part is his ("i would have the card define a specific source for new todo items", "something like `work:jira` would simply not be a valid target for new todo items"); why a ➕ row when focused: TBD.

  Claude's (the orchestrator's):
  - Core rather than plugin-only: plugins can't share helper modules, so the shared contract (`TodoProvider`, the rules) has to live in core for every provider to subclass it.
  - The rules live once in the base, so a new provider (jira, Keep) only reads and writes; cascade, progress, archive and order can't drift between providers.
  - #1: a `node:` source needs a source configured on the satellite, but the ask names providers (`work:text`) with nothing configured there; new routes over the same pairing and token add no new exposure (a satellite already requires its token on every route).
  - #2: ids must survive hand edits of the text once stamped, and a read must never write the file under an editor; a text-derived id is stable until deckwall's first write stamps a real one.
  - #3: no locking protocol exists that editors honour, so preventing the overwrite isn't possible; the lock still makes deckwall's own writers (and the old `checklist.*` source during the migration) safe against each other.
  - #4: a todo list is polled while its card is in use, and nobody sees a list nobody reads, so archiving at the next read is harmless and needs no second timer that knows every provider.
  - #5: the file stays readable when opened; display goes through `units` like every other time.
  - #6: `validate()` can't reach the network and runs in an executor; blocking a save because a laptop is asleep would be worse than a warning, and actions re-check at run time.
  - #7: the existing rule for satellite writes, applied per target because a todo source spans nodes; the text cleaning stops a typed line from forging another line or a metadata comment.
  - #8: views had no way to run actions; default rules keep the card's own `items.on` in charge, and the built-in menu follows the built-in card sheet's pattern.
  - #9: one component serves the sub-item prompt and any other card that wants text (the YMGNI "in" call).
  - #10: unchecking a parent is often a mis-tap; leaving the children keeps the work recorded in them, and one more tap restores the parent and them.
  - #11–#13: the smallest definitions that make `1/2`, archiving and per-node settings well defined; `{}` as the default avoids "unknown key" warnings for provider names.
  - #15: the cascade arrives with the refresh that follows every action within 5 s anyway; a second implementation in JS would need a vector file to stay in step.
  - ➕ row at the top: the on-screen keyboard covers the bottom of the K88's screen, so a row at the bottom of the list would be hidden by the keyboard it opens.
  - `as: "bool"` dropped: the todo order already puts checked items at the bottom, at every level of the tree, which a flat sort over rows can't do for nested items, so the ask that motivated it is met without it.
  - Read-only rather than disabled when `addTo` is offline: a disabled field loses focus and closes the keyboard, and the design says the row keeps the typed text.
  - The 8 s remote read: below the 20 s source timeout, so one sleeping laptop can't time out the whole list and the other providers' items still arrive.
  - Validating a satellite's reply: the satellite is paired, but its reply still feeds a tree walk; a malformed one must fail that provider, not the merge.
* **Source**: `docs/plans/2026-12-09-todo-design.md` (the ask, sections 1–3, YMGNI table); `docs/plans/2026-12-09-todo.md` ("Open questions", resolved 2026-12-09; Batches A–F); `app/todo/`, `app/sources/todo.py`, `app/api.py` (`/api/todo/*`, the todo branch of source actions and config save), `app/nodes.py` (`todo_read`, `todo_act`, `todo_providers`), `app/plugins.py`, `app/ui/js/views/todo.js`, `app/ui/js/actions.js` (`input`), `app/ui/js/chrome.js` (`ask`, `todo-item`); `docs/config.md` ("Kinds" → `todo`, "Todo lists", "Todo cards"), `docs/api.md` ("Todo lists"), `docs/satellites.md`, `docs/USER-GUIDE.md`; `tests/e2e/todo.mjs`

## Card title bar (2026-12-11)

### `showTitle`: hide a card's title bar without removing its title
* **Status**: Accepted (built 2026-12-11 on `feat/show-title`)
* **Context**: Shaun asked (2026-12-11): "can we add an option to cards to hide their title?" A card's title bar was shown whenever its title was non-empty, but removing the title to drop the bar also removed the card's name from its menu (`{{card.title}}`), the edit-layout tray and the settings lists.
* **Decision**:
  - A card key `showTitle`: `true` (default; absent = shown), `false`, or a value rule spec of booleans over the card context, resolved on every render like `visible` (e.g. `[false, {"when": "card.focused", "value": true}]`). Off hides `.card-title` (`hidden`); the body takes the space; chips and the menu icon are unaffected; an empty title stays hidden either way.
  - Allowed in the `focused` overlay (a display key, like `title`).
  - Validation is strict (`app/config.py` `_validate_bool_rule`): a boolean, a lone `{when, value}`, or a list of booleans and `{when?, value}`; every `value` a boolean, every `when` a string that parses. Anything else is a 422 naming the element.
  - Form: "Show the title", a `rule` of `bool` (default on) right after Title, as `visible` is presented.
* **Decided by**: Shaun (the feature, through the orchestrator's brief; rationale TBD); the orchestrator (Claude) for the key's shape (bool or value rule spec, focused overlay allowed if the pattern allows it); implementer (Claude, a subagent) for the strict validation and the form placement.
* **Rationale**: the feature itself: Shaun's, TBD. Claude's (the orchestrator's), for the shape: hiding the bar is a separate switch from the title text so the card keeps its name in menus and settings; it takes a value rule spec, like `visible`, so one key covers both "always hidden" and "shown only while focused" at almost no extra cost (the rule resolver already exists). Claude's (the implementer's): strict booleans rather than any truthy value (as `visible` is unvalidated) so a typo such as `"false"` (a truthy string) is refused on save instead of silently showing the title; placed after Title in the form (not under Advanced) because it is about the title and is one of the common reasons to open a card's form.
* **Source**: `app/ui/js/card.js` (`renderCard`), `app/ui/js/focused.js` (`FOCUSED_KEYS`), `app/config.py` (`_validate_bool_rule`, `FOCUSED_KEYS`), `spec/schemas/cards.json`; `tests/js/card-title.test.mjs`, `tests/js/cardform.test.mjs`, `tests/js/focused.test.mjs`, `tests/test_config.py` (`test_show_title`), `tests/test_schemas.py`; `docs/config.md` ("Cards", "Focused overlay"), `docs/USER-GUIDE.md` ("Adding cards and sources")

## Following a satellite to a new address (2026-12-15)

### A paired node follows its satellite to a new LAN address, proved by an HMAC challenge
* **Status**: Accepted (built 2026-12-15 on `feat/node-follow`)
* **Context**: Shaun moved the K88 and libre to another Wi-Fi on a different LAN (10.0.0.0/24). The K88 heard libre's discovery broadcast from its new address, listed it as discovered and paired, and marked it **online**, while every request still went to the stored `http://192.168.0.203:8090` and failed; re-pairing by hand fixed it. His ask (2026-12-15):
  > "i moved to another wifi on a different lan, and i wanted to do two things:
  >
  > 1) i am not seemingly able to see the claude status info on my libre? why is that? i'd
  > love if, once a satellite is paired, the tablet + satellite can find each other on the
  > lan without issue"

  Asked "When a paired satellite proves itself at a new LAN address, when should the tablet switch to that address?" (multiple choice), he picked **"Only if the old one fails"**.
* **Decision**:
  - **When to switch** (Shaun): only when the stored URL fails (a fresh `GET /api/health` fails, or answers as another node). Per the rule that an asked tie becomes a setting, it is `settings.discovery.follow` (advanced): `"unreachable"` (default, his pick), `"always"`, `"off"`.
  - **Proof without the token** (the orchestrator, Claude): a new open route on every node, `POST /api/node/prove` `{nonce}` → `{node, mac}`, `mac` = HMAC-SHA256(node token, `node-prove|name|address|nonce`). The home sends only a random 64-hex nonce to the announced address and compares with `hmac.compare_digest`. The token is never sent to a discovered address.
  - **The proof is bound to the address** (the implementer, Claude; a change to the design, which had `label|name|nonce`): `address` is the `host:port` the request arrived at on the satellite's own socket (not the `Host` header), and the home computes it for the address it contacted.
  - **Throttled and refused when unusable** (the implementer, numbers revised after review): 10 per client IP and 600 overall per minute (429); a 403 without a node token or with one shorter than 24 characters. The home treats a 429 or 5xx as "busy" (a fixed 30 s or `Retry-After`, never doubled) and a 403 as "needs a longer token", not as a wrong proof.
  - **Honest online marking** (the orchestrator): a discovery packet marks a paired node seen only when it comes from its stored URL's `host:port`.
  - **`node.moved` `{name, from, to}`** (the orchestrator), also a `nodes` frame on `/api/live`.
  - **Bounds** (the orchestrator, refined by the implementer and the review): one attempt per node at a time, and when one fails the newest other non-backing-off address the node was heard from is tried at once; never from an `https://` stored URL (a follow builds `http://<ip>`; a hostname URL becomes an IP); a failed host backs off 30 s doubling to 15 min, keyed by (node, packet source host), not by port; 256 backoffs remembered; a satellite without the route (router 404) is never switched and logged once.
  - **Scope: LAN broadcast only** (the orchestrator). A node on another network (the work laptop through a tunnel or port forward) is out of scope: re-pair it.
  - **The HMAC label** is a wire string, so it is neutral (`node-prove`), per the naming rule (only `DISCOVERY_TAG` carries the product name).
* **Decided by**: Shaun (the ask; "Only if the old one fails"); the orchestrator (Claude) for the mechanism, honest marking, the event and the scope; the implementer (Claude, a subagent) for the address binding, the throttle numbers, the short-token refusal, the setting's other values and the backoff key.
* **Rationale**:
  - The goal: Shaun's ask, quoted above. "Only if the old one fails": rationale TBD.
  - Claude's (the orchestrator's), *HMAC challenge instead of sending the token:* a discovery packet is unauthenticated UDP that anyone on the LAN can send; sending the token to whoever announces would hand it to a spoofer ("a spoofed discovery packet must not harvest tokens"). A keyed MAC over a fresh nonce proves possession without revealing the key, and the home already holds the token to check it.
  - Claude's (the orchestrator's), *honest online marking:* "online" was true for a node no request could reach, which hid the failure that started this; online must mean the stored URL works, since that is where requests go.
  - Claude's (the orchestrator's), *`node.moved`:* tiny to emit, and a webhook or toast can tell the owner the address changed (YMGNI table in the design).
  - Claude's (the orchestrator's), *LAN only:* discovery is a broadcast, so only same-LAN nodes are heard; following tunnels would need several stored URLs per node, judged unlikely to pay off (design YMGNI table).
  - Claude's (the implementer's), *binding the address:* without it, a LAN attacker announces as `libre` from its own address, relays the home's nonce to the real satellite's open prove route, returns the genuine answer, and the home would switch to the attacker and then send it the token with the next request. Binding the proof to the address the satellite was reached at (its own socket, which a relay can't change, unlike `Host`) makes a relayed proof fail; `tests/test_api.py` `NodeFollowIntegrationTest` shows the relay is refused, and fails if the binding is removed. The cost: a satellite reached through a port forward or NAT can't prove itself at the forwarded address, which the LAN-only scope already excludes.
  - Claude's (the implementer's), *short tokens refused:* a proof is an offline-checkable function of the token, so anyone on the LAN could collect one and brute-force a short hand-set token offline. Generated tokens (43 characters, 256 bits) are far beyond that; 24 is a floor for hand-set ones.
  - Claude's (the implementer's, revised by the security review), *the throttle:* the route is open, so it is limited like logins, but by count (an HMAC is cheap, unlike PBKDF2). The per-IP limit is over TCP, so it can't be spoofed; the overall cap was 60/min, which let a few flooding LAN clients make the home's real attempt get a 429, read as a wrong proof (15 min backoff). Now 600/min, and a 429/5xx is "busy" with a short fixed backoff.
  - Claude's (the review's), *trying the next address after a failure:* announcements from changing fake source IPs could each hold the node's single slot for 3–8 s and keep the real address waiting; moving straight on to the newest untried address bounds that delay.
  - Claude's (the review's), *no follow from https:* a follow always builds `http://<packet source>:<port>`, which would silently drop TLS.
  - Claude's (the implementer's), *backoff by host, one attempt per node:* the announced port is attacker-chosen, so per-URL backoff would let one host make endless attempts; a node can only be in one place, so parallel attempts for it buy nothing.
  - Claude's (the implementer's), *`"always"` and `"off"` values:* the setting rule needs an off switch; `"always"` is the other obvious answer and costs one branch, since the proof is what makes a switch safe.
* **Source**: `docs/plans/2026-12-15-node-follow-design.md`; `app/nodes.py` (`on_packet`, `follow`, `node_address`), `app/auth.py` (`prove_mac`, `node_proof`, `begin_prove`), `app/api.py` (`POST /api/node/prove`, the guard), `app/httpd.py` (`Request.local`), `app/config.py` / `spec/registry.json` (`discovery.follow`); `tests/test_nodes.py` (`FollowTest`), `tests/test_auth.py`, `tests/test_api.py` (`NodeProveTest`, `NodeFollowIntegrationTest`), `tests/test_httpd.py`; `docs/api.md` ("Following a node to a new address"), `docs/satellites.md` ("Moving to another network"), `docs/config.md`

## Todo: a parent whose sub-items are all done is done on read (2026-12-15)

### The "last open child checks the parent" rule also holds on read, one direction only
* **Status**: Accepted (built 2026-12-15 on `fix/todo-parent-on-read`)
* **Context**: the cascade ran only inside a deckwall toggle. Sub-items checked by editing the file directly (other Claude sessions editing the work satellite's list) never completed their parent. Shaun (2026-12-15):
  > "for the todo list, i believe if all subtasks are done, a parent task should be marked done? ... i have a "Create a farmhand Claude skill: ..." todo item with 3 child tasks in the work satellite, and though all children are marked done, the parent is not"
* **Decision**:
  - **Completion on read** (the orchestrator, Claude): `TodoProvider.items()`, in the shared base, so every provider, marks done each open item that has sub-items, all done (bottom-up, so nested trees resolve), before archiving. A provider persists it through an optional `complete_parents(stamps)` hook; the `text` provider re-reads the file under the lock, re-checks each parent, and writes its `[x]` and `d:` in one write. Without the hook (plugin providers by default) the parent is shown done (derived) and nothing is written; a read never calls `set_done`. A failed write is logged and the read still returns the corrected list.
  - **One direction only** (the orchestrator): a done parent with an open sub-item stays as it is on read.
  - **`done_at` = the newest sub-item's** (the orchestrator), or the read time when none has one. Archiving then counts `archiveAfter` from that sub-item.
* **Decided by**: Shaun (the ask, quoted above); the orchestrator (Claude) for the mechanism.
* **Rationale**:
  - The goal: Shaun's ask, quoted above. Why parents auto-complete at all is the earlier nesting pick, "Parent cascades, auto-completes" (rationale TBD).
  - Claude's (the orchestrator's), *on read, in the base:* the file is shared with editors and other tools that know nothing of the cascade, so the rule can only be enforced where deckwall sees every change, the read; putting it in the base keeps it one rule for every provider, like the "a done item without `d:` gets one on read" archive stamp.
  - Claude's (the orchestrator's), *one direction only:* on read deckwall can't tell which side changed. A done parent with an open sub-item may be a sub-item added or reopened later (the parent should reopen) or a parent checked by hand without its sub-items (they should be checked); guessing either way could undo the owner's edit. Completing a parent whose sub-items are all done is unambiguous.
  - Claude's (the orchestrator's), *newest sub-item's `done_at`:* the parent was finished when its last sub-item was; using the read time would push its archive back by however long nobody looked.
  - Claude's (the implementer's), *an opt-in hook instead of `set_done_many`:* plugin providers' `set_done` may act on an outside system (a Jira transition) or refuse (the CONTRIBUTING example raises), so a read must not call it; a provider that wants the completion stored says so by implementing the hook.
* **Source**: `app/todo/__init__.py` (`completed_parents`, `TodoProvider.complete_parents`, `items`), `app/todo/text.py` (`complete_parents`); `tests/test_todo.py`, `tests/test_todo_text.py`; `docs/config.md` ("The rules every provider gets", "Known behaviours"), `CONTRIBUTING.md` ("A todo provider")

## Decisions confirmed by the user (2026-12-04)

He confirmed every decision that was awaiting him: "go ahead and delete the secrets and confirm the decisions :)"

**What that settles:**
1. **The Fully Kiosk left-edge swipe:** turn off Fully's swipe menu (the setting change on the tablet is still to do).
2. **The `serverUrl` removal** is confirmed. It needs CORS and a dashboard-only opt-in if it ever comes back.
3. **The open-LAN home node without a PIN** is confirmed as the default. Setting a PIN stays his option.
4. **The default node name** `<hostname>-<role>` and **the node token written to a mode-600 file** are accepted as follow-ups (in STATUS, not implemented yet).
5. **All of the orchestrator and reviewer decisions below** are confirmed.

Confirmation isn't rationale: where he gave no reason, the entries above keep "user rationale: TBD", per his rule never to infer rationale.

**Orchestrator and reviewer decisions (confirmed; user rationale TBD):**

- *Security:* satellite auth always on; the Host allowlist; the Origin/Content-Type checks; login throttling; kiosk reports unauthenticated; demo on 127.0.0.1; CLI tokens bound to their server.
- *Limits:* `maxBodyMB` 64; the 2 KB event values and 64-connection cap.
- *UI:* common tasks are basic; the left-edge swipe opens the drawer; the quick-pick asks before replacing rules.
- *Themes:* overlay themes; `--card-style` from `:root` only; no glass blur behind opaque views; no 3-stop gradients (a device quirk).
- *Dates and times:* local `%Z` as `GMT±h`; no silent UTC; the world clock's specific design.
- *Platform and build:* `--worktree`; Chromium 106 as a test target; ImageMagick over Pillow; the scheduler and live-stream semantics.

**Design items he validated earlier without stating a reason (rationale TBD):**

- server-side fetching;
- SSE push;
- JSON config with backups;
- `show` temporary by default;
- the CLI server-resolution order;
- read-only presets.

**Awaiting Shaun's rationale (2026-12-09, units):**

- the units scope pick, "Everything built-in" (picked from options Claude wrote);
- the units approach pick, "Central formatter" (not typed values in data, not server pre-formatting);
- YMGNI itself, beyond the rule's own wording.

**Awaiting Shaun's rationale (2026-12-09, todo providers):**

- the shape pick, "Core todo kind + providers", beyond "each plugin should adhere to a sort of ABC…" (why a core kind rather than a plugin);
- the removal pick, "Archive after a delay" (why archiving after a delay rather than deleting at once);
- the nesting pick, "Parent cascades, auto-completes" (why cascading and auto-completing parents);
- the adding pick, "➕ row when focused" (why a ➕ row in the focused card).

**Awaiting Shaun's rationale (2026-12-15, following a satellite to a new address):**

- the switch pick, "Only if the old one fails" (why not switch as soon as a satellite proves itself at a new address).
