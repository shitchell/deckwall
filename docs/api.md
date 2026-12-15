# deckwall HTTP API

Every endpoint is JSON unless noted. Errors look like `{"error": "message", "details"?: ...}`
with a 4xx/5xx status. Examples use `$S` for the server (`http://tablet:8088`).

## Request rules

Checked in this order:

1. **Host allowlist** (DNS-rebinding guard): the `Host` header must be an IP literal (v4
   or v6, any port), `localhost`, the node name or `<name>.local`, or a name listed in
   `settings.server.allowedHosts`. Anything else gets **421**.
2. **Origin:** `Origin: null` (sandboxed iframes such as html cards) gets **403**. A
   non-GET/HEAD request whose `Origin` host:port differs from its `Host` gets **403**
   (CSRF). Requests without an `Origin` (CLI, curl) are unaffected.
3. **Content-Type:** a non-GET/HEAD request that has a body (or any `Content-Type`) must
   send `Content-Type: application/json`. `multipart/form-data` is accepted only by
   `POST /api/albums/{a}/photos`. Anything else gets **415**. A body-less POST/DELETE
   without a `Content-Type` is fine.
4. **Auth** (**401**):
   - **Satellite:** every route except `GET /api/health` needs `Authorization: Bearer
     <node token>`, an API token or a PIN session. On first start a satellite without a
     node token generates one and `serve` prints it once to stderr (never to the log),
     with a ready-made `deckwall nodes pair ...` line.
   - **Home:** `POST /api/sources/{id}/run` needs the node token (or a session/API token)
     whenever a node token is set. `POST`/`DELETE /api/auth/node-token` always need a
     session or an API token, PIN or not. Without a PIN, everything else is open. With a
     PIN, every non-GET endpoint (except `POST /api/login`, `POST /api/logout` and the
     kiosk's `POST /api/client/state` and `POST /api/client/event`, whose bodies are
     validated strictly), plus
     `GET /api/secrets`, `GET /api/logs`, `GET /api/auth/tokens` and
     `GET /api/nodes/{name}/plugins`, needs the `session`
     cookie or `Authorization: Bearer <api token>`. `GET /api/config` and
     `GET /api/config/settings` stay open but leave out `auth` when unauthenticated.
- **Login throttling** is per client IP. Attempts are reserved before the PIN is hashed
  (attempts still in flight count). Every 5 wrong PINs lock that IP out for 30 s, then
  60 s, 120 s and so on, capped at 15 min; only a correct PIN resets it. Locked-out
  logins get **429** with `Retry-After`.
- Templates (sources, actions, webhooks) can never read reserved `_…` secrets.

## Health and auth

`GET /api/health`
```json
{"ok": true, "version": "0.3.0", "role": "home", "node": "k88", "uptime": 12.3,
 "auth": {"pin": false, "authenticated": true}}
```

`POST /api/login` `{"pin": "2468"}` → `{"ok": true, "pin": true}` plus
`Set-Cookie: session=...; HttpOnly; SameSite=Lax; Max-Age=<settings.auth.sessionDays>`.
Wrong PIN → 401. Without a PIN set → `{"ok": true, "pin": false}` (no cookie).

`POST /api/logout` → `{"ok": true}` and clears the cookie.

`POST /api/auth/pin` `{"pin": "2468"}` or `{"pin": null}` → `{"ok": true, "pin": true|false}`.
PBKDF2-HMAC-SHA256, 200k iterations; stored in the reserved secret `_auth.pin`. Setting a
PIN also returns a fresh session cookie, so the caller stays logged in. Sessions are
signed with a random key (reserved secret `_auth.session_key`) that is regenerated on
every PIN change, which logs out every other session.

`GET /api/auth/tokens` → `{"names": ["cli-laptop"]}`

`POST /api/auth/tokens` `{"name": "cli-laptop"}` → **201** `{"name": "cli-laptop", "token":
"…"}`. The token is shown once; only its SHA-256 is stored. Re-using a name replaces the
old token. Names match `^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$`.

`DELETE /api/auth/tokens/{name}` → `{"ok": true}` (404 if unknown).

`POST /api/auth/node-token` `{}` or `{"token": "…"}` → **201** `{"token": "…"}`: sets this
node's token (generated when not given), which a home node must present to `/run`.
`DELETE /api/auth/node-token` → `{"ok": true}`.

## Config

`GET /api/config` → `store.all()` plus the plugin list (no secrets):
```json
{"settings": {...effective...}, "sources": {"btc": {...}}, "cards": {...},
 "dashboards": {...}, "themes": {...}, "webhooks": {...}, "menus": {...},
 "plugins": [{"kind": "hackernews", "options": {...}, "actions": [], "file": "...", "error": null}]}
```

**Themes** in `GET /api/config` include the four built-in presets (`app/themes/*.json`)
with `"builtin": true`. A user theme whose id matches a preset is an **overlay**: it is
served merged over the preset, with `"builtin": false`, `"base": "<preset id>"` and
`"preset": {"label", "vars", "css"?}` (the bare built-in, so an editor can save only
the user's changes). See `docs/config.md` → Themes.

`GET /api/registry` → `spec/registry.json`: labels, groups, types, levels, defaults and
help for every theme variable (`themeVars`) and setting (`settings`), with the missing
`rule`/`json` defaults filled from the server defaults. Public (no auth, also under a
PIN), `Cache-Control: public, max-age=300`. The settings page and theme editor are
built from it.
```json
{"version": 1, "groups": {"themeVars": ["Background", "Cards", ...], "settings": ["Appearance", ...]},
 "themeVars": {"--card-bg": {"label": "Card background", "group": "Cards", "type": "color",
                             "level": "basic", "default": "#1b2130", "help": "..."}},
 "settings": {"longPressMs": {"label": "Long-press time", "type": "number", "min": 200, ...}}}
```

`GET /api/schemas` → `{<kind>: <schema>}` from `spec/schemas/*.json`: how the settings
page edits each config kind (today `sources`; format in `spec/schemas/README.md`).
Public like the registry, `Cache-Control: public, max-age=300`. A schema only describes
a form; validation stays with `PUT /api/config/{kind}/{id}`.
```json
{"sources": {"type": "oneOf", "by": "kind", "variants": {"http": {"label": "HTTP request",
             "fields": {"request": {"type": "object", "fields": {"url": {"type": "string", ...}}}}}, ...},
             "fields": {"every": {"type": "rule", ...}, "node": {"type": "node", ...}, ...}}}
```

`GET /api/config/{kind}/{id}` → the object (404 if absent; 404 for an unknown kind; 400
for an invalid id). Kinds: `sources`, `cards`, `dashboards`, `themes`, `webhooks`, `menus`.

`PUT /api/config/{kind}/{id}` `{...object...}` → `{"obj": {...}, "warnings": []}`. A
missing `id` is filled in from the path. Invalid → **422**
`{"error": "validation failed", "details": ["kind must be one of ..."]}`. A `todo` source
is also checked against the providers it names, here and on its satellites (3 s per
node): `"details": ["from: libre has no todo provider 'txt'"]`, `["addTo: work:jira can't
add items"]`; a satellite that can't be reached adds a warning (`addTo: node libre is
offline; not checked`) instead.
```sh
curl -X PUT $S/api/config/sources/greet -H 'Content-Type: application/json' \
     -d '{"kind": "static", "value": "hi"}'
```

`DELETE /api/config/{kind}/{id}` → `{"ok": true}` (404 if absent).

Built-in themes are read-only: `PUT` or `DELETE` of a preset id with no user overlay
file → **409** `{"error": "theme 'glass' is built-in (read-only); save a copy"}`. Once an
overlay file exists, `PUT` updates the overlay and `DELETE` removes it (bringing the
preset back). The server-assigned keys `builtin`, `base` and `preset` are stripped from
a theme `PUT`. Theme and settings writes also return registry type **warnings** (never
errors) in `warnings`.

`GET /api/config/settings` (open, `auth` left out when unauthenticated) → `{"raw": {...stored...}, "effective": {...merged over the
defaults...}, "problems": [{"file": "cards/x.json", "error": "invalid JSON: ..."}]}`

`PUT /api/config/settings` `{...}` replaces the stored settings; `PATCH` deep-merges a
partial (`null` deletes a key, reverting it to the default). Both → `{"obj": {...raw...},
"warnings": [...]}`. Secret-ish keys (`auth.pin`, `auth.tokens`, `node.token`,
`nodes.<n>.token`) → **422**: use the auth, nodes and secrets endpoints instead. A write
that would change `nodes` (the paired nodes and their URLs, where each node token is sent)
→ **422** `paired nodes change only by pairing`: use `POST /api/nodes/pair` and `DELETE
/api/nodes/{name}`. A `PUT` that carries `nodes` unchanged (the whole file, as read) is fine.

`POST /api/config/undo` → `{"kind": "sources", "id": "greet", "op": "delete"}` (the entry
undone); **409** `{"error": "nothing to undo"}` when empty.

`GET /api/config/backups` → newest first:
`[{"seq": 4, "kind": "sources", "id": "greet", "op": "delete", "file": "...", "at": 1764800000.1}]`

## Secrets (write-only)

`GET /api/secrets` → `{"names": ["jira_token"]}` (reserved `_…` names are hidden).
`PUT /api/secrets/{name}` `{"value": "…"}` → `{"ok": true}` (400 for a reserved name or a
non-string value). `DELETE /api/secrets/{name}` → `{"ok": true}` (404 if absent).
Values are never returned by any endpoint.

## Sources

`POST /api/sources/{id}/test` with no body tests the saved source; with a body tests that
unsaved draft (`id` defaults to the path id; an invalid draft → 422):
```json
{"raw": {"a": [1, 2]}, "picked": 2, "error": null, "ms": 0.4, "truncated": false}
```
A body of only `{"options": {...}}` tests the saved **plugin** source with those options
merged over its own, as `POST /api/sources/{id}/run` does (400 for a non-plugin source).
Secrets resolved during the test are scrubbed from the result.

A source whose `node` names a paired satellite is tested **on that satellite**, through
the satellite's own `POST /api/sources/{id}/test` with the node token, so it runs with the
satellite's plugins and secrets (the satellite scrubs them; the home node also scrubs its
token for that node):
- **a saved source** (no body) runs as a real run does: the satellite's own saved copy,
  with the home copy's plugin `options` merged over it (the `{"options"}` body above).
  The basic source list's Test does this.
- **a draft** (the source editor's Test) is sent as is, without `node`, and runs as sent;
  the satellite's saved copy isn't merged in. A draft can be any source kind, so a
  forwarded draft can run a `command` source (a shell command) on the satellite, with
  its credentials.

Because of that, forwarding is a satellite write: it needs the kiosk on this device
(loopback) or a PIN session or API token, else **403** `remote actions need the kiosk or a
login` (without a PIN this is stricter than the general auth rule). A satellite that is
unreachable, unpaired or refuses the source gives a normal result with `error` set
(never a 5xx).

`POST /api/sources/{id}/refresh` → runs it now (joining an in-flight run) and returns the
cache entry `{"value", "at", "checked", "state": "ok"|"error", "error", "ms"}` (404 if
unknown).

`POST /api/sources/{id}/run` `{"max_age"?: seconds}` (satellite endpoint) → `{"value",
"at", "state", "error"}`. A cached run newer than `max_age` (default 5 s) is returned as
is; otherwise the source runs now. With `{"options": {...}}` (what a home node sends for
a plugin source whose copy has options), the satellite runs its source once with those
merged over its saved `options` and returns the result without caching it. Only plugin
sources take overrides (else 400); the kind, plugin and any URL or command never change.

`POST /api/sources/{id}/actions/{name}` `{"args": {...}, "item"?: any}` →
`{"ok": true, "result": ...}`. 404 for an unknown source or action, **502**
`{"error": "..."}` when the action fails. Emits `action.done` / `action.failed`, then
refreshes the source (waiting up to 5 s) so `/api/values` and `/api/live` show the effect,
unless the action's spec has `"refresh": false` (on a satellite, its own copy decides).
For a source whose `node` names a paired satellite, the home node checks the action is
declared in **its own** copy's `actions` (else 404), then forwards the request to the
satellite's same endpoint with the node token and returns the satellite's `result`. The
satellite's copy of the source must declare the same action; it runs there (with its
credentials and saved options) and emits the events there. Satellite errors and an
unreachable satellite are 502 (`"node X: HTTP <status>: ..."`, `"node X unreachable: ..."`).
Forwarding to a satellite needs the request to come from a loopback address (the kiosk on
this device) or carry a real credential (PIN session or API token), else **403**
`remote actions need the kiosk or a login`; without a PIN this is stricter than the
general auth rule, which leaves writes open. Actions on local sources are unaffected.
```sh
curl -X POST $S/api/sources/todo/actions/toggle -H 'Content-Type: application/json' \
     -d '{"args": {"id": "2", "text": "milk"}, "item": 0}'
```

A **`todo` source** has `toggle`, `add` and `remove` built in (no `actions` in its config):
`args` = `{provider, id, done?}`, `{text, parent?, provider?}` and `{provider, id}`
(`docs/config.md` "Kinds" → `todo`). The target provider (`args.provider`, or the
source's `addTo` for an `add` without `parent`) decides where it runs, not a `node`: on
this node, or forwarded to its satellite's `POST /api/todo/providers/{name}/{op}`
(below). A bad target is **400** (`args.provider is required`, `provider libre:jira is
not in this list`, `this list has no provider to add to (addTo)`); a target on another
node needs the kiosk or a login (**403** as above); a failure is **502** (`item not
found (the list changed); refreshing`, `libre is offline`, `node libre doesn't support
todo (update it)`). The result: `toggle` `{"changes": [{"id", "done"}]}` (every item the
cascade changed), `add` `{"id"}`, `remove` `{"id"}`.
```sh
curl -X POST $S/api/sources/todo-main/actions/toggle -H 'Content-Type: application/json' \
     -d '{"args": {"provider": "libre:text", "id": "k3f9"}}'
```

`GET /api/values` → `{"btc": {"value": ..., "at": ..., "checked": ..., "state": "ok",
"error": null, "ms": 212.0}}` (the scheduler snapshot).

## Todo lists

Every node serves its own todo providers (`settings.todo.providers`; `docs/config.md`
"Todo lists"). A home node calls these routes on a satellite, with the node token, to
read and change the satellite's providers for a `todo` source; cards use the source's
actions above, not these.

`GET /api/todo/providers` →
```json
{"node": "libre", "providers": [{"name": "text", "kind": "text", "can_add": true,
  "can_remove": true, "can_archive": true, "error": null}]}
```
In settings order. A provider that can't be built (an unknown `kind`, a `text` provider
without `path`) is listed with `error` and every `can_*` false.

`POST /api/todo/read` `{"providers"?: ["text"]}` (absent: all) →
```json
{"node": "libre", "at": 1765318000.0,
 "providers": {"text": {"state": "ok", "error": null, "can_add": true, "can_remove": true,
   "items": [{"id": "k3f9", "key": "libre:text/k3f9", "text": "Move house", "done": false,
              "parent": null, "created": 1765317600.0, "done_at": null, "url": null,
              "provider": "libre:text"}]}}}
```
Items in file order, as the provider gives them (the home merges, orders and adds
`depth`, `progress` and the rest). One provider failing gives it `state: "error"` and its
message, and doesn't fail the others. A read applies the archive rules (it may stamp `d:`
and archive old finished items). 400 for a name that isn't an id.

`POST /api/todo/providers/{name}/{op}` `{"args": {...}}` → `{"ok": true, "result": ...}`.
`op` is `toggle` (`{id, done?}` → `{"changes": [...]}`), `add` (`{text, parent?}` →
`{"id"}`) or `remove` (`{id}` → `{"id"}`). **404** for an unknown provider or `op`,
**400** `{"error": "..."}` when the operation fails (`text is required`, `bad item id`,
`item not found (the list changed); refreshing`, `jira-todo can't add items`). Emits
`action.done` / `action.failed` with `"source": null, "provider": "<name>"`.

**Auth:** on a satellite, every one of these needs its node token (the general rule). On
a home node they follow the general rule: `GET /api/todo/providers` is open; the two
POSTs are open without a PIN and need a session or API token with one. A home without a
PIN therefore lets any LAN device read and change **its own** lists through these routes;
reaching a satellite's lists through the home's source actions needs the kiosk or a login.

A node older than the todo routes answers them with its router's 404; the home reports
`node libre doesn't support todo (update it)`.

## Streams (SSE)

Both streams send a named `event: ping` with `data: {}` (no `id:`) every 15 s, besides the
transport's `: ping` comments, so EventSource clients can run a watchdog.

`GET /api/live` — the UI stream. First:
```
id: 41
event: snapshot
data: {"config": {...as GET /api/config...}, "values": {...}, "screen": {...}, "nodes": {...}, "ui": "3f9c0a1b2c4d"}
```
`ui` fingerprints the UI files; a page that reconnects and sees a different `ui` reloads
itself, so a deploy's new UI reaches every screen. Then deltas, each with the bus event id:

| event | data |
|---|---|
| `value` | `{"source", "value", "at", "checked", "state", "error", "ms"}` (one source) |
| `screen` | the full screen state |
| `config` | `{"kind", "id", "op"}` plus `"obj"` (the new object) for a `put` on an object kind; no `obj` for settings (refetch `/api/config`) |
| `nodes` | the `GET /api/nodes` body (on node online/offline/moved and settings changes) |
| `reload` | `{}`: reload the page (`POST /api/screen/reload`) |
| `ping` | `{}` |

`Last-Event-ID` (or `?last_event_id=N`; the header wins) is accepted and validated, but a
reconnect always starts with a fresh snapshot, which supersedes replay. A client dropped
as too slow sees the stream end and reconnects.

`GET /api/events?when=EXPR&since=ID` — the event bus. Each event is
`id: <event id>` + `data: {"id", "type", "at", ...}` (default `message` event name).
`since`, `?last_event_id=` or the `Last-Event-ID` header (in increasing priority) replay
buffered events after that id first. A bad `when` → **400**. If the stream falls too far
behind it gets a final `data: {"type": "subscriber.dropped", "last_id": N}` (no `id:`)
and ends; reconnect with `since=N`.
```sh
curl -N "$S/api/events?when=type%20==%20'action.done'"
```

`GET /api/events/recent?when=&since=&limit=500` → `[{"id", "type", "at", ...}]`, oldest
first.

### Event types

`source.changed` `{source, state, value | value_omitted+size}`, `source.error` `{source,
error}`, `action.done`/`action.failed` `{source, action, args, result|error, item?}`,
`card.tap` `{card, dashboard, item}`, `screen.changed` `{screen}`, `show.dismissed`
`{show_id, reason: timeout|tap|api|replaced}`, `config.changed` `{kind, config_id, op}`,
`album.added`/`album.removed` `{album, path}`, `node.online`/`node.offline` `{node}`,
`node.moved` `{name, from, to}` (a paired node followed to a new address; `from`/`to` are
its old and new stored URLs, see [following a node](#following-a-node-to-a-new-address)),
`client.state` (the client's report), plus plugin-defined types.

`source.changed` carries the value inline only when its JSON is ≤ 2048 bytes; otherwise
`value_omitted: true` and `size` (read `/api/values` or the `/api/live` value frames,
which always carry full values).

The server accepts at most 64 concurrent connections (SSE streams and idle keep-alives
count); beyond that it answers `503 {"error": ...}` with `Retry-After: 5`.

## Client

`POST /api/client/state`
```json
{"orientation": "landscape", "screen_on": true, "battery": 80, "charging": false,
 "online": true, "dashboard": "main", "visible_cards": ["btc", "todo"]}
```
→ `{"ok": true, "in_use": ["btc", "todo"]}`. Open without auth on a home node (a kiosk
need not log in), so the body is strict: only these keys (plus an optional `client`
string of at most 128 characters), `orientation` is `landscape` or `portrait`, `battery`
is a 0–100 number, ids are strings of at most 64 characters, and `visible_cards` holds
at most 200 of them. Anything else → 400.
`visible_cards` entries may be source ids or card ids (mapped to their source). The
scheduler polls the union over clients that reported in the last 60 s. A client is keyed
by an optional `"client"` string, else by address + User-Agent. At most 64 clients are tracked. The newest report feeds
the server's `when` context (`orientation`, `screen.on`, `battery`, `charging`, `online`,
`time.*`, `dashboard.id`, `node.<name>.online`). Emits `client.state` when a client's
report changes.

`POST /api/client/event` `{"type": "card.tap", "card": "todo", "dashboard": "main",
"item": 2}` → `{"ok": true}`; emits `card.tap`. Also open on a home node and strict: no
other keys, `type` must be `card.tap`, ids of at most 64 characters, and `item` at most
2 KB of JSON. Anything else → 400.

## Screen, show and the claude card

`GET /api/screen`
```json
{"dashboard": "main", "manual": false, "focus": null, "show": null, "toast": null, "claude": null}
```

`POST /api/screen/reload` → `{"ok": true}`: every open screen reloads its page.

`POST /api/screen` `{"dashboard"?: id | "auto", "focus"?: cardId | null, "toast"?: text |
{"text", "ttl"}}` → the new state. A dashboard starts the manual hold
(`settings.screen.manualHold`); `"auto"` ends it; an unknown dashboard → 404. A dashboard
change clears focus. Toasts become `{"id", "text", "expires"}` and clear after `ttl`
(default 5 s).

`POST /api/show` `{"title"?, "view"?, "data"?, "md"?, "html"?, "options"?, "ttl"?, "pin"?,
"canvas"?}` → `{"id": "3f9c0a1b2c4d"}`. `view` defaults to `markdown` (with `md`), `html`
(with `html`) or `text`. Other keys → 400. While active, `screen.show` is the payload plus
`{"id", "at", "expires", "pin", "canvas"}` (`expires` is epoch seconds, `null` when
pinned). A new show replaces the old one (`show.dismissed` reason `replaced`); expiry
emits reason `timeout`. **`canvas: true`** puts the payload on the claude card and
switches to the `claude` dashboard instead of overlaying (`screen.show` stays `null`);
ending it restores the previous claude card and dashboard. An explicit
`POST /api/screen {"dashboard": ...}` ends an active canvas show (reason `replaced`).
```sh
curl -X POST $S/api/show -H 'Content-Type: application/json' \
     -d '{"title": "Build", "md": "**green**", "ttl": "2m"}'
```

`DELETE /api/show` (optionally `?id=`) → `{"ok": true, "dismissed": true|false}`.

`GET /api/show/history` → newest first (`settings.show.history` entries); dismissed ones
carry `reason` and `dismissed_at`.

`PUT /api/claude/card` `{"title"?, "view"?, "data"?, "md"?, "html"?, "options"?}` → the
stored payload (plus `at`). `DELETE /api/claude/card` → `{"ok": true}`.

## Albums and media

`GET /api/albums` → `[{"name": "photos", "count": 3, "mtime": 1764800000.0}]`
`POST /api/albums` `{"name": "trip"}` → **201** `{"name": "trip"}` (409 if it exists, 400
for a bad name). `PATCH /api/albums/{a}` `{"name": "new"}` → `{"name": "new"}`.
`DELETE /api/albums/{a}` (`?force=1` when non-empty, else 409) → `{"ok": true}`.

`GET /api/albums/{a}/photos` (`?recursive=1`) → `[{"path", "name", "size", "mtime"}]`.

`POST /api/albums/{a}/photos` — multipart, one or more `file` fields:
```sh
curl -F file=@a.jpg -F file=@b.jpg $S/api/albums/trip/photos
```
→ **201** `{"added": ["a.jpg", "b.jpg"], "rejected": [{"filename": "x.sh", "error": "not
a supported photo type"}]}` (400 with `error` when nothing was added). Clashing names get a
` (2)` suffix. Emits `album.added`.

`DELETE /api/albums/{a}/photos/{path...}` → `{"ok": true}`.

`GET /api/albums/{a}/zip` → `application/zip`, chunked, with `Content-Disposition:
attachment; filename="trip.zip"`.

`GET /media/{album}/{path...}?size=screen|thumb|orig` → the image (default `screen`,
resized and cached with ImageMagick when available; otherwise the original).

## Nodes

`GET /api/nodes`
```json
{"paired": [{"name": "libre", "url": "http://10.0.0.5:8090", "online": true, "last_seen": 1764800000.0}],
 "discovered": [{"name": "libre", "role": "satellite", "host": "10.0.0.5", "port": 8090,
                 "url": "http://10.0.0.5:8090", "last_seen": 1764800000.0, "paired": true}]}
```
`POST /api/nodes/pair` `{"name": "libre", "url": "http://10.0.0.5:8090", "token": "…"}` →
**201** `{"name", "url"}`. The token goes to the reserved secret `_nodes.libre.token`.
`DELETE /api/nodes/{name}` → `{"ok": true}` (404 if unknown).

`GET /api/nodes/{name}/plugins` → the paired node's plugins, as its own
`GET /api/plugins` lists them but without `file` and with option types normalised:
`[{"kind", "options", "actions", "error"}]`. The home node asks with the node token
(3 s in all; concurrent requests share one) and reuses the answer for 30 s (a failure
for 10 s). **404** if the node
isn't paired; **502** `{"error": "node libre unreachable: …"}` (or the node's HTTP error)
when it can't be listed. Needs a session or API token under a PIN. The source form uses
it to show a satellite plugin's options.

### A satellite's config, through the home node

A satellite serves no UI, so the home's settings page edits it through these routes
(`app/node_config.py`). Each mirrors the satellite's own route of the same name, sent
with the stored URL and node token of paired node `{name}`:

| Home node | Satellite |
|---|---|
| `GET /api/nodes/{name}/config` | `GET /api/config` (its plugins without `file`) |
| `GET`, `PUT`, `PATCH /api/nodes/{name}/config/settings` | the same |
| `POST /api/nodes/{name}/config/undo`, `GET …/config/backups` | the same |
| `GET`, `PUT`, `DELETE /api/nodes/{name}/config/{kind}/{id}` | the same |
| `GET /api/nodes/{name}/secrets`, `PUT`/`DELETE …/secrets/{secret}` | the same (names only; values are write-only) |
| `POST /api/nodes/{name}/sources/{id}/test` | the same: the draft runs **on the satellite** |
| `GET /api/nodes/{name}/schemas`, `…/registry`, `…/health` | the same (that satellite's version's) |

- **404** `no such node` when `{name}` isn't paired (nothing is contacted; no request
  picks a host). **400** for an `{id}` that isn't an id (`..`, `.`, a path) or a
  `{secret}` name that isn't a plain name; nothing is sent.
- GETs need a session or API token under a PIN. Writes and Test also need the kiosk on
  this device (loopback) or a session or API token, else **403** `remote actions need
  the kiosk or a login`. **Without a PIN that is no protection:** anyone on the LAN can
  create an API token (`POST /api/auth/tokens` is open then) and use it. So on a home
  without a PIN, every device on the LAN can run commands on every paired satellite and
  read its config, through the home; set a PIN to require a login.
- A settings `PATCH` that mentions `node.role` or `auth`, or a `PUT` that changes them
  from what the satellite has, is a **422** with `details` (`node.role: change it on the
  satellite itself, not through the home node`).
- `HEAD` is sent as `GET`. Redirects from the satellite are never followed (they would
  take the node token along): **502**.
- The satellite's status and JSON body come back as they are (a **422** keeps its
  `details`), with this node's token for it scrubbed (as sent, URL-quoted, base64,
  upper and lower case, and hex). Its 401/403 (the token is wrong) is
  a **502** `node libre refused this node's token (pair it again): …`; a 5xx is a **502**.
- A route the satellite doesn't have (an older version) is a **501** `{"error": "node
  libre has no GET /api/schemas: it runs an older version; update it", "unsupported":
  true}`.
- Unreachable (10 s; Test 60 s) is a **502** `{"error": "node libre unreachable: …",
  "offline": true}`, and the node is marked offline. An answer that isn't JSON (or is
  nested too deep) is a **502**. `…/schemas` that fail the home's schema checker (or use
  a key such as `__proto__`) are a **502** with `"invalid": true`; the settings page then
  uses the home's.

Sources with `"node": "<name>"` run on that satellite via its `/run`. Discovery: UDP
broadcast on `settings.discovery.port` of `{"app": "deckwall-node", "v": 1, "name",
"role", "port"}` every `settings.discovery.every`. The discovery socket binds to
`serve --host` when that isn't `0.0.0.0`. At most 64 discovered nodes are listed.
A discovery packet marks a paired node seen (online) only when it comes from the
`host:port` of the node's stored URL; online otherwise comes from requests to that URL.

### Following a node to a new address

`POST /api/node/prove` `{"nonce": "<32-128 lower-case hex characters>"}` →
`{"node": "<this node's name>", "mac": "<hex>"}`, where `mac` is
HMAC-SHA256(key = this node's node token, message = `node-prove|<name>|<address>|<nonce>`)
and `<address>` is the `host:port` the request arrived at on this node's own socket
(IPv4-mapped IPv6 as IPv4, IPv6 as `[v6]:port`), not the `Host` header. It is served by
every node, open (no token, PIN or not; it reveals nothing without the token), and
throttled: 10 per client IP and 600 overall per minute, then **429** with `Retry-After`.
A bad or missing nonce is a **400**; no node token, or one shorter than 24 characters
(a proof could be brute-forced offline), is a **403**. The label is neutral (no product
name) per the naming rule.

A home that hears a paired node announce itself from another address, with
`settings.discovery.follow`:
- `"unreachable"` (default): if a fresh `GET /api/health` of the stored URL fails (or
  answers as another node), it asks the announced `http://<packet source>:<port>` to
  prove itself; `"always"` skips that check; `"off"` never follows.
- It sends only the nonce, never the token, and checks the `mac` with the stored token
  (`hmac.compare_digest`) for the address it contacted, so a relay that forwards the
  nonce to the real node gets a proof for the wrong address.
- On a good proof it stores the new URL (as pairing does; the token is kept), marks
  the node online and emits `node.moved`. Otherwise nothing changes.
- One attempt per node at a time; when one fails, the newest other address the node
  was heard from (not backing off) is tried at once. After a failure the announcing
  host waits 30 s, doubling to 15 min (a host whose stored URL still answered waits
  30 s). A 429 or 5xx answer is "busy": a fixed 30 s, or its `Retry-After` (at most
  15 min), never doubled. A 403 (no usable token) is logged as "the node needs a longer
  token". A node without the route (its router's 404) is never switched, and the home
  logs once that it needs updating.
- A node stored with an `https://` URL is never followed (it would become
  `http://<ip>`). A node stored under a hostname URL becomes `http://<ip>:<port>`
  after a follow.

## Links

`POST /api/open` `{"url": "https://…", "node": "libre"?}` → `{"ok": true}`, or
`{"ok": true, "node": "libre"}` when forwarded. `url` must be an absolute http(s) URL
(else **400**) with no whitespace, control characters, quotes or backticks (else **400**
`URL has characters that can't be passed safely`). Auth as any other write (a satellite
needs its node token). On a home node, both forwarding and opening locally also need a
loopback client (the kiosk on this device) or a real credential (PIN session or API
token), else **403** `remote actions need the kiosk or a login`.
- With `node` naming a paired node (not `"local"`, `"home"` or this node's own name),
  the request is forwarded to that node's `POST /api/open` with its node token; its
  error, or an unreachable node, is a **502** with the message.
- Otherwise this node opens the URL in its own desktop browser: through
  `settings.open.command` (an argv, `"{url}"` substituted, never a shell) or, when that
  is `[]`, Python's `webbrowser.open`. The command is waited for (15 s); nothing to
  launch, a non-zero exit or a timeout is a **502** `could not open: …` with the
  command's last stderr line (or `exit status N`, `timed out after 15s`).

## Updates

Self-update from GitHub releases (`app/updater.py`; how it works:
[`deploy.md`](deploy.md#auto-update)).

`GET /api/update` → this node's status (an open read on a home node; a satellite needs
its node token, as for every route):
```json
{"version": "0.3.0", "latest": "0.3.1", "latest_url": "https://github.com/…/releases/tag/v0.3.1",
 "mode": "auto", "repo": "shitchell/deckwall", "prerelease": false,
 "last_check": 1765200000.0, "next_check": 1765221600.0,
 "state": "available", "reason": null, "available": true,
 "can_apply": true, "blocked": null, "blocked_code": null, "verified": true,
 "rollback": null,
 "updated_from": null, "plugins_refreshed": []}
```
- `state`: `unchecked`, `checking`, `up-to-date`, `available`, `downloading`,
  `installing`, `restarting`, `trial` (a new version not yet healthy), `rolled-back`
  (the latest release crash-looped and was rolled back; not retried automatically) or
  `error` (the last check or install failed; `reason` says why).
- `reason`: a human explanation for the state, or `null`: the error, the rollback, the
  trial, `update.mode is notify`, a release without a checksummed asset, or `can't
  update itself: …` when `blocked`. Reasons never contain this machine's paths (the
  full detail goes to the server log).
- `can_apply` / `blocked` / `blocked_code`: whether this copy may replace itself, and
  why not: `git-checkout` or `not-writable`, with a short message.
- `verified`: the latest release has a pinned `.tar.gz` asset and `.sha256`. `auto`
  mode installs only verified releases.
- `rollback`: the last rollback (`{version, to, at, reason, rolled_back}`), or `null`.
- `updated_from` / `plugins_refreshed`: after an update, the previous version and the
  `DATA/plugins/` files that were refreshed.

`POST /api/update/check` → the status after asking GitHub. A failed check is not an HTTP
error: the status has `state: "error"` and the `reason`. It never waits: while a check
or an install runs, and within 30 s of the last manual check, it returns the current
status without asking GitHub.

`POST /api/update/apply` → **202** with the status (`state: "restarting"`): the release
was downloaded, verified, staged and swapped in, and the server exits with status 75
about a second later, for its supervisor to restart it. **409** `{"error"}` when it
can't: `can't update itself: …`, `… is on trial (not yet healthy)…` (no install until
the running version has served 120 s), `already up to date (…)`, `no release known yet;
check first`, a download that isn't the release's own (pinned paths, see
[`deploy.md`](deploy.md#where-updates-come-from)), a checksum mismatch, a release that
fails the sanity check, or another install already running. This is an explicit install,
so a release without a checksummed asset is installed from GitHub's tag tarball, and
the status `reason` then starts with `UNVERIFIED`. Auth as any other write; on a home node it also needs a loopback client
(the kiosk) or a real credential (PIN session or API token), else **403** `remote
actions need the kiosk or a login`.

Home node only (**404** on a satellite):
- `GET /api/update/nodes` → `{"nodes": [<status> + {"node": "libre"}, …]}` for every
  paired satellite, fetched with its node token (8 s timeout). An unreachable or failing
  node is `{"node", "error"}`.
- `POST /api/update/nodes/{name}/check` and `…/{name}/apply` forward to that
  satellite's `POST /api/update/check` / `apply` and return its answer plus `node` (and
  its status code). **404** for an unknown node, **409** when the satellite refuses,
  **502** when it fails or can't be reached. These need the kiosk or a credential, like
  `apply`.

## Plugins and logs

`GET /api/plugins` → `[{"kind", "options", "actions", "file", "error", "provider"}]`
(`provider`: the file's todo `PROVIDER.KIND`, or null; a provider-only file has `kind`
null). `options` is
the plugin's `OPTIONS` in the registry vocabulary (`boolean` is reported as `bool`, and a
select's plain-string `options` as `[{value, label}]`; see `docs/config.md` "Plugins").

`GET /api/logs?lines=200` → `{"lines": ["2026-12-04 00:01:01,924 INFO app.server: ..."]}`
(at most 5000 lines, from `DIR/logs/server.log`).

## UI

`GET /` (dashboard), `GET /settings`, `GET /albums`, and static files under `/ui/…`. A
satellite serves no UI.

## Webhooks (config kind)

`PUT /api/config/webhooks/ntfy`
```json
{"url": "https://ntfy.example/{{ event.source }}", "when": "type == 'action.done'",
 "headers": {"Authorization": "Bearer {{secret:ntfy_token}}"},
 "body": "checked {{ event.args.text }}"}
```
`url`, `headers` and `body` (default `{"event": event}`) are rendered with `{event}` and
secrets. Object bodies go out as JSON, string bodies as `text/plain`. No retries in v0.
After consecutive failures a webhook pauses (1 s, 2 s, 4 s... capped at 10 min); if it
falls too far behind it skips ahead to new events.
