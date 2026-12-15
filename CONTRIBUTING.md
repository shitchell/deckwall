# Contributing to deckwall

This guide is for developers. For using deckwall, see [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md).

Before you change any behaviour, read [`docs/DECISIONS.md`](docs/DECISIONS.md). Most "why is it like this?" questions are answered there.

## Architecture

```
┌──────────────── screen device (home node) ──────────────┐
│  kiosk browser ── http://localhost:8088 ──► server        │
│    (no-build ES modules; SSE /api/live)     │  │  │       │
│                     config/*.json ◄─────────┘  │  └► albums (SD card) + resize cache
│                     plugins/*.py  ◄────────────┘          │
└───────────────────────────│──────────────────────────────┘
                            │ LAN: UDP discovery + HTTP (node token)
            satellite (same server, --role satellite)     any browser / the CLI
```

**The server is one asyncio process** (`python -m app serve`, wired in `app/server.py`). It owns these parts:

| Module | Job |
|---|---|
| `config.py` | JSON config: validation, atomic writes, backups and undo |
| (secrets store) | Kept apart from config, so its values can never be read back over the API |
| `scheduler.py` | Runs the in-use sources |
| `sources/`, `plugins.py` | Source kinds and actions |
| `todo/` | Todo providers: the item model, the shared rules (cascade, progress, archive, order), the `text` provider and the per-node `TodoService` (merging across nodes, routing actions) |
| `albums.py` | Albums and resizing |
| `screen.py` | Screen, show and claude-card state |
| `events.py` | The event bus |
| `nodes.py` | Satellites |
| `webhooks.py` | Webhooks |
| `auth.py` | Auth |
| `api.py`, `httpd.py` | The API, on a hand-written HTTP/1.1 transport |

**The UI** (`app/ui/`) is a client of the API. It receives one snapshot over `/api/live`, followed by deltas, and keeps its state in one store. It evaluates the client-side `when` rules itself.

**Shared mini-languages:**

| Language | Used for |
|---|---|
| `expr` | `when` expressions |
| `rules` | last-match, merge |
| `template` | `{{ }}` and filters |
| `units` | times, dates and measurements under the `clock`/`units` prefs |
| `pick` | JSON projection |
| `sort` | row order (merge `sort`, table/list `options.sort`) |

Each has a Python implementation and, where the browser needs it, a JS one. Both are tested against one vector file.

Design docs, in reading order:
1. [`docs/plans/2026-12-03-dashboard-design.md`](docs/plans/2026-12-03-dashboard-design.md): architecture, data model, `when` rules, UI, server internals, API, events (§1–§6).
2. [`docs/plans/2026-12-03-v0-implementation.md`](docs/plans/2026-12-03-v0-implementation.md): §0 ground rules and §1 **module contracts** (expr, rules, templates, pick, events, config, sources, screen, API, UI modules). These are still binding.
3. [`docs/plans/2026-12-04-v0.1-ui-design.md`](docs/plans/2026-12-04-v0.1-ui-design.md) and [`…-v0.1-implementation.md`](docs/plans/2026-12-04-v0.1-implementation.md): the registry, M3, drawer, settings and theme editor.
4. [`docs/api.md`](docs/api.md), [`docs/config.md`](docs/config.md), [`spec/expr.md`](spec/expr.md): the current references.

## Repo layout

```
app/                      server package (neutral name; never "deckwall")
  __init__.py             VERSION
  cli.py client.py        CLI (argparse) + its HTTP client
  server.py               wiring, logging, serve()
  httpd.py api.py         transport + routes, Host/Origin/auth guard
  config.py               store, DEFAULT_SETTINGS, validation, backups, built-in themes, overlay_theme
  registry.py             spec/registry.json helpers (load, validate_theme_vars, validate_settings)
  expr.py rules.py template.py pick.py
  events.py scheduler.py screen.py albums.py nodes.py webhooks.py auth.py plugins.py
  node_config.py          a paired satellite's config through the home node (/api/nodes/{name}/config...)
  schemas.py              spec/schemas/*.json loader + structural check (GET /api/schemas)
  sources/                one module per kind + actions.py; __init__.py = KINDS, run_source, redaction
  todo/                   __init__.py = TodoProvider, Item, the shared rules; text.py (the markdown provider); service.py (TodoService)
  themes/*.json           built-in presets (read-only)
  ui/                     index.html settings.html albums.html
    css/                  base.css (all variables' defaults in :root), m3.css chrome.css settings.css theme-editor.css
    js/                   app store api layout card gestures actions chrome markdown registry settings theme-editor ticker fps …
    js/views/             one module per view + index.js (the registry of views)
bin/deckwall              CLI shim (PYTHONPATH=repo, exec python -m app)
bin/deckwall-browser      standalone $BROWSER for satellites' open.command (stdlib python3, not part of app/)
spec/                     expr.md, sort.md, registry.json, *-vectors.json (shared py/js test vectors),
                          schemas/ (one form schema per config kind; format in schemas/README.md)
examples/demo/            demo data dir; examples/satellite-work/ (Jira/ADO plugins)
scripts/                  test, serve-demo, deploy
tests/                    test_*.py (unittest), js/*.test.mjs (node --test, fakedom.mjs), e2e/*.mjs (playwright)
docs/                     user + reference docs, DECISIONS.md, STATUS.md, plans/
```

## Hard constraints

| Constraint | Rule |
|---|---|
| **Python 3.8, stdlib only** (`app/`) | Termux on Android 5/6 is frozen at Python 3.8.0. Forbidden: `match`; `X \| Y` types; runtime `list[str]` (unless `from __future__ import annotations`); `removeprefix`/`removesuffix`; dict `\|`; `asyncio.to_thread` (use `run_in_executor`); `functools.cache`; `zoneinfo`. No third-party imports. ImageMagick only through `subprocess`. Don't assume `os.link`, git, or ImageMagick ≥ 7.1 exist (Termux lacks them). |
| **Chromium 106** (`app/ui/`) | The K88's WebView. Forbidden: CSS nesting, `color-mix()`, `dvh`/`svh`/`lvh`, the Popover API, `:has()` in critical paths, View Transitions, `toSorted`/`toReversed`/`with`, `Object.groupBy`. Allowed: ES modules, `?.`, `??`, Grid, custom properties, `aspect-ratio`, `inset`, `<dialog>`, Pointer Events, EventSource, `backdrop-filter`. |
| **No build step, no dependencies, no web fonts** | Native ES modules served as files; CSS-only effects; respect `prefers-reduced-motion`. "keep it lightweight for better performance on a wider range of devices" (DECISIONS). |
| **Naming rule** | "deckwall" only in human-facing strings, docs, `bin/deckwall`, `DECKWALL_*` env vars and config. Code identifiers, the package, cookies, wire event names and file formats stay neutral, so a rename is a mechanical grep. Single exception: `DISCOVERY_TAG = "deckwall-node"` in `app/nodes.py`. |
| **DRY** | One implementation per behaviour. The CLI and the settings UI are **API clients**, never callers of server internals. Shared languages are tested against one vector file each. Form controls come from one factory (`registry.control()`); object editors from one renderer (`schemaform.js`) over `spec/schemas/`. |
| **Registry rule** | Every `--*` CSS variable and every `DEFAULT_SETTINGS` key has an entry in `spec/registry.json`, with a matching default. See [adding a variable or setting](#a-theme-variable-or-a-setting). |
| **Units rule** | Never format a time, date, temperature or other measurement yourself (`getHours()` for display, `toLocale*String`, `strftime` with a fixed format, a literal `°F`/`°C`, weekday or month name tables). Keep data raw and show it through `units` (`app/units.py`, `app/ui/js/units.js`; in templates the `time`/`date`/`temp`/… filters), with the prefs from the context (`prefsOf(ctx)` / `prefs_of(ctx)`), so the `clock` and `units` settings and a card's override reach it. A new metric is a `KINDS` entry plus vectors (see [a unit kind](#a-unit-kind)). `tests/test_units_guard.py` scans the code for ad-hoc formatting and fails on any hit not on its allow-list; an allow-list entry needs a reason. |
| **Device quirk: no 3-stop gradients** | The K88's GPU (Adreno 405, WebView 106) draws any gradient with **exactly 3 colour stops** wrong: the first segment comes out in the middle colour. The implicitly padded `c 0, transparent 45%` counts as 3 stops. Use 2, or 4 or more. `tests/test_themes.py` rejects 3-stop gradients in built-in themes. |

## Device quirks (K88: Android 6, WebView 106, Adreno 405, Termux Python 3.8.0)

| Quirk | Consequence |
|---|---|
| 3-colour-stop gradients render wrong | Use 2 or 4+ stops; built-in themes are guarded by a test |
| No `os.link` in Termux Python | Albums fall back to rename (`app/albums.py`); tests must not assume it |
| ImageMagick < 7.1, no git on the device | Tests skip/adapt; deploy ships a tarball |
| `/proc/meminfo` lacks `MemAvailable` (kernel 3.10) | Any memory-stats source or plugin must fall back |
| Fully Kiosk eats left-edge swipes (≥ 29 px) | Test edge gestures with the right edge; deckwall's left-edge gestures need Fully's swipe menu off |
| Full-size JPEG decode = 892 ms frame | Photos are always resized server-side |
| `backdrop-filter` works, but blur over a crossfading photo costs frames | Glass is solid over opaque views; `--glass-blur: 0px` turns it off |
| No ISRG Root X1 in Android 6 | All data is fetched server-side (Termux has its own CA bundle) |

## Dev setup

| Tool | Version / where | Used for |
|---|---|---|
| Python | **3.8.20** via pyenv: `pyenv install 3.8.20` → `~/.pyenv/versions/3.8.20/bin/python` | the unit tests (`scripts/test` uses it; override with `PY=`) |
| Node | **22** | `node --test` for the JS unit tests (they run without a browser, on `tests/js/fakedom.mjs`) |
| black | any recent | formatting Python (the commit hook checks it) |
| ImageMagick | `magick` or `convert` | the resize tests (skipped without it) |
| playwright-core | `~/git/github.com/shitchell/playlite/node_modules/playwright-core` (or set `PLAYWRIGHT_CORE`) | e2e |
| Chromium (newest) | `~/.cache/ms-playwright/chromium-*/` (`npx playwright install chromium`) | e2e |
| **Chromium 106** | `~/.cache/deckwall/c106/chrome-linux/chrome` | e2e on the tablet's engine |

Download Chromium 106 once. Branch position 1036826 is the 106.0.5249 branch point:

```sh
mkdir -p ~/.cache/deckwall/c106 && cd ~/.cache/deckwall/c106
curl -sO https://commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/1036826/chrome-linux.zip
unzip -q chrome-linux.zip     # chrome-linux/chrome --version -> Chromium 106.0.5249.0
```

## Tests

```sh
scripts/test                                         # Python unittest (3.8.20) + node --test 'tests/js/**/*.test.mjs'
~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_config -v   # one module
node --test tests/js/rules.test.mjs                  # one JS file (Node 22 takes globs/files, not dirs)
tests/e2e/run-all.sh                                 # all 17 e2e scripts × {newest, c106}
tests/e2e/run-all.sh touch                           # only scripts whose name contains "touch"
```

- **Unit tests** use no network: start a local stub server instead. They use TDD: write the test, watch it fail, implement, then watch it pass.
- **E2E** (`tests/e2e/`) has seventeen scripts, documented in [`tests/e2e/README.md`](tests/e2e/README.md):
  - `screenshot.mjs` drives the demo, with network sources rewritten to a local stub, and covers the settings and albums pages.
  - `chrome-touch.mjs` checks the gestures with real touch input.
  - `theme-editor.mjs` covers the theme editor.
  - `perf-glass.mjs` takes preset screenshots and measures fps.
  - `cues.mjs` checks update cues: the highlight, the sound (a stubbed `AudioContext`), held highlights off-screen and with the screen off, and no cue on load or reload.
  - `counters.mjs` checks the counters view: tiles wrap with the card's size, stay equal, and no count overflows its tile.
  - `table-focus.mjs` checks the table options (`header: false`, `icon`, `strong`, `ellipsis`) at the K88's card sizes, and the card `focused` overlay: focusing changes the columns, title or whole view, and unfocusing restores them.
  - `table-drop.mjs` checks the table column option `drop`: on a session-status-like card, the `drop: true` host column (header and cells) is gone at a narrow card width with the names uncut, back at a wide one, flips on each resize and data update, and the `focused` overlay's own Host column stays.
  - `unread.mjs` checks the generic `sources` shape: a `counters` card with `each` and a `stack` focused overlay, on a static source with 2 then 3 sources: one tile and one section per source, headers with counts, dividers between sections, rows newest first, a tap in section 2 resolving to that row, the ✓ `action` column marking that row (and only it) with the row dimmed while it runs and undimmed on failure, and no rule under each section's last row.
  - `calendar.mjs` checks the Outlook calendar cards on the plugin's `what: calendar` shape, at the K88's portrait and landscape sizes: a day `table` (time order, the in-progress meeting marked, a focused tap expanding the meeting's organizer, invitees and notes, the detail's link and a long-press opening it, no notes with previews off, the `empty` text), a week `stack` (one section per day, empty days with their text), and a month `calendar` (4–6 rows of 7, today ringed, `+2` over `maxPerDay`, a tap on a meeting line resolving to that meeting, nothing sticking out of a cell).
  - `overflow-fade.mjs` checks the overflow fade: a long card's body fades at the bottom until scrolled to the end, a short one never does, a `logtail` fades its own scroller, `--fade-size: 0` turns it off, and new short data removes it.
  - `edit-layout.mjs` checks layout edit mode on a fine `[32, 128]` grid with real touch: rows never collapse and every card stays on screen, a ✥ drag drops where the card's top-left is (with a snap preview), a resize edge stops at a neighbour instead of jumping back, and spacing cards by margins left a `[20, 12]` layout's rects unchanged.
  - `settings-forms.mjs` checks the schema-driven source form: building an `http` source with the form only, the Form / JSON tabs in step (and invalid JSON blocking the form), save and reload, Test, a plugin's OPTIONS as fields (and JSON with a note when the plugin's satellite is offline), unknown keys kept, a 422 shown on its field, and the K88's 601 px portrait width; and the shared editors: a source's `every` as rules (an invalid `when` blocking Save), `cues.enabled` as a rule with its "now" mark, saved and reloaded, and a new `gestures` rule with an action (a template keeping its leading space); and the card form: a `table` card built with the form only (a `drop` column, an `action` column, header off, a sort), a focused overlay with its own columns, Basic update cues, saved and reloaded, the `configchange` preview hook, the card rendering on a dashboard, a stack section's columns edited, and an invalid chip `when` blocking Save; and the other kinds with forms only: a dashboard (cards in order, layouts shown read-only), a menu with a dynamic `from`, a webhook (a bad `when` blocking Save), a theme's CSS, and the `server.allowedHosts` and `open.command` lists.
  - `magnify.mjs` checks card `focus`: a `magnify` card (tapped or focused over the API) is centred, keeps its shape and layout, and fits the focus box (zoom and fullscreen, and again after a rotation); `focus: false` doesn't focus; `expand` is unchanged.

  - `settings-satellite.mjs` checks editing a satellite from the home's settings page, with a real satellite process: the "Editing:" selector and banner, only the satellite's groups, a satellite source built and edited with the form (its own plugin's options) and saved in the satellite's files, Test running on the satellite, `server.allowedHosts` and a secret saved on the satellite (not the home), the K88's 601 px width, and a non-kiosk write without a login refused.
  - `units.mjs` checks the `clock` and `units` settings: flipped with the real selects in `/settings` → System, a `clock` card, a table's `time` and `temp` columns and an html card's `data-temp` / `data-time="now"` follow without a reload, and a card with `options.units` keeps its override.
  - `todo.mjs` checks todo lists across nodes, with a real satellite process: a `todo` source merging the home's and the satellite's `text` providers, in order (open first, `from` order, children under their parent, done last) with provider tags; add through the ➕ row (Enter), toggle (a parent's last open child checks the parent), a sub-item through long-press → Add sub-item → the input sheet, Remove (a second tap confirms), typed text surviving a data update, an offline satellite (its rows greyed and not toggleable; an offline `addTo` keeps the typed text), and a non-kiosk toggle of a satellite item without a login refused.
  Every script fails on any console error. UI changes must pass on **both** builds. The PNGs in `tests/e2e/out/` are meant to be **looked at**, because some defects only show by eye.
- **On the device:** after `scripts/deploy --adb-termux --worktree`, the Python suite runs on the tablet's Python 3.8.0 through `k88-tablet/tablet/tx`.

### Shared vector files

These keep the Python and JS implementations in step. Both test suites load the **same** JSON file.

| File | Python test | JS test | Shape |
|---|---|---|---|
| `spec/expr-vectors.json` | `test_expr.py` | `expr.test.mjs` | `{"expr", "ctx", "result"}` or `{"expr", "error": true}` |
| `spec/rules-vectors.json` | `test_rules.py` | `rules.test.mjs` | `{"fn": "resolve_value"\|"resolve_merge"\|"matching"\|"explain", "spec", "ctx", "result"}` |
| `spec/template-vectors.json` | `test_template.py` | `template.test.mjs` | `{"name", "fn", "tpl", "ctx", "result"}`; `py_only` only for secret resolution, `js_only` only for IANA zones (no `zoneinfo` in Py 3.8) |
| `spec/duration-vectors.json` | `test_duration_vectors.py` | `views.test.mjs` | `{"in", "seconds"}` |
| `spec/registry-vectors.json` | `test_registry.py` | `registry.test.mjs` | `[kind, name, value, ok]`: the registry type checks must agree |
| `spec/pick-vectors.json` | `test_pick.py` | (Python only; `pick` runs on the server) | |
| `spec/units-vectors.json` | `test_units.py` | `units.test.mjs` | `{"name", "fn": "format", "kind", "in", "prefs", "from"?, "variant"?, "result"}` (`"in": {"zoned": [secs, off, name]}` stands for a `tz` value) or `{"name", "fn": "resolve_prefs", "options", "settings", "result"}` |
| `spec/sort-vectors.json` | `test_sort_vectors.py` | `sorting.test.mjs` | `{"fn": "sort", "rows", "sort", "order"}` (source indexes) or `{"fn": "time", "in", "seconds"}` (`null` = unparseable); rules in `spec/sort.md` |

**To add a case**, append it to the JSON file and run both suites. A behaviour change needs a vector, and the vector must pass in both languages. Never add a vector to just one side unless it is one of the `py_only`/`js_only` exceptions above.

## How to add…

### A source kind
1. Create `app/sources/<kind>.py` with `async def fetch(src, ctx)`. Raise `SourceError` with a safe message. Do blocking IO in `loop.run_in_executor`.
2. Register the kind in `KINDS` in `app/sources/__init__.py` as `(module, templated_field_or_None)`. The templated field is rendered with secrets before every fetch.
3. Add it to `SOURCE_KINDS` and the kind-specific checks in `validate()` (`app/config.py`).
4. Write tests in `tests/test_sources.py`, against a local stub server.
5. Add a variant for it to `spec/schemas/sources.json`, so the settings form can edit it.
6. Document it in `docs/config.md` → Sources.

Prefer a **plugin** unless the kind is generic enough for every install.

### A plugin
Create one Python 3.8 file in `DATA/plugins/`. Examples are in `examples/demo/plugins/` and `examples/satellite-work/plugins/`.

```python
KIND = "my-kind"                                   # required, unique; one KIND per file
OPTIONS = {"q": {"type": "string", "default": "", "label": "Query"}}   # the settings form's fields (not enforced; types: docs/config.md "Plugins")
async def fetch(options, ctx):                     # required; options arrive rendered, apply defaults yourself
    return await ctx.http_json("https://…", headers={"Authorization": "Bearer " + ctx.secrets("tok")})
ACTIONS = {"ack": ack}                             # optional: async def ack(options, args, ctx)
```

- **`ctx` provides:**
  - `http_json(url, headers=None, timeout=10)`;
  - `secrets(name)`, which never returns reserved `_` names;
  - `log` and `emit(type, **data)`, where the type must contain a `.`;
  - `resolve_path`, `data_dir`, `albums` and `store`.
- **Hot reload:** the plugins dir is polled every 2 s, and a changed file is re-imported under a fresh module name. A failed import keeps the old version running and shows the error in `/settings` and `GET /api/plugins`. Files starting with `_` are ignored, and plugins can't import helper modules from the plugins dir.
- **Plugins never travel between nodes.** A satellite runs its own (see DECISIONS).
- **Errors:** raise with a message that names the service and the cause, and never contains a credential. Secrets are scrubbed anyway, but don't rely on that.

### A todo provider
A todo backend (Jira, Keep, a database…) is a plugin file exporting `PROVIDER`, a subclass of `app.todo.TodoProvider`. It can live alone in a file (no `KIND`/`fetch` at module level) or beside a source plugin. Put it in the `plugins/` dir of the node that has the access (usually a satellite), and add an entry to that node's `todo.providers` naming its kind.

```python
from app.todo import Item, TodoError, TodoProvider


class JiraTodo(TodoProvider):
    KIND = "jira-todo"          # required, non-empty, not "text"; provider kinds are their own namespace
    can_add = False             # capabilities: what the card offers and addTo validation checks
    can_remove = False
    can_archive = False         # False: finished trees are hidden after archiveAfter instead

    async def read(self):       # required: every item, in display order, ids unique in this provider
        jql = self.config.get("jql", "assignee = currentUser()")   # self.config = the todo.providers entry
        data = await self.ctx.http_json("https://jira.example/rest/api/2/search?jql=...",
                                        headers={"Authorization": "Bearer " + self.ctx.secrets("jira_token")})
        return [Item(issue["key"].lower(), issue["fields"]["summary"],
                     done=issue["fields"]["status"]["statusCategory"]["key"] == "done",
                     url="https://jira.example/browse/" + issue["key"])
                for issue in data["issues"]]

    async def set_done(self, id, done):   # required
        raise TodoError("jira-todo: transition %s by hand for now" % id)

    # Optional, with can_add / can_remove / can_archive:
    # async def add(self, text, parent=None) -> new id
    # async def remove(self, id)            -> delete id and its subtree
    # async def archive(self, trees, stamps) -> ids archived (see the docstring)
    # async def set_done_many(self, changes, now=None)  -> override to write once
    # async def complete_parents(self, stamps) -> store parents a read found complete
    #     ({id: done_at}); default: shown done, not stored (a read never calls set_done)


PROVIDER = JiraTodo
```

- **What the base does for you** (`TodoProvider.items`, `toggle`, `add_item`, `remove_item`; don't override these): the cascade (`set_done_many` gets every `(id, done)` the cascade implies), progress, order, the archive timer (stamping `done_at` on done items without one, when it can archive), checking that ids exist, and cleaning added text (no line breaks or comment markers, ≤ 500 chars, non-empty). The service adds `provider`, merges across nodes and keeps the last good items when a read fails.
- **The item model:** `Item(id, text, done=False, parent=None, created=None, done_at=None, url=None)`. Ids must match `[a-z0-9][a-z0-9-]{0,31}` (lower-case them); `parent` is an id in the same provider; `created`/`done_at` are epoch seconds; `url` is shown as Open in the item's menu when it is http(s).
- **Errors:** raise `TodoError` (a `SourceError`) with a message that is safe to show: it names the service and the cause, never a credential or a local path. Any other exception is logged with its traceback and shown as `todo provider failed (see log)`. Secrets are scrubbed from both anyway.
- **`ctx`** is the source context (`http_json`, `secrets`, `log`, `resolve_path`, `data_dir`, …). Blocking work goes in `loop.run_in_executor`.
- **A fresh instance per read and action**, built from the current module, so hot reload works and instances can't keep state between calls (keep it in a module global if you must, guarded).
- **Tests:** in `tests/test_todo_service.py` style: write the plugin to a temp `plugins/` dir, load it with `PluginManager`, give a `TodoService` settings with a `todo.providers` entry of your kind, and call `read`/`act` (see `PluginProviderTest`); against a local stub server, never the network. Rules shared by every provider are tested once in `tests/test_todo.py`; test only what your provider adds. `tests/test_plugins.py` covers the `PROVIDER` contract.
- Document its config keys in the plugin's docstring, and in `docs/satellites.md` if it ships in `examples/`.

### A card view
1. Create `app/ui/js/views/<name>.js`, exporting:
   - `render(el, data, card, ctx)`;
   - optionally `update(el, data, card, ctx)`;
   - optionally `tick(card)`, the ms between re-renders for views that show the time;
   - `OPTION_KEYS`, the options it reads (and, for nested lists, e.g. `COLUMN_KEYS`).
2. Insert text with **`textContent` only**. Only `markdown.js` (which builds the DOM itself) and the html view's sandboxed iframe are exempt. List and table rows carry `data-item=<index>`, so gestures see `item`.
3. Register the view in `views/index.js`.
4. Put pure helpers in exports, and test them in `tests/js/views.test.mjs` against `fakedom.mjs`. Add an e2e check if the view is visual.
5. Add any new CSS variables to the registry (below), and document the view in `docs/config.md` → Views.
6. Give it an options form: add it to the View selects and an `options.<name>` def in `spec/schemas/cards.json` with a field per `OPTION_KEYS` entry. `tests/js/cardform.test.mjs` fails until the def matches.

### A theme variable or a setting
1. Add the entry to `spec/registry.json`:
   - a theme variable goes under `themeVars` (key `--name`); a setting goes under `settings` (a dotted path such as `photos.fit`);
   - give it a sentence-case human `label`, a `group` from `groups`, a `type`, a `level` (`basic` or `advanced`), a `default` and `help`.
   - Make small, targeted edits, because parallel work touches this file too.
2. Put the same default in `app/ui/css/base.css` `:root` (variables) or in `DEFAULT_SETTINGS` in `app/config.py` (settings).
3. The completeness tests (`tests/test_registry.py`, `tests/js/registry.test.mjs`) fail if any `--*` used in `app/ui/css/*.css` or any settings key lacks an entry, or if a default differs.

The settings page and theme editor pick the new entry up automatically.

### A unit kind
A new measurement (pressure, say) that every surface should show under the `units` setting:
1. Add one entry to `KINDS` in `app/units.py` and the same in `createUnits()` in `app/ui/js/units.js`: its source units (the first is the default), its variants and its function. For a linear unit, `_measure(...)` (Python) / `measure(...)` (JS) does it. Keep `createUnits()` self-contained: the html view inlines its source into the frame.
2. Add vectors to `spec/units-vectors.json` (metric, imperial, each source unit, rounding, an unparseable value) and run both suites.
3. The template filter (`|<kind>`), the table column type and the html frame's `data-<kind>` attribute come from `KINDS` by themselves (a kind that takes a time and `now`, like `time` and `date`, sets `instant: true` in the JS entry). One list is hand-kept: in `spec/schemas/cards.json`, add the kind to `defs.column.fields.type.options` (the column Type select) and to the `showIf` of `from`, `variant` and `end`. `tests/js/units.test.mjs` fails until you do, and `tests/test_units.py` fails if the two `KINDS` differ.
4. Document it in `docs/config.md` (the Templates filter table, table units columns, the html frame).

### An API endpoint
1. Add a handler in `build_router()` in `app/api.py`:
   ```python
   @route("POST", "/api/thing/{id}")
   async def do_thing(req):
       data = body_obj(req, required=True)
       result = await run(app.thing.do, req.params["id"], data)   # blocking work off the loop
       return Response.json(result)
   ```
   Raise `HTTPError(status, msg, details)` for errors.
2. **The guard applies automatically:**
   - **Host allowlist:** 421.
   - **Origin:** 403 for a cross-site non-GET, or for `Origin: null`.
   - **Content-Type:** 415 unless the body is JSON.
   - **Auth:** 401 for any non-GET under a PIN, and for everything on a satellite.
   - Reads are open unless the path is listed in `_PROTECTED_GETS`. Add a GET there if it exposes anything sensitive.
   - Only add to `_PUBLIC` or `_CLIENT_REPORTS` with a strict body validator and a DECISIONS entry.
3. Never return secret values, or settings `auth` to an unauthenticated caller.
4. Write tests in `tests/test_api.py`: boot a real server with `tests/server_helper.py`. Document the endpoint in `docs/api.md`, and add a CLI command if it is user-facing.

### A CLI command
Add the command in `build_parser()` in `app/cli.py`, using the `cmd(parent, name, func, help)` / `group(name, help)` helpers. They attach `--server`, `--token` and `--json`. The handler takes `args` and returns an exit code: 0 for OK, 1 for an API error, 2 for a usage error.

The CLI calls the **HTTP API** through `app/client.py`, never the server's modules. Some rules for CLI input:

- Values that may be long accept `-` (stdin) and `@file`.
- Secrets and tokens are read from stdin, never taken as a required argv value.

Test the command with `tests/test_cli.py` through `subprocess`, against a real server. If Claude would use it, update `docs/claude-skill/SKILL.md`, keeping it under 120 lines.

## Security rules

- **Secrets never get printed or logged**, and never appear in API responses or argv.
  - Resolved secrets are scrubbed from source errors and from test output (`sources/__init__.py` redaction).
  - Reserved `_` secrets (PIN hash, tokens) never resolve in templates.
- **Never inspect a secrets file with `cat`, `grep` or `sed`.** Use a parser that prints names and value lengths only. A masking regex once failed open and leaked work secrets into a transcript.
- **No `innerHTML` with data in the UI.** Use `textContent`. Markdown is rendered by a safe builder, which is tested against XSS vectors, and HTML goes only into a sandboxed iframe (`allow-scripts`, never `allow-same-origin`).
- **No `eval` or `new Function`** in the expression languages. Regexes in `when` must be literals. The `js` action is allowed only from `settings.gestures`.
- **Uploads are untrusted:**
  - check the magic number;
  - force the ImageMagick coder;
  - contain paths: no `..`, no absolute paths, no NUL, and symlinks must stay inside the root.
- **Watch what you `tail`.** A satellite's first start prints its node token to stderr.

## Commits, reviews and decisions

- **Use the `git` wrapper** (`~/.local/bin/git`), never `/usr/bin/git`. It decides authorship and signing from the repo's remotes. If it misbehaves, fix it; don't route around it.
- **Agents don't commit.** In subagent-driven work, each implementer:
  - touches only the files its task lists;
  - follows TDD;
  - formats its code with black;
  - reports the files it changed and the exact test commands it ran.

  A reviewer, then the orchestrator, reviews the work. The orchestrator commits it with a conventional message (`feat(v0.1): …`, `fix(albums): …`, `docs: …`, `test: …`, `status: …`) and the session attribution lines. The brief agents follow is in `docs/plans/2026-12-03-v0-agent-brief.md`.
- **Every commit passes `scripts/test`.** The history is kept bisectable, so fix-up commits are folded in before a merge.
- **Fetch first.** Before building on a branch, `git fetch` and check which branch is newest. Current: `v0.1`.
- **Never `pkill -f <pattern>` inside `bash -c`**: the pattern matches its own shell. Kill by PID, or use a script file.

### Recording decisions

Every product or design decision, and every non-obvious engineering choice, gets an entry in [`docs/DECISIONS.md`](docs/DECISIONS.md), in its area:

```markdown
### <title>
* **Status**: Accepted / Rejected / Deferred / Superseded by <x>
* **Context**: …
* **Decision**: …
* **Rationale**: …
* **Source**: <doc §/commit>
```

**Rationale rules:**
- Quote Shaun **verbatim** (copy exactly; full sentences beat `[...]`), or write **TBD**.
- Never paraphrase, infer or invent his reasons. Option texts that Claude wrote and he picked are not his rationale.
- A decision made by Claude (the orchestrator, or a reviewer) is marked "**Decided by**: orchestrator (Claude) during <task>", and its rationale is Claude's own, labelled as Claude's. Don't add "user rationale: TBD" to it. Shaun (2026-12-06): "i didn't make those decisions, so the rationale should be yours"
- **TBD** is only for decisions Shaun made without giving a reason.
- Superseded decisions stay in the file, marked as superseded.
- Anything awaiting his rationale goes on the list at the end.

Design-level decisions also go in the relevant plan's decision record (`docs/plans/`). Review-time contract changes go in a "Decisions from the Tx review" block in the plan.

## Release and deploy flow

1. Work on a branch (`v0.1` now). Use TDD, run `scripts/test`, and for UI work run `tests/e2e/run-all.sh` on both Chromium builds and look at the PNGs.
2. Try it on the device before committing if it's visual or performance-sensitive: `scripts/deploy --adb-termux --worktree`, then `?fps=1` on the tablet and `adb exec-out screencap -p > shot.png`.
3. Review, then commit through the wrapper. Update `docs/STATUS.md`, plus `DECISIONS.md` and the reference docs (`config.md`, `api.md`, `USER-GUIDE.md`) for anything user-visible.
4. Deploy the commit with `scripts/deploy --adb-termux`, which ships `git archive HEAD`. Deploy:
   - stops the supervisor and the server;
   - swaps the code atomically;
   - restarts the supervisor;
   - health-checks for a fresh server.

   It never touches the data dir. Satellites deploy the same way: `scripts/deploy --ssh HOST --port 8090 --data-dir …`, or restart a local checkout.
5. Merge the branch to `main` when a version is done, and bump `VERSION` in `app/__init__.py` (`/api/health` reports it: v0 was 0.1.0, v0.1 was 0.2.0, 2026-12-06 is 0.3.0).

See [`docs/deploy.md`](docs/deploy.md) for the details.
