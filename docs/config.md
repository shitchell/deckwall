# deckwall config

Everything deckwall shows is plain JSON in a data dir. You can edit the files by hand
(the server notices), in `/settings`, with `deckwall config set KIND ID @file.json`, or
over the API (`PUT /api/config/KIND/ID`). Writes through the server are validated (422
with a list of errors), backed up and undoable (`deckwall config undo`).

Working examples: `examples/demo/config/` (run it with `scripts/serve-demo`).

Contents: [data dir](#data-dir) · [conventions](#conventions) · [sources](#sources) ·
[templates](#templates) · [cards](#cards) · [dashboards](#dashboards) ·
[themes](#themes) · [rules and `when`](#rules-and-when) ·
[gestures and actions](#gestures-and-actions) · [settings](#settings) ·
[registry](#registry) ·
[secrets](#secrets) · [webhooks](#webhooks) · [menus](#menus) · [plugins](#plugins) ·
[limitations](#limitations)

## Data dir

```
DIR/
  config/
    settings.json              # optional; missing keys use the defaults below
    sources/<id>.json
    cards/<id>.json
    dashboards/<id>.json
    themes/<id>.json
    webhooks/<id>.json
    menus/<id>.json
    secrets.json               # mode 600, {name: value}; never backed up
    .backups/                  # the last 100 changes (manifest.jsonl, seq, <seq>-<kind>-<id>.json)
    .event-seq                 # event id counter (survives restarts)
  plugins/*.py                 # plugin source kinds (files starting with _ are ignored)
  albums/<album>/...           # photos (settings.albums.root overrides)
  cache/                       # resized photos (settings.albums.cache overrides)
  logs/server.log
```

Relative paths in `file` sources and the working dir of `command` sources are the data
dir. A file that isn't valid JSON is ignored and reported (`/settings`, `GET /api/config`
`problems`).

## Conventions

- **ids**: `^[a-z0-9][a-z0-9_-]{0,63}$`, and equal to the file name. Every object has
  `"id"` (filled in from the path when you omit it on a write).
- **Durations**: `"500ms"`, `"1.2s"`, `".5s"`, `"10m"`, `"1h"`, or a number of seconds.
- **Rule specs**: many fields take either a plain value or a list of rules
  (see [rules](#rules-and-when)).
- The id `claude` is reserved: the server creates a `claude` source, card and
  dashboard that `deckwall card` / `deckwall show --canvas` write to.

## Editing in settings

`/settings` edits each object kind (sources, cards, dashboards, menus, webhooks, themes)
in an editor with **Form** and **JSON** tabs; each has a schema in `spec/schemas/`.
Nothing needs the JSON tab: it is there as an "edit as JSON" view. The form is generated from the schema, and the
JSON tab shows the same object; a valid JSON edit updates the form, and invalid JSON
keeps you in the JSON tab until it parses. Save, Delete and (for sources) Test work from
either tab. Keys the form doesn't know are kept and listed under "Other fields". While a
field shows a rejected edit (invalid JSON, a number out of range), Save and Test refuse
and name the field, rather than send the old value. When the server refuses a save,
each problem shows on its field where the message names one (or at the top, when that
field is hidden for this kind). Fields hidden for the chosen kind that still have a value
are listed with a Remove button. Opening another object with unsaved edits asks first.

**Satellites.** With a satellite paired, **Editing:** at the top of the page picks this
node or the satellite (the hash then starts `#node=<name>/`, e.g.
`#node=libre/sources/weather`). A banner says "Editing satellite libre", and the page
shows only what a satellite uses: Data sources (its own sources, with the same Form / JSON
editor; Test runs on the satellite; the plugin list is its own), the settings marked for a
satellite in the registry (`"roles": ["home", "satellite"]`: `sourceTimeout`,
`node.name`, `discovery.*`, `open.command`, `server.port`, `server.maxBodyMB`,
`server.allowedHosts`, `update.*`), its secrets, its updates, its recent changes and undo,
and "Edit as JSON: all settings". Saves go to the satellite itself, through the home node
([api.md](api.md#a-satellites-config-through-the-home-node)). On a home without a PIN,
every device on the LAN can run commands on every paired satellite and read its config,
through the home; set a PIN to require a login. When the home has a source of the same id with `node` set to
that satellite, the editor says so: the home's copy passes its plugin options to the
satellite's. An older satellite without its own schemas is edited with the home's forms
(the banner says so; fields it doesn't know are kept).

**Shared editors** (the schema types in [`spec/schemas/README.md`](../spec/schemas/README.md#shared-editors)):

- **Rules** (a source's `every`, and the settings `theme`, `dashboard`, `cues.enabled`,
  `sourceEvery`): a plain value is its own control with **Add rule…**. Rules are rows of a
  **When** and a **Value**; the last matching row wins, and the row that applies right now
  (in this browser's context) is marked **now**. Rows can be added, removed and
  reordered; **Use a single value** goes back to one value.
- **Style rules** (`menuIcon.style`): rows of a When and CSS properties or theme
  `--variables` (picked from a list, or typed); every matching row is marked now.
- **When** fields are checked as you type (a parse error shows at once and blocks Save,
  naming the field) and show `now: true/false`; "Keys you can use" lists the context keys.
- **Templates** (an http source's URL and header values, `cmd`, `path`, action URLs and
  toasts) keep their spaces (and newlines: a multi-line value edits in a text box), flag
  an unknown filter, a bad tag or an unclosed `{{`, and preview the result (secrets show
  as `‹secret:NAME›`). A command that needs literal `{{` (e.g. `docker ps --format
  '{{.Names}}'`) is flagged on purpose: deckwall would render that tag as empty.
- **Gesture rules** (`gestures`): rows of a gesture (type, direction, starting zone,
  fingers), a When with an **Add a condition…** list (on a card, nothing focused, from an
  edge…) and what it **does**.
- **Actions** (a gesture's `do`): pick one of the [actions](#gestures-and-actions) and fill
  in its fields, or **Several actions…** for a list run in order. A `js` action's code is
  a multi-line text box (not a template). A source's `actions` pick built-in, HTTP
  request or plugin action.
- **Sort** (a merge source's `sort`, a table or list card's `options.sort`): keys of By,
  Descending and Compare as.

**Cards** (Cards → Advanced → Cards, or a card sheet's **Edit card**, which opens
`/settings#cards/<id>`): one form for the whole card, saved with one **Save**.

- The common fields: Title (a template), Show the title (a switch; rules work), **View**, Source, then the view's **Options**,
  Size, Chips, Style, Gestures (`on`), Rows (`items`: row gestures, the row detail and
  Several expanded rows), **While focused**, **Update cues**, and under Advanced,
  Focusing (`focus`) and Visible (a rule). The id is shown but can't be changed.
- **Options follow the view:** every view has its own options form (a table's columns,
  a stack's sections, counters tiles, clock zones, kv rows, the calendar's week start…).
  Switching the view keeps the options the new view doesn't use, under "Other fields",
  so switching back loses nothing.
- **Table columns** are rows of Key, Header, Type and the type's own fields: an icon
  column's Icons and Colours per value and its Fallback, an action column's Button icon
  and **Do** (any action). Bold, One line, Fill and cut with …, **Drop when short of
  room** (a switch, plus an optional priority) and, under Advanced, Second line (`sub`)
  and At most lines. A column written as just its key (`"name"`) stays that way until
  **More options…**. Each column (like each chip, tile, zone and kv row) is a folded line
  showing its key, header and type; tap it to edit. A header set to empty (no header text)
  has **Use the default** to go back to the key.
- **A stack's sections:** For each, Rule between sections and Each section: its Header,
  View, Data, the section view's own options (the same forms) and When empty.
- **While focused** edits the `focused` overlay over the same forms. Only what you change
  is stored; unset fields show the card's value ("Same as the card (Table)"), and a set
  one has **Use the card's** to unset it. Lists replace on the merge, so columns set here
  are the whole column list: **Copy the card's columns** starts from the card's. An
  overlay left empty is removed.
- **Update cues** has the Basic and Advanced modes it had before (Advanced's rules are
  rows of a When and the effects, not JSON). It is part of the card: the one Save stores
  the cues with any other edit. On a card without cues the mode buttons only switch the
  view; switching to Advanced keeps any rules the card already has.
- The "Rules (as saved)" view under the form explains the saved card's `style` and
  `visible` in its context, as before.
- Every edit of the card emits a `configchange` event (detail `{kind, id, value}`) from
  the editor, for a later live preview.

**Sources:** a command's **Command** is **Text** (run by the shell) or **Program and
arguments** (one template per row, run without a shell). Switching never changes what
runs: arguments become shell-quoted text, and text the shell would do more with than
split on spaces (quotes, pipes, `$`, globs, a heredoc) becomes `sh -c "…"`. An http
source's (or a request action's) **Body** is None, **Text** (sent as is) or **JSON** (an
object or list); text that isn't JSON stays as typed in the JSON box and blocks Save.
Both remember the other mode's value, so switching back restores it. A request action
also has its **Request timeout**. A `set` action's values each pick **Text**, **Number**,
**On / off** or **JSON** (only objects and lists need JSON).

**Dashboards** (Dashboards → Advanced → Dashboards): Title, **Cards** (card pickers in
order, with add, remove, up and down), Theme (a picker; empty = the settings' theme) and
Bare. **Layouts** are shown, not edited: per orientation the grid, a small map of where
each card sits and the cards not placed (or "the cards flow in order"). They are edited
on the dashboard itself: **Show it on the screen** (or **Open the dashboard**), then
long-press a card to move or resize it. The form keeps the layouts exactly as stored.

**Menus** (Cards → Advanced → Menus): Title (a template) and **Items**, folded rows named
by their label: Label (a template), **Do** (any action), When (an expression, with
**Add a condition…**; no "now" mark, since it is tested on the card the sheet opens on)
and Ask first. Under the item's Advanced, **Build items from a source action…** adds a
`from`: the Source action's name and its Arguments (templates); the item is repeated for
each result, with `entry` in its Label and Do. **Remove** takes the `from` out. A boolean
`when` (`true`) shows as its text and stays a boolean until edited.

**Webhooks** (System → Advanced → Webhooks): URL (a template), **When** (checked as you
type, with **Add a condition…** listing the event types; the server also refuses a bad
`when` on save, unless the webhook is disabled), Method, Headers (templates), **Body** (the default `{"event": …}`,
**Text**: a template sent as text, previewed against a sample event, or **JSON**: an
object or list sent as JSON, whose strings are templates) and Enabled.

**Themes** (Appearance → Advanced → Themes): Name, **Variables** (the theme's
`--variables`, each with its registry control; any `--name` can be added, a name
without `--` is refused), and under Advanced, **Extra CSS** (a text box: it is CSS
itself) and **Picker tile** (the tile's Background, Card and Accent colours). The theme
editor above (Appearance) is the friendlier way to change variables; this form edits
everything a theme file holds.

**Settings with a form** (each with its own **Save** and **Revert**): `chrome` (Menu and
overlay styles: a UI part, suggested from the list, and its style rules), `open.command`
(Browser command: the program and its arguments, one per row, `{url}` where the link
goes), `server.allowedHosts` (Extra host names, one per row) and `nodes` (Paired
satellites: shown read-only; pairing and unpairing above own it, since each node's token
lives in secrets). With these, every setting has a field; **Edit as JSON: all settings**
(System → Advanced) is the stored file as an advanced view, and "Other rules" there only
explains rule lists under keys no setting owns.

The inventory of what is edited where, and what stays JSON because the value is
data, is [`graphical-config-audit.md`](graphical-config-audit.md).

Save refuses, naming the field, while anything is half-built: a field showing a rejected
edit (a bad `when`, bad JSON), a required field left empty (an action's theme, URL or
name; a sort key's By), an empty value in a rule row, or a sort key `sorting.js`
rejects. A rule setting with an editor saves with its own **Save** (and **Revert**), so
its rows save together; the other settings still save as you leave the field. The
"why?" view stays next to rule settings: it also says when something overrides the rule
(a held manual dashboard, a dashboard's own theme).

## Sources

A source fetches a value on a schedule; cards display it. Common fields:

| field | meaning |
|---|---|
| `kind` | `http`, `command`, `file`, `static`, `album`, `plugin`, `merge`, `todo` (required) |
| `every` | poll interval, a duration or a rule spec (server context). Default `60s`. `settings.sourceEvery` overrides it when it resolves to a value. |
| `timeout` | a duration; default `settings.sourceTimeout` / 20 s |
| `pick` | reshape the raw value (below); empty means the raw value |
| `node` | run on a paired satellite of this name (see `docs/satellites.md`); absent, `""`, `"home"` or this node's name = local. Not on `merge` or `todo` |
| `actions` | named actions cards can invoke (below). Not on `todo`, whose actions are built in |

Only sources shown on a connected screen are polled (an unused source stops after 30 s).
While any screen is connected, the source of every card with `cues` is polled too (an
off-screen card must still change to cue), and so are the inputs of every in-use `merge`.
Each value is kept as `{value, state: "ok"|"error", error, at}`; on an error the last good
value stays and `state`/`error` change.

### Kinds

**`http`**: `request` = `{url, method="GET", headers, body, timeout}`. A dict/list body is
sent as JSON. The response is parsed as JSON when possible, otherwise returned as text
(a JSON content type must parse). Responses over 10 MB fail.

```json
{"id": "btc", "kind": "http", "every": "60s",
 "request": {"url": "https://api.coinbase.com/v2/prices/BTC-USD/spot"},
 "pick": "$.data.{value: amount, unit: currency, label: base}"}
```

**`command`**: `cmd` is a string (run by the shell) or a list (exec'd), run in the data
dir. `parse`: `text` (default; one trailing newline stripped), `json`, `lines`. A
non-zero exit is an error (with up to 300 chars of stderr).

```json
{"id": "load", "kind": "command", "cmd": "cat /proc/loadavg", "every": "15s"}
```

**`file`**: `path` (relative to the data dir unless absolute; `~` expands). `format`:
`text` (default), `json`, `lines`, or `md-checklist`, which returns
`[{id, text, done, line}]` for every `- [ ] ...` / `* [x] ...` line.

**`static`**: returns `value` as is.

**`album`**: `albums` (a list of album names, required), `filter` (a glob on the file
name, or on the path within the album when it contains `/`), `recursive` (bool),
`order`: `name` (default), `mtime`, `random`. Returns
`[{album, path, name, mtime, url}]`; `url` is `/media/<album>/<path>`.

**`plugin`**: `plugin` = a plugin's `KIND`, `options` = its options (see
[plugins](#plugins)).

**`merge`**: combines other sources' current values into one, so one card can show data
from several sources. It fetches nothing itself.

| field | meaning |
|---|---|
| `inputs` | required, non-empty: `[{source, label?, pick?}]`. `label` defaults to the source id; `pick` reshapes that input's value before merging. |
| `dedupe` | a dotted key; of rows with the same key, the first (in input order) wins |
| `sort` | a sort key `{by: "<dotted key>", desc?: false, as?: "time"}`, or a list of them (later keys break ties). Numbers, then strings; rows without the key (or with null, a boolean, or with `as: "time"` an unparseable time) go last. The same rules as the table/list `sort` option: see [sorting rows](#sorting-rows) |
| `limit` | a positive integer, applied after `sort` |

`node` is not allowed (a merge runs where it is defined; its inputs may have a `node`).
`every` and `timeout` are ignored. The source-level `pick` applies to the merged output.

Each input's value (after its `pick`) contributes:
- a list: its elements are rows;
- an object with an `items` list: those rows. Its other numeric fields are summed;
- any other object: no rows; its numeric fields are summed;
- a bare number: summed into `value`.

The output:

```json
{"items": [{"id": "x", "_source": "claude-libre", "_label": "libre"}],
 "groups": [{"source": "claude-libre", "label": "libre", "state": "ok", "error": null,
             "at": 1765000000.0, "count": 1, "items": ["...the input's rows..."],
             "data": {"total": 1, "working": 1, "subagents": 0, "idle": 0}}],
 "total": 3, "working": 1, "subagents": 1, "idle": 1,
 "count": 3, "ok": 2, "failed": 0, "pending": 0}
```

- `items`: every input's rows, flattened, then deduped, sorted and limited. Object rows get
  `_source` and `_label`; a merge of merges keeps the innermost ones. Row ids are untouched.
- `groups`: one per input, in order: its `state` (`ok`, `error`, or `pending` before its
  first run; a merge normally waits for every input's first run, so `pending` shows only
  when a refresh can't wait), `error` and `at` (its last good value's time), its rows (before dedupe and
  `limit`) and `data` (its value without `items`; `null` for a list). `state`, `error`
  and `at` are as of the merge's last run; they are not refreshed when an input
  re-fetches an unchanged value.
- Summed counters: every numeric top-level field of the inputs (booleans excluded; a missing
  one counts as 0). Strings are not merged; take titles from card templates.
- `count` (rows in `items`) and `ok`/`failed`/`pending` (inputs in each state) are the
  merge's own and never summed from inputs.

A failed input keeps its last good rows, so one offline input never empties the merge; the
merge itself stays `ok` even when every input failed (see `groups` / `failed`). It is
`error` only for a bad `pick`, an input source that doesn't exist (`unknown input source:
x`) or when it is on a cycle (`merge cycle: a -> b -> a`); these are found at run time.
Only the merges on the cycle fail: a merge that merely has one of them as an input runs
normally and shows that input as a failed group.

A merge doesn't poll. It runs each time it comes into use (including after being paused),
but publishes nothing until every input has run once (ok or failed), so its first value
already has every input's rows. It then runs whenever an input's value, state or error changes, or the merge itself is edited
(several changes at once give one run). Refreshing a merge refreshes its
inputs first. When a merge is in use, so are its inputs, recursively.

Examples for the common cases:

```jsonc
// Same shape on several nodes: concatenated rows, summed counters, a tag per row
{"id": "claude-all", "kind": "merge",
 "inputs": [{"source": "claude-libre", "label": "libre"},
            {"source": "claude-work2", "label": "work2"}]}

// Different shapes in one view: a per-input pick to a common row shape
{"id": "needs-me", "kind": "merge",
 "inputs": [{"source": "jira-mine", "label": "Jira",
             "pick": "$.issues[*].{id: key, title: fields.summary}"},
            {"source": "ado-builds", "label": "ADO",
             "pick": "$.failed[*].{id: id, title: name}"}]}

// Grouped display: the per-input data is in `groups`, for templates and chips
// (e.g. `{{data.groups[0].state}}`) and a future grouped view; no current view
// renders subheaders

// Scalars: {"value": 3} + {"value": 4}, or bare numbers 3 + 4, give "value": 7
{"id": "unread", "kind": "merge",
 "inputs": [{"source": "outlook-unread"}, {"source": "teams-unread"}]}

// Overlap and ordering: the same ticket from two sources; newest first, 20 at most
{"id": "tickets", "kind": "merge",
 "inputs": [{"source": "jira-mine"}, {"source": "jira-watched"}],
 "dedupe": "id", "sort": {"by": "updated", "desc": true}, "limit": 20}
```

Partial failure needs no config: with `libre` offline its group shows `state: "error"` and
its last rows stay; a card can show `{{ failed }}` or each group's `error`.

**`todo`**: a todo list from one or more **todo providers**, merged. A provider is a
named entry of a node's `todo.providers` setting ([todo lists](#todo-lists)), such as a
markdown checklist file; a source names it as `"<node>:<provider>"`. The source fetches
nothing itself: the node's todo service reads each provider (a satellite's through the
satellite) and merges them.

| field | meaning |
|---|---|
| `from` | the providers to merge, in order, e.g. `["k88:text", "libre:text"]`. A node part that is `home` or this node's own `node.name` means this node; any other names a paired satellite. Absent: every provider of this node, in settings order. When present, a list without duplicates (an empty list counts as absent); `home:text` and `k88:text` (on the node named `k88`) are the same provider, so naming both is refused |
| `addTo` | where the card's new **top-level** items go: one of `from`, and a provider that can add items. Absent with `from` absent: this node's first provider that can add. Absent with `from`: the card can't add top-level items (sub-items still go to their parent's provider). Without `from` it must be on this node (`home:<provider>`) |

`node` and `actions` are refused (`node: a todo source reaches each provider's node
itself`; `actions: todo sources have toggle, add and remove built in`).

```json
{"id": "todo-main", "kind": "todo", "from": ["k88:text", "libre:text"], "addTo": "k88:text"}
{"id": "todo-work", "kind": "todo", "from": ["work:text"], "addTo": "work:text"}
```

**Checked on save.** The shape is checked like any source (`from[1] must be
"node:provider"`, `from[2] is a duplicate`, `addTo must be one of from`, `from[1] names
the same provider as from[0]`). Then `PUT /api/config/sources/<id>` asks each node in
`from` (and `addTo`) for its providers: a provider that doesn't exist is a 422
(`from: libre has no todo provider 'txt'`), and so is an `addTo` that can't add
(`addTo: work:jira can't add items`) or a node that isn't paired. A node that can't be
reached is not an error: the source saves with a warning (`addTo: node libre is offline;
not checked`), and the action is checked again when it runs.

**The value:**

```json
{"items": [{"id": "k3f9", "key": "k88:text/k3f9", "text": "Move house", "done": false,
            "parent": null, "created": 1765317600.0, "done_at": null, "url": null,
            "provider": "k88:text", "depth": 0, "progress": {"done": 1, "total": 2},
            "offline": false, "can_add": true, "can_remove": true}],
 "providers": [{"provider": "k88:text", "state": "ok", "error": null, "at": 1765318000.0, "count": 5},
               {"provider": "libre:text", "state": "offline", "error": "node libre unreachable: …",
                "at": 1765317000.0, "count": 3}],
 "addTo": "k88:text", "canAdd": true, "addToState": "ok",
 "open": 4, "done": 4, "total": 8, "multi": true}
```

- `items`: every provider's items, **ordered** at every level of the tree: open items
  first, in file order (at the top level, providers in `from` order), then done items,
  the most recently done first (done items without a time last, in file order). Each
  child follows its parent. `id` is unique within its provider, `key` (`provider/id`)
  across the list; `parent` is an id in the same provider. `created` and `done_at` are
  epoch seconds (show them through the `units` filters, `|time` / `|date`). `depth` is 0
  at the top level; `progress` counts the item's **direct** children (`null` for an item
  without children). `url` is an http(s) link or `null` (a plugin provider can set one;
  the `todo-item` menu then offers Open). `can_add`/`can_remove`: what the item's
  provider supports; `offline`: the item comes from a provider that couldn't be read
  this time (below).
- `providers`: one per entry of `from`: `state` `ok`, `offline` (its node can't be
  reached) or `error` (with `error`: an unknown provider, a file that can't be read, a
  satellite too old for todo lists: `node libre doesn't support todo (update it)`; a
  satellite's reply that isn't a sound tree, with duplicate ids, a missing parent, a cycle,
  more than 2000 items or more than 16 levels: `node libre sent an invalid todo list for
  text`),
  `at` (when its items were last read; `null` if never), `count` (its items).
- `addTo` (as `from` names it, or `null`), `canAdd` (`addTo` can add and was read
  this time), `addToState` (its provider's `state`).
- `open`, `done`, `total`: item counts (sub-items included), e.g. a chip
  `{{data.open}}`. `multi`: the source names more than one provider.

**Offline providers.** A provider that fails keeps its last good items (as `merge` keeps
a failed input's rows), with `offline: true`; the source itself stays `ok`. Those items
can't be toggled, removed or given sub-items until the provider is back. A remote read
gives up after 8 s, so one slow node doesn't hold up the rest (the source's own timeout
is still `sourceTimeout`). Last good items live in the server's memory: after a restart
an offline provider shows no items until it is read once. The card offers no toggle,
Remove or Add sub-item on them; an action sent anyway fails while the node is still
unreachable (`libre is offline`).

**Actions** are built in: `toggle`, `add` and `remove` (`POST
/api/sources/<id>/actions/<name>`, or `{"action": "toggle", "args": {...}}` from a card).
Every action names the item's provider as `args.provider` (as the item's `provider`
gives it) and runs on that provider, on its own node:

| action | args | does |
|---|---|---|
| `toggle` | `provider`, `id`, `done?` | sets the item (`done` absent: flips it), with the cascade ([todo lists](#todo-lists)) |
| `add` | `text`, `parent?` (+ `provider` with a `parent`) | adds a sub-item under `parent` in its provider, or, without `parent`, a top-level item in `addTo` |
| `remove` | `provider`, `id` | deletes the item and all its sub-items (they are not archived) |

`text` is cleaned before it is written: line breaks and `<!--` / `-->` are removed,
spaces trimmed, at most 500 characters; empty text is refused. Ids must match
`[a-z0-9][a-z0-9-]{0,31}`, and the provider must be one of this source's (`provider
libre:jira is not in this list`). An item that is no longer there (the file changed)
fails with `item not found (the list changed); refreshing`. After the action the
source refreshes as usual (up to 5 s), which brings the cascade, the new order and the
counts.

An action on a provider of **another node** is a satellite write: it needs the kiosk on
this device or a login (PIN session or API token), else 403 `remote actions need the
kiosk or a login`, even without a PIN. Actions on this node's providers follow the
normal rules (open to the LAN without a PIN).

### Templated fields

`request` (http), `cmd` (command), `path` (file) and `options` (plugin) are rendered as
[templates](#templates) before each fetch, with `{now, source}` and secrets. Use this
for credentials: `"headers": {"Authorization": "Bearer {{secret:jira_token}}"}`.
Resolved secrets are scrubbed from errors and test output.

### `pick`

```
$.issues[*].{key: key, title: fields.summary}
```

`$` is the current element (optional). Segments: `.key`, `["key"]`, `[N]`, `[-N]`,
`[*]` (map the rest over a list) and `.{name: path, ...}` (projection, paths relative
to the element). Missing parts give `null`; `[*]` over a non-list gives `[]`. Vectors:
`spec/pick-vectors.json`.

### Actions

`actions` maps a name to one of:

```json
"actions": {
  "toggle":  {"builtin": "checklist.toggle"},
  "add":     {"builtin": "checklist.add"},
  "remove":  {"builtin": "checklist.remove"},
  "approve": {"method": "POST", "url": "https://ci.example/{{args.id}}/approve",
              "headers": {"Authorization": "Bearer {{secret:ci}}"}},
  "snooze":  {"plugin": "snooze"}
}
```

- **builtins** work on a `file` source with `format: "md-checklist"`. `toggle` and
  `remove` take `args.id` and/or `args.text` (with both, both must match, so a stale id
  can't hit the wrong line); `add` takes `args.text`. They return the new item list.
- **http**: the spec is a `request` object rendered with `{now, source, args, item}` and
  secrets. The response is the result.
- **plugin**: calls `ACTIONS[name](options, args, ctx)` of the source's plugin.

After an action the server refreshes the source (waiting up to 5 s) so the screen shows
the effect. Add `"refresh": false` (a boolean) to an action that changes nothing the
source shows, e.g. one that only lists choices (`{"plugin": "transitions", "refresh":
false}`); for a satellite-backed source, put it on both copies (each runs the same route).

Cards invoke actions with `{"action": "toggle", "args": {...}}`
([actions](#gestures-and-actions)); the API with
`POST /api/sources/ID/actions/NAME {"args", "item"}`. Each emits `action.done` or
`action.failed`.

## Templates

`{{ path | filter:arg | filter }}`. Missing paths render as `""`. Values render JS-style:
`null` → `""`, booleans as `true`/`false`, lists and objects as compact JSON. A field that
is a single tag (`"{{data.items}}"`) keeps its type instead of becoming a string.

| filter | effect |
|---|---|
| `default:x` | `x` when the value is null or `""` |
| `upper`, `lower` | case |
| `round:N` | round to N places (default 0), half up |
| `celsius` / `fahrenheit` | convert a temperature from °F / from °C (numbers only; chain `round` after). Plain converters: they ignore the `units` setting; use `temp` to follow it |
| `fixed:N` | a string with exactly N decimals |
| `count` | length of a list, object or string; else 0 |
| `json` | compact JSON |
| `urlencode` | percent-encode |
| `join:sep` | join a list (default `", "`) |
| `breaks` | each line break becomes a markdown hard break (two spaces before it), so plain multi-line text such as meeting notes keeps its lines in a markdown template (`items.detail`, a `stack` header) |
| `base64` | base64 of the UTF-8 text |
| `strftime:FMT` | format a time in local time. Without FMT: `%Y-%m-%d` and the time as the `clock` pref shows it (`2023-11-14 22:13` / `2023-11-14 10:13 PM`). An explicit FMT is kept exactly |
| `strftime_utc:FMT` | the same, in UTC |
| `tz:ZONE` | pin a time to a zone for `strftime`, e.g. `tz:'Asia/Manila'` (below) |
| `time:TOKENS` | a time (anything `strftime` takes) per the `clock` pref: `22:13` / `10:13 PM`. Variants `short` (`22` / `10p`, for hour labels), `seconds` (`22:13:20`) |
| `date:TOKENS` | a date: `Tue 14 Nov`. Variants `long` (`Tuesday 14 November`), `short` (`14 Nov`), `weekday` (`Tue`). The same under either pref (no date-order setting yet) |
| `temp:TOKENS` | a temperature per the `units` pref, whole degrees: `11°` / `52°`. From `C` (default) or `F`; variant `unit` (`11°C` / `52°F`) |
| `speed:TOKENS` | `18 km/h` / `11 mph`, whole numbers. From `kmh` (default), `mph`, `ms`, `kn` |
| `precip:TOKENS` | rain: `2.5 mm` / `0.1 in`, one decimal. From `mm` (default), `in` |
| `distance:TOKENS` | `3.2 km` / `2 mi`, one decimal. From `km` (default), `mi`, `m` |

Arguments may be quoted: `{{x | default:'n/a'}}`. Quote any argument with spaces:
`{{ now | strftime:'%a %d %b, %H:%M' }}`.

**Dates and times.** Every template context has **`now`**: the current time as epoch
seconds (a float). `strftime` takes epoch seconds (a number above 1e11 is read as
milliseconds), or an ISO 8601 string (`2024-02-29`, `2024-02-29T08:05`,
`2024-02-29 08:05:09.5Z`, `…+05:30`, `…-0800`; no offset means local time). Anything else
(null, numeric strings, invalid dates) renders `""`, so `| default:'…'` can follow it.
Directives, always in English: `%Y` year, `%y` 2-digit year, `%m` month, `%d` day,
`%e` space-padded day, `%H` 24-hour, `%I` 12-hour, `%M` minute, `%S` second, `%p`
`AM`/`PM`, `%a`/`%A` weekday, `%b`/`%B` month name, `%j` day of year, `%Z` zone name,
`%z` `+HHMM`, `%%` a literal `%`. Any other `%x` is output as is. Local time is the
browser's for cards and the server's for source fields and actions. For local time `%Z`
is `UTC` at +0, else `GMT±h[:mm]` (`GMT+8`, `GMT-5`, `GMT+5:30`), the same rule on both
sides, so it doesn't depend on the platform's zone names.

**Time zones.** `{{ now | tz:'Asia/Manila' | strftime:'%a %H:%M %Z' }}`. `tz:ZONE` takes
`UTC`, a fixed offset (`+08:00`, `-0530`, `+08`) or an IANA name (`America/New_York`, DST
included). It returns the same instant pinned to that zone: `strftime` then formats it
there, with `%Z` the zone's abbreviation (for a named zone in the browser, the `Intl`
abbreviation: `EST`, `GMT+8`; `UTC+08:00` for a fixed offset) and `%z` its offset;
`strftime_utc` still gives UTC. Rendered without `strftime` it is ISO 8601 with its offset
(`2023-11-15T06:13:20+08:00`). An invalid zone or time renders `""` and logs a warning.
**IANA names work in the browser only** (cards, chips, toasts): the server runs Python
3.8, which has no time-zone database, so in server-side templates (source fields,
actions, webhooks) an IANA name renders `""` and logs one warning per name; it is never
guessed as UTC. Fixed offsets work on both sides; use one there. (Vectors for IANA names
are marked `js_only`.)

**Clock and units.** The `time`, `date`, `temp`, `speed`, `precip` and `distance` filters
format through one module (`app/units.py`, `app/ui/js/units.js`; vectors:
`spec/units-vectors.json`), under the [settings](#settings) `clock` (`24h`/`12h`) and
`units` (`metric`/`imperial`), or a card's own `options.clock` / `options.units`. Keep data
raw (ISO times, plain numbers in the source's unit) and format it where it is shown, so
rules such as `data.temp < 10` keep working. `TOKENS` is optional: comma-separated, each
the unit the value is in or a variant, in any order: `{{data.temp|temp:F}}`,
`{{data.temp|temp:F,unit}}`, `{{item.start|time:short}}`. Measurements round half away
from zero; `-0` shows as `0`. An unknown token, or a value that doesn't parse, passes the
value through unchanged. `time` and `date` read local time, or a `tz` value's own zone
(`{{now|tz:'Asia/Manila'|time}}`). Every context has `settings.clock` and
`settings.units` (the system's); a card's context also has `prefs.clock` and `prefs.units`
(its own over the system's), and the filters use `prefs`, then `settings`, then the system
setting. Templates on the server (source fields, actions, webhooks) use the home node's
settings. **A satellite formats with its own settings,** which its settings page doesn't
show (in practice the defaults, 24h and metric), so don't put `|time` or `|temp` in a
satellite source's fields expecting the home's choice: send raw values and format them in
the home's cards.

A card whose title, chips or `template`-view `template` renders `now` (and any `clock`
card) re-renders by itself: every second when such a tag's format has `%S` (or `%s`), otherwise on each
minute boundary. One shared timer drives all such cards; it skips hidden cards and stops
while none is visible or the page is hidden. Example clock card:
`{"id": "clock", "view": "template", "options": {"template": "{{ now | strftime:'%H:%M' }}"}}`.

- `{{secret:NAME}}` resolves on the server only (source fields, actions, webhooks). In
  the browser (cards, chips, toasts) it always renders `""`. Reserved `_` names never
  resolve.
- **`b64:`**: the first literal `b64:` outside a tag base64-encodes everything rendered
  after it, e.g. HTTP Basic auth:
  `"Authorization": "Basic b64:{{secret:user}}:{{secret:pass}}"`.

Contexts: source fields `{now, source, settings}`; actions `{now, source, settings, args,
item}`; webhooks `{event, settings}`; card title, chips, `open`/`toast` actions and action `args` get the card
context ([below](#rules-and-when), which includes `now`); the `template` view gets
`{data, card, now}`; the slideshow caption gets `{item, data, card, now}` (views' own
templates also carry the card's `settings` and `prefs`).

Vectors: `spec/template-vectors.json` (Python and JS pass the same file).

**Adding a kind** (say, pressure): one entry in `KINDS` in both `app/units.py` and
`app/ui/js/units.js`, plus vectors in `spec/units-vectors.json`. The filter, the
table column type and the html frame's `data-<kind>` attribute follow from it. The
table column form in `spec/schemas/cards.json` (the Type select, and the `showIf` of
`from`, `variant` and `end`) lists the kinds by hand; a test fails until the new one is
added there (CONTRIBUTING "A unit kind").

## Cards

```json
{"id": "todo", "source": "todo", "view": "list", "title": "Todo", "size": "t",
 "options": {"checklist": true, "empty": "Nothing to do"},
 "chips": [{"corner": "tr", "text": "{{data|count}}"}],
 "style": [{"when": "source.state == 'error'", "--card-bg": "#4a1d1d"}],
 "visible": [true, {"when": "time.hour >= 22", "value": false}],
 "on": [{"gesture": "tap", "when": "card.focused && item",
         "do": {"action": "toggle", "args": {"id": "{{item.id}}", "text": "{{item.text}}"}}}]}
```

| field | meaning |
|---|---|
| `view` | required; one of the views below |
| `source` | source id; its value is the view's `data` |
| `title` | template |
| `showTitle` | `true` (default), `false`, or a value rule spec of booleans: `false` hides the title bar and the body takes its space. The title still names the card (its menu's `{{card.title}}`, the edit-layout tray, settings). Re-evaluated like `visible` (focus, `ui.*`, data), e.g. `[false, {"when": "card.focused", "value": true}]` shows it only while focused. An empty title is hidden either way. Chips and the menu icon are unaffected |
| `size` | `s` 1×1 (default), `w` 2×1, `t` 1×2, `l` 2×2; used by autoflow dashboards |
| `options` | view options. Every view also takes `clock` (`24h`/`12h`) and `units` (`metric`/`imperial`): this card's own [clock and units](#templates), over the settings (the form's Clock and Units, under Advanced; empty = the system setting). Read from the card itself: a `focused` overlay's `clock`/`units` are ignored |
| `chips` | rule spec; every matching chip shows: `{corner: tl|tr|bl|br (default tr), text (template), name, icon, style (merge rule spec)}` |
| `style` | merge rule spec of CSS properties and `--vars` (camelCase is converted to kebab-case) |
| `visible` | value rule spec; a falsy result hides the card and stops its view |
| `on` | gesture rules, tried before `settings.gestures` |
| `items` | for the card's list/table rows (`data-item`): `on` gesture rules for a touched row, tried before the card's own `on` rules; `detail` a markdown template shown under an expanded row (see [row details](#gestures-and-actions)); `expandMany` (bool) allows several expanded rows at once |
| `cues` | sounds, highlights and toasts when the card's source value changes; see [update cues](#update-cues) |
| `focused` | an overlay applied while the card is focused: `{view, title, showTitle, options, chips, items, style}` (all optional); see [focused overlay](#focused-overlay) |
| `focus` | what focusing the card does: `"expand"` (default: the card fills the focus box and its view lays out again in it), `"magnify"` (the card keeps its grid size and layout and is scaled up, centred, to the largest size that fits the focus box, keeping its shape: for clocks, numbers and small templates that only gain dead space when expanded), or `false` (a tap doesn't focus it, and the card sheet doesn't offer "Focus"; other gestures still work, and an explicit `screen.focus` from the API still focuses it). The focus box is `settings.focus.mode` / `focus.margin`. Not overridable in `focused` |

A clock with no title bar, whose title shows only while it is focused (the title still
names it in its menu and in settings):

```json
{"id": "clock", "view": "clock", "title": "World clock",
 "showTitle": [false, {"when": "card.focused", "value": true}]}
```

### Focused overlay

A card can look entirely different while it is focused. Its `focused` object is
deep-merged over the card for as long as the card is focused, the same way settings
overlay their defaults: objects merge key by key (recursively), while lists and plain
values replace. Unfocusing shows the card as it was.

- **Allowed keys:** `view`, `title`, `showTitle`, `options`, `chips`, `items` and `style`, with the same
  types as on the card.
- **Fixed keys:** `id`, `source`, `size`, `visible` and `cues` can't be overridden. A save
  with any of them (or any other key) in `focused` is rejected. The data, the card's place
  and its update cues are the same focused or not.
- **Everything follows the overlay:** the body, the title, the chips, the style, the gesture
  rules for rows (`items.on`), the row details (`items.detail`, `items.expandMany`) and the
  card sheet's title.
- **The view may change entirely**, e.g. from a compact `table` to a `text` summary, or from
  a `list` to a `table`. Only the shown view is in the page; nothing is hidden.
- `options` merges: a `focused.options` with only `columns` keeps the card's `sort`. Lists
  replace: `focused.options.columns` is the whole column list, and `focused.items.on` the
  whole row-rule list.

A compact Jira table, `{statusCategoryIcon} | **{key}** | {summary}` on one line per issue
with no header, that shows the full status, key, summary and last update when focused:

```json
{"id": "jira-mine", "source": "jira-mine", "view": "table", "title": "Jira",
 "options": {"header": false, "columns": [
   {"key": "category", "type": "icon",
    "icons": {"new": "circle", "indeterminate": "circle-half", "done": "circle-check"},
    "colors": {"new": "var(--muted)", "indeterminate": "var(--accent)", "done": "var(--ok)"}},
   {"key": "key", "strong": true},
   {"key": "title", "ellipsis": true}]},
 "focused": {"options": {"header": true, "columns": [
   {"key": "status", "label": "Status"},
   {"key": "key", "label": "Key", "strong": true, "nowrap": true},
   {"key": "title", "label": "Summary"},
   {"key": "updated", "label": "Updated", "type": "ago"}]}},
 "items": {"on": [{"gesture": "tap", "when": "card.focused", "do": {"open": "{{item.url}}"}}]}}
```

### Update cues

`cues` on a card plays a sound, highlights what changed and/or shows a toast when the
card's source value changes. It works on any card with a `source`. Set it in `/settings`
→ Cards (the card form's "Update cues" section) or in the card's JSON.

**Basic** (`mode` absent or `"basic"`) is one rule:

```json
"cues": {"on": "added", "watch": ["status"], "sound": "chime",
         "highlight": {"style": "tint", "for": "30s"}, "toast": "{{row.key}} {{row.status}}"}
```

| field | meaning |
|---|---|
| `on` | `added` (new rows), `changed` (changed rows) or `any` (both; the default). Removed rows never count in Basic |
| `watch` | a list of field names: only changes to these fields count, and a changed row's `change.fields` is narrowed to them. Empty or absent: every field. New and removed rows always count |
| `sound` | `chime` (two soft notes), `ping` (one bright tone), `pop` (a short click) or `alert` (a rising triple); absent or `null`: none |
| `highlight` | `{style, for}`: `style` one of the styles below (default `tint`), `for` a duration (default `30s`); absent or `null`: none |
| `toast` | a template, rendered with the rule context below and shown on any dashboard; absent: none |

**Advanced** (`"mode": "advanced"`) is a list of rules, each `{when, sound, highlight,
toast}` with the same effect fields. `watch` applies in both modes.

```json
"cues": {"mode": "advanced", "rules": [
  {"when": "row.state == 'needs-you' && (change.kind == 'added' || 'state' in change.fields)",
   "sound": "ping", "highlight": {"style": "pulse", "for": "2m"}}]}
```

Basic `on` compiles to these `when`s: `added` → `change.kind == 'added'`, `changed` →
`change.kind == 'changed'`, `any` → `change.kind != 'removed'`. Switching the settings form
from Basic to Advanced fills in that rule.

**The diff.** Each new value is compared with the card's previous one:
- **Rows** (a list, or `{items: [...]}`) are matched by key: the row's `id`, else its `key`,
  else its index. Each row that is new, gone or different is one change. For an
  `{items, total}` value only the rows are compared; other keys such as `total` never
  cue (use a scalar source for a card that should cue on a number).
- **Anything else** (a number, a string, an object such as a `kv` or `bignum` value) is one
  row with key `""`; for an object the changed fields are its top-level keys, for a scalar
  `["value"]`.
- Fields starting with `_` (such as a merge's `_source` and `_label`) are ignored.
  Nothing else is left out silently: to ignore a field that changes on every poll (a
  timestamp), use `watch` or rule logic.

**The rule context.** Each rule's `when` is evaluated once per changed row, with:

| key | |
|---|---|
| `row` | the row as it is now (for a removed row, the old row) |
| `old` | the row as it was (`null` for a new row) |
| `change.kind` | `added`, `changed` or `removed` |
| `change.key` | the row's key (`""` for a value without rows) |
| `change.fields` | the fields that changed (all the row's fields for a new or removed row). Test one with `'state' in change.fields` |
| `changes.added`, `changes.changed`, `changes.removed` | how many rows of this update are of each kind |
| `data`, `card`, `source`, `time`, `ui`, … | the usual card context ([below](#rules-and-when)) |

A rule with no `when` (or `""`) matches every change, removed rows included. A `when` that
doesn't parse is rejected when the card is saved.

**Effects of one update:**
- **Sound:** at most one per card per update: of the rules that matched, the most urgent
  sound wins (`alert` > `ping` > `chime` > `pop`). Updates from several cards within 1 s
  play one sound, chosen the same way. After a sound, further sounds within
  `settings.cues.cooldown` are skipped. Sounds play whichever dashboard is showing, and
  with the screen off.
- **Highlight:** on each matched row (or on the whole card, for a value without rows). The
  first matching rule with a `highlight` decides a row's style. Removed rows are never
  highlighted. A new update restarts a row's highlight.
- **Toasts:** up to 3 per update, duplicates dropped.

**Highlight styles** (the colour is the theme variable `--cue-tint`, the accent at low
opacity; dots and rings use `--accent`):

| style | looks like |
|---|---|
| `tint` | the row gets a wash that fades out over `for` (a whole-card highlight: a wash over the card) |
| `badge` | an accent dot at the row's right end (on a whole-card highlight, in the card's top-left chip corner) that stays for `for`, or until the card is tapped |
| `pulse` | the card's outline pulses three times (a steady ring under reduced motion); the changed rows keep a fading wash for `for` |
| `field` | only the changed cells get the wash (table cells whose column key is a changed field); without such cells, the whole row |

Highlights don't show on full-bleed opaque views (photo, image, html).

**Off-screen and screen off.** A card that isn't showing (another dashboard, hidden by
`visible`, or the screen off) still gets the sound and the toast; its highlights are
**held** and run for their full `for` when the card next shows, if that is within
`settings.cues.holdMax` of the latest held change. Held changes add up: every row changed
while away is highlighted (the newest change wins per row).

**No false cues.** No cue fires on a page load or reload, on reconnecting to the server, on
a source's first value, or on the first value after the card's own config changes (the
value is taken as the new baseline). Changing the *source*'s config (e.g. a `PUT` of a
`static` value) does cue.

While any screen is connected, the sources of cards with `cues` keep being polled, so
off-screen cards can change ([sources](#sources)).

### Views

| view | data | options |
|---|---|---|
| `text` | a string | `format: "markdown"` |
| `template` | anything | `template` (rendered with `{data, card, now}`; re-renders by itself when it uses `now`, see [templates](#templates)), `format: "markdown"` |
| `clock` | none, or anything the zones' `extra` templates read | a world clock, one row per zone: `zones` (`[{label, tz}]`; `tz` as for the [`tz` filter](#templates); `label` defaults to the zone name's last part), `format` (strftime; absent: the card's `clock` pref, `19:24` / `7:24 PM`; set, it is kept exactly), `showDate` (adds the date, through the `date` kind: `Tue 14 Nov`), `showLocal` (a big local time on top), `hint` (default `true`: the offset from local, `+13h` / `-9h30` / `+0h`, and `today` / `tomorrow` / `yesterday`, on every row). A zone may add `extra`, a template rendered with `{data, zone, card, now}` and shown between the label and the time, e.g. a temperature from the card's `source`, in the card's units: `"extra": "{{data[1].current.temperature_2m|temp}}"` (`11°` / `52°`; nothing shows until the source has data). `extra` may also be a value rule spec over the card context; a card whose `options` mention `ui.` re-renders when `ui` changes. Ticks each minute, or each second when `format` has `%S` |
| `bignum` | a number/string, or `{value, label, unit}` | `unit`, `label` (fallbacks) |
| `list` | strings, or `{text|title, sub, id, done, url}`; or `{items: [...], ...}` (e.g. with a `total` for a chip) | `checklist` (also on when any item has a boolean `done`), `empty`, `lead` (a template per item with `{item, data, card}`, shown bold before the text, e.g. `{{item.key}}`; plain text), `sort` (display order; see [sorting rows](#sorting-rows)) |
| `todo` | a [`todo` source](#kinds)'s value | a nested checklist: one row per item in the source's order, indented `--todo-indent` (1.1em) per level, with ☐/☑, the text (plain text, never markup), the `1/2` progress of an item with sub-items, and a faint tag naming where the item lives (`--todo-tag-opacity`): the node (`libre`), or the whole `node:provider` when two providers on one node are shown. Done rows are struck through and muted; rows from an offline provider are dimmed (`--todo-offline-opacity`). `empty` (default `Nothing to do`), `tags`: `auto` (default: tags when the source merges more than one provider), `true` or `false`. While the card is **focused**: a **tap** on a row toggles it (not on an offline row); a **long-press** opens the built-in [`todo-item` menu](#menus) (Add sub-item, Open, Remove); and a **➕ row** at the top (only when the source has an `addTo`) holds a real text field, so the on-screen keyboard opens (it sits at the top because the keyboard covers the bottom of the screen). Enter (or ➕) adds the text to `addTo` and keeps the field open, focused and empty. A refresh never closes the keyboard or loses typed text; text left in the field when the card unfocuses is back when it is focused again. When `addTo` is offline the row says `libre:text is offline` (or `… can't add items now`), keeps the text and adds nothing until it is back. See [below](#todo-cards) |
| `table` | a list of objects, or `{items: [...], ...}` | `columns: ["key" | {key, label, type, strong, nowrap, ellipsis, drop}]` (dotted keys ok; default: every key seen). `type`: `status` (a badge by value, case-insensitive: ✓ for `succeeded` `success` `successful` `passed` `pass` `ok` `done` `true`; ✗ for `failed` `failure` `fail` `error` `errored` `bad` `broken` `false`; ! for `partiallySucceeded` `partial` `warning` `warn` `unstable`; – for `canceled` `cancelled` `skipped` `aborted` `idle`; a spinner for `inProgress` `notStarted` `running` `queued` `pending` `started` `waiting` `cancelling` `postponed` or empty (one turn per `--spin-duration`, default 2s); a pulsing two-squares mark (`--pulse-duration`) for work running elsewhere, in the background: `background` `backgrounded` `delegated` `subagents`; a calm ASCII `>_` in the accent colour while a shell command runs: `shell` `background-shell`; the same `>_` in white on red when one is probably stuck: `stuck` `shell-stuck` `hung`; a small horizontal gauge, completely filled (one solid bar in the warn colour inside a text-coloured outline), when something is full, e.g. a Claude session's context: `full` `context-full`; the same gauge outline with a grey fill squeezing to about a third and back (`--pulse-duration`) while it compacts: `compacting` `compact`; ? for anything else), `ago` (ISO time or epoch seconds as `1h13m ago`; the card re-renders each minute), `avatar` (`{name, image?, initials?}` or a name: the image, else coloured initials), `icon` (see below), `action` (a button per row that runs an action for that row; see below), and the units kinds `time`, `date`, `temp`, `speed`, `precip`, `distance` (see below). Typed columns shrink to their content; `label: ""` gives a nameless header. Per column: `strong: true` shows the text bold; `nowrap: true` keeps it on one line (e.g. an issue key never breaks at its dash); `ellipsis: true` keeps it on one line, gives it the width the other columns leave, and trails off with `…` when it doesn't fit (the full text is the tooltip; with an ellipsis column the other columns stay on one line too). `header: false` drops the header row. `empty`: text shown instead of the table when there are no rows (e.g. `No more meetings today`). `sub: "<key>"` shows that key's value as a muted, smaller second line under the cell's own (e.g. a chat's name under its sender; nothing when empty). `lines: n` wraps the cell but cuts it at `n` lines with `…` (the full text is the tooltip), for long text that should neither push other rows away nor shrink to one line. `drop: true` (or a number, a priority; `true` = 1) hides the whole column, header and cells, while the table lacks room: it overflows the card, or an `ellipsis` cell is cut short. Lower numbers go first (equal ones rightmost first), one column at a time until the rest fits; the column comes back when there is room again (re-measured on each render and when the card's width changes). E.g. `{"key": "host", "drop": true}` next to an `ellipsis` name column drops the host before the names get cut. `sort`: display order (see [sorting rows](#sorting-rows)). A table's last row has no bottom rule (the card's edge, or a `stack` divider, ends it) |
| `counters` | anything the `value` templates read | a grid of equal tiles, an icon over a count; they wrap into new rows as the card narrows. `items: [{icon, value, label, when}]`: `icon` is a built-in name (`mail`, `chat`, `bell`, `ticket`, `build`, `calendar`, `alert`, `check`, `star`; generic line icons in the theme's `--accent`) or any text, such as an emoji or a short word; `value` is a template over the card context (`{data, card, source, ui, now}`), e.g. `{{data.mail.count}}`; `label` is the tooltip and accessible name (with the full count) and the tile's `data-key` (default: the item's index); `when` hides the tile when falsy. Or `each`: a dotted path over the card context to a list (e.g. `data.sources`) gives one tile per element instead of `items`, from `tile` (`{icon, value, label, when}`; every string a template, `when` an expression, all with the card context plus `item` (the element) and `index`). The default `tile` reads the [`sources` convention](satellites.md#the-sources-convention): `{"icon": "{{item.icon}}", "value": "{{item.count}}", "label": "{{item.label}}"}`. Each tile's `data-key` is the element's `id`/`key`/index, and a tapped tile's `item` is its element. `labels: true` shows the labels under the counts. `abbreviate` (default `true`: `1234` → `1.2k`, `34567890` → `35M`, up to `T`). `zero`: `dim` (default), `hide` or `show` for counts of 0. Text shows as it is; an empty value shows `–`. Each tile's shape picks its layout: a tall or square tile stacks the icon over the count; a tile at least 3:2 wide puts the icon beside the count, which then fills the tile's height. Counts shrink to fit (then ellipsize), never pushing tiles out of line. A tile is at least `--counter-min` wide (5.5em; set it in the card's `style` to change it). See the example below |
| `stack` | anything holding a list | one section per element of a list, each a header over a child view of that element's data; the number of sections follows the data. `each`: a dotted path over the card context to the list (e.g. `data.sources`). `divider: true` draws a rule between sections. `section`: `header` (a markdown template with the card context plus `item`, the element, and `index`; rendered by the safe markdown renderer), `view` (any view but `stack`: one level of nesting), `data` (a dotted path on the element, `item.items` or `items`; absent: the element itself), `options` (the child view's options, e.g. a table's `columns` and `sort`; its `clock`/`units` override the card's for that section's header and view), `empty` (text shown instead of the child view when its data has no rows; the header still shows). Rows in a section keep their own `data-item`/`data-key`, so the card's `items.on` rules and `items.detail` act on the touched row of that section. See the example below |
| `calendar` | `{days: [{date, items}]}` (the [m365 plugin's calendar shape](satellites.md#outlook-calendar)), or that list of days | a month grid: a weekday header over one row of 7 day cells per week, from the first to the last day in `days`, padded to whole weeks with faint days of the months around (a month takes 4 to 6 rows, a week one; no days: the month of today). Each cell has the day number, then up to `maxPerDay` meeting lines (default 2), each the start time (`start` through the `time` kind, so it follows the `clock` pref; else the `HH:MM` before the dash in the plugin's `time`; none for all-day meetings) and `subject` on one line, trailing off with `…`; more meetings show as `+N` beside the day number. In a cell narrower than 7.5em (a month card on the K88) the time is dropped so the subject keeps the room; the line's tooltip has both (`start`–`end`). The weekday header comes from the `date` kind (`weekday`). Today (the screen's local date) has an accent ring, earlier days are dimmed, and so are ended meetings (`past: true` or `state: "past"`); a meeting with `now: true` is bold. `weekStart`: `mon` (default), `sun`, or any day name. `titles: false` shows each day's meeting count instead of lines, for a small card. Each meeting line carries `data-item`/`data-key` within its day (the cell's `data-scope` is `data.days.<i>.items`), so the card's `items.on` rules see the tapped meeting as `item`. The text scales with the card's width. See [calendar cards](#calendar-cards) |
| `kv` | an object, or `[[k, v], ...]` | `rows` (`[{label, key}]`: only these, in order; `key` is a dotted path such as `teams.count`), `big` (large values: a card of a few headline numbers) |
| `logtail` | a string or a list of lines | `maxLines` (200); sticks to the bottom unless scrolled up |
| `image` | a URL, or `{src, fit}` | `fit` (any CSS object-fit: `cover`, `contain`, `fill`, `none`, `scale-down`; `data.fit` wins; default `contain`), `letterbox` (`black`/`transparent`/`blur`; default: no fill). Not affected by the `photos.*` settings; see [photo fit](#photo-fit) |
| `slideshow` | album items `[{url, ...}]` | `interval` (`20s`, min 1 s), `duration` (crossfade, `1.2s`), `transition` (`fade` or `none`), `fit` (`cover`/`contain`, default: setting `photos.fit`), `letterbox` (`black`/`transparent`/`blur`, default: setting `photos.letterbox`), `order` (`sequential`/`shuffle`/`random`), `caption` (template with `{item, data, card}`) |
| `sparkline` | numbers, or `[{t, v}]` | `showValue` (true), `unit`, `strokeWidth` (2) |
| `html` | an HTML string | shown in a sandboxed iframe (scripts allowed, no network, no access to the app); theme vars are injected into `:root`, and the card's clock and units prefs with `window.units` (see below) |

A table `icon` column shows one of the built-in icons (the `counters` set: `mail`, `chat`,
`bell`, `ticket`, `build`, `calendar`, `alert`, `check`, `star`, plus `circle` (hollow),
`circle-half` and `circle-check` for status categories, and `user`, `users`, `video` and
`hash` for kinds of conversation) per cell value:

- `icons`: `{value: iconName}`, e.g. `{"new": "circle", "indeterminate": "circle-half", "done": "circle-check"}`;
- `colors` (optional): `{value: css colour or var}`, e.g. `{"done": "var(--ok)"}`; the
  default is the text colour;
- `fallback` (optional): an icon name or text for values not in `icons`; without it the
  value itself shows as text. An empty or missing value shows nothing.

The raw value is the icon's tooltip and accessible name. Icon columns shrink to their content.

A table **units** column (`type`: `time`, `date`, `temp`, `speed`, `precip` or `distance`)
shows its value through the [units filters](#templates) under the card's clock and units:

- `from`: the unit the value is in (temp `C`/`F`, speed `kmh`/`mph`/`ms`/`kn`, precip
  `mm`/`in`, distance `km`/`mi`/`m`; default the first);
- `variant`: a form (time `short`/`seconds`, date `long`/`short`/`weekday`, temp `unit`);
- `end: "<key>"`: a second value of that row shown after a dash, `09:00–09:30` (only when
  both parse).

The raw value is the cell's tooltip; an empty value shows nothing, an unparseable one
shows as it is. E.g. `{"key": "start", "type": "time", "end": "end", "nowrap": true}`,
`{"key": "temp", "type": "temp", "from": "F"}`.

An **`html` card's frame** gets the card's clock and units prefs and a small copy of the
formatter, so a page formats like the rest of the screen:

- Elements with `data-time`, `data-date`, `data-temp`, `data-speed`, `data-precip` or
  `data-distance` are filled in (`textContent`). The value is the attribute: an ISO time,
  epoch seconds or `now` for time and date (`now` ticks each minute, or each second with
  `data-variant="seconds"`), a plain number for the rest. `data-from` names the value's
  unit and `data-variant` the form, as for table columns. An unparseable value shows as
  written.
- `window.units.format(kind, value, from, variant)` returns the text; `units.prefs` is
  `{clock, units}`; `units.fill()` fills again after a script adds elements.
- A change of the prefs (the settings or the card's own) reloads the frame.

```html
<div>Now <b data-time="now"></b>, <span data-temp="52" data-from="F"></span>,
wind <span data-speed="4.2" data-from="ms"></span></div>
<script>document.title = units.format('precip', 2.5) + ' · ' + units.prefs.units;</script>
```

A table `action` column puts a small button in every row:
`{"type": "action", "icon": "check", "label": "Mark read", "do": <action>}`.

- `icon`: any icon name above (default `check`); `label` is the button's tooltip and
  accessible name, and the column's header cell stays blank.
- A **tap** on the button runs `do` with that row's context (`item`, the card, its source:
  the same context the card's `items.on` rules get, inside a `stack` section too) **instead
  of** the row's own rules. A tap anywhere else on the row is unchanged. A long-press or
  swipe on the button is the row's, as before.
- While it runs, the row is dimmed. After a success it stays dimmed until new data
  re-renders the table (a source action refreshes its source, so a marked-read row
  usually just leaves); after a failure the error toasts and the row is undimmed. A list
  of actions stops at the first failure.
- `do` comes from the card, so it can't run `js` actions.

An Unread card for any source following the
[`sources` convention](satellites.md#the-sources-convention) (here the `m365-unread`
plugin with `what: all`): compact, one tile per source; focused, one section per source,
`Chats ∙ 3` over a headerless table of time, kind, sender (with the chat or subject under
it) and up to three lines of the message, newest first, with a rule between sections. A
tap on a row opens its link, and its left-most ✓ marks it read (the `m365-unread` plugin's
[`mark-read` action](satellites.md#plugin-actions), which its source declares, below). A
plugin that adds a source adds a tile and a section with no change here.

```json
{"id": "m365", "source": "m365", "title": "Unread",
 "view": "counters", "options": {"each": "data.sources"},
 "focused": {"view": "stack", "options": {
   "each": "data.sources", "divider": true,
   "section": {
     "header": "**{{item.label}}** ∙ {{item.count}}",
     "view": "table", "data": "item.items", "empty": "Nothing unread",
     "options": {"header": false, "sort": {"by": "at", "desc": true, "as": "time"},
       "columns": [
         {"type": "action", "icon": "check", "label": "Mark read",
          "do": {"action": "mark-read", "args": {"id": "{{item.id}}", "kind": "{{item.kind}}"}}},
         {"key": "at", "type": "ago", "nowrap": true},
         {"key": "kind", "type": "icon", "fallback": "chat",
          "icons": {"oneOnOne": "user", "group": "users", "meeting": "video",
                    "channel": "hash", "email": "mail"}},
         {"key": "from", "strong": true, "sub": "context"},
         {"key": "text", "lines": 3}]}}}},
 "items": {"on": [{"gesture": "tap", "when": "card.focused", "do": {"open": "{{item.url}}"}}]}}
```

For the ✓, the `m365` source declares the action, on the satellite's copy and the home
copy alike: `"actions": {"mark-read": {"plugin": "mark-read"}}`. No `"refresh"` is needed
in `do`: the server refreshes the source after the action.

The same counters with fixed tiles, against the plugin's older per-channel keys:

```json
"options": {"items": [
  {"icon": "chat", "value": "{{data.teams.count}}", "label": "Teams"},
  {"icon": "mail", "value": "{{data.mail.count}}", "label": "Outlook"}]}
```

Tiles carry `data-item` (the index in `items`, or in the `each` list) and `data-key`, like list rows, so
`items.on` gesture rules and update cues can target a tile. A gesture's `item` is
`{index}`, or the source value's row at that index when the value is a list or has
`items`; with `each`, it is the tile's element of that list.

#### Todo cards

```json
{"id": "todo", "source": "todo-main", "view": "todo", "title": "Todo",
 "chips": [{"text": "{{data.open}}"}]}
```

The view's own row rules are defaults: they come before the card's `items.on` in the
row tier, so a card rule for the same gesture wins (the last match wins). They are:

```json
[{"gesture": "tap", "when": "card.focused && item && !item.offline",
  "do": {"action": "toggle", "args": {"provider": "{{item.provider}}", "id": "{{item.id}}"}}},
 {"gesture": "longpress", "when": "card.focused && item", "do": {"menu": "todo-item"}}]
```

For example, to open an item's link on a tap instead (a plugin provider's items with a
`url`), give the card `"items": {"on": [{"gesture": "tap", "when": "card.focused &&
item.url", "do": {"open": "{{item.url}}"}}]}`; rows without a `url` still toggle. The ➕
row runs `{"action": "add", "args": {"text": "{{input}}"}}` with the typed text as
`input` (so a `{{…}}` typed in it is added as typed). A tap flips the row at once; the
cascade, the new order and the counts arrive with the refresh that follows the action.

#### Calendar cards

Three cards for the m365 plugin's [Outlook calendar](satellites.md#outlook-calendar)
(`what: calendar`), one per `range`.

**Day** (`"range": "day", "past": "hide"`): a headerless table of the meetings still to
come today, the one in progress marked with a half-filled circle in the accent colour
(the others are hollow), the time, the subject (cut short with `…`) and a camera for an
online meeting or two people for an in-person one. A tap on the card focuses it; once
focused, a tap on a meeting opens its details under it: a **Join** (Teams) or **Open in
Outlook** link, the time and place, the organizer, the invitees with their answers, then
the agenda notes. A long-press on a meeting (focused) opens it directly.

```json
{"id": "today", "source": "calendar", "title": "Today ∙ {{data.count}}", "view": "table",
 "options": {"header": false, "empty": "No more meetings today",
   "columns": [
     {"key": "state", "type": "icon", "label": "",
      "icons": {"now": "circle-half", "upcoming": "circle", "past": "circle-check"},
      "colors": {"now": "var(--accent)", "upcoming": "var(--muted)", "past": "var(--muted)"}},
     {"key": "start", "type": "time", "end": "end", "nowrap": true},
     {"key": "subject", "strong": true, "ellipsis": true},
     {"key": "online", "type": "icon", "label": "", "icons": {"true": "video", "false": "users"}}]},
 "items": {
   "detail": "[{{item.url_label}}]({{item.url}}) ∙ {{item.start|time}}–{{item.end|time}} ∙ {{item.where|default:'no location'}}  \n**Organizer:** {{item.organizer.name}} ∙ {{item.organizer.email}}  \n**Invitees ({{item.attendees|count}}):**  \n{{item.attendees_text|default:'none'|breaks}}\n\n{{item.notes|breaks}}",
   "on": [{"gesture": "tap", "when": "card.focused", "do": "expand"},
          {"gesture": "longpress", "when": "card.focused", "do": {"open": "{{item.url}}"}}]}}
```

The two trailing spaces end a markdown line (a hard break); `breaks` does the same for
each line of the invitees and the notes. With `previews: false` on the source there are
no notes, and the detail ends after the invitees. The times go through the `time` kind,
so they follow the `clock` setting; the plugin's preformatted `time` (`09:00–09:30`,
always 24-hour) still works as a plain column for older homes.

**Week** (`"range": "week"`): one section per day, Monday to Sunday, empty days
included, each a table of that day's meetings. The same `items` give it the same
details (a `stack` passes them to its tables).

```json
{"id": "week", "source": "calendar-week", "title": "This week ∙ {{data.count}}", "view": "stack",
 "options": {"each": "data.days",
   "section": {"header": "**{{item.date|date}}** ∙ {{item.count}}",
     "view": "table", "data": "item.items", "empty": "No meetings",
     "options": {"header": false, "columns": [
       {"key": "start", "type": "time", "end": "end", "nowrap": true}, {"key": "subject", "strong": true, "ellipsis": true}]}}},
 "items": {"detail": "…as the day card…", "on": ["…as the day card…"]}}
```

**Month** (`"range": "month"`): the `calendar` view, two meetings per day and `+N`. Row
details don't apply here (a month cell is too small to hold them; the view renders no
`items.detail`), so a focused tap on a meeting opens it.

```json
{"id": "month", "source": "calendar-month", "title": "This month ∙ {{data.count}}",
 "view": "calendar", "options": {"maxPerDay": 2},
 "items": {"on": [{"gesture": "tap", "when": "card.focused", "do": {"open": "{{item.url}}"}}]}}
```

Each card needs its own source (the plugin's options differ per range). With
`"past": "show"`, the day table also lists earlier meetings with a ✓ circle.

#### Sorting rows

`table` and `list` cards take `options.sort`; the [`merge`](#kinds) source takes `sort`.
Both use the same rules ([`spec/sort.md`](../spec/sort.md)):

- `sort` is one key, `{"by": "<dotted key>", "desc": false, "as": "time"}`, or a list of
  keys. `desc` and `as` are optional. With a list, each later key breaks ties left by the
  ones before it; rows that tie on every key keep their source order.
- Per key, numbers come before strings (strings compare by code point, so `"B"` sorts
  before `"a"` and `"10"` before `"9"`). Rows where the key is missing, `null`, a
  boolean, an object or a list go last, whatever `desc` says.
- `"as": "time"` reads the values as instants: ISO-8601 strings (`2026-12-06T15:59:42-05:00`,
  `2026-12-06T22:31:08.308Z`; the offset is required, and is never guessed) or epoch seconds.
  Use it for timestamps that may carry different UTC offsets, which don't sort correctly
  as plain strings. Values that don't parse go last.
- Dotted keys go through objects only (not list indexes).

In a view, only the display order changes. Each row keeps its identity: `data-item` is
still its index in the source value and `data-key` its own `id`/`key`/index, so gestures,
`expand` and update cues act on the row that was touched. A malformed `options.sort` is
ignored (source order); in a merge, it is a config error.

Newest first, with sessions that need you on top:

```json
"options": {"columns": ["name", {"key": "since", "type": "ago"}],
            "sort": [{"by": "needs_you", "desc": true},
                     {"by": "since", "desc": true, "as": "time"}]}
```

### Photo fit

The `slideshow` and `image` views share how a picture fits its card. The settings
`photos.fit` and `photos.letterbox` set it for every **slideshow** (Settings → Photos);
a slideshow's own `options.fit` / `options.letterbox` override them for that card.

The `image` view is also used for charts and diagrams, where cropping is wrong, so it
ignores those settings: it uses only its own `options.fit` (default `contain`, as in v0)
and `options.letterbox` (default: no fill, as in v0).

- `fit: "cover"` (Fill, the slideshow default): the photo fills the card and is cropped to its shape.
- `fit: "contain"` (Fit): the whole photo shows; a portrait photo in a landscape card (or
  the other way round) leaves empty space, filled by `letterbox`:
  - `black` (the slideshow default);
  - `transparent` (See-through): the card's own background shows. A glass card stays
    glass (its backdrop blur then re-runs during crossfades, so it costs more on slow
    devices); on a `bare` dashboard, the dashboard background shows;
  - `blur` (Blurred copy): the same photo's thumbnail (`?size=thumb`; for an `image`
    URL outside the albums, the URL itself) stretched to cover the card, blurred by the
    theme variable `--letterbox-blur` (default `24px`) and dimmed. It crossfades with its
    photo; its blur is painted once per photo, not every frame.

`letterbox` does nothing with `cover` (or the image view's `fill`), which leave no
empty space.

```json
{"id": "frame", "view": "slideshow", "source": "photos",
 "options": {"fit": "contain", "letterbox": "blur"}}
```

Rows of `list` and `table` carry their index, so gesture rules see the tapped element
as `item` (the element of `data`; a string element becomes `{text, index}`).

## Dashboards

```json
{"id": "main", "cards": ["photos", "btc", "todo"], "theme": "midnight",
 "layouts": {
   "landscape": {"grid": [4, 3], "place": {"photos": [0, 0, 2, 2], "btc": [2, 0, 1, 1], "todo": [2, 1, 1, 2]}},
   "portrait":  {"grid": [2, 6], "place": {"photos": [0, 0, 2, 2], "btc": [0, 2, 1, 1], "todo": [1, 2, 1, 2]}}}}
```

- `cards`: the card ids, in order.
- `layouts.<landscape|portrait>`: `grid` = `[cols, rows]`; `place.<card>` =
  `[col, row, colspan, rowspan]`, counted from 0, inside the grid. A card listed in
  `cards` but not placed is not shown in that orientation.
  The theme's `--gap` is the space between cards (each card's margin is half of it),
  not between grid tracks, so the tracks always fill the screen and a fine grid such as
  `[32, 128]` works: a card's size depends on its span, not on how many tracks there are.
- **Autoflow**: with no layout for the current orientation, cards flow in order with
  spans from their `size`.
- `bare: true`: no card frames (titles, chips), e.g. a full-screen photo dashboard.
- `theme`: a theme id that overrides `settings.theme` for this dashboard.
- `title`: the name shown in the menu and in the switch toast (default: the id).

**Editing layouts on screen** (no JSON needed). Long-press a card, or open the drawer →
**Edit layout**. Edit mode frames the selected card (drag its edges to resize, hold ✥ to
move) and shows a toolbar for the dashboard, at the bottom of the screen. It goes to the
top when the selected card reaches under it, or, with no card selected, when fewer cards
are under the top; a tap on its empty strip flips it.

| button | what it does |
|---|---|
| **Cards *n*** | the tray: the dashboard's `cards` with no place in this orientation (it opens by itself when there are any). Tap one to put it at the first free spot, row by row, at its natural size (its `size` in autoflow cells, converted to this grid's tracks; when nothing that big is free, the largest size that fits), or drag it onto the grid (it is centred on the finger; a dashed outline shows where it lands; a drop on a card is refused, a drop back on the toolbar cancels). When the tray is longer than the screen allows, a quick vertical swipe scrolls it; drag sideways, or hold the card a moment first. The placed card is then selected. Under **Missing** the tray lists places nothing draws: an id that is not in `cards`, or a card that was deleted. They still take room, so each has a **Remove**. |
| **Grid *c*×*r*** | column and row steppers. Every card keeps its cells: new columns and rows are added at the right and bottom (so the existing ones get narrower or shorter), and a shrink that would cut a card (a Missing place too) is refused with a toast naming it. |
| **Remove** | takes the selected card off this layout: its `place` is deleted, it stays in `cards`, and it is back in the tray. |
| **Auto…** | asks first (in the page), then deletes `layouts.<orientation>`: the cards flow automatically and edit mode ends. Undo it with Settings → System → Recent changes → **Undo newest change** (or `deckwall config undo`), which works while it is still the newest change. |
| **Create layout** | (on an autoflow dashboard, instead of Auto…) saves the layout edit mode made from the cards on screen. Without it, the first move or resize saves it. |
| **Done** | leaves edit mode. A tap on empty space does too; a tap on another card selects it (a tap on the selected one does nothing). |

Every change is saved at once (`PUT /api/config/dashboards/<id>`), one save at a time. Each
save replaces only this orientation's layout in the dashboard as the screen last received
it, so a change made meanwhile elsewhere (its cards, the other orientation's layout) is
kept. A failed save goes back to the last layout the server took, drops the changes made
on top of it, and is toasted. A card's place that can't be drawn (outside the grid) counts
as no place, so the card is in the tray. A card removed from `cards` while editing keeps
its place (under Missing); added back, it gets that place again if it is still free.

Which dashboard shows: `settings.dashboard` (a rule spec, resolved on the server), unless
a manual choice (menu, swipe, `deckwall screen --dashboard`) is being held
(`settings.screen.manualHold`, default 30 min; `auto` ends it). Two-finger swipes cycle
dashboards in id order (`claude` excluded); a toast names the new one
(`settings.screen.dashboardSwitchToast`).

## Themes

Four built-in presets ship in `app/themes/*.json`:

| id | look |
|---|---|
| `midnight` | dark, solid cards (the default) |
| `daylight` | light, solid cards |
| `glass` | frosted glass cards over a colour-gradient background |
| `contrast` | high contrast, outlined cards |

They are read-only: `GET /api/config` lists them under `themes` with `"builtin": true`,
and a `PUT` or `DELETE` of a built-in id answers **409** ("save a copy"). In `/settings`
→ Appearance, "Edit a copy" duplicates a preset into a new user theme.

A user theme is `config/themes/<id>.json`:

```json
{"id": "sunset", "label": "Sunset",
 "vars": {"--bg": "#2a1a1f", "--accent": "#f08a5d", "--card-bg": "#3a2530", "--card-style": "tonal"},
 "css": ".card-title { letter-spacing: .05em }"}
```

**Overlays.** A user file with a preset's id (e.g. `themes/midnight.json`) doesn't replace
the preset; it overlays it: its `vars` win over the preset's (unlisted variables keep the
preset's values), its `css` is appended after the preset's, and its other keys (`label`,
`preview`) replace the preset's. The merged theme is served with `"builtin": false`,
`"base": "<preset id>"` and `"preset"` (the bare built-in, so an editor can save only
your changes). An overlay can be edited and deleted like any user theme; deleting it
brings the preset back. This is also what happens to v0 data dirs that still have
`themes/midnight.json` / `daylight.json`: they keep the preset's newer variables. For
example, this file only changes Midnight's accent and card colour:

```json
{"id": "midnight", "vars": {"--accent": "#ffb454", "--card-bg": "#1d2433"}}
```

`vars` keys must start with `--`; `css` is extra CSS added to the page; `preview`
(`{bg, card, accent}`) colours the picker tile. The theme shown is `dashboard.theme`,
else `settings.theme` (a rule spec), else `midnight`. Saving a theme pushes it live to
every screen.

**Variables.** Every variable, with its label, type and default, is in the
[registry](#registry) (`spec/registry.json`); the theme editor shows them grouped. The
main ones:

| group | variables |
|---|---|
| Background | `--bg`, `--bg-image` (`url(...)`, a gradient or `none`), `--bg-size` (`cover`/`contain`/`auto`), `--bg-repeat`, `--bg-position`, `--bg-dim` (0–1), `--bg-blur`, `--letterbox-blur` (photo cards' [blurred letterbox](#photo-fit)) |
| Cards | `--card-style` (`solid`, `tonal`, `outlined`, `glass`), `--card-bg`, `--card-fg`, `--chip-bg`, `--shadow`, `--surface-1..3`, `--outline` |
| Text & fonts | `--fg`, `--muted`, `--font`, `--font-mono`, `--font-size-body/display/title/label`, `--title-size`, `--chip-size` |
| Accent & status | `--accent`, `--ok`, `--warn`, `--bad`, `--cue-tint` (the [update cue](#update-cues) wash) |
| Shape & spacing | `--card-radius`, `--card-pad`, `--gap`, `--fade-size` (the overflow fade, below), `--radius-s/m/l`, `--elevation-1..3`, `--auto-cols`, `--auto-row` |
| Motion | `--transition`, `--motion-fast/medium/slow`, `--ease` (motion is off under `prefers-reduced-motion`), `--cue-fade` (fallback fade time of a cue highlight; each cue sets its own `for`) |
| Glass | `--glass-blur` (`0px` turns the blur off, for slow devices), `--glass-tint`, `--glass-border` |

The background image sits in its own fixed layer, so `--bg-blur` never re-blurs the
cards. Glass cards need `backdrop-filter`; without it they fall back to solid.

**Overflow fade.** When a card's content goes past its bottom edge, the
bottom `--fade-size` (default `2em`) of the card body fades out, so it's clear there is more
to scroll; the fade goes once it is scrolled to the end, and cards whose content fits are
unchanged. A `logtail` card fades its own scrolling text the same way. It is a mask, so it
works on every card style, glass included. `0` turns it off; set it in a theme's `vars` or
in one card's `style`.

**`--card-style` is read from `:root` only.** Set it in `vars` (theme-wide) or in a
card's `style` (one card). A `--card-style` inside a selector in the theme's `css`
(e.g. `.card[data-card="x"] { --card-style: glass }`) is not seen: the UI reads the
resolved value once per theme change from `:root` and sets `data-card-style` on each
card from it.

## Rules and `when`

A **value rule spec** is a value or a list; each element is a plain value, or an object
with an optional `when` and either `value` or other keys (the object minus `when`). The
**last** matching element wins:

```json
"theme": ["midnight", {"when": "time.hour in 7..18", "value": "daylight"}]
```

A **merge rule spec** (card/chip `style`, `menuIcon.style`, `chrome.*`) merges every
matching object in order:

```json
"style": [{"opacity": "0.15"}, {"when": "ui.menu-icon.hot", "opacity": "0.9"}]
```

`when` uses the expression language in [`spec/expr.md`](../spec/expr.md):
`== != < <= > >= =~ !~ in, not in, && || !`, ranges `a..b`, lists, strings; missing paths
are `null`, never errors. A bad expression never matches (and is logged once).

**Context keys, both sides:**

| key | |
|---|---|
| `time.hour`, `time.minute`, `time.dow` (0 = Sunday), `time.weekday` (Mon–Fri), `time.date` (`YYYY-MM-DD`) | local time of the server / browser |
| `orientation` | `landscape` / `portrait` (from the screen's last report) |
| `screen.dashboard`, `screen.manual`, `screen.focus`, `screen.show`, `screen.toast`, `screen.claude`, `screen.on` | screen state |
| `dashboard.id` | the current dashboard |
| `settings.clock`, `settings.units` | the system's clock (`24h`/`12h`) and units (`metric`/`imperial`); no other settings are in the context |
| `battery`, `charging`, `online` | the screen's last client report (null when unknown) |
| `node.<name>.online` | paired satellites |

**Server side** (`settings.dashboard`, `settings.sourceEvery`, source `every`): the keys
above, with `ui` = `{}`.

**Client side** (theme, card `style`/`visible`/`showTitle`/`chips`, chrome styles, gesture rules):
the keys above plus

| key | |
|---|---|
| `ui.focused` | a card is focused |
| `ui.focus` | the locally focused card id |
| `ui.menu-icon.hot` | true briefly after any touch |
| `ui.<anything>` | keys set by `set` / `toggle` actions |
| `card.id`, `card.focused` | in a card's context |
| `prefs.clock`, `prefs.units` | in a card's context: its own `options.clock`/`units` over the settings |
| `data` | the card's source value |
| `source.id`, `source.state`, `source.error`, `source.at` | the card's source status |
| `item` | the tapped list/table element (gestures) |
| `gesture.type`, `gesture.dir`, `gesture.zones` | in gesture rules (also `gesture.x`, `gesture.y`: the start point; `gesture.cx`, `gesture.cy`: where the finger is when it is recognised; `gesture.held`: a long-press whose finger is still down) |

**Webhook and event filters** (`webhooks.when`, `/api/events?when=`): the event itself
(`type`, `id`, `at` and its fields).

## Gestures and actions

A gesture rule: `{"gesture": G, "when": EXPR, "do": ACTION}`. `G` is `"tap"`,
`"longpress"`, `"swipe"` (add `"fingers": 2` in the object form for a two-finger swipe; rules without `fingers` match one finger), `"circle"` (one finger draws a circle anywhere; a glitter trail follows once the stroke curves; `gesture.dir` is `cw`/`ccw`), or `{type, dir?, zone?}` (`dir`: `left|right|up|down`).
A tap on a table `action` column's button runs that column's `do` and nothing else. Otherwise, gestures bubble like DOM events, innermost first: the touched row's rules (its view's default row rules, which only the [`todo` view](#todo-cards) has, then the card's `items.on`; only when the finger landed on a row), then the card's `on` rules, then `settings.gestures`. The first tier with a matching rule wins; within a tier the last match wins. Exception: a gesture that starts in an edge zone tries the `settings.gestures` rules aimed at an edge zone first, so the edge Back gesture works over any card or row. Only `settings.gestures` rules may run `js` actions.

`gesture.zones` (also matched by `zone`): `left-edge`, `right-edge`, `top-edge`,
`bottom-edge` (24 px), `left-third`, `center-third`, `right-third`, the corners of the card under the finger `card-tl`, `card-tr`, `card-bl`, `card-br` (64 px; e.g. make a corner chip tappable), screen corners `tl`, `tr`,
`bl`, `br` (64 px), and `card` or `empty`. Zones are judged where the finger landed.
Thresholds: `settings.longPressMs`, `settings.swipeMinPx`; a swipe must finish in 600 ms.

```json
{"gesture": {"type": "swipe", "dir": "up", "zone": "bottom-edge"}, "do": {"menu": "global"}}
```

**Default rules** (`settings.gestures`; replacing the list replaces all of them):

| gesture | when | does |
|---|---|---|
| long-press | not on a card | open the drawer (`{"menu": "global"}`) |
| two-finger swipe left / right | nothing focused | next / previous dashboard |
| swipe right from the left edge | nothing focused | open the drawer |
| swipe right from the left edge | a card is focused | `unfocus` (Back) |
| swipe left from the right edge | a card is focused | `unfocus` (Back) |
| swipe left from the right edge | nothing focused | open the drawer |
| circle | anywhere | open the drawer |
| tap | on an unfocused card | `focus` |
| long-press | on a card | layout edit mode (`{"edit": "card"}`); keep the finger down and drag to move the card; its ⋯ opens the card's sheet |
| tap | a card is focused, tap elsewhere | `unfocus` |

A focused card (zoom mode) keeps at least `settings.focus.margin` px (min 48) clear all
round, over a dimmed backdrop, so a tap outside always has somewhere to land. Android
Back closes an open drawer or sheet, else unfocuses.

**The drawer** (from the left) lists the dashboards (the current one highlighted), a
theme quick-pick, Photo frame (a `bare` dashboard, when there is one), Edit layout
(unless `layoutEdit.enabled` is false), Settings, Albums, Refresh and the paired nodes'
status. **The card sheet** (from the bottom) has
Refresh, Focus, "Hide until tomorrow" (sets `ui.hidden.<card>` until local midnight; the
card's view stops meanwhile) and "Edit card" (`/settings#cards/<id>`).

**Actions** (`do`): a string, an object, or a list run in order.

| action | effect |
|---|---|
| `"focus"` / `"unfocus"` | focus the context card (zoom or fullscreen, `settings.focus.mode`) / unfocus |
| `"refresh"` | re-run the card's source now |
| `"reload"` | reload the page |
| `"dismiss-show"` | dismiss the active show overlay |
| `"expand"` | from a row (`items.on`): show / hide the card's `items.detail` under that row (below) |
| `{"menu": "global" \| ID}` | open the drawer, or the [menu](#menus) `ID` in the bottom sheet (`card` is the card sheet) |
| `{"edit": "card"}` | layout edit mode for the context card (the default long-press): drag its edges to resize, hold and drag ✥ to move (onto a card: `settings.layoutEdit.collision`); from a long-press, dragging on without lifting the finger moves the card directly (edit mode stays open after the drop), ⋯ opens its sheet, a tap on another card selects it, a tap on empty space, **Done** (or rotating the screen, or another dashboard showing) ends it; each change saves the dashboard's layout for the current orientation (an autoflow dashboard gets one from the screen). The toolbar places, removes and resizes: see [Dashboards](#dashboards) |
| `{"edit": "layout"}` | layout edit mode for the shown dashboard with no card selected (the drawer's **Edit layout**) |
| `{"theme": ID}` | apply a theme: sets `settings.theme` to `ID` (`PATCH /api/config/settings`), so every screen follows; an unknown id toasts an error |
| `{"dashboard": ID \| "next" \| "prev" \| "auto"}` | switch dashboards (`auto`: back to the rules) |
| `{"action": NAME, "args": {...}, "toast": TEXT}` | invoke the card source's action; `args` are templates; `toast` (optional template) is shown only when the action succeeded (a failure toasts its error) |
| `{"open": URL, "in": TARGET}` | open an http(s) URL (template). Same-origin pages open in this window. Others go to `in` (template; default `settings.links.openIn`): `"local"` shows them in a full-screen viewer on this screen (✕ to close, Back closes it too; its bar has "Send to <node>" for each online paired node and "Open in browser"); a paired node's name sends them to that node's desktop browser (`POST /api/open`) and toasts `Sent to <node>`; if that fails it toasts the error and shows the page in the local viewer instead. A non-string `links.openIn` counts as `"local"`. On a home node, sending to a node (or opening on the home's own desktop) needs the kiosk on the same device or a login; see [satellites](satellites.md#opening-links-on-a-satellite) |
| `{"set": {"key": value}, "for": "5s"}` | set `ui.key` (optionally reverting after `for`) |
| `{"toggle": "key"}` | flip `ui.key` |
| `{"input": LABEL, "then": ACTION}` | ask for a line of text, then run `then` with it (below) |
| `{"toast": TEXT}` | show a toast (template) |
| `{"js": CODE}` | run JS with `app` (`get`, `set`, `run`, `api`) and `ctx`; **only from `settings.gestures`**, never from cards |

**Asking for text.** `{"input": LABEL | {"label", "placeholder"?, "value"?}, "then":
ACTION}` opens the bottom sheet with `LABEL` as its question, a real text field (focused,
so the on-screen keyboard opens), Cancel and OK. OK or Enter runs `then` with the context
plus **`input`**, the typed text trimmed, so `then`'s templates use `{{input}}`. Cancel,
Back, a tap outside the sheet, or empty text runs nothing. `label`, `placeholder` and
`value` (the field's starting text) are templates over the context. `then` is any action
(an `action` to send the text to the card's source, an `open`, a list…); it comes from
the same rule, so a card's `input` can't run `js` either. The text is passed as data:
anything typed, `{{…}}` included, reaches `then` as typed, and is only rendered where
`then` puts `{{input}}`. In a URL, encode it:

```json
{"gesture": "longpress", "when": "card.focused",
 "do": {"input": {"label": "Search Jira for…", "placeholder": "words"},
        "then": {"open": "https://jira.example/issues/?jql=text~%22{{input|urlencode}}%22"}}}
```

Links inside cards only open (through `open`, so they follow `settings.links.openIn`)
when the card is focused. Sites that refuse to be framed show blank in the viewer; use
its "Open in browser" or "Send to" buttons.

**Row details.** A list or table card with `items.detail` (a markdown template rendered
with `{item, data, card}`) shows it under each expanded row: in a list inside the row,
in a table as a full-width row after it. `expand` toggles the touched row; rows are told
apart by their `id`, else `key`, else position (`data-key`). One row is open at a time
(opening another closes it) unless `items.expandMany` is `true`. The open rows live in
`ui.expanded.<card>` and collapse when the card is unfocused. For example, the failure
behind a red ADO build, once the card is focused:

```json
"items": {
  "detail": "**{{item.failure.stage}}**\n\n{{item.failure.text}}",
  "on": [{"gesture": "tap", "when": "card.focused && item.failure", "do": "expand"}]
}
```

## Settings

`config/settings.json`; every key is optional. Unknown keys produce warnings. A `null`
where the default is an object means "use the default".

| key | default | |
|---|---|---|
| `dashboard` | `"main"` | rule spec (server) |
| `theme` | `"midnight"` | rule spec (client) |
| `sourceEvery` | `[]` | rule spec; when it yields a duration, it overrides every source's `every` (e.g. slow down while the screen is off) |
| `sourceTimeout` | `"20s"` | |
| `longPressMs` | `600` | |
| `clock` | `"24h"` | `24h` (`19:24`) or `12h` (`7:24 PM`): how every built-in surface shows times (clock cards, calendar times, table `time` columns, `\|time` and format-less `\|strftime`, html cards' `data-time`). An explicit strftime format is kept. A card's `options.clock` overrides it. Not on a satellite's settings page (satellites keep the defaults; see [templates](#templates)) |
| `units` | `"metric"` | `metric` (°C, km/h, mm, km) or `imperial` (°F, mph, in, mi): temperatures, speeds, rain and distances (`\|temp` and the others, table columns, html cards' `data-*`). A card's `options.units` overrides it. Not on a satellite's settings page |
| `swipeMinPx` | `60` | |
| `focus.mode` | `"zoom"` | `zoom` or `fullscreen` |
| `focus.margin` | `48` | px kept clear around a zoomed card (values under 48 count as 48) |
| `menuIcon.corner` | `"tr"` | `tl tr bl br` |
| `menuIcon.style` | faint, bright when `ui.menu-icon.hot` | merge rule spec |
| `chrome.<name>` | `{}` | merge rule spec for UI chrome: `menu-icon`, `drawer`, `sheet`, `scrim`, `show`, `countdown`, `show-close`, `toasts`, `toast`, `banner` (v0's `menu` is now the drawer and sheet) |
| `gestures` | see [defaults](#gestures-and-actions) | global gesture rules |
| `screen.manualHold` | `"30m"` | how long a manual dashboard choice lasts |
| `layoutEdit.enabled` | `true` | layout edit mode (long-press, the drawer's Edit layout) on/off |
| `layoutEdit.collision` | `"swap"` | a card moved onto another: `swap` or `refuse` |
| `screen.dashboardSwitchToast` | `"all"` | toast the dashboard's title on a switch: `all`, `manual` (by hand only) or `off` |
| `screen.dashboardSwitchToastStack` | `false` | `false`: rapid switches update one toast in place; `true`: one toast per switch |
| `screen.dashboardPager` | `true` | a two-finger horizontal drag slides the neighbouring dashboard in, following the fingers, and snaps on release (past a third of the width, or a flick); `false`: two-finger swipes switch at once through the gesture rules |
| `screen.dashboardPagerBlur` | `true` | keep backdrop blur while sliding (`false` if sliding stutters) |
| `screen.dashboardPagerBackground` | `"keep"` | behind the incoming dashboard: `keep` (the wallpaper) or `solid` (the theme's `--bg`) |
| `screen.dashboardPagerSnapMs` | `"220ms"` | the snap / spring-back animation |
| `show.defaultTtl`, `show.history` | `"15m"`, `20` | show overlay lifetime / history length |
| `photos.fit` | `"cover"` | `cover` (fill, cropping) or `contain` (show the whole photo) for slideshow cards (not `image` cards); see [photo fit](#photo-fit) |
| `photos.letterbox` | `"black"` | with `contain`: `black`, `transparent` or `blur` (a blurred copy of the photo) |
| `albums.root`, `albums.cache` | `DIR/albums`, `DIR/cache` | |
| `albums.screenMax`, `albums.thumbMax`, `albums.quality` | `1280`, `320`, `85` | resize limits (px) and JPEG quality |
| `albums.scanEvery` | `"60s"` | album rescan (emits `album.added` / `album.removed`) |
| `auth.sessionDays` | `365` | login session lifetime |
| `node.role`, `node.name` | `"home"`, hostname | `home` or `satellite` |
| `nodes.<name>.url` | | paired satellites (tokens live in secrets); changed only by pairing and unpairing (a settings write that changes it is a 422) |
| `discovery.enabled`, `discovery.port`, `discovery.every` | `true`, `8089`, `"10s"` | UDP LAN discovery |
| `discovery.follow` | `"unreachable"` | when a paired node proves (with its token, without sending it) that it is at a new LAN address, switch its stored URL: `"unreachable"` = only when the stored URL stops answering, `"always"`, or `"off"` (re-pair by hand). See [satellites](satellites.md#moving-to-another-network) |
| `links.openIn` | `"local"` | where external links (`open` actions, links in focused cards) open: `"local"` (`"home"` and this node's own name mean the same) = the viewer on this screen; a paired node's name = that node's desktop browser. An action's `in` overrides it |
| `open.command` | `[]` | how this node opens a link sent to it (`POST /api/open`): an argv list, each `"{url}"` replaced by the link (appended when none has it), e.g. `["/path/to/deckwall/bin/deckwall-browser", "{url}"]` or `["setsid", "-f", "firefox", "{url}"]`; run directly, never through a shell, and waited for (up to 15 s): a non-zero exit fails the request (502 `could not open: <its last stderr line>`, or `exit status N`; `timed out after 15s`), so the command must detach any long-running child itself (a browser that stays open). On Linux, `bin/deckwall-browser` does that and finds the browser you can see. **Never put `{url}` inside a shell string** such as `["sh", "-c", "firefox {url}"]`: the URL would be parsed by the shell. URLs with whitespace, control characters, quotes or backticks are refused (400) before anything runs. `[]` = Python's `webbrowser` (the desktop default). For satellites whose service can't reach the desktop browser; see [satellites](satellites.md#opening-links-on-a-satellite) |
| `server.port`, `server.maxBodyMB`, `server.allowedHosts` | `8088`, `64`, `[]` | extra `Host` names to accept (IPs, `localhost` and the node name always are) |
| `cues.enabled` | `true` | rule spec (client): update cues on or off, e.g. quiet hours: `[true, {"when": "time.hour >= 22 \|\| time.hour < 7", "value": false}]`. While off, changes are still tracked, so nothing is cued later |
| `cues.volume` | `0.6` | update sound volume, 0 (silent) to 1 |
| `cues.cooldown` | `"5s"` | after a cue sound, further sounds within this time are skipped |
| `cues.holdMax` | `"1h"` | how long a held (off-screen) highlight waits for its card to show |
| `update.mode`, `update.every`, `update.prerelease` | `"auto"`, `"6h"`, `false` | self-update from GitHub releases: `auto` installs and restarts (rolling back a crash loop), `notify` only reports, `off` never checks. See [`deploy.md`](deploy.md#auto-update) |
| `todo.providers`, `todo.archiveAfter` | `{}`, `"24h"` | this node's todo providers and when finished items are archived; see [todo lists](#todo-lists). On satellites too |
| `debug.fpsOverlay` | `false` | a small corner readout of the dashboard's frame rate (`requestAnimationFrame` callbacks per second, updated each second). `?fps=1` in the dashboard URL does the same for one page |

Lists replace; objects merge with the defaults. `PATCH /api/config/settings` deep-merges and a
`null` deletes a key (back to the default).

## Todo lists

Each node (home or satellite) has its own **todo providers**: the `todo` settings group
(`/settings` → Todo; a satellite's from the home's settings page, "Editing:" the
satellite). A [`todo` source](#kinds) on the home names them as `<node>:<provider>` and
merges them; a [`todo` card](#views) shows the list.

```json
"todo": {
  "providers": {"text": {"kind": "text", "path": "~/todo.md"}},
  "archiveAfter": "24h"
}
```

| key | default | |
|---|---|---|
| `todo.providers` | `{}` | name → provider config. The name is how sources refer to it (`libre:text`): lower-case letters, digits, `-` and `_`, starting with a letter or digit. `kind` picks the provider: `text` (built in, below) or a plugin provider's `KIND` ([plugins](#plugins)); every other key is that provider's own (the whole entry is the provider's `config`) |
| `todo.archiveAfter` | `"24h"` | how long a finished top-level item (with all its sub-items) stays on the list before it is archived, or just hidden when its provider can't archive. A value that doesn't parse counts as `24h` |

`GET /api/todo/providers` lists a node's providers and what each can do
([api.md](api.md#todo-lists)).

### The `text` provider

`{"kind": "text", "path": "todo.md"}`: a markdown checklist file. `path` is relative to
the data dir unless absolute; `~` expands. A missing file is an empty list; the first
item added creates it. It can add, remove and archive.

```markdown
# Home

- [ ] Move house <!-- id:k3f9 c:2026-12-09T22:00 -->
  - [x] Book van <!-- id:p01x c:2026-12-09T22:01 d:2026-12-10T08:00 -->
  - [ ] Pack books
- [ ] Call the bank
```

- **Items** are lines `- [ ] text` or `* [ ] text`, done with `[x]` (or `[X]`).
  **Two spaces of indentation nest** an item under the item above it (a tab counts as two
  spaces); deeper indentation than one level more still makes a child of the line above.
- **The comment** at the end of a line holds the metadata, invisible when the markdown is
  rendered: `id:` the item's id, `c:` when it was created, `d:` when it was done. Times
  are the server's local time, to the minute (`2026-12-09T22:00`). Other `key:value`
  pairs are kept as they are. Values can't contain spaces.
- **Hand-typed lines** work without a comment. Such a line's id comes from its text
  (`t` + 5 characters of a hash; `-2`, `-3`… for repeats in one file), and the comment
  is added the next time deckwall writes the file. Until then, changing the line's text
  by hand changes its id, so a card still showing the old text gets `item not found
  (the list changed); refreshing` and refreshes. Two lines with the same `id:` (a copied
  line) keep it on the first; the other is treated as hand-typed (an id from its text,
  written into its comment on the next write).
  New items get a random 4-character id.
- **Every write** re-reads the file, changes it, writes every checklist line with its
  comment, and replaces the file atomically (a temporary file renamed over it; through a
  symlink, its target; the file's mode is kept). All other lines (headings, notes, blank
  lines), the line endings and a BOM are kept byte for byte. New top-level items go after
  the last checklist line (or at the end of the file), sub-items after their parent's
  last descendant, indented two spaces more, with the parent's bullet.
- **Fenced code blocks** (lines starting with ` ``` ` or `~~~`, indentation allowed) are
  skipped: a checklist line inside one is not an item. **An unclosed fence hides every
  checklist line after it** from the list; the lines stay in the file, untouched. Close
  the fence and they come back.
- **Archive:** finished trees are appended to `<name>.done.md` beside the file (for
  `todo.md`, `todo.done.md`; beside a symlink's target), with their comments, then
  removed from the file. Lines already in the archive aren't appended twice.
- The file is shared safely with a `file` source's `checklist.*` actions on the same
  file in the same server (one lock).

### The rules every provider gets

These run once, in the server, for every provider (a plugin provider gets them too):

- **Cascade** (within one provider): checking an item checks all its sub-items; checking
  the last open sub-item checks its parent, and so on upwards; unchecking an item
  unchecks every item above it. **Unchecking a parent leaves its sub-items as they
  are**: tap it again to check them all.
- **A parent whose sub-items are all done is done**, also when they were checked outside
  deckwall (the file edited by hand or by another tool): the next read marks it done,
  bottom-up through nested items, with `d:` set to its newest sub-item's `d:` (the read
  time when none has one), so its archive timer counts from that sub-item. The `text`
  provider writes that `[x]` and `d:` into the file; a plugin provider without
  `complete_parents` shows the parent done without storing it. The reverse doesn't
  happen on read: **a done parent with an open sub-item stays as it is**.
- **Progress:** an item with sub-items carries `progress` (`1/2` on the card), counting
  its direct sub-items.
- **Archive:** a top-level item and all its sub-items, all done, whose most recent `d:`
  is at least `archiveAfter` old, is archived the next time the list is read (every poll
  of a `todo` source that is in use; no separate timer). A done item without `d:` (one
  checked by hand) gets `d:` set to the time deckwall first reads it, so its timer starts
  then; that, completing parents (above) and archiving are the only writes a read makes. A provider that can't
  archive just stops showing the tree after `archiveAfter`.
- **Order:** see the [`todo` source](#kinds).

### Known behaviours

- **An editor holding an old copy can overwrite the card's changes.** deckwall re-reads
  the file before every write, but an editor that loaded the file earlier and saves later
  writes its own copy over deckwall's (no locking protocol exists that editors honour).
  Reload the file in the editor before editing it if the card was used meanwhile.
- **Unchecking a parent leaves its sub-items checked** (above).
- **A parent checked by hand stays checked when a sub-item is open** (one added or
  reopened later, or never checked): on read deckwall can't tell which side changed, so
  it changes neither. Only the other direction (all sub-items done → parent done) is
  applied on read.
- **The count may lag a moment.** A tap flips only the tapped row at once; the cascade,
  the new order, the parent's `1/2` and chips such as `{{data.open}}` follow with the
  refresh after the action.
- **Remote add, remove and toggle need the kiosk or a login** (or an API token): on a
  home node, an action on a satellite's provider from any other browser needs a login,
  even without a PIN ([the `todo` source](#kinds)).
- An older satellite has no todo routes: its providers show the error `node libre
  doesn't support todo (update it)` until it updates.

## Registry

`spec/registry.json` is the single source of truth for every theme variable and every
setting: its label, group, type, level (`basic` or `advanced`), default and help text.
The settings page and the theme editor are generated from it (basic entries shown,
advanced ones in an "Advanced" fold), and config validation uses it to warn about values
of the wrong type (warnings, never errors).

```json
"longPressMs": {"label": "Long-press time", "group": "Gestures", "type": "number",
                "min": 200, "max": 2000, "step": 50, "unit": "ms", "level": "basic",
                "default": 600, "help": "How long to hold before a press counts as a long press"}
```

- `GET /api/registry` serves it (public, cacheable for 5 minutes), with each entry's
  missing `rule`/`json` default filled in from `DEFAULT_SETTINGS`.
- Types: `color`, `size`, `font`, `image`, `blur`, `number`, `select`, `bool`,
  `duration`, `rule`, `json`, `string` (details in the file's `$comment`). A `rule` or
  `json` entry carries a `schema` (a [`spec/schemas`](../spec/schemas/README.md) node):
  the form the settings page edits it with. Every one has one, so no setting needs JSON.
- Code: `app/registry.py` (Python: `load`, `validate_theme_vars`, `validate_settings`),
  `app/ui/js/registry.js` (JS: `load`, `entries`, `label`, and `control`, the one form-control
  factory both pages use).

**Adding a variable or setting.** Add the entry to `spec/registry.json` under
`themeVars` (key `--name`) or `settings` (dotted path, e.g. `debug.fpsOverlay`), with a
human sentence-case `label`, a `group` from `groups`, a `type` and a `level`. Put the
same default in `app/ui/css/base.css`'s `:root` (a variable) or `DEFAULT_SETTINGS` in
`app/config.py` (a setting). The completeness tests (`tests/test_registry.py`,
`tests/js/registry.test.mjs`) fail when a `--*` used in `app/ui/css/*.css` or a
`DEFAULT_SETTINGS` key has no entry, or when an entry's default differs.

## Secrets

`config/secrets.json` (mode 600) holds `{name: value}`. Write with
`deckwall secret set NAME` (value read from stdin), `/settings` or `PUT /api/secrets/NAME`; they are
never readable over the API, only their names. Reference them as `{{secret:NAME}}` in
server-side templates.

Names starting with `_` are reserved for the server and can't be written or read by
templates: `_auth.pin` (PIN hash), `_auth.tokens` (API tokens), `_node.token` (a
satellite's token), `_nodes.<name>.token` (a paired satellite's token). Never put
secrets in `settings.json`.

## Webhooks

Forward matching bus events to HTTP endpoints:

```json
{"id": "ntfy", "url": "https://ntfy.example/deckwall", "when": "type == 'action.done'",
 "method": "POST", "headers": {"Authorization": "Bearer {{secret:ntfy_token}}"},
 "body": "checked {{event.args.text}}", "enabled": true}
```

`url`, `headers` and `body` (default `{"event": event}`) are templates with `{event}`
and secrets. `when` is an [expression](#rules-and-when) over the event (empty or unset:
every event); a save with a `when` that doesn't parse is refused (`when: …`), except while
`enabled` is `false` (it is checked again when the webhook starts). Object bodies go as JSON, strings as `text/plain`. No retries; repeated
failures pause the webhook (1 s doubling to 10 min). Event types: `source.changed`,
`source.error`, `action.done`, `action.failed`, `card.tap`, `screen.changed`,
`show.dismissed`, `config.changed`, `album.added`, `album.removed`, `client.state`,
`node.online`, `node.offline`, `node.moved` (fields: `docs/api.md`).

## Menus

A menu is a panel of buttons (an action panel). Each item runs a normal
[action](#gestures-and-actions) (`do`):

```json
{"id": "card", "title": "{{card.title}}",
 "items": [
   {"label": "Refresh", "when": "source.id", "do": "refresh"},
   {"label": "Unfocus", "when": "card.focused", "do": "unfocus"},
   {"label": "Focus", "when": "!card.focused", "do": "focus"},
   {"label": "Hide until tomorrow", "do": "hide-until-tomorrow"},
   {"label": "Edit card", "do": {"open": "/settings#cards/{{card.id|urlencode}}"}},
   {"label": "Menu…", "do": {"menu": "global"}}
 ]}
```

| field | | |
|---|---|---|
| `title` | optional string | the panel heading (template) |
| `items` | required list | the buttons, in order |
| `items[].label` | required string | the button text (template) |
| `items[].do` | required | any action (string, object or list) |
| `items[].when` | optional string or boolean | show the item only when it holds (an [expression](#rules-and-when)) |
| `items[].confirm` | optional boolean | ask before running `do` |
| `items[].from` | optional `{"action": STRING, "args": {...}}` | see below |

A `from` entry runs the named source action when the panel opens and adds one entry per
result, with `entry` in its templates. The label is rendered when the entry is drawn;
`do` runs against the panel's context plus `entry` and is rendered once, by the action
itself (so `{{...}}` inside the data is never expanded). While the list loads the entry
is dimmed; if the action fails, the entry shows the error. `from.action` must be a string and `from.args`,
when present, an object; the entry still needs `label` and `do`.

Errors name the item, e.g. `items must be a list`, `items[2].label must be a string`,
`items[0].do is required`, `items[0].from.action must be a string`.

**The `card` menu** is the built-in card sheet. The server writes `menus/card.json`
(the example above) on a home node's start whenever the file is missing, as a plain file,
so there is no undo entry. It is not reserved: edit it or delete it like any other
object. An existing file is never overwritten; **a deleted one comes back on the next
start**, so to change the card sheet, edit `menus/card` rather than deleting it.

**The `todo-item` menu** is built in: a [`todo` card](#todo-cards)'s long-press on a row
opens it. It is used while there is no `menus/todo-item` config; save one under that id
to replace it (the same shape as any menu, with `item` the row). The built-in one:

```json
{"id": "todo-item", "title": "{{item.text}}",
 "items": [
   {"label": "Add sub-item", "when": "item.can_add && !item.offline",
    "do": {"input": "Add a sub-item to {{item.text}}",
           "then": {"action": "add", "args": {"provider": "{{item.provider}}",
                                              "parent": "{{item.id}}", "text": "{{input}}"}}}},
   {"label": "Open", "when": "item.url", "do": {"open": "{{item.url}}"}},
   {"label": "Remove", "when": "item.can_remove && !item.offline", "confirm": true,
    "do": {"action": "remove", "args": {"provider": "{{item.provider}}", "id": "{{item.id}}"}}}
 ]}
```

Remove asks first: its button says "Tap again to confirm".

## Plugins

A plugin is one Python 3.8 file in `DIR/plugins/` that adds a source kind:

```python
KIND = "hackernews"                       # required, unique

OPTIONS = {                               # optional; shown in /settings
    "base": {"type": "string", "default": "https://hacker-news.firebaseio.com/v0",
             "label": "API base URL"},
}

async def fetch(options, ctx):            # required, must be async
    ids = await ctx.http_json(options.get("base", OPTIONS["base"]["default"]) + "/topstories.json")
    return ids[:10]

async def snooze(options, args, ctx):     # optional actions
    ...
ACTIONS = {"snooze": snooze}
```

- `OPTIONS` is `{name: {type, default, label, ...}}`. The settings page turns it into the
  plugin source's form (for a source with `node`, the form asks that satellite for its
  plugins; when it can't, the options are a JSON field with a note). It is not enforced:
  the source's `options` (rendered as templates, secrets allowed) are passed to `fetch`
  as is, so apply defaults yourself. Each option uses the registry's vocabulary:

  | key | meaning |
  |---|---|
  | `type` | `string`, `number`, `bool`, `select`, `list` (of strings), `duration` or `json`. `boolean` is still accepted (read as `bool`); an unknown type becomes a text field when the default is a string, else JSON |
  | `label` | the field's label: say what it is, and put choices and ranges in `options` and `min`/`max`, not in the label |
  | `default` | shown while the option is unset |
  | `options` | for `select`: `[{"value": "day", "label": "Day"}, ...]` (plain strings also work) |
  | `min`, `max`, `step`, `unit` | for `number`: a range (both `min` and `max` give a slider) and a unit label |
  | `help` | one sentence under the field |
  | `level` | `advanced` puts the option in the form's Advanced fold |

  ```python
  OPTIONS = {
      "range": {"type": "select", "default": "day", "label": "Calendar range",
                "options": [{"value": "day", "label": "Day"}, {"value": "week", "label": "Week"}]},
      "max": {"type": "number", "default": 20, "min": 1, "max": 100, "step": 1, "label": "Max issues"},
      "total": {"type": "bool", "default": False, "label": "Return the full match count"},
      "token_file": {"type": "string", "default": "~/.config/x/tokens.json", "label": "Token file",
                     "level": "advanced"},
  }
  ```
- `ctx`: `ctx.http_json(url, headers=None, timeout=10)` (async GET returning parsed
  JSON), `ctx.secrets(name)`, `ctx.log`, `ctx.emit(type, **data)`, `ctx.resolve_path(p)`,
  `ctx.data_dir`, `ctx.albums`, `ctx.store`. Blocking work belongs in
  `loop.run_in_executor`.
- Raise to fail; the message (secrets scrubbed) becomes the source error.
- **Hot reload**: the dir is checked every 2 s; a new or changed file is re-imported.
  If the import fails, the previous version keeps serving and the error shows in
  `/settings` and `GET /api/plugins`. Files starting with `_` are ignored, and importing
  helper modules from the plugins dir is not supported.

Example: `examples/demo/plugins/hackernews.py`; more in `examples/satellite-work/plugins/`.

**Todo providers.** A plugin file can instead (or also) export `PROVIDER`: a subclass of
`app.todo.TodoProvider` with a non-empty `KIND`. A provider-only file needs no module
`KIND` or `fetch`. Provider kinds are their own namespace (a source plugin and a provider
may share a name); `text` is the built-in's and can't be used, and a duplicate provider
`KIND` is reported like a duplicate source `KIND`. A node uses it when an entry of its
[`todo.providers`](#todo-lists) has that `kind`; the entry is the provider's `config`.
The provider class is looked up afresh for every read and action, so a hot reload takes
effect on the next one. `GET /api/plugins` lists it as `provider`. How to write one:
CONTRIBUTING "A todo provider".

## Limitations

- The UI always talks to the server that served it; pointing a browser at another
  server's API is not supported in v0.
- A theme's `--card-style` is read from `:root` only; per-selector values in a theme's
  `css` are ignored (see [themes](#themes)).
- IANA time-zone names work in the browser only; server-side templates need fixed
  offsets (see [templates](#templates)).
