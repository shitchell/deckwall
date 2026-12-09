# Graphical config: where everything is edited

The inventory the graphical-config work ends with (Phase 4, 2026-12-09), for the Phase 5
audit to check against. Design and definition of done:
[`plans/2026-12-08-graphical-config-design.md`](plans/2026-12-08-graphical-config-design.md).
Schema format: [`spec/schemas/README.md`](../spec/schemas/README.md). How each form
behaves: [`config.md`](config.md#editing-in-settings).

**The rule:** nothing that is configuration needs JSON. Every object kind has a form,
with a **JSON** tab next to it as an "Edit as JSON" view. JSON remains only where the
value *is* arbitrary data (the last section), and as fallbacks for shapes the schema
doesn't describe, which are kept rather than lost.

How the checks hold it in place:

- Every config kind has a schema file (`tests/test_schemas.py`
  `test_every_config_kind_has_a_schema`).
- Every `rule` and `json` setting names a `schema` that isn't itself `json`
  (`tests/test_registry.py` `test_no_setting_needs_json`, `tests/js/registry.test.mjs`).
- Every view has an options form holding exactly its `OPTION_KEYS`
  (`tests/js/cardform.test.mjs`).
- Fixtures shaped after the tablet's real objects (placeholder names) round-trip byte for
  byte, untouched and with one field edited: `tests/fixtures/cards.json` and the demo's
  cards (`tests/js/cardform.test.mjs`), `tests/fixtures/{dashboards,menus,webhooks,themes}.json`
  and the demo's dashboards (`tests/js/kindforms.test.mjs`). For the latter four, a test
  also lists every JSON box the form shows (a JSON leaf, a misfit or "Other fields") and
  allows only the fixtures' deliberate ones (`JSON_OK`: unknown keys, an unknown action,
  JSON bodies). The card fixtures are checked for round trips, not for JSON boxes.
- The e2e (`tests/e2e/settings-forms.mjs`, both Chromium builds) builds a source, a card,
  a dashboard, a menu with `from`, a webhook and a theme, and edits rule, list and
  gesture settings, with forms only, checking that no JSON box shows on those paths.

## Config kinds

Panels sit in their section's **Advanced** fold. A card sheet's **Edit card** opens
`/settings#cards/<id>`.

| Kind | Panel | Schema | Form |
|---|---|---|---|
| sources | Data sources → Sources | `sources.json` | Kind (`oneOf`), then the kind's fields and the common ones; **Test** |
| cards | Cards → Cards | `cards.json` | the whole card, options per view, focused overlay, update cues |
| dashboards | Dashboards → Dashboards | `dashboards.json` | title, cards in order, theme, bare; layouts shown |
| menus | Cards → Menus | `menus.json` | title, items (folded rows), `from` |
| webhooks | System → Webhooks (also on a satellite) | `webhooks.json` | URL, when, method, headers, body, enabled |
| themes | Appearance → Themes | `themes.json` | name, variables, extra CSS, picker tile |

### Sources

| Field | Edited as |
|---|---|
| `kind` | select (switching keeps what the new kind also uses) |
| `every` | rule rows of durations (`when` + value) |
| `timeout` | duration |
| `pick` | text (a [`pick`](config.md#pick) path) |
| `node` | node picker (paired satellites, "This node") |
| `actions` | map: name → built-in / HTTP request (method incl. HEAD, URL, headers, body, `timeout`) / plugin action, each with `refresh` |
| http `request` | URL (template), method, headers (map of templates), **body** (None / Text / JSON, see below), timeout |
| command `cmd`, `parse` | **Text** (run by the shell, a template in a multi-line box, so a heredoc can be typed) or **Program and arguments** (a list of templates, no shell). Switching never changes what runs: a list becomes shell-quoted text; text becomes a list only when the shell would just split it on spaces, else `["sh", "-c", text]`; switching back with no edit restores the value exactly. Parse: select |
| file `path`, `format` | template; select |
| static `value` | **JSON** (by nature, below) |
| album `albums`, `filter`, `recursive`, `order` | list of album pickers; text; switch; select |
| plugin `plugin`, `options` | plugin picker (this node's or the satellite's); the plugin's `OPTIONS` as fields |
| merge `inputs`, `dedupe`, `sort`, `limit` | rows of source picker + label + pick; text; sort keys; number |

### Cards

| Field | Edited as |
|---|---|
| `id` | shown, read-only |
| `title` | template |
| `view` | select (the reserved `claude` card's is read-only) |
| `source` | source picker |
| `options` | the view's own form (`options.<view>` defs): table `columns` (folded rows: key, header, type and its fields, `icons`/`colors` maps, `do` action, `drop`, `sub`, `lines`…), `header`, `empty`, `sort`; list; text; template; bignum; kv `rows`; counters `items`/`each`/`tile`; stack `section` (with its view's form); clock `zones` (with `extra` rules); calendar; sparkline; logtail; image; slideshow |
| `size` | select |
| `chips` | folded rows: text, corner, when, icon, name, style rules |
| `style` | style rules (`when` + CSS properties / theme variables) |
| `on` | gesture rules |
| `items` | row gestures, row detail (template), several expanded rows |
| `focused` | an overlay over the same forms (unset fields show the card's values; **Copy the card's columns**) |
| `cues` | Basic (when, watch, sound, highlight, toast) or Advanced (rule rows) |
| `focus` | select (`expand`, `magnify`, `false`) |
| `visible` | rule rows of booleans |

### Dashboards

| Field | Edited as |
|---|---|
| `id` | shown, read-only |
| `title` | text |
| `cards` | ordered list of card pickers (add, remove, up, down) |
| `theme` | theme picker (empty = the settings' theme) |
| `bare` | switch |
| `layouts` | **shown, not edited, in the form**: per orientation the grid, a map of where each card sits and the cards not placed; **Show it on the screen** and **Open the dashboard** (that dashboard, after the unsaved-changes prompt). Fully graphical on the dashboard since v0.8.0: edit mode (long-press a card, or the drawer's **Edit layout**) moves and resizes cards, places unplaced ones from the **Cards** tray, changes the grid with the **Grid** steppers, takes a card off with **Remove**, and goes back to autoflow with **Auto…** (or makes a layout with **Create layout**); see [config.md](config.md#dashboards). A form save keeps the layouts the server has at that moment, so a layout saved in edit mode meanwhile is not undone; layouts changed in the JSON tab in the same editor are saved as changed (fixed in the final audit: they used to be replaced by the server's) |

### Menus

| Field | Edited as |
|---|---|
| `id` | shown, read-only |
| `title` | template |
| `items` | folded rows (named by their label), add / remove / reorder |
| `items[].label` | template |
| `items[].do` | action (any action, or several in order) |
| `items[].when` | expression, with **Add a condition…** (a boolean `when` shows as its text and stays a boolean until edited) |
| `items[].confirm` | switch (Ask first) |
| `items[].from` | optional (Advanced: **Build items from a source action…** / Remove): source action name, arguments (map of templates) |

### Webhooks

| Field | Edited as |
|---|---|
| `id` | shown, read-only |
| `url` | template |
| `when` | expression, checked as you type and on save (server), with the event types as **Add a condition…** |
| `method` | select |
| `headers` | map of templates |
| `body` | None (the default `{"event": …}`) / **Text** (a template, previewed against a sample event) / **JSON** (by nature, below) |
| `enabled` | switch |

### Themes

| Field | Edited as |
|---|---|
| `id` | shown, read-only |
| `label` | text |
| `vars` | rows of a `--variable` (the registry's offered) and its value (the registry control: colour picker, size, select…; text for a custom variable). Also, grouped with a live preview, in the theme editor (Appearance) |
| `css` | a multi-line text box (Advanced: Extra CSS). It is CSS, so text is its graphical form |
| `preview` | optional (Advanced: Picker tile): background, card and accent colours |
| `builtin`, `base`, `preset` | not shown: GET adds them to presets and overlays, and the server drops them on a write |

## Settings

Every key of `DEFAULT_SETTINGS` has a registry entry and a control in its group (basic,
or the group's Advanced fold). Settings with a `schema` save with their own **Save** and
**Revert**; the rest save as you leave the field.

| Setting | Where | Edited as |
|---|---|---|
| `theme` | Appearance → Advanced (and the theme picker above) | rule rows (of theme) |
| `menuIcon.corner` | Appearance → Advanced | select |
| `menuIcon.style` | Appearance → Advanced | style rules |
| `chrome` | Appearance → Advanced | map: UI part (suggested: `menu-icon`, `drawer`, `sheet`, `scrim`, `show`, `countdown`, `show-close`, `toasts`, `toast`, `banner`) → style rules |
| `dashboard` | Dashboards | rule rows (of dashboard) |
| `screen.*`, `layoutEdit.*`, `show.*` | Dashboards → Advanced | select / switch / duration / number |
| `cues.enabled` | Dashboards | rule rows (of bool) |
| `cues.volume` | Dashboards | number |
| `cues.cooldown`, `cues.holdMax` | Dashboards → Advanced | duration |
| `focus.mode`, `focus.margin` | Cards | select / number |
| `sourceTimeout` | Data sources → Advanced | duration |
| `sourceEvery` | Data sources → Advanced | rule rows (of duration) |
| `photos.*` | Photos | select |
| `albums.*` | Photos → Advanced | text / number / duration |
| `longPressMs`, `swipeMinPx` | Gestures | number |
| `gestures` | Gestures → Advanced | gesture rules |
| `node.role`, `node.name` | Nodes → Advanced | select / text |
| `nodes` | Nodes → Advanced | **read-only** map of name → URL; paired and unpaired under Paired satellites (the token lives in secrets, so a form that added or removed entries would break or orphan it). An entry without a `url` (only possible by hand) isn't listed as paired; pairing that name again (Nodes → Pair a satellite) writes its URL and token, and then it can be unpaired there, so no JSON is needed |
| `discovery.*` | Nodes → Advanced | switch / number / duration |
| `links.openIn` | Nodes | text (`local`, or a paired node's name) |
| `open.command` | Nodes → Advanced | list: the program, then its arguments, `{url}` where the link goes (plain strings: `{url}` is not a template) |
| `auth.sessionDays` | Security → Advanced | number |
| `server.port`, `server.maxBodyMB` | System → Advanced | number |
| `server.allowedHosts` | System → Advanced | list of host names |
| `update.*` | System | select / duration / switch |
| `debug.fpsOverlay` | System → Advanced | switch |

Other settings-page panels are forms or tables already: secrets (write-only), PIN,
tokens, pairing, discovery, health, backups and undo, updates, logs, plugins. The albums
page (`/albums`) has no JSON.

## Satellites

A satellite (`node.role: satellite`) serves no UI of its own: it answers everything but
`/api/health` with 401 unless the request carries its node token, an API token or a
session (`app/api.py`). **Covered (2026-12-09):** the home node's `/settings` edits it
(**Editing:** at the top, `#node=<name>/...`), through a proxy that uses the home's
stored pairing (`app/node_config.py`, [api.md](api.md#a-satellites-config-through-the-home-node)).
With the same editors as the home's:

| What on the satellite | Where in the home's settings (Editing → the satellite) |
|---|---|
| its sources (`config/sources/*.json`), Form / JSON, Test on the satellite, its plugins' options | Data sources (list) and Data sources → Advanced → Sources |
| `sourceTimeout` | Data sources → Advanced |
| `node.name`, `discovery.*`, `open.command` (a list) | Nodes → Advanced |
| `server.port`, `server.maxBodyMB`, `server.allowedHosts` (a list), `update.*` | System (Advanced) |
| its secrets (names, set, delete) | Security → Advanced → Secrets |
| its webhooks (`config/webhooks/*.json`), Form / JSON; a satellite runs its own on its bus (its actions' `action.done` / `action.failed`) | System → Advanced → Webhooks |
| its update status, Check now / Update now | System → Updates |
| its recent changes and undo; its whole settings file | System → Recent changes; System → Advanced → Edit as JSON: all settings |

Which settings apply to a satellite is the registry's `roles` flag. The home-only groups
(Appearance, Dashboards, Cards, Photos, Gestures) and panels (pairing, discovery, PIN,
tokens, logs) are not shown for a satellite. Webhooks are shown (since the final audit). Hand-editing its files, or its API
with the node token, stays as a fallback ([satellites.md](satellites.md#editing-a-satellite-from-the-home-node)).

## Gaps closed by the final audit (2026-12-09)

The final audit of the project found three things that still needed JSON, and fixed
them (with two data-loss bugs and one ignored setting, in DECISIONS "Graphical config").

| Gap | Was | Now |
|---|---|---|
| the `{"edit": "layout"}` action (edit mode with no card selected) | the action editor's **Edit** offered only `card`, so it could only be written as JSON | **Edit** offers "The card's place" and "The dashboard layout"; a test keeps the choices in step with `actions.js` |
| a satellite's webhooks (it runs them: its `action.done` / `action.failed`) | no Webhooks panel when editing a satellite; hand-edited files only | System → Advanced → Webhooks on the satellite, through the home's proxy (the satellite's schemas, its `when` checked on save) |
| a command source's multi-line `cmd` (a heredoc) | Text mode was a one-line box unless the value already had a newline, so a new heredoc needed the JSON tab | Text mode is always a multi-line box; **Program and arguments** is unchanged |

## Advanced views kept on purpose

| View | Why it stays |
|---|---|
| The **JSON** tab of every kind editor | "Edit as JSON": paste or bulk-edit an object. It stays in step with the form both ways |
| **Edit as JSON: all settings** (System → Advanced) | the stored settings file itself; every key in it also has a field |
| **Other rules** (under it) | explains (why?) rule lists under keys no setting owns; nothing to edit there that a field owns |

## What stays JSON, and why

**JSON by nature:** the value is arbitrary data, not configuration with a shape.

| Where | Why |
|---|---|
| static source `value` | it is the data the source returns: any JSON |
| http source and HTTP request action `body`, webhook `body`: the **JSON** mode | an object or list sent as JSON; its shape is the receiving API's. A string body has the **Text** mode (a template). Each mode remembers its value; text that isn't JSON stays as typed in the JSON box and blocks Save |
| `set` action: a key's value when it is an object or a list | each row picks Text, Number, On / off or JSON (by default the value's type); only objects and lists need JSON |
| a value rule row written as `{when, ...keys}` | its keys form the row's value, an object whose shape is the setting's; a row `{when, value}` is edited with the setting's own control |
| a style rule row's `value` when it isn't an object, a style property whose value is neither text nor a number | not a CSS value; shown as it is so it isn't lost |
| a plugin option of type `json` (or an unknown type) | the plugin declared it as JSON |

**Fallbacks for shapes the form can't describe:** kept exactly, shown as JSON in place
with a note, never dropped.

| Fallback | When |
|---|---|
| **Other fields** | keys the schema doesn't know (a typo, a newer version's key); listed per object |
| a misfit value | a value of the wrong shape for its field (a list where text is expected) |
| an unknown action (**Other (JSON)**) or source action | a `do` or `actions` value no editor knows |
| an unknown view's options, an unknown plugin's options, a plugin on an offline satellite | no options form to build |
| a dashboard layout that doesn't parse | shown as "can't be shown here"; the JSON tab has it |
| refs nested more than 12 deep | a schema that contains itself; the page still opens |
