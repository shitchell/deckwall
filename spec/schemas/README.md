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
| `todo` | `"phase2"`: a stand-in until the Phase 2 widget exists |
| `default` | the value shown while the key is unset (a select's must be one of its options) |
| `$comment` | ignored |

No other keys are allowed (a typo like `lable` or `showif` fails the checks), except
each type's own: `options` (`select`, `font`), `min`/`max`/`step`/`unit` (`number`),
`units`/`min`/`max`/`step` (`size`), `of`/`choices` (`rule`) and the structural keys below.

### Leaves

The registry's types, rendered by `registry.control()` with the same fields (`default`,
`options: [{value, label}]`, `min`/`max`/`step`, `unit`, `units`): `color`, `size`,
`font`, `image`, `blur`, `number`, `select`, `bool`, `duration`, `rule`, `json`, `string`.

- `duration` is a number of seconds or `"500ms"`/`"30s"`/`"10m"`/`"1h"`.
- `rule` is a plain value or a rule list. With `of: <leaf>` the plain value gets that
  leaf's control and a "Use rules…" button; a list shows as JSON.
- `json` is the last resort, never for a required path when anything else fits. An
  unset one with no `default` is an empty box.
- A value that doesn't fit its leaf (a list where a string is expected) is shown as JSON
  in place, so it is never lost or mangled.

### Pickers

Leaves whose choices come from the running system (`context.choices` in the renderer):
`node` (paired nodes, plus "This node" = no key), `plugin` (the plugins of the node in the
root object's `node`), `source` (source ids), `album` (album names). With no choices
loaded they fall back to a text input.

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
keys of its object, every `pluginOptions.plugin` names a sibling, and `todo` is `"phase2"`.
