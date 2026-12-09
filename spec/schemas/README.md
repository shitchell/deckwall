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
| `$comment` | ignored |

No other keys are allowed (a typo like `lable` or `showif` fails the checks), except
each type's own: `options` (`select`, `font`), `min`/`max`/`step`/`unit` (`number`),
`units`/`min`/`max`/`step` (`size`), `of`/`choices` (`rule`) and the structural keys below.
A registry entry of type `rule` may carry a `schema` (one node of this format) naming the
shared editor the settings page uses for it (`spec/registry.json`).

### Leaves

The registry's types, rendered by `registry.control()` with the same fields (`default`,
`options: [{value, label}]`, `min`/`max`/`step`, `unit`, `units`): `color`, `size`,
`font`, `image`, `blur`, `number`, `select`, `bool`, `duration`, `rule`, `json`, `string`.

- `duration` is a number of seconds or `"500ms"`/`"30s"`/`"10m"`/`"1h"`.
- `rule`: see [shared editors](#shared-editors).
- `json` is the last resort, never for a required path when anything else fits. An
  unset one with no `default` is an empty box.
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
| `expr` | a `when` string (`""`/unset = always) | a text field parsed with `expr.parse` on every keystroke (the error shows at once), a "now: true/false" mark, a "keys you can use" hint |
| `template` | a `{{…}}` string, never trimmed | a text field (a text box when the value has a newline, e.g. a heredoc `cmd`) checked with `template.check` (an unknown filter, a bad tag, an unclosed `{{`), and a preview line rendered against `context.templateSample` (secrets show as `‹secret:NAME›`) |
| `rule` | a value rule spec: a plain value, a lone `{when, value}`, or a list of plain values, `{when?, value}` and `{when?, ...keys}` objects | a plain value is its `of` leaf's control plus "Add rule…"; a list is rows of a `when` (`expr`) and a value (`of`; `{when, ...keys}` rows as JSON), with add, remove, reorder, a "now" mark on the row that wins (`rules.explain`) and "Use a single value". `of` may be any leaf, picker, `template`, `icon` or `expr`; without it values are JSON |
| `mergeRule` | a merge rule spec: an object, or a list of `{when?, prop: value, ...}` (or `{when?, value: {...}}`) | rows of a `when` and CSS properties / `--variables`: a property picker (the registry's theme variables plus common CSS properties, or any name) and a value (a theme variable gets its registry control, anything else text). Every matching row is marked "now" |
| `action` | a `do`: a string action, an object action, or a list run in order | a kind select (every action of `actions.js`, kept in step by `tests/js/editors.test.mjs`), then that kind's fields (`open`'s URL and `in`, `action`'s name, `args` as a map of templates and `toast`, `set`'s keys and `for`, …); "Several actions…" makes a list. An unknown object shows as JSON |
| `sourceAction` | a source's action: `{builtin}`, a request `{url, method?, headers?, body?}` or `{plugin}`, each with an optional `refresh` | a kind select, then that kind's fields |
| `gesture` | gesture rules: a list of `{gesture, when?, do}` | rows of the gesture (type; direction for swipe and circle; starting zone; fingers for swipe; `"tap"` stays a string when nothing else is set), a `when` with an "Add a condition…" list (on a card, nothing focused, from an edge, …) and the `do` (`action`) |
| `code` | a string (e.g. the `js` action's code) | a multi-line text box: no trim, no template check, no preview |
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
| `object` | `fields: {key: node}` (in display order) | an object; keys not in `fields` are kept and shown under "Other fields" as JSON |
| `list` | `item: node`, `addLabel` | an array, with add, remove, up and down per row |
| `map` | `value: node`, `keyLabel` | an object with free keys (e.g. headers) |
| `oneOf` | `by` (the discriminator key), `byLabel`, `byHelp`, `variants: {value: {label, help, fields}}` (`fields` required), `fields` (common to every variant) | an object; the select for `by` comes first, then the variant's fields, then the common ones |
| `pluginOptions` | `plugin` (a sibling key, which must exist, naming the plugin) | an object; the fields come from that plugin's `OPTIONS` (on the source's node), or JSON when the plugin is unknown or its node is offline |

Switching a `oneOf` variant keeps the common fields, the keys the new variant also
declares and unknown keys, and removes the rest of the old variant's fields (they come
back if you switch back before saving).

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
keys of its object, every `pluginOptions.plugin` names a sibling, and a `rule`'s `of` is
a leaf, picker, `template`, `icon` or `expr`. `app/registry.py` `lint()` runs the same
check on every registry entry's `schema`.
