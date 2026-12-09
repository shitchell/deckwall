# Config schemas

One JSON file per config kind (`sources.json` = the `sources` kind). The settings page
turns a schema plus an object into a form (`app/ui/js/schemaform.js`); the server serves
every file at `GET /api/schemas` as `{<kind>: <schema>}` (`app/schemas.py`). A schema
describes how to *edit* an object. The rules an object must pass stay in `app/config.py`.

Design: `docs/plans/2026-12-08-graphical-config-design.md`.

## A schema node

Every node has a `type`. These keys work on any node:

| key | meaning |
|---|---|
| `label` | the human label (sentence case) |
| `help` | one sentence under the field |
| `level` | `basic` (default) or `advanced`: advanced fields sit in an "Advanced" fold of their object |
| `required` | `true`: the field is marked as needed (the server still decides) |
| `showIf` | an [`expr`](../expr.md) over the object that holds the field, naming only that object's keys; the field is hidden while it is false. Hidden fields keep their value, and the form lists any that are still set (with a Remove button), e.g. after a kind switch. |
| `hidden` | `true`: known (never listed under "Other fields") but not shown |
| `rerender` | `true`: re-render the form when this field changes (other fields depend on it) |
| `placeholder` | the input's placeholder text |
| `nullable` | `true`: `null` is a value; otherwise an emptied field removes its key (a string whose `default` is non-empty keeps `""`) |
| `default` | the value shown while the key is unset (a select's must be one of its options) |
| `readOnly` | `true`: shown but not editable (a card's `id`). On an `object`, `list`, `map` or `oneOf` it covers everything inside: every leaf is disabled, and lists and maps have no add, remove or reorder (the settings `nodes`, which pairing owns) |
| `readOnlyIf` | an [`expr`](../expr.md) over the holding object, like `showIf`: read-only while it is true (a card's `view` when its id is `claude`, the reserved card) |
| `$comment` | ignored |

No other keys are allowed (a typo like `lable` or `showif` fails the checks), except
each type's own: `options` (`select`, `font`), `min`/`max`/`step`/`unit` (`number`),
`units`/`min`/`max`/`step` (`size`), `of`/`choices` (`rule`), `blank` (`string`: an
emptied field stores `""` instead of removing its key, e.g. a nameless table header; while
set, **Use the default** removes the key),
`multiline` (`template`: always a text box), `now` (`expr`: `false` hides the "now"
mark, for a `when` tested in another context: a menu's card, a webhook's event) and
`snippets` (`expr`: `[[expression, label], ...]` offered as "Add a condition…"),
`numberLabel`/`min`/`max`/`step` (`boolOrNumber`) and the structural keys below
(`refRoot`, `readOnly`, `blank`, `multiline`, `optional` and `now` must be booleans). A file's root may also carry `defs`
(below).
A registry entry of type `rule` or `json` may carry a `schema` (one node of this format)
naming the form the settings page uses for it (`spec/registry.json`); every `rule` and
`json` setting has one (the tests check), so no setting needs JSON.

### Leaves

The registry's types, rendered by `registry.control()` with the same fields (`default`,
`options: [{value, label}]`, `min`/`max`/`step`, `unit`, `units`): `color`, `size`,
`font`, `image`, `blur`, `number`, `select`, `bool`, `duration`, `rule`, `json`, `string`.

- `duration` is a number of seconds or `"500ms"`/`"30s"`/`"10m"`/`"1h"`.
- `rule`: see [shared editors](#shared-editors).
- `json` is the last resort, never for a required path when anything else fits. An
  unset one with no `default` is an empty box.
- A `select`'s option values may be booleans (a card's `focus`: `"expand"`,
  `"magnify"` or `false`); the value saved is the boolean, not a string. A value that
  isn't among the options shows as "Custom: …" and is kept.
- A value that doesn't fit its leaf (a list where a string is expected) is shown as JSON
  in place, so it is never lost or mangled.

### Pickers

Leaves whose choices come from the running system (the renderer's `context`):
`node` (paired nodes, plus "This node" = no key), `plugin` (the plugins of the node in the
root object's `node`), `source` (source ids), `album` (album names), `dashboard`, `theme`,
`card` and `menu` (those config ids). With no choices loaded they fall back to a text
input. `icon` is under [shared editors](#shared-editors).

### Shared editors

Widgets for the parts a plain control can't edit (`app/ui/js/editors.js`). Each takes
part in the form's `invalid()` (a rejected edit blocks Save, naming the field), and the
"now" marks test against the form's `context.whenContext` (the settings page passes this
browser's `when` context; without one they don't show).

| type | value | the editor |
|---|---|---|
| `expr` | a `when` string (`""`/unset = always), or a boolean (a menu item's `when: true`, shown as its text and kept a boolean until edited) | a text field parsed with `expr.parse` on every keystroke (the error shows at once), a "now: true/false" mark, a "keys you can use" hint |
| `template` | a `{{…}}` string, never trimmed | a text field (a text box when the value has a newline, e.g. a heredoc `cmd`) checked with `template.check` (an unknown filter, a bad tag, an unclosed `{{`), and a preview line rendered against `context.templateSample` (secrets show as `‹secret:NAME›`) |
| `rule` | a value rule spec: a plain value, a lone `{when, value}`, or a list of plain values, `{when?, value}` and `{when?, ...keys}` objects | a plain value is its `of` leaf's control plus "Add rule…"; a list is rows of a `when` (`expr`) and a value (`of`; `{when, ...keys}` rows as JSON), with add, remove, reorder, a "now" mark on the row that wins (`rules.explain`) and "Use a single value". `of` may be any leaf, picker, `template`, `icon` or `expr`; without it values are JSON |
| `mergeRule` | a merge rule spec: an object, or a list of `{when?, prop: value, ...}` (or `{when?, value: {...}}`) | rows of a `when` and CSS properties / `--variables`: a property picker (the registry's theme variables plus common CSS properties, or any name) and a value (a theme variable gets its registry control, anything else text). Every matching row is marked "now" |
| `action` | a `do`: a string action, an object action, or a list run in order | a kind select (every action of `actions.js`, kept in step by `tests/js/editors.test.mjs`), then that kind's fields (`open`'s URL and `in`, `action`'s name, `args` as a map of templates and `toast`, `set`'s keys and `for`, …); "Several actions…" makes a list. An unknown object shows as JSON |
| `sourceAction` | a source's action: `{builtin}`, a request `{url, method?, headers?, body?}` or `{plugin}`, each with an optional `refresh` | a kind select, then that kind's fields |
| `gesture` | gesture rules: a list of `{gesture, when?, do}` | rows of the gesture (type; direction for swipe and circle; starting zone; fingers for swipe; `"tap"` stays a string when nothing else is set), a `when` with an "Add a condition…" list (on a card, nothing focused, from an edge, …) and the `do` (`action`) |
| `code` | a string (e.g. the `js` action's code) | a multi-line text box: no trim, no template check, no preview |
| `boolOrNumber` | `true`, or a number in its place (a table column's `drop`: `true` or a priority) | a switch; while on, an optional number (`numberLabel`); emptied, it is `true` again. Off removes the key; an untouched `false` stays |
| `textOrJson` | unset, a string, or any other JSON value (a webhook's, an http source's or a request action's `body`) | a mode select: unset (labelled by `placeholder`, what is sent then), **Text** (a `template` text box, sent as is) or **JSON** (a JSON box: the body is data, and its strings are templates). Each mode remembers its value, so switching back with no edit in between restores it exactly; text that parses as an object or list becomes it, other text stays as typed in the JSON box as a rejected edit (it blocks Save); JSON becomes its text |
| `textOrList` | a template string, or a list of template strings (a command source's `cmd`) | a mode select: **Text** (run by the shell: a multi-line `template` field, so a heredoc can be typed) or **Program and arguments** (a list of templates, run without a shell). Switching never changes what runs: a list becomes shell-quoted text; text becomes a list only when the shell would just split it on spaces, else `["sh", "-c", text]`; switching back with no edit restores the value exactly |
| `themeVars` | a theme's `vars`: `{--name: value}` | rows of a variable and its value: the registry's variables are offered (and get their registry control: a colour picker, a size, a select…), any other `--name` is a text field, and a name without `--` is refused |
| `layouts` | a dashboard's `layouts` | read only: per orientation, its grid, a small map of where each card sits, the cards not placed (or "the cards flow in order"); **Show it on the screen** (`context.showDashboard(id)`) and a link to the dashboard, where edit mode (long-press a card) moves and resizes cards. The value is never written |
| `icon` | a string | a text field (any text works, e.g. an emoji) and a grid of the built-in icons |
| `sort` | `{by, desc?, as?}` or a list of them (`spec/sort.md`) | one key's fields, or rows of them; "Add another key" makes a list |

**What blocks Save** (`invalid()`): an input showing a rejected edit; a `required` field
that holds `""` while shown (emptied, or a new action's or sort key's field not filled in;
a required key that is simply absent is left to the server); `""` as a typed rule row's
value (a duration, a theme…); a `{when, ...keys}` row's keys edited to anything but an
object without `when`/`value`; and a `sort` that `sorting.js` `sortErrors` rejects.

Every untouched value is kept exactly; an edit writes the shape the docs use (a new rule
row is `{value}` until a `when` is typed, and `when` is then its first key).

### Structure

| type | keys | value |
|---|---|---|
| `object` | `fields: {key: node}` (in display order), `optional`, `addLabel` | an object; keys not in `fields` are kept and shown under "Other fields" as JSON. With `optional: true`, an unset object is its legend and an `addLabel` button (a menu item's `from`, a theme's `preview`): adding it starts its required text fields as `""` (so Save names them), and a set one has **Remove** |
| `list` | `item: node`, `addLabel`, `summary` | an array, with add, remove, up and down per row. With `summary` (a list of the item's field names), each object row is folded: a line of those fields' values (a select's label), and its form is built only when first opened (a table of many columns stays light on a slow device); open rows stay open across re-renders, a new row opens, and a server error for a field in a shut row shows on that line and opens it |
| `map` | `value: node`, `keyLabel`, `keyOptions` | an object with free keys (e.g. headers); `keyOptions` (`[{value, label}]`) are suggested for the keys (the settings `chrome` parts), any key still works |
| `oneOf` | `by` (the discriminator key), `byLabel`, `byHelp`, `variants: {value: {label, help, fields}}` (`fields` required), `fields` (common to every variant) | an object; the select for `by` comes first, then the variant's fields, then the common ones |
| `pluginOptions` | `plugin` (a sibling key, which must exist, naming the plugin) | an object; the fields come from that plugin's `OPTIONS` (on the source's node), or JSON when the plugin is unknown or its node is offline |
| `ref` | `ref` (a def name), `refRoot` | whatever the def edits; see [defs and refs](#defs-and-refs) |

An `object` may name a `shorthand` field: a value that is a plain string (a table
column written `"name"`) is that field alone. It shows as one field and stays a string;
**More options…** turns it into `{<shorthand>: "name"}`. A new row is an object.

Switching a `oneOf` variant keeps the common fields, the keys the new variant also
declares and unknown keys, and removes the rest of the old variant's fields (they come
back if you switch back before saving).

### Defs and refs

A file's root may carry `defs: {name: node}`, and a `{"type": "ref", "ref": "name"}`
node stands for that def (its own keys, such as `label`, `help`, `showIf` or `level`,
override the def's). So one structure is written once and used in several places: a
card's options, its `focused` overlay and a `stack` section all use the per-view
`options.<view>` defs of `cards.json`.

`{key}` in a ref's name is replaced by that key's value in the object holding the field:
`"ref": "options.{view}"` next to a `view` field gives the options form of the chosen view
(make the `view` field `rerender: true`, so the form follows it). With `refRoot: true`, an
unset key is read from the root object instead (an overlay's view defaults to the
card's). Until the key is set, the field says "Pick a view…"; a value with no def (an
unknown view) is shown as JSON. Switching the key keeps the old value's keys: those the
new def doesn't know show under "Other fields". Inside an `overlay`, an unset `{key}` is
read from the root object at the same path (a stack overlay's copied section uses the
card's section view). A def must not contain itself except through a list item or a map
value (the checks report "ref cycle"); refs nested more than 12 deep show as JSON, so a
bad schema can't hang the page.

### Card widgets

`app/ui/js/cardeditor.js` adds two types for `cards.json`:

| type | value | the editor |
|---|---|---|
| `cues` | a card's `cues` ([update cues](../../docs/config.md#update-cues)) | a **Basic** / **Advanced** switch, then **Only these fields** (`watch`, both modes), then Basic's When (`on`), Sound (with a ▶ preview: `context.previewSound`), Highlight (style, then For) and Toast, or Advanced's rule rows (a `when` plus the same effects). Switching to Advanced fills in the compiled rule; back to Basic only when the rules are one rule Basic can show (otherwise a note says why). Each edit sets only its own key, so an untouched `cues` is kept exactly; a card's first cue edit makes a minimal object (`{"sound": "ping"}`), and the mode buttons of a card without cues only change what shows (Advanced's first **Add rule** makes `{"mode": "advanced", "rules": [{}]}`). Switching to Advanced keeps any `rules` already there (a Basic cues may carry them) instead of compiling Basic's; Basic's keys then stay under "Other fields", with a note. Cues an edit leaves empty are removed (unless loaded empty). **Remove cues** takes the key out |
| `overlay` | a sparse object (`fields`, like an `object`) | an object form whose unset fields show the root object's value at the same path (a switch shows the card's `header: false`; a select offers "Same as the card (Table)" as its empty choice), so only what you change is stored; a set leaf has **Use the card's** to unset it again. Not through a list: lists replace on the deep merge. A hint says so, **Copy the card's columns** fills the overlay's column list (a table, or a stack's section table) to edit from, and **Remove the overlay** takes the key out. An edit that leaves the overlay (or an object in it) empty removes it, unless it was already empty when loaded |

## Rejected edits

A leaf only takes values its control accepts (valid JSON, in range). While an input
shows a rejected edit, its old value is still in the object, so `invalid()` lists it and
the settings page refuses Save and Test, naming the field.

## Errors

The server's 422 `details` are mapped onto fields by the path at the start of each
message (`request.url must be a string`, `inputs[0].pick: ...`, `http source needs
request.url`); the nearest rendered field of that path gets the message. Anything else
shows at the top of the form, and so does a message for a field that `showIf` hides.

## Checks

`tests/test_schemas.py` and `tests/js/schemaform.test.mjs` check every file: it parses,
uses only known types, levels and keys, every structural node (and variant) has its
keys, every select has options holding its default, every `showIf` parses and names only
keys of its object, every `pluginOptions.plugin` names a sibling, a `rule`'s `of` is
a leaf, picker, `template`, `icon` or `expr`, a static `ref` names a def and a `{key}`
in one names a sibling, no def contains itself (outside a list item or map value), a
`shorthand` names a field, `readOnlyIf` parses and names only keys of its object, the
boolean keys are booleans, and `defs` (root only) are checked like any node. `tests/js/cardform.test.mjs` also checks that every view has an
`options.<view>` def holding exactly its `OPTION_KEYS` (exported by each view module,
and checked against the `o.X` / destructured options the view's code reads and the
`options.X` its header documents; nested lists such as `COLUMN_KEYS` must equal their
schema's fields and cover the reads of the variables that hold them; `photo.js` may read
only options both photo views list), and that every card in `examples/demo` and `tests/fixtures/cards.json`
round-trips through the form untouched and with one field edited. `app/registry.py` `lint()` runs the same
check on every registry entry's `schema`.
