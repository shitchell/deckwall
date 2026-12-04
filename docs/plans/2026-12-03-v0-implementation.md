---
title: deckwall v0 — implementation plan
description: Task-by-task plan for deckwall v0 (server, UI, CLI, deploy to the K88), with exact module contracts so parallel subagents build against the same interfaces
tags: [plan, v0, implementation, deckwall]
---

# deckwall v0 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.
> The design is `docs/plans/2026-12-03-dashboard-design.md` (read §1–§6 before any task). This plan only narrows *what v0 contains* and pins the *contracts* between modules.

**Goal:** A working, self-hosted deckwall v0: a Python 3.8 stdlib server that runs on an old Android tablet (Termux) and on desktops, with a no-build browser UI showing configurable dashboards of cards (including photo slideshows), driven by `when` rules, controllable through a full HTTP API and a `deckwall` CLI, with an event stream and a Claude channel.

**Architecture:** One asyncio server process (`python -m app serve`) owns config (JSON files), secrets, a source scheduler, albums, screen state and an event bus, and serves the static UI plus a JSON/SSE API. The UI is native ES modules, no build step. The browser talks only to its own server. Shared mini-languages (`when` expressions, `{{ }}` templates) have Python and JS implementations, kept in step by shared JSON test-vector files.

**Tech stack:** Python 3.8 standard library only (no pip deps; ImageMagick CLI optional for photo resizing). Browser: ES2021 modules, CSS Grid and custom properties, must run on Chromium **106** (Android System WebView 106). Tests: `unittest` (Python 3.8) and `node --test` (Node 22) for the pure JS modules. Playwright-core plus Chromium for screenshot end-to-end tests.

---

## 0. Ground rules for every task (implementers MUST read)

### Hard constraints
- **Python 3.8 compatibility.** Test with `~/.pyenv/versions/3.8.20/bin/python` (export it as `PY`; `scripts/test` does this). Forbidden:
  - `match`, `X | Y` type unions, and builtin generics in annotations at runtime (`list[str]`) unless the file starts with `from __future__ import annotations`.
  - `str.removeprefix` / `removesuffix`, dict `|`, `asyncio.to_thread` (use `loop.run_in_executor`), `functools.cache` (use `lru_cache`), `zoneinfo`.
- **Stdlib only.** No third-party imports anywhere in `app/`. ImageMagick is optional and is invoked via `subprocess`.
- **Chromium 106 for UI code.** Forbidden:
  - CSS nesting, `color-mix()`, `dvh`/`svh`/`lvh` units, the Popover API, `:has()` in critical paths, View Transitions.
  - `Array.prototype.toSorted` / `toReversed` / `with`, `Object.groupBy`, `structuredClone` of DOM nodes.
  - Allowed: ES modules, top-level await, optional chaining, `??`, `replaceAll`, CSS Grid, custom properties, `gap`, `aspect-ratio`, `inset`, `<dialog>`, Pointer Events, `navigator.getBattery`, EventSource.
- **Naming rule.** The product name "deckwall" appears only in human-facing strings, docs, the `bin/deckwall` CLI shim, env vars (`DECKWALL_*`) and config. **Code identifiers, the Python package (`app/`), cookie names, wire event names and file formats use neutral names**, so a rename is a mechanical grep.
- **DRY.** One implementation per behaviour. The CLI and settings UI are *clients of the HTTP API*; they never reach into server internals. Shared languages (`expr`, `template`) are tested against *one* vector file each.
- **No secrets in logs or API responses.** Secrets are write-only over the API.

### Agent working rules
- **Do not `git commit`.** The orchestrator reviews and commits each task. Leave your changes in the working tree and list every file you created or modified in your report.
- Work only on the files your task lists, plus their tests. If you need to change a file owned by another task, stop and report it instead of doing it.
- TDD: write the tests first, run them and watch them fail, implement, then run them and watch them pass. Report the exact test commands you ran and their final output (counts).
- If something in this plan is wrong or impossible, say so in your report with evidence rather than silently working around it.

### Repo layout (target)

```
bin/deckwall                 # CLI shim: exec "${PY:-python3}" -m app "$@" with PYTHONPATH=repo root
app/__init__.py              # VERSION = "0.1.0"
app/__main__.py              # -> app.cli.main()
app/expr.py  app/rules.py  app/template.py  app/pick.py
app/events.py  app/config.py
app/sources/__init__.py  app/sources/{http,command,file,static,album,plugin}.py  app/sources/actions.py
app/plugins.py  app/scheduler.py  app/albums.py  app/screen.py
app/nodes.py  app/webhooks.py  app/auth.py
app/httpd.py  app/api.py  app/server.py  app/cli.py
app/ui/index.html  app/ui/settings.html  app/ui/albums.html
app/ui/css/base.css
app/ui/js/{api,store,expr,rules,template,layout,card,gestures,actions,chrome,markdown,app,settings,albums}.js
app/ui/js/views/{index,bignum,list,table,kv,text,logtail,image,slideshow,sparkline,html,template}.js
spec/expr.md  spec/expr-vectors.json  spec/template-vectors.json  spec/rules-vectors.json  spec/pick-vectors.json
tests/test_*.py              # unittest
tests/js/*.test.mjs          # node --test (pure modules only)
tests/e2e/screenshot.mjs     # playwright-core screenshot + console-error check
examples/demo/               # demo data dir (config + albums + plugins)
scripts/test  scripts/deploy  scripts/serve-demo
docs/api.md  docs/config.md  docs/claude-skill/SKILL.md
CLAUDE.md  README.md
```

### Data directory (`--data DIR`, default `./data`)

```
DIR/config/settings.json
DIR/config/{sources,cards,dashboards,themes,webhooks}/<id>.json
DIR/config/secrets.json          # mode 600, {name: value}
DIR/config/.backups/             # rolling backups for undo
DIR/albums/<album>/...           # default albums root (settings.albums.root overrides)
DIR/cache/                       # resized photos (settings.albums.cache overrides)
DIR/plugins/*.py
DIR/logs/server.log
```

## 1. Shared contracts (all tasks build against these)

### 1.1 `when` expressions (`app/expr.py`, `app/ui/js/expr.js`, spec in `spec/expr.md`)

Grammar (precedence low → high):
```
expr    := or
or      := and ( '||' and )*
and     := not ( '&&' not )*
not     := '!' not | cmp
cmp     := operand ( ( '==' | '!=' | '<' | '<=' | '>' | '>=' | '=~' | '!~' | 'in' | 'not' 'in' ) operand )?
operand := range | atom
range   := atom '..' atom                       # inclusive numeric range, only valid as RHS of in / not in
atom    := NUMBER | STRING | 'true' | 'false' | 'null' | path | '[' (expr (',' expr)*)? ']' | '(' expr ')'
path    := IDENT ( '.' IDENT | '[' NUMBER ']' )*  # IDENT = [A-Za-z_][A-Za-z0-9_-]* ; '-' allowed inside (e.g. ui.menu-icon)
STRING  := '...' or "..." with \\ \' \" \n escapes
```
Semantics:
- A missing path resolves to `null` (never an error). Paths index dicts by key and lists by integer.
- `==` / `!=` are strict equality (no coercion; `1 == 1.0` is true).
- `<` and friends compare two numbers or two strings; any other pairing is `false`.
- `=~` / `!~`: the RHS is a regex string, searched (not anchored). Vectors use only the common subset of Python `re` and JS `RegExp`.
- `in`: the RHS can be a list (membership), a range (`a <= x <= b`), a string (substring) or an object (key membership).
- Truthiness is JS-like: `null`, `false`, `0`, `""`, `[]` and `{}` are falsy.
- API:
  - Python: `parse(src) -> Node` (raises `ExprError(message, pos)`), `evaluate(src_or_node, ctx) -> value`, `truthy(v) -> bool`, `matches(when, ctx) -> bool` (`None` / `""` means `True`; a parse or evaluation error means `False` and is logged once).
  - JS: the same names, `ExprError` as a class.
  - Parse results are cached (LRU 512).

### 1.2 Rules (`app/rules.py`, `app/ui/js/rules.js`, vectors in `spec/rules-vectors.json`)

A *rule spec* is either a non-list value (one unconditional value) or a list whose elements are:
- a non-object scalar (an unconditional value), or
- an object with optional `"when"`. If it has `"value"`, that is its value. Otherwise its value is the object minus `when`.

Functions (identical in Python and JS):
- `resolve_value(spec, ctx, default=None)` → the value of the **last** matching element, or `default`.
- `resolve_merge(spec, ctx) -> dict` → a shallow merge, in order, of every matching *object* element (minus `when`).
- `matching(spec, ctx) -> list` → all matching elements, in order.
- `explain(spec, ctx) -> int | None` → index of the winning element (for the "why is this active?" view).
- **Accepted clarifications (from the T2 review):**
  - A `null`/`undefined` spec means "no rules", so `default` is returned. `[null]` is an explicit null value.
  - `resolve_merge` merges an element's *value* when that value is an object: `{when, value: {...}}` merges the inner object, and scalars are skipped. So `value` is a reserved key in merge-style specs.
  - The right-hand side of `=~` / `!~` must be a string literal compiled at parse time, so data can never supply a regex. Use the portable regex subset documented in `spec/expr.md`.

### 1.3 Templates (`app/template.py`, `app/ui/js/template.js`, vectors in `spec/template-vectors.json`)

- `{{ path }}` interpolates a dotted path from the context (missing → `""`).
- `{{ path | filter:arg | filter }}` applies filters: `default:'x'`, `upper`, `lower`, `round:N`, `fixed:N`, `count`, `json`, `urlencode`, `join:', '`, `base64` (UTF-8 → standard base64).
- `{{secret:NAME}}` is resolved **only** by the Python `render(..., secrets=callable)`. In JS, or when no secrets are given, it renders as `""` and the Python side logs a warning.
- `render(tpl, ctx, secrets=None) -> str`.
- **`b64:` marker (Basic auth without code):** inside a rendered string, the literal marker `b64:` means "render everything after the marker, then replace it with its base64". Example: `"Basic b64:{{secret:jira_email}}:{{secret:jira_token}}"` → `"Basic <base64(email:token)>"`. Only the first `b64:` is honoured. Applies in `render` and `render_value` (string result). Vectors must cover it (with plain context values, so the JS side can test it too).
- `render_value(tpl, ctx, secrets=None) -> any`: if `tpl` is exactly one `{{ … }}` with nothing around it, return the raw typed value. Otherwise this is `render`.
- `render_obj(obj, ctx, secrets=None)`: recursively applies `render_value` to the strings in dicts and lists.
- Templates do **not** HTML-escape. Views insert text with `textContent` (§1.10).

### 1.4 `pick` (`app/pick.py`, vectors in `spec/pick-vectors.json`; Python only)

- `$` is the root. Then `.key`, `["key with space"]`, `[N]`, `[-1]`, `[*]` (map over a list).
- `.{a: path, b: path}` projects an object. Inside a projection, paths are relative to the current element.
- A missing element gives `null`. `[*]` over a non-list gives `[]`.
- `pick(data, expr) -> value`. `None` / `""` means identity. Errors raise `PickError`.
- Example: `$.issues[*].{key: key, title: fields.summary}`.

### 1.5 Events (`app/events.py`)

- An event is a dict: `{"id": int, "type": str, "at": float_epoch, ...data}`. IDs increase monotonically per process start. The ID counter persists across restarts via `DIR/config/.event-seq`, so `since` survives a restart.
- `class Bus(buffer=2000)`:
  - `emit(type, **data) -> event`. Safe to call from any thread: it uses `loop.call_soon_threadsafe` when called off the loop thread.
  - `recent(since=None, when=None, limit=500) -> list`.
  - `subscribe(when=None, since=None) -> Subscription`. A `Subscription` is an async iterator: it replays matching buffered events with `id > since`, then streams live ones. `close()` ends it.
  - Filters evaluate `expr.matches(when, event)`.
  - A slow subscriber (queue > 1000) is dropped with a final `{"type": "subscriber.dropped"}`.
- Event types v0 emits:

| type | data |
|---|---|
| `source.changed` | `source`, `state`, `value` (omitted above 2 KB of JSON: `value_omitted: true`, `size`; tablet memory, see the final review) |
| `source.error` | `source`, `error` |
| `action.done` / `action.failed` | `source`, `action`, `args`, `result` / `error`, `item` (if given) |
| `card.tap` | `card`, `dashboard`, `item` |
| `screen.changed` | `screen` (the full screen state) |
| `show.dismissed` | `show_id`, `reason` (`timeout` / `tap` / `api` / `replaced`) |
| `config.changed` | `kind`, `config_id`, `op` (`id` is reserved for the event id) |
| `album.added` / `album.removed` | `album`, `path` |
| `node.online` / `node.offline` | `node` |
| `client.state` | the client's reported context |
| plugin-defined | whatever `ctx.emit(type, **data)` passes; the type must contain a `.` |

### 1.6 Config (`app/config.py`)

- Kinds: `sources`, `cards`, `dashboards`, `themes`, `webhooks` (one JSON file each, `<id>.json`, where `id` must match `^[a-z0-9][a-z0-9_-]{0,63}$`), plus the singleton `settings` and the separate `secrets`.
- `class Store(root)`:
  - `all() -> {"settings": …, "sources": {id: obj}, …}`. Never includes secrets.
  - `get(kind, id)`, `put(kind, id, obj) -> obj`, `delete(kind, id)`.
  - `settings()` returns the settings merged over `DEFAULT_SETTINGS`. `put_settings(obj)`.
  - `undo() -> {"kind", "id", "op"}`, `backups() -> list`.
  - `on_change(cb)`: `cb(kind, id, op)` is called after every successful write.
  - `secrets`: an object with `get(name)`, `set(name, value)`, `delete(name)` and `names()`.
- **Decisions from the T6 review:**
  - `raw_settings()` returns exactly what's stored.
  - `patch_settings(partial)` deep-merges a partial into the stored settings; a JSON `null` deletes a key, reverting it to the default.
  - `put_settings` replaces the stored settings wholesale.
  - `problems()` lists config files that failed to load.
  - Secret-ish values (PIN hash, API tokens, node tokens) live in the secrets store under reserved `_`-prefixed names that are hidden from `names()`. They are never in settings, backups or API responses.
  - `get` and `delete` never reach settings.
  - API: `GET /api/config/settings` → `{"raw", "effective", "problems"}`; `PUT` replaces the stored settings; `PATCH` merges.
- Writes are atomic: write a temp file in the same dir, `fsync`, `os.replace`.
- Before each write or delete, the previous file content (or an "absent" marker) is saved to `.backups/<seq>-<kind>-<id>.json` together with a manifest line. Undo restores the newest entry and pops it. Only the last 100 are kept.
- `validate(kind, obj) -> list[str]` gives human-readable error strings. `put` raises `ValidationError(errors)` when the list is non-empty. Minimal schemas:
  - **source:** `id`, `kind` ∈ {http, command, file, static, album, plugin}, plus kind-specific required keys (http: `request.url`; command: `cmd`; file: `path`; static: `value`; album: `albums` (a list); plugin: `plugin`). Optional: `every` (a duration or a rule spec), `timeout`, `pick`, `node`, `actions` (object).
  - **card:** `id`, `view` (a string), optional `source`, `title`, `options` (object), `style`, `chips` (list), `on` (list), `visible` (rule spec), `size` ∈ {s, w, t, l}. An unknown `source` reference gives a warning, not an error: `put` returns `{"obj", "warnings"}`.
  - **dashboard:** `id`, `cards` (a list of ids), optional `theme`, `bare` (bool), `layouts.{landscape,portrait}.{grid: [c, r], place: {cardId: [col, row, colspan, rowspan]}}`. Places must be inside the grid.
  - **theme:** `id`, `vars` (object of `--*` keys to string values), optional `css` (string).
  - **webhook:** `id`, `url`, optional `when`, `method` (default POST), `headers`, `body` (a template object), `enabled` (default true).
- Durations are strings like `"3s"`, `"500ms"`, `"10m"`, `"1h"` or a number of seconds. Use `parse_duration(x) -> float_seconds`, exported from `app/config.py`.
- `DEFAULT_SETTINGS` (exported):

```python
DEFAULT_SETTINGS = {
  "dashboard": "main",            # rule spec
  "theme": "midnight",            # rule spec
  "sourceEvery": [],              # rule spec; when it yields a value it OVERRIDES each source's own interval
  "sourceTimeout": "20s",
  "longPressMs": 600,
  "swipeMinPx": 60,
  "focus": {"mode": "zoom"},      # zoom | fullscreen
  "menuIcon": {"corner": "tr", "style": [{"opacity": "0.15"}, {"when": "ui.menu-icon.hot", "opacity": "0.9"}]},
  "chrome": {},                   # name -> style rule spec, e.g. {"menu-icon": [...], "banner": [...]}
  "gestures": [                   # global gesture rules; card rules are tried first (§1.9)
    {"gesture": "longpress", "when": "!card.id", "do": {"menu": "global"}},
    {"gesture": {"type": "swipe", "dir": "left"},  "when": "!card.focused", "do": {"dashboard": "next"}},
    {"gesture": {"type": "swipe", "dir": "right"}, "when": "!card.focused", "do": {"dashboard": "prev"}},
    {"gesture": "tap", "when": "card.id && !card.focused", "do": "focus"},
    {"gesture": "longpress", "when": "card.id", "do": {"menu": "card"}},
    {"gesture": "tap", "when": "ui.focused && !card.focused", "do": "unfocus"},
  ],
  "screen": {"manualHold": "30m"},
  "show": {"defaultTtl": "15m", "history": 20},
  "albums": {"root": None, "cache": None, "screenMax": 1280, "thumbMax": 320, "quality": 85, "scanEvery": "60s"},
  "auth": {"sessionDays": 365},  # PIN hash and API tokens live in secrets (_auth.pin, _auth.tokens)
  "node": {"role": "home", "name": None},   # node token lives in secrets (_node.token)
  "nodes": {},                    # name -> {"url": ...}; tokens in secrets (_nodes.<name>.token)
  "discovery": {"enabled": True, "port": 8089, "every": "10s"},
  "server": {"port": 8088, "maxBodyMB": 64},   # uploads are held in memory at ~2x; the tablet has 2 GB
}
```

### 1.7 Sources (`app/sources/`)

- `class SourceContext`: `secrets` (a callable name → value), `log`, `emit(type, **data)`, `store` (config), `albums`, `plugins`, `data_dir`.
- `async def run_source(src: dict, ctx) -> value` dispatches on `src["kind"]`. It applies `pick` after the kind returns, renders templates in the kind's request fields with `render_obj(..., ctx={"now": epoch, "source": src}, secrets=ctx.secrets)`, and raises `SourceError(message)` on failure.
- Kinds:
  - **http:** `request {method="GET", url, headers={}, body=None (dict means JSON, str means raw), timeout}`. Uses `urllib.request` in the executor with the default SSL context. JSON responses (by content type, or a successful `json.loads`) are parsed; otherwise the result is text. A status ≥ 400 raises with the first 300 characters of the body.
  - **command:** `cmd` (a str means `shell=True`, a list means exec), `parse` ∈ {text, json, lines} (default text), `timeout`. A non-zero exit raises with stderr.
  - **file:** `path` (relative paths resolve against the data dir), `format` ∈ {text, json, lines, md-checklist}. `md-checklist` parses `- [ ] text` / `- [x] text` lines into `[{"id": "<line-index>", "text", "done": bool, "line": int}]`, where non-checklist lines are kept in place but not returned.
  - **static:** returns `value`.
  - **album:** `albums: [names]`, `recursive: bool`, `order` ∈ {name, mtime, random}, `filter` (a glob). Returns `[{"album", "path", "name", "mtime", "url": "/media/<album>/<path>"}]`.
  - **plugin:** `plugin: KIND`, `options: {}`. Calls `plugins.get(KIND).fetch(options, ctx)`.
- **Actions** (`app/sources/actions.py`): `async def invoke(src, name, args, ctx) -> result`. The source's `actions[name]` is one of:
  - an http template (`{method, url, headers, body}`, rendered with `ctx={"args": args, "source": src}` plus secrets);
  - `{"builtin": "checklist.toggle" | "checklist.add" | "checklist.remove"}`, valid on `file` sources with `format: md-checklist`. Toggle, remove and add take `args.id` or `args.text`, and rewrite the file atomically preserving every other line;
  - `{"plugin": NAME}` → the plugin's `ACTIONS[NAME](options, args, ctx)`.

  `invoke` emits `action.done` / `action.failed`.
- `async def test_source(src, ctx) -> {"raw", "picked", "error", "ms"}`. `raw` is the value before `pick`, truncated to 64 KB when serialised.

### 1.8 Screen state (`app/screen.py`)

- `class Screen(bus, store, ctx_provider)` with `state()`:

```json
{"dashboard": "main", "manual": false, "focus": null, "show": null, "toast": null, "claude": null}
```

- `dashboard` is the effective dashboard: a manual choice while the hold is active (`settings.screen.manualHold`), otherwise `rules.resolve_value(settings.dashboard, ctx)`. Re-evaluate every 15 s and on client state changes. Emit `screen.changed` whenever the effective state changes.
- `set(dashboard=None, focus=None, toast=None)`: setting a dashboard starts the manual hold; `dashboard: "auto"` clears it.
- `show(payload) -> id`. The payload is `{title?, view: "text" | "markdown" | "html" | any view name, data?, md?, html?, ttl?, pin?: bool, canvas?: bool}`. Only one show is active: a new one replaces the old (emitting `show.dismissed` with reason `replaced`). Expiry emits reason `timeout`. History keeps the last `settings.show.history` entries. `canvas: true` puts the payload on the reserved `claude` dashboard and switches to it instead of overlaying.
- `dismiss(id=None, reason="api")`.
- `set_claude_card(payload)`: the reserved card `claude` reads this. The payload has the same shape as `show`, minus `ttl` and `pin`.

### 1.9 HTTP API (`app/api.py`; transport in `app/httpd.py`)

All JSON. Errors are `{"error": str, "details"?: any}` with a 4xx/5xx status. **Auth:** when `settings.auth.pin` is set, every non-GET endpoint, plus `GET /api/secrets`, `GET /api/logs`, `GET /api/config` (which returns settings with `auth` redacted when unauthenticated), requires either the `session` cookie (from `POST /api/login`) or `Authorization: Bearer <token>`. Without a PIN everything is open. Satellite endpoint: `/api/sources/{id}/run` always requires `Bearer settings.node.token` when that token is set.

| Method & path | Purpose |
|---|---|
| `GET /api/health` | `{"ok": true, "version", "role", "node", "uptime"}` |
| `POST /api/login` `{pin}` / `POST /api/logout` | session cookie |
| `POST /api/auth/pin` `{pin\|null}` | set or clear the PIN (pbkdf2_hmac sha256, 200k iterations) |
| `POST /api/auth/tokens` `{name}` → `{token}` (shown once); `DELETE /api/auth/tokens/{name}` | API tokens |
| `GET /api/config` | `store.all()` (+ `"plugins": plugins.list()`, `"views"` is client-side) |
| `GET/PUT/DELETE /api/config/{kind}/{id}` | object CRUD (`PUT` returns `{obj, warnings}`; 422 with `details` = errors) |
| `GET/PUT /api/config/settings` | settings |
| `POST /api/config/undo`, `GET /api/config/backups` | undo |
| `GET /api/secrets` → `{"names": [...]}`; `PUT /api/secrets/{name}` `{value}`; `DELETE /api/secrets/{name}` | write-only secrets |
| `POST /api/sources/{id}/test` | `test_source` (accepts an optional unsaved source body to test a draft) |
| `POST /api/sources/{id}/refresh` | run now |
| `POST /api/sources/{id}/run` | satellite: run (or return a fresh-enough cache) and return `{value, at, state, error}` |
| `POST /api/sources/{id}/actions/{name}` `{args, item?}` | invoke a source action |
| `GET /api/values` | the scheduler snapshot `{source_id: {value, at, state, error, ms}}` |
| `GET /api/live` (SSE) | UI stream: first `event: snapshot` with `{config, values, screen, nodes}`, then `event: value` / `screen` / `config` / `nodes` deltas. Supports `Last-Event-ID`. |

**Security decisions from the T11 review (binding):**
- **Satellite role:** every route except `GET /api/health` requires auth (the node token as a Bearer, an API token, or a PIN session). The node token is auto-generated on first start and printed once to stderr.
- **Both roles:**
  - a `Host` allowlist: IP literals, localhost, the node name, `<name>.local`, and `settings.server.allowedHosts`. Anything else gets 421. This defeats DNS rebinding.
  - a non-GET request with an `Origin` that doesn't match `Host` gets 403 (cross-site requests are blocked).
  - `Origin: null` gets 403, and a non-JSON body gets 415.
  - login throttling is per IP, reserved before hashing, and escalating.
- **The home role without a PIN** is open to the LAN by the owner's decision ("can trust the lan if wanted"). Browser-borne attacks are still blocked by the Host and Origin checks.
- **Reserved `_` secrets** never resolve in templates.
- **Sessions** use a random `_auth.session_key`.

**Live-stream contract (pinned by T13/T13-review):**
- `/api/live` events:
  - `snapshot` `{config, values, screen, nodes}`
  - `value` `{source, value, at, state, error, ms}`
  - `screen` (the full screen state)
  - `config` `{kind, id, op, obj?}`
  - `nodes` (the `GET /api/nodes` body)
  - **`ping`** `{}` every 15 s, with no id. The client watchdog reconnects after 40 s of silence.
- Reconnect passes **`?last_event_id=N`** (the header wins if both are present), because EventSource can't set the header on a manual reconnect.
- `client/state.battery` is a 0–100 percentage.
- `nodes.paired[]` entries are `{name, url, online, last_seen}`.
| `GET /api/events?when=&since=` (SSE); `GET /api/events/recent?when=&since=&limit=` | event bus |
| `POST /api/client/state` `{orientation, screen_on, battery, charging, online, dashboard, visible_cards: [...]}` | the UI reports its context. Also tells the scheduler which sources are in use (the union over connected clients, expiring after 60 s without a report). |
| `GET /api/screen`; `POST /api/screen` `{dashboard?, focus?, toast?}` | screen control |
| `POST /api/show` (payload §1.8) → `{id}`; `DELETE /api/show` (`?id=`); `GET /api/show/history` | Claude/API show |
| `PUT /api/claude/card` (payload) / `DELETE /api/claude/card` | the Claude card |
| `GET /api/albums`; `POST /api/albums` `{name}`; `PATCH /api/albums/{a}` `{name}`; `DELETE /api/albums/{a}` (`?force=1` when non-empty) | albums |
| `GET /api/albums/{a}/photos`; `POST /api/albums/{a}/photos` (multipart, field `file`, multiple allowed); `DELETE /api/albums/{a}/photos/{path...}` | photos |
| `GET /api/albums/{a}/zip` | zip download (streamed) |
| `GET /media/{album}/{path...}?size=screen\|thumb\|orig` | photo bytes (default `screen`) |
| `GET /api/nodes`; `POST /api/nodes/pair` `{name, url, token}`; `DELETE /api/nodes/{name}` | satellites |
| `GET /api/plugins` | `[{kind, options, actions, error?}]` |
| `GET /api/logs?lines=200` | log tail |
| `GET /` `/settings` `/albums` + static `/ui/...` | UI |

### 1.10 UI module contracts (`app/ui/js/`)

- `api.js`:
  - `getJSON(path)`, `send(method, path, body)` (throws `ApiError` with `status` and `details`).
  - `live(onMessage)` opens `/api/live` with auto-reconnect (exponential backoff capped at 10 s, passing the last event id).
  - Base URL: `localStorage.serverUrl` if set (the "point the UI at another server" setting), else same-origin.
- `store.js`: a single reactive store. `set(path, v, {for})` takes `for` as ms or a duration string. Focus: a present `ui.focus` key (even null) wins over `screen.focus`, and a changed server focus clears the local key.
  - State: `{config, values, screen, nodes, ui: {}, client: {}}`.
  - `get(path)`, `set(path, value, {for})` (with `for` auto-revert in ms), `subscribe(fn)`.
  - `context(extra) -> ctx` builds the `when` context:
    - `orientation` (`"landscape"` / `"portrait"`), `screen.on`, `battery`, `charging`, `online`;
    - `time.hour`, `time.minute`, `time.weekday` (true Mon–Fri), `time.dow` (0–6, Sunday = 0), `time.date` (`"YYYY-MM-DD"`);
    - `dashboard.id`, `ui.*`, `ui.focused` (bool), `node.<name>.online`;
    - card-scoped keys (via `extra`): `card.id`, `card.focused`, `data` (the card's source value), `source.state`, `item`.
- `layout.js` (pure; unit-tested in node):
  - `computeLayout(dashboard, orientation, cards) -> {grid: [c, r] | null, items: [{id, col, row, colspan, rowspan}] | null, autoflow: bool}`.
  - Uses `layouts[orientation]` when present. Otherwise autoflow: in `dashboard.cards` order, with sizes `s` = 1×1, `w` = 2×1, `t` = 1×2, `l` = 2×2.
- `card.js`: `renderCard(el, card, ctx)`:
  - builds the frame (title, chips in corners `tl`/`tr`/`bl`/`br`, body);
  - applies `rules.resolve_merge(card.style, ctx)` as inline custom properties or styles;
  - calls `views[card.view].render(body, data, card, ctx)`;
  - `visible` rules hide the card.
- **Views** (`views/<name>.js`) export `{render(el, data, card, ctx), update?(el, data, card, ctx)}`.
  - Text always goes in via `textContent`. Only `markdown.js` output (sanitised) and the html view's iframe are exempt.
  - List items carry `data-item=<index>`; gestures map that to the `item` context.
  - Data shapes:
    - bignum: a number, string or `{value, label, unit}`.
    - list: an array of strings or `{text|title, sub, id, done, url}`. Rendered as a checklist when `options.checklist` is set or the items have `done`.
    - table: an array of objects, with `options.columns`.
    - kv: an object or `[[k, v]]`.
    - text: a string; `options.format: "markdown"` renders via `markdown.js`.
    - logtail: a string or array of lines; monospace, autoscroll, `options.maxLines`.
    - image: a URL or `{src, fit}`.
    - slideshow: album items, with `options.{interval="20s", transition="fade", duration="1.2s", fit="cover", order, caption}`. Uses `item.url + "?size=screen"` and preloads the next image.
    - sparkline: an array of numbers or `{t, v}`, drawn as inline SVG.
    - html: a string, rendered in `<iframe sandbox="allow-scripts" srcdoc>` with the active theme's `:root{--…}` injected. **No `allow-same-origin`.**
    - template: `options.template` rendered with `{data, card}`.
- `gestures.js`: Pointer Events on `document`.
  - Recognises `tap` (< `longPressMs`, movement < 10 px), `longpress` (≥ `longPressMs`), and `swipe` (|dx| or |dy| ≥ `swipeMinPx` in < 600 ms) with `dir`.
  - Zones: `left-edge`, `right-edge`, `top-edge`, `bottom-edge` (24 px), `left-third` / `center-third` / `right-third`, `tl` / `tr` / `bl` / `br` (64 px corners), `card`, `empty`.
  - A gesture rule is `{gesture: "tap" | {type, dir?, zone?}, when?, do: action | [actions]}`.
  - Dispatch order: the target card's `on` rules (last match wins), then `settings.gestures` (last match wins). The context includes `card.*` and `item` for card targets.
  - The Android Back button arrives as `popstate` (a history entry is pushed on focus) and maps to `unfocus`.
- `actions.js`: `run(action, ctx)`. Actions:
  - `"focus"` / `"unfocus"`, `"refresh"`, `{menu: "global" | "card"}`, `{dashboard: id | "next" | "prev" | "auto"}`;
  - `{action: name, args}` → `POST /api/sources/{card.source}/actions/{name}` with an optimistic `item.done` toggle for `checklist.toggle`, rolled back on error;
  - `{open: url}`, `{set: {key: value}, for: "5s"}` (ui state), `{toggle: "ui.key"}`, `{toast: text}`, `"dismiss-show"`;
  - `{js: "code"}` runs `new Function("app", "ctx", code)(appHelper, ctx)`. `appHelper` = `{set, get, run, api}`. The JS action only exists in *settings* (it is never accepted from show payloads).
  - Every card tap also POSTs nothing: the server learns about taps only via actions. Emitting `card.tap` happens through `POST /api/client/event` *(added to the API table: `POST /api/client/event {type: "card.tap", card, dashboard, item}`; the server only accepts `card.tap` there)*.
- `chrome.js`: the menu icon (a corner from settings, styled by `settings.menuIcon.style` / `settings.chrome["menu-icon"]` rules), global and card menus (`<dialog>`), the show overlay (fullscreen card with a countdown chip, tap to dismiss), toasts, and a disconnected banner (shown after 10 s without the server). Every chrome element has a stable name and takes style rules from `settings.chrome[name]`.
- Themes: `base.css` defines **all** variables with defaults:

```
--bg --fg --muted --accent --ok --warn --bad
--card-bg --card-fg --card-radius --card-pad --gap
--font --font-mono --title-size --chip-size --chip-bg --shadow --transition
```

  The active theme's `vars` go on `:root`, and its `css` is injected in a `<style>`. Dashboard `theme` overrides the settings theme, and card `style` overrides both.

## 2. v0 scope

**In:**
- Everything in §1.
- Settings UI v0: per-kind lists, a JSON editor per object with server validation errors, a source **Test** panel, write-only secrets, PIN and tokens, nodes, webhooks, backups and undo, plugin list and errors, a log viewer, and a "why is this value active" view for settings rule specs.
- An albums page.
- Satellites: manual pairing plus UDP discovery listing.
- Webhooks.
- The CLI, deploy to the K88, and start at boot.

**Out (later):**
- Drag-to-arrange layout editing (v0 edits layouts as JSON).
- Form-based card and source editors (beyond the Test panel).
- A theme colour-picker UI.
- Playlists, transitions other than fade, slideshow control strip.
- Folder sync from satellites.
- Plugin shipping (rejected in the design).

## 3. Tasks

Dependency groups. Tasks in the same group touch disjoint files and may run in parallel.

- **G1:** T1
- **G2:** T2, T3, T4, T5
- **G3:** T6, T7
- **G4:** T8, T9, T10
- **G5:** T11
- **G6:** T12, T13, T14
- **G7:** T15
- **G8:** T16
- **G9:** T17
- **G10:** T18

### Task 1: Scaffold
**Files:** `app/__init__.py`, `app/__main__.py`, `app/cli.py` (stub `main()` with `serve` and `version` subcommands only), `bin/deckwall`, `scripts/test`, `tests/__init__.py`, `tests/test_smoke.py`, `tests/js/smoke.test.mjs`, `CLAUDE.md`, `README.md` (short), `.gitignore` (`data/`, `__pycache__/`, `*.pyc`, `node_modules/`, `tests/e2e/out/`).
- `scripts/test`: `PY=${PY:-$HOME/.pyenv/versions/3.8.20/bin/python}`; runs `$PY -m unittest discover -s tests -t . -v`, then `node --test tests/js/`. It exits non-zero if either fails and prints which.
- `bin/deckwall`: bash; resolves the repo root through symlinks; `PYTHONPATH="$root${PYTHONPATH:+:$PYTHONPATH}" exec "${PY:-python3}" -m app "$@"`.
- `CLAUDE.md`: the §0 ground rules, condensed, plus "read docs/plans/2026-12-03-dashboard-design.md and the v0 plan".
- Smoke test: `import app; app.VERSION`. The `bin/deckwall version` output contains the version.
- **Accept:** `scripts/test` passes on Python 3.8.20 and Node 22.

### Task 2: `when` expressions and rules (Python + JS + vectors)
**Files:** `spec/expr.md`, `spec/expr-vectors.json`, `spec/rules-vectors.json`, `app/expr.py`, `app/rules.py`, `app/ui/js/expr.js`, `app/ui/js/rules.js`, `tests/test_expr.py`, `tests/test_rules.py`, `tests/js/expr.test.mjs`, `tests/js/rules.test.mjs`.
- Vectors: `[{"expr", "ctx", "result"}]` and `[{"expr", "error": true}]`. **At least 80 expr vectors**, covering every operator, precedence, missing paths, null comparisons, truthiness, ranges, `in` over all four RHS kinds, regex, string escapes, list indexing, hyphenated keys and parse errors. **At least 25 rules vectors** covering all four functions and all element forms.
- Both test suites load the *same* JSON files. No vector may exist in only one language.
- A hand-written recursive-descent parser in each language. No `eval`, no `new Function`.
- **Accept:** both suites pass, and `spec/expr.md` documents the grammar and semantics exactly as §1.1 states them.

### Task 3: Templates and `pick`
**Files:** `spec/template-vectors.json`, `spec/pick-vectors.json`, `app/template.py`, `app/pick.py`, `app/ui/js/template.js`, `tests/test_template.py`, `tests/test_pick.py`, `tests/js/template.test.mjs`.
- At least 40 template vectors (every filter, `render_value` typing, `render_obj` recursion, missing paths, secrets with and without a resolver — the JS side must render secrets as `""`). Vectors can mark `"py_only": true` **only** for secret resolution.
- At least 30 pick vectors.
- **Accept:** all three suites pass on the shared vectors.

### Task 4: Event bus
**Files:** `app/events.py`, `tests/test_events.py`.
- Tests: emit and recent; `since` replay then live via `subscribe` (use `asyncio.run` in tests); `when` filtering; cross-thread emit; buffer eviction; sequence persistence across two Bus instances sharing a seq file; slow-subscriber drop.
- `Bus` takes `seq_path=None` and an optional `loop`.
- **Accept:** tests pass. Uses `app.expr.matches` (T2): if T2 is not merged yet, code against the §1.1 API. The orchestrator merges T2 first.

### Task 5: HTTP transport
**Files:** `app/httpd.py`, `tests/test_httpd.py`.
- An asyncio HTTP/1.1 server on `asyncio.start_server`. Supports keep-alive and `Transfer-Encoding: chunked` *responses* (for zip streaming).
- Request bodies via `Content-Length`, with the `maxBodyMB` limit (413).
- `Router.add(method, pattern, handler)`. Pattern segments: `{name}` and a trailing `{name...}` (rest of path). Handlers are `async def h(req) -> Response`.
- `Request`: `method`, `path`, `query` (a dict of first values), `headers` (lower-case keys), `cookies`, `body`, `json()` (400 on bad JSON), `form()` (multipart/form-data → `{fields: {}, files: [{field, filename, content_type, data}]}`, written by hand, no `cgi`), `client`.
- Responses: `Response(status, body, headers)`, `Response.json(obj, status=200)`, `Response.text`, `Response.file(path)` (MIME from `mimetypes` plus a `.mjs`/`.js` override to `text/javascript`; `If-Modified-Since` → 304), `Response.stream(async_iter_of_bytes, content_type)`, `SSE(async_iter_of_(event_name, id, data))` (writes `id:`, `event:` and `data:` lines, with a `: ping` comment every 15 s).
- Middleware hook `before(req) -> Response | None` (for auth). Static mounting `mount_static("/ui/", dir)` with path-traversal protection.
- Exceptions → a 500 JSON error, logged.
- Tests start the server on an ephemeral port and use `http.client`. Cover: routing and params, JSON 400, multipart with 2 files, a 413 on a big body, static plus traversal blocked, 304, an SSE stream with 3 events read by a raw socket, chunked streaming, keep-alive with 2 requests on one connection.
- **Accept:** tests pass on Python 3.8.

### Task 6: Config store and secrets
**Files:** `app/config.py`, `tests/test_config.py`.
- Implements §1.6 exactly, including `DEFAULT_SETTINGS`, `parse_duration`, validation, atomic writes, backups and undo (`put` then `undo` restores; `delete` then `undo` restores; `undo` of a create removes the file), `on_change`, secrets file mode 600, and `all()` never containing secrets.
- **Accept:** tests pass. Includes deep-merge of settings over the defaults (dicts merge; lists and scalars replace).

### Task 7: Albums
**Files:** `app/albums.py`, `tests/test_albums.py`, `tests/fixtures/` (two tiny JPEGs and a PNG generated in test setup with ImageMagick if it's available; otherwise skip the resize tests).
- `class Albums(root, cache_dir, settings_getter, emit)`:
  - `list_albums()` → `[{name, count, mtime}]`.
  - `create(name)`, `rename(old, new)`, `delete(name, force=False)`.
  - `list_photos(name, recursive=False)`, `add_photo(name, filename, data: bytes) -> rel_path` (sanitises the filename and de-duplicates with a ` (2)` suffix).
  - `delete_photo(name, rel)`.
  - `media_path(name, rel, size)` → a path, generating a cached resize with `magick` (or `convert`):

    ```
    -auto-orient -resize {max}x{max}> -quality Q -strip
    ```

    Cache key = album/rel + mtime + size + settings. When there's no tool or the tool fails, return the original.
  - `zip_iter(name)` yields bytes via `zipfile` writing to a pipe-like buffer. Stored, not deflated, since JPEGs don't compress.
  - `scan()` compares against the last scan and emits `album.added` / `album.removed`.
- All name/path inputs are validated against traversal (`..`, absolute paths, NUL).
- **Accept:** tests pass, including resize-produces-smaller (when ImageMagick is present) and traversal rejected.

### Task 8: Sources and actions
**Files:** `app/sources/__init__.py`, `app/sources/http.py`, `app/sources/command.py`, `app/sources/file.py`, `app/sources/static.py`, `app/sources/album.py`, `app/sources/plugin.py`, `app/sources/actions.py`, `tests/test_sources.py`, `tests/test_actions.py`.
- Implements §1.7. HTTP tests use a local `http.server` thread (JSON, text, 404, slow → timeout, a header echo with secret templating).
- Checklist tests: toggle, add and remove preserve the other lines byte-for-byte.
- `test_source` truncation.
- **Accept:** tests pass. No network access in tests.

### Task 9: Plugins with hot reload
**Files:** `app/plugins.py`, `tests/test_plugins.py`, `examples/demo/plugins/hackernews.py` (fetches the top story via two HTTP calls using `ctx.http_json(url)`; `SourceContext` gains `http_json(url, headers=None, timeout=10)` — *coordinate*: add it in `app/sources/__init__.py` only if T8 has merged; otherwise implement it as a helper inside `plugins.py` and pass it via ctx).
- `class PluginManager(dir, log)`:
  - `load_all()`, `poll()` (mtime check; re-import a changed file under a fresh module name; a failed import keeps the old module and records the error), `get(kind)`, `list()` → `[{kind, options, actions, file, error}]`.
  - A plugin exposes `KIND` (str), `OPTIONS` (dict), `async def fetch(options, ctx)`, and optionally `ACTIONS` (a dict of async functions).
- Tests: load, call, edit the file → reload picks up the change, a syntax error keeps the old one and reports the error, deleting the file removes it.
- **Accept:** tests pass.

### Task 10: Scheduler
**Files:** `app/scheduler.py`, `tests/test_scheduler.py`.
- `class Scheduler(store, runner, bus, ctx_provider, remote_runner=None)`. `runner(src) -> awaitable value` (from T8 `run_source`). `remote_runner(node, src_id)` is for `src.node` values other than `"home"` or the local name.
- `set_in_use(ids)`, `refresh(id)`, `snapshot()`, `start()`, `stop()`.
- Per in-use source, one task: the interval is `rules.resolve_value(settings.sourceEvery, ctx)` if that yields a value, else `resolve_value(src.every, ctx, "60s")`. It times out at `src.timeout` or `settings.sourceTimeout`, skips a run if the previous one hasn't finished, and backs off on errors (doubling, capped at 10 min, reset on success).
- The cache entry is `{value, at, state: "ok" | "error", error, ms}`. Stale data is kept on error.
- Emits `source.changed` only when the JSON-serialised value or the state changes, and `source.error` on failure.
- **Decisions from the T10 review:**
  - Config changes to a source cancel its in-flight run and wake the task.
  - Settings changes and `context_changed()` (called by the API on client state, screen and settings changes) **wake** tasks to re-evaluate their interval. Nothing is restarted.
  - Waits are anchored on the last run's start, with a 60 s recheck cap so `time.*` rules apply within a minute.
  - `GET /api/live` sends values from the scheduler snapshot, not from bus events.
- Config changes restart the affected tasks. Sources that stop being in use are paused after 30 s (to absorb dashboard flips).
- Tests use fake runners and a fast clock (intervals of 0.05 s).
- **Accept:** tests pass.

### Task 11: Screen, auth, nodes, webhooks, API and server wiring
**Files:** `app/screen.py`, `app/auth.py`, `app/nodes.py`, `app/webhooks.py`, `app/api.py`, `app/server.py`, the `serve` command in `app/cli.py` (only the serve part), `tests/test_screen.py`, `tests/test_auth.py`, `tests/test_api.py`, `tests/test_nodes.py`, `docs/api.md`.
- Implements §1.8 and §1.9, plus `POST /api/client/event`.
- `server.py`: `build(data_dir, port, role) -> Server` wires the Store, Bus, Albums, PluginManager, sources, Scheduler, Screen, nodes and webhooks, and mounts the UI. `serve()` runs it until SIGINT/SIGTERM. Logging goes to `DIR/logs/server.log` (RotatingFileHandler, 1 MB × 3) and stderr.
- On first run, missing data dirs are created, and the reserved `claude` source, card and dashboard are created if absent (as a `static` source plus a card with `view: "claude"`, which the UI treats specially: it renders the `screen.claude` payload with the payload's own view).
- Satellite role: no UI mount, no albums page; the API is available; `node.token` is required for `/run`.
- Nodes: a UDP announce thread plus a listener (port `settings.discovery.port`; packet `{"app": "deckwall-node", "v": 1, "name", "role", "port"}` — this protocol tag is a wire identifier, but it is the one place the product name is allowed, because discovery must not collide with other apps. Write it as a single constant `DISCOVERY_TAG` in `nodes.py`). `GET /api/nodes` → `{paired: [{name, url, online, last_seen}], discovered: [...]}`. `run_remote` POSTs to `/api/sources/{id}/run` with the bearer token. It also emits `node.online` / `node.offline`.
- Webhooks: subscribe to the bus with each webhook's `when`, and POST `render_obj(body or {"event": event}, {"event": event})` in the executor. Failures are logged; delivery is never retried in v0.
- `tests/test_api.py` boots a real server on a temp data dir and an ephemeral port, and covers:
  - config CRUD, validation 422, undo;
  - secrets write-only (GET never returns values);
  - PIN on → mutation without auth 401, with cookie OK, with token OK;
  - `/api/live` snapshot then a value delta after refresh, using a static source;
  - show, then dismiss, then history;
  - a checklist action via the API, ending in an `action.done` event on `/api/events`;
  - an album upload, then media fetch, then zip;
  - `client/state` marking sources in use.
- **Accept:** all tests pass on Python 3.8. `docs/api.md` lists every endpoint with example requests and responses.

### Task 12: CLI
**Files:** `app/cli.py` (all non-serve commands), `tests/test_cli.py`, `docs/claude-skill/SKILL.md`.
- Server resolution, first that applies: `--server`; `$DECKWALL_SERVER`; `~/.config/deckwall/cli.json` `{server, token}`; a UDP discovery listen of 3 s picking the first `home` node; finally `http://localhost:8088`. The token comes from `--token`, `$DECKWALL_TOKEN` or the config file.
- Commands (all go through the HTTP API with `urllib`):
  - `show TEXT | --md TEXT | --html FILE | --view V --data JSON|@file [--title T] [--ttl 15m] [--pin] [--canvas]`;
  - `dismiss`;
  - `card claude (--md ... | --view ... --data ... | --clear)`;
  - `screen [--dashboard D] [--focus CARD] [--toast T]`;
  - `get screen | values | config [kind [id]]`;
  - `config set KIND ID @file.json | config rm KIND ID | config undo`;
  - `sources ls | test ID | refresh ID`;
  - `action SOURCE NAME [--arg k=v ...]`;
  - `albums ls | mk A | put A FILES... | get A [-o out.zip] | rm A [--force]`;
  - `events watch [--when EXPR] [--since ID]` (one JSON line per event, flushed, reconnecting with `--since` = last id);
  - `nodes ls | pair NAME URL TOKEN`;
  - `login` (prompts for the PIN and stores the session token as an API token named `cli-<host>` in the config file);
  - `secret set NAME` (reads the value from stdin).
- Output: compact JSON for data commands, short human text for mutations, and `--json` everywhere forces JSON.
- `docs/claude-skill/SKILL.md`: a skill for Claude Code sessions, frontmatter `name: deckwall`, a precise description (triggers: "show me X on the tablet/dashboard", "put on the deckwall", "what's on the screen", "tell me when I check off"). It contains the 12 most useful CLI invocations with one-line explanations, the show payload views, and the Monitor tool recipe for `events watch`. Keep it under 120 lines; context is precious.
- Tests boot a server (reusing the T11 test helper) and run the CLI via `subprocess` against it for: show, get screen, config set/undo, action, events watch receiving one event (with timeout), albums put/get.
- **Accept:** tests pass.

### Task 13: UI core (shell, store, layout, cards, themes)
**Files:** `app/ui/index.html`, `app/ui/css/base.css`, `app/ui/js/{api,store,layout,card,app}.js`, `app/ui/js/views/index.js` (the registry, importing all view modules; T14 creates them — to start, create `views/text.js` only and register just that), `tests/js/layout.test.mjs`, `tests/js/store.test.mjs` (pure parts: `context()` building with injected clock/device, and `set` with `for` revert using fake timers).
- `index.html` loads `js/app.js` as a module.
- `app.js`:
  - connects `api.live`, applies the theme (settings and dashboard rules through `rules.js`), renders the effective dashboard (from `screen.dashboard`) via `layout.js` and `card.js`;
  - re-renders on deltas, updating only the cards whose source value changed;
  - reports `client/state` on load, every 30 s, and on orientation/visibility change (including `visible_cards` = the source ids of the rendered cards);
  - re-evaluates time-based rules every 30 s.
- The CSS Grid fills the viewport (`100vh` / `100vw`, **not** dvh), with `gap: var(--gap)`.
- **Accept:** node tests pass, and with T15's demo config the page renders the cards (verified in T16).

### Task 14: Views and markdown
**Files:** `app/ui/js/views/{bignum,list,table,kv,text,logtail,image,slideshow,sparkline,html,template}.js`, `app/ui/js/markdown.js`, `tests/js/markdown.test.mjs`, `tests/js/views.test.mjs` (only for pure helpers each view exports, e.g. sparkline path math and slideshow ordering).
- `markdown.js`: a small, safe renderer: headings, paragraphs, bold/italic/code, fenced code, lists, checklists, links (`http`/`https` only, `rel=noopener`), tables, and blockquotes. It builds DOM via `document.createElement` / `textContent`, or escapes before assembling. **Never** pass raw input to `innerHTML`. For node tests, export a `toHTMLString(md)` that escapes everything, and test XSS vectors (`<script>`, `javascript:` links, attribute injection).
- `slideshow.js`: two stacked layers, crossfading with `opacity` transitions of the configured duration; `background-size` follows the fit option. Preload with `new Image()` before switching. It keeps its own timer per card instance and cleans it up when the card is removed (a `MutationObserver` or a returned `destroy`).
- `html.js`: as §1.10.
- **Accept:** node tests pass, and the views render in the T16 screenshots.

### Task 15: Gestures, actions, chrome, show overlay, demo config
**Files:** `app/ui/js/{gestures,actions,chrome}.js`, wiring calls in `app/ui/js/app.js` (minimal, clearly delimited), `tests/js/gestures.test.mjs` (the pure recogniser: feed synthetic pointer sequences and get gestures/zones out), plus `examples/demo/` as a complete data dir:
- `config/settings.json`: theme by time (`daylight` 07–19), default dashboard `main`, a `when` rule switching to `photos` 23:00–06:00.
- `config/themes/{midnight,daylight}.json`.
- `config/sources/`:
  - `btc` (http, coinbase), `weather` (http, open-meteo, Atlanta), `iss` (http, wheretheiss);
  - `load` (command `cat /proc/loadavg`, parse text, with a pick-free template card);
  - `todo` (file `todo.md`, md-checklist, with a `toggle` builtin action);
  - `photos` (album `photos`, random);
  - `log` (command `tail -n 40 logs/server.log`, lines);
  - `hn` (plugin hackernews), `joke` (http, icanhazdadjoke with an `Accept` header).
- `config/cards/`: one per source, with chips, `when`-style rules (e.g. a weather card turning `--card-bg` blue when the temperature is below 50), and todo `on` rules: tap when focused with an item → `{action: "toggle", args: {id: "{{item.id}}"}}`.
- `config/dashboards/`: `main` (landscape grid 4×3 and portrait grid 2×6, slideshow included), `photos` (bare, one slideshow card), `work` (autoflow, no layouts).
- `todo.md` with 5 items, `albums/photos/` with 3 small generated JPEGs (generate them with ImageMagick in `scripts/serve-demo` if missing; don't commit binaries over 50 KB), and `plugins/hackernews.py` (from T9; copy it if T9 put it elsewhere).
- `scripts/serve-demo`: copies `examples/demo` to `./data-demo` if absent, then runs `bin/deckwall serve --data ./data-demo`.
- **Accept:** node tests pass, and the demo boots (verified in T16).

### Task 16: Settings and albums pages, end-to-end screenshots
**Files:** `app/ui/settings.html`, `app/ui/albums.html`, `app/ui/js/settings.js`, `app/ui/js/albums.js`, `tests/e2e/screenshot.mjs`, `tests/e2e/README.md`.
- Settings v0 as listed in §2. JSON editing is a `<textarea>` with a monospace font. Save does a `PUT` and shows the 422 `details` inline.
- Source Test: a split view of the raw response and the picked result.
- Rule specs in settings get a "why?" button that calls `rules.explain` with the current client context and highlights the winning element.
- If a PIN is set, a login box appears first.
- Albums page: albums list, create/rename/delete, a thumbnail grid (`?size=thumb`), multi-file upload (with `<input type=file multiple accept="image/*">` and drag-and-drop), photo delete, album zip download.
- `tests/e2e/screenshot.mjs`:
  - boots `scripts/serve-demo` on a free port (with network sources pointed at a local stub server so the screenshots are deterministic: set `DECKWALL_STUB_NET=1`, which makes the demo's http sources resolve to `http://127.0.0.1:<stub>/…`, implemented as a tiny node HTTP server inside the script, by rewriting the copied demo config URLs);
  - uses `playwright-core` from `/home/guy/git/github.com/shitchell/playlite/node_modules/playwright-core` with Chromium from `~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome` (newest);
  - captures `/` at 1280×800 and 800×1280, `/settings` and `/albums`;
  - asserts there are **zero console errors**, every card element of the main dashboard has non-empty content, focusing the todo card and tapping item 1 toggles it (verified via `GET /api/values`), and the show overlay appears after `POST /api/show` and disappears on tap;
  - writes PNGs to `tests/e2e/out/`.
- **Chromium 106 check (stand-in for the tablet's WebView 106):** try to obtain an archived Chromium 106 build for linux64 (e.g. the chromium-browser-snapshots bucket for a 106 branch position, or an old Playwright chromium build ≈ rev 1024–1033). If you get one, run the screenshot script a second time against it (`CHROMIUM_PATH=...`) and report both results. If after two genuinely different attempts you can't get one, report that and move on.
- **Accept:** `node tests/e2e/screenshot.mjs` exits 0. The orchestrator will *look at* the PNGs.

### Task 17: Deploy to the K88 and start at boot
> **DEFERRED (2026-12-03 23:30):** the tablet died (battery). Build and dry-run `scripts/deploy` locally (`--ssh localhost` mode, plus `--adb-termux` code paths unit-tested where possible). Run the actual K88 deploy when the tablet is back.
**Files:** `scripts/deploy`, `docs/deploy.md`. The device-specific notes go in the separate repo `~/projects/k88-tablet` under `tablet/` (`tablet/deckwall-boot.sh`, plus an update to that repo's `CLAUDE.md`). **That repo is the orchestrator's to commit.**
- `scripts/deploy --adb-termux [--serial S] [--data-dir PATH] [--albums-root PATH]`:
  - `git archive HEAD | gzip` → `adb push` → extract into Termux `~/deckwall-app` via `run-as com.termux` (the K88's Termux is a debuggable build; reuse the technique in `~/projects/k88-tablet/tablet/tx`: push a script file, then `run-as` it with `LD_LIBRARY_PATH` set — read that file first);
  - **never** touches `~/deckwall-data`;
  - restarts the server.
- Also `--ssh HOST` for desktops/satellites (rsync, then restart via `bin/deckwall`).
- On the K88:
  1. Data dir `~/deckwall-data` in Termux home. Albums root `/storage/542D-2B58/k88` (the existing `photos` folder becomes album `photos`).
  2. Seed the config from `examples/demo/config` on the first deploy only.
  3. Stop the old POC server (`pkill -f "python serve.py"`).
  4. Boot: check whether the Termux:Boot add-on can be installed. Download the newest `termux-boot` GitHub release APK, then compare its signing cert SHA-256 with the installed Termux's (`/data/app/com.termux-*/base.apk`, fetched via `adb shell pm path com.termux` then `adb pull`). **Only if they match:** `adb install`, launch it once (`am start -n com.termux.boot/.BootActivity`), and write `~/.termux/boot/deckwall` (wake-lock plus a restart-on-crash supervisor loop running `bin/deckwall serve --data ~/deckwall-data --port 8088`).
  5. If they don't match, **do not install anything**. Document the fallback in the report.
  6. Point Fully at `http://localhost:8088/` with `am start -a android.intent.action.VIEW -d http://localhost:8088/ -n de.ozerov.fully/.MainActivity`. Setting Fully's persistent Start URL is a manual step in the morning report (Fully's settings UI).
- Verify: `adb exec-out screencap -p` of Fully showing the dashboard in the current orientation (save it under `tests/e2e/out/k88-*.png`); `tablet/tx` checks `curl localhost:8088/api/health`; run the Python test suite **on the tablet's Python 3.8** via `tablet/tx` (excluding tests needing ImageMagick if it's missing — it is installed).
- **Accept:** the dashboard runs on the K88 from deckwall (not the POC), the screenshot is captured, health is OK, and the on-device test run is reported.

### Task 18: Work satellite on the laptop (real Jira + Azure DevOps data)
**Files:** `examples/satellite-work/` (config template, no secrets), `examples/satellite-work/plugins/jira.py`, `examples/satellite-work/plugins/ado.py`, `docs/satellites.md`. On this laptop only (not committed): data dir `~/.local/share/deckwall-satellite/`, with secrets imported from `~/.config/deckwall/staging-secrets.json` (staged by the credential-discovery agent; never print the values).
- `jira.py`: `KIND = "jira-search"`, options `{jql, max=20, fields}`, using `secret:jira_url`, `jira_email` and `jira_token`. Returns `[{key, title, status, assignee, url, priority}]`. `ACTIONS`: none in v0 (read-only).
- `ado.py`: two kinds in one file is not allowed (one KIND per plugin), so make it **two files**, `ado_workitems.py` (`KIND = "ado-workitems"`, WIQL query, default "my active items", returns `[{id, title, state, type, url}]`) and `ado_pipelines.py` (`KIND = "ado-pipelines"`, the latest N builds, returns `[{id, pipeline, result, status, branch, finished, url}]`), using `secret:ado_org_url`, `ado_project` and `ado_pat`.
- **Tablet unavailable (2026-12-03):** run a local *home* node on this laptop (`--data ~/.local/share/deckwall-home --port 8088`) as a stand-in for the K88 and pair it with the satellite. All tablet-side steps below target that local home node; the screenshot comes from the e2e harness at 800×1280 and 1280×800 instead of adb.
- Run the satellite: `bin/deckwall serve --role satellite --data ~/.local/share/deckwall-satellite --port 8090`, with `node.name = "libre"` and a generated `node.token`. Leave it running in the background with `nohup`, and record the PID and the start command in the report. The tablet's home node pairs with it at `http://10.0.0.20:8090` (`POST /api/nodes/pair` on the tablet via adb port-forward or the LAN). Then add sources on the tablet with `"node": "libre"`, cards (`jira-mine` as a list with a count chip, `ado-items` as a list, `ado-builds` as a table with result chips), and a `work` dashboard layout.
- Verify: the satellite's `/api/sources/{id}/run` returns real data; on the tablet `GET /api/values` shows `state: ok` for the remote sources; take an adb screenshot of the work dashboard. If the Jira or ADO creds failed verification, build the plugins anyway, test them against a stub, and report what's missing.
- **Accept:** real Jira and/or ADO data is visible on the K88's work dashboard, or a precise report says why not.

## 4. Orchestration notes (for the executing session)

- Commit after each task passes review, with a conventional message plus the session attribution lines. The git wrapper decides authorship. The repo has no remote, so it commits as Shaun, unsigned; that is expected.
- Keep `STATUS.md` (in the scratchpad) updated with open questions, now and just-finished.
- The device is plugged in via USB (adb serial `b89fd8ef`). Nothing in v0 needs root, EDL or recovery. **Never** flash, wipe or factory-reset.
