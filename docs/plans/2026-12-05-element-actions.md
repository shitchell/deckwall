# Element actions, panels, row details and link targets: implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Implement `docs/plans/2026-12-05-element-actions-design.md`: gestures that
bubble element → card → global, a `menus` config kind (the card sheet becomes one),
dynamic panel entries from source actions, expandable row details, ADO failure data,
Jira transitions through the satellite, and `links.openIn` (local or a satellite).

**Architecture:** Server: Python 3.8 stdlib (`app/`). UI: no-build ES modules for
Chromium 106 (`app/ui/js`). Satellite plugins live in `examples/satellite-work/plugins`.
Pure logic gets node/unittest tests; DOM behaviour gets e2e (`tests/e2e/chrome-touch.mjs`).

**Tech stack:** Python 3.8 stdlib, `unittest`; JS ES modules, `node --test`; Playwright
e2e on newest Chromium and Chromium 106.

## Ground rules for every task (read first)

- Read `CLAUDE.md` (hard constraints: Python 3.8 stdlib only; Chromium 106 JS/CSS; the
  registry rule for settings and `--*` vars; naming rule; secrets rule; DRY).
- **TDD**: write the failing test, run it and watch it fail, implement, watch it pass.
- **Do not commit.** The orchestrator reviews and commits. Touch only the files your
  task names (plus tests and docs it names).
- Python: format with `black`. Run `scripts/test` before reporting (all suites must pass).
- One Python module: `~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_<x> -v`.
  One JS file: `node --test tests/js/<x>.test.mjs`.
- Every new setting: a `DEFAULT_SETTINGS` entry (`app/config.py`) **and** an entry in
  `spec/registry.json` (label, group, type, level, same default), and a row in
  `docs/config.md`. A behaviour choice the user was asked about is a setting.
- Templates: `render`, `render_obj` (`app/ui/js/template.js`); rules: `resolve_value`,
  `matching` (`app/ui/js/rules.js`); expressions: `matches` (`app/ui/js/expr.js`).
- Report: what you changed (files), test commands run with their final output lines,
  anything you could not do or decided differently, and why.

---

### Task 1: `menus` config kind (server) and the seeded card menu

**Files:** `app/config.py`, `app/server.py`, `app/ui/js/app.js` (CONFIG_KINDS),
`app/ui/js/settings.js` (KINDS list only), `tests/test_config.py`, `tests/test_api.py`,
`docs/config.md`.

**Behaviour:**
- Add `"menus"` to `KINDS` (`app/config.py:27`) and a `_validate_menu(obj, errors)`:
  `title` optional str; `items` required list; each item an object with either
  `label` (str) + `do` (any), or `from` (object with `action` str, optional `args`
  object) + `label` + `do`; optional `when` (str or bool), optional `confirm` (bool).
  Errors name the index: `items[2].label must be a string`.
- Seed `menus/card.json` on first run, like the reserved claude objects in
  `Server._ensure_reserved` (`app/server.py`, written only when missing, no undo entry),
  but **not** reserved: it can be edited or deleted. Content:
  ```json
  {"id": "card", "title": "{{card.title}}",
   "items": [
     {"label": "Refresh", "when": "source.id", "do": "refresh"},
     {"label": "Unfocus", "when": "card.focused", "do": "unfocus"},
     {"label": "Focus", "when": "!card.focused", "do": "focus"},
     {"label": "Hide until tomorrow", "do": "hide-until-tomorrow"},
     {"label": "Edit card", "do": {"open": "/settings#cards/{{card.id}}"}},
     {"label": "Menu…", "do": {"menu": "global"}}
   ]}
  ```
- `CONFIG_KINDS` in `app/ui/js/app.js` and `KINDS` in `app/ui/js/settings.js` gain
  `'menus'` (settings: the list only; no new editor UI beyond what the generic kind
  handling already gives).

**Tests:** validation (good menu; each error); `GET /api/config/menus/card` returns the
seed on a fresh server; a second start doesn't overwrite an edited `card` menu; menus
appear in `GET /api/config`.

---

### Task 2: panels in the UI (expansion, `from` entries, the card sheet as a menu)

**Files:** create `app/ui/js/menus.js`; modify `app/ui/js/chrome.js` (sheet rendering,
`openMenu`), `app/ui/js/actions.js` (`hide-until-tomorrow`, `menu` with an id, return
values of source actions), create `tests/js/menus.test.mjs`, modify
`tests/js/chrome.test.mjs` if `menuItems` tests move.

**Behaviour:**
- `menus.js` exports pure `expandMenu(menu, ctx, fromResults = {})` →
  `{title, entries: [{label, do, confirm?, loading?, error?}]}`:
  - `title` rendered with `render(title, ctx)`.
  - Entries whose `when` doesn't match (`matches(when, ctx)`; a missing `when` matches)
    are dropped.
  - A plain entry: `label` rendered; `do` kept **unrendered** (actions render their own
    templates at run time against the same ctx).
  - A `from` entry at index `i`: `fromResults[i]` is `undefined` → one entry
    `{label: 'loading…', loading: true}`; `{error: msg}` → `{label: msg, error: true}`;
    an array → one entry per element with `entry` added to the ctx for its `label` and
    `do` (render `do` with `render_obj(do, {...ctx, entry})` here, since `entry` won't
    exist at run time).
- `chrome.openMenu(kind, ctx)`: `'global'` = the drawer (as now). Any other value is a
  menu id; `'card'` keeps meaning the card sheet and maps to menu id `card`. If
  `config.menus[id]` is missing: id `card` falls back to today's built-in
  `menuItems('card', …)`; others toast `no menu "<id>"`. The sheet renders
  `expandMenu(...)`; for each `from` entry it runs the source action
  (`run({action, args}, ctx)` must **return** the action's `result`; see below), then
  re-renders with the result (or `{error}`), only if the same sheet is still open.
- `actions.js`:
  - `sourceAction` returns the response's `result` (`api.send` resolves to the JSON
    body `{ok, result}`); `run` returns what the action returned.
  - New string action `'hide-until-tomorrow'`: unfocus if the context card is focused,
    then `setUi({[`hidden.${ctx.card.id}`]: true}, msUntilMidnight())`. Move or import
    `msUntilMidnight` from `chrome.js`; don't duplicate it.
  - Entries with `confirm: true`: the sheet asks first (a second tap on the same entry
    within 3 s, label changes to "Tap again to confirm"); keep it simple.
- The existing e2e checks that the card sheet lists "Hide until tomorrow" and
  "Edit card" must still pass.

**Tests (node):** `expandMenu`: when filtering, label templates, `do` left as is,
`from` loading / error / results with `entry`, title.

---

### Task 3: gestures bubble element → card → global

**Files:** `app/ui/js/gestures.js` (`dispatch`, `handle`), `app/config.py`
(`_validate_card`: optional `items` object with optional `on` list, `detail` str,
`expandMany` bool), `tests/js/gestures.test.mjs`, `tests/test_config.py`,
`docs/config.md`.

**Behaviour:**
- `dispatch(g, {itemRules, cardRules, globalRules, ctx})`: edge-zone global rules first
  (unchanged), then `itemRules` (only when given), then `cardRules`, then `globalRules`.
  The first tier with a match wins; within a tier the last match wins (`pickAction`).
  Item tier results are `trusted: false`.
- `handle`: when a card was hit and `itemFromElement(...)` found an item, pass
  `itemRules = card.items?.on || []`; otherwise no item tier.

**Tests:** item rule beats a card rule; no item → item rules ignored; card beats global;
edge rules still first.

---

### Task 4: source actions forwarded to satellites

**Files:** `app/nodes.py` (`action_remote`), `app/api.py` (action route),
`app/server.py` (pass the runner if needed), `tests/test_nodes.py`, `tests/test_api.py`,
`docs/api.md`, `docs/satellites.md`.

**Behaviour:**
- `Nodes.action_remote(node, src_id, name, args, item)`: like `run_remote`, POST
  `{node url}/api/sources/{id}/actions/{name}` with `{"args", "item"}` and the node
  token; returns the satellite's `result`. Map errors as `run_remote` does (unreachable,
  HTTP status + message).
- `POST /api/sources/{id}/actions/{name}` on the home node: when the source's `node` is
  another node (use the scheduler's local-node test, `Scheduler._is_local`, or factor
  it out so both use one helper), forward through `action_remote` instead of `invoke`,
  return `ok(result=...)`, then refresh the source as now. The home copy must still
  declare the action in `actions` (unchanged check).

**Tests:** stub satellite (see `StubSatellite` in `tests/test_nodes.py`) receives the
path, body and token; a home with a remote source forwards and returns the result;
errors come back as 502 with the node's message.

---

### Task 5: Jira transitions (plugin actions)

**Files:** `examples/satellite-work/plugins/jira.py`, `tests/test_work_plugins.py`,
`docs/satellites.md`.

**Behaviour:** add `ACTIONS = {"transitions": transitions, "transition": transition}`:
- `transitions(options, args, ctx)`: `args.key` required (`^[A-Z][A-Z0-9_]*-\d+$`, else
  `SourceError`). `GET {jira_url}/rest/api/3/issue/{key}/transitions` → `[{id, name,
  to}]` (`to` = `transitions[].to.name`).
- `transition(options, args, ctx)`: `args.key` and `args.id` (digits) required;
  `POST …/transitions` with `{"transition": {"id": id}}` (expect 204). Returns
  `{"key", "id"}`. Use `app.sources.http.request` with `method`/`body` (see how the
  plugin already posts to `search/approximate-count`). No token in any error.

**Tests:** extend the stub handler: transitions list, a POST that records its body and
answers 204, bad key / bad id errors.

---

### Task 6: ADO failure data

**Files:** `examples/satellite-work/plugins/ado_pipelines.py`,
`tests/test_work_plugins.py`, `docs/satellites.md`.

**Behaviour:** for builds whose `result` is `failed` or `partiallySucceeded`, add
`failure`: fetch `b["_links"]["timeline"]["href"]` (auth as for builds); keep records
with `result == "failed"` and `type == "Task"`, at most 5, each
`{"name", "messages": [issue.message for issues of type "error", each ≤ 300 chars]}`;
`stage` = the name of the failed record of type `Stage` (else of type `Job`, else
`null`); `text` = markdown: one line per task, `- **{name}**: {first message}`.
Cache per build id in a module-level dict (cap 200 entries, drop oldest); a timeline
error leaves `failure: {"stage": null, "tasks": [], "text": "(details unavailable: …)"}`
and is **not** cached. No extra calls for other builds.

**Tests:** stub timeline route; a failed build gets `failure`; a succeeded one doesn't;
a second fetch makes no timeline call (cache); a timeline 500 gives the "unavailable"
text and is retried next time.

---

### Task 7: expandable row details

**Files:** `app/ui/js/views/list.js`, `app/ui/js/views/table.js`, `app/ui/js/actions.js`
(`expand`), `app/ui/js/card.js` (re-render when the card's expanded set changes),
`app/ui/css/base.css`, `tests/js/views.test.mjs`, `docs/config.md`.

**Behaviour:**
- Item identity: `item.id ?? item.key ?? index` (string). Put it on the row as
  `data-key`.
- `{"do": "expand"}` (string action): toggles the tapped item's key in
  `ui.expanded.<cardId>` (an array). With the card's `items.expandMany` falsy, opening
  one closes the others. Needs `ctx.item` and `ctx.card`; else a no-op.
- Views: when `card.items?.detail` is a string and the row's key is in
  `ctx.ui?.expanded?.[card.id]`, render the detail (`render(detail, {item, data,
  card})`, then `renderMarkdown`) directly after the row: lists, a `div.item-detail`
  inside the `li` after `.body`; tables, a following `tr.row-detail` with one
  `td colspan=<columns>`.
- Animation: when a detail element is newly added (not present in the previous
  render for that key), animate its height from 0 to its natural height
  (`el.animate([{height: '0px'}, {height: h + 'px'}], {duration: 180, easing:
  'ease-out'})`, `overflow: hidden` during it). Collapsing may be instant. No CSS grid
  track animation (Chromium 106 lacks it).
- Re-render: the card body must re-render when `ui.expanded.<id>` changes. In
  `card.js`'s body cache key, add `JSON.stringify(ctx.ui?.expanded?.[card.id] ?? null)`
  for cards that have `items.detail`.
- Unfocus clears `ui.expanded.<id>` for that card (in `actions.js` `unfocus`).

**Tests (node, fakedom):** detail rendered only for expanded keys; table colspan
matches the column count; list detail placement; keys from id/key/index; `expand`
toggles and respects `expandMany` (test the pure toggle helper you write for it).

---

### Task 8: where links open (`links.openIn`, satellite `/api/open`, tablet overlay)

**Files:** `app/api.py`, `app/nodes.py` (`open_remote`), `app/config.py` (settings),
`spec/registry.json`, `app/ui/js/actions.js` (`open`), `app/ui/js/chrome.js` (overlay),
`app/ui/css/chrome.css`, `tests/test_api.py`, `tests/test_nodes.py`,
`tests/js/actions.test.mjs`, `docs/api.md`, `docs/config.md`, `docs/satellites.md`.

**Behaviour:**
- Settings: `links.openIn` (default `"local"`; any other value is a paired node name),
  `open.command` (default `[]`: an argv list with `"{url}"` substituted; empty = use
  `webbrowser.open`). Registry entries for both (`links.openIn` type `string`, level
  `basic`, group `Links` or an existing fitting group; `open.command` type `json`,
  level `advanced`).
- `POST /api/open {"url"}` (any node; requires auth like other writes; on a satellite
  that means the node token): accept only `http`/`https`, else 400. If
  `settings.open.command` is a non-empty list of strings, run it with
  `subprocess.Popen(argv with "{url}" replaced, stdin/stdout/stderr DEVNULL,
  start_new_session=True)`; else `webbrowser.open(url)` in an executor. Return
  `{"ok": true}`; launcher failures → 502 with the message. Make the opener injectable
  for tests (e.g. `app.open_url = ...` set in `server.py`, defaulting to the real one).
- `Nodes.open_remote(node, url)`: POST `{node}/api/open` with the token.
- `POST /api/open {"url", "node"}` on the home node with a `node` that isn't local →
  forward with `open_remote`.
- UI `open(url, ctx, opts)` in `actions.js`: target = `action.in` if given, else
  `settings.links.openIn` (default `local`).
  - Same-origin URLs: always this window (unchanged).
  - Target a node: `api.send('POST', '/api/open', {url, node})`; toast `Sent to <node>`;
    on failure a toast `open on <node> failed: …`.
  - Target local, external URL: `chrome.openPage(url)`: a full-screen overlay
    (`data-chrome="page"`) with an iframe (`sandbox="allow-scripts allow-forms
    allow-same-origin allow-popups"`) and a top bar: close (✕), "Send to <node>" for
    each paired online node, and "Open in browser" (`location.href = url`). Back closes
    it (hook into `back()`). Don't try to detect framing refusals; the buttons cover it.
- `{"open": url}` actions keep rendering the template, and accept `"in"`.

**Tests:** Python: `/api/open` rejects non-http(s); calls the injected opener with the
URL; uses `open.command` argv with substitution (stub with a recording function, not a
real process); home forwards to a stub satellite. JS (`tests/js/actions.test.mjs`
style): routing local vs node vs same-origin with a fake `api` and `chrome`.

---

### Task 9: e2e and docs

**Files:** `tests/e2e/chrome-touch.mjs`, `docs/config.md`, `docs/USER-GUIDE.md`
(short section "Card and row actions"), `docs/DECISIONS.md` (by the orchestrator).

**Behaviour / checks (newest + Chromium 106):**
- A menu `menus/demo-item` with one plain entry and one `from` entry backed by a static
  source action (add a `static` source with an `actions` entry pointing at a builtin
  that returns a list; if none exists, use an `http` action against the e2e server's own
  `/api/health`); a card with `items.on` long-press → `{"menu": "demo-item"}`: long-press
  a row in the focused card → the sheet shows the plain entry, then the dynamic ones.
- A list card with `items.detail` and `items.on` tap → `expand`: tap a row in the focused
  card → `.item-detail` appears with the rendered text; tap again → gone.
- `links.openIn` set to a node name with no such node → tapping a link entry toasts the
  failure (proves routing without a real satellite).

## Order and checkpoints

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. After each task: orchestrator review (spec, then
quality), `scripts/test`, commit. After 2, 7, 8 and 9: the full e2e suite. After 9:
deploy to the K88 (`~/projects/k88-tablet/tablet/deploy`), satellite plugin copy, the
tablet's Jira/ADO cards and menus configured, and a device check.
