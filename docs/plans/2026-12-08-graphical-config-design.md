# Graphical config: replace every JSON-only editor

Agreed with Shaun on 2026-12-08. This supersedes "form-based card and source editors:
deferred by design" (`docs/STATUS.md`, `docs/DECISIONS.md`).

## The ask (verbatim)

> "can we look at one extra thing: easier graphical config modification for things :p
> basically everywhere where i presently have to edit settings using only JSON, i'd like a
> graphical way to edit those settings :p"

On order and preview:

> "idc order. i won't check it along the way unless you ask me to. in which case i'll check
> whatever you ask. whatever order you prefer, and it won't be done until everything that
> currently requires modifying json is replaced with a graphical settings changer."

> "save to see, but let's leave the door open for future live preview"

## Definition of done

Every place in the settings UI (and elsewhere) that today **requires** typing JSON has a
graphical editor. Raw JSON stays available as an explicit "Edit as JSON" view, never the
only way. The inventory of today's JSON-only places (2026-12-08):

- **Kinds:** sources, cards, dashboards (all but `layouts`, which edit mode covers), menus,
  webhooks; a theme's `css` and `preview`.
- **Settings of type `rule`:** `theme`, `dashboard` (already have a select for a plain value,
  JSON for rules), `cues.enabled`, `sourceEvery`, `menuIcon.style`, `gestures`.
- **Settings of type `json`:** `chrome`, `nodes`, `open.command`, `server.allowedHosts`, and
  any other `json` registry entry.
- **The whole-file settings JSON** panel and "Other rules": keep as an advanced view, but
  nothing should need them.
- **Inside cards:** `options` per view (table `columns` with `icons`/`colors`/`do`, `stack`
  `section`, counters `items`/`tile`, clock `zones`, kv `rows`, calendar, `sort`), `style`,
  `visible`, `chips`, `on`, `items` (`on`, `detail`, `expandMany`), `focused`, `focus`,
  `size`, `cues` (already has a form).
- **Inside sources:** per-kind fields (http `request`, command `cmd`/`parse`, file
  `path`/`format`, static `value`, album `albums`/`filter`/`recursive`/`order`, plugin
  `plugin`/`options`, merge `inputs`/`dedupe`/`sort`/`limit`), `every`, `timeout`, `pick`,
  `node`, `actions`.

## Architecture (orchestrator's decisions)

1. **Schemas, not hand-written forms.** Each object kind, source kind and view gets a
   machine-readable schema in `spec/schemas/*.json`, served at `GET /api/schemas`. One
   generic renderer turns a schema plus a value into a form. Hand-written forms only where a
   schema can't express the interaction (and then as a reusable widget the schema names).
   *Rationale (Claude's):* there are dozens of structures; one renderer keeps them
   consistent, and new views/plugins get forms by adding a schema, not UI code.
2. **Schema format: an extension of the registry entry.** Leaf entries reuse the registry's
   fields and types (`label`, `help`, `type`, `default`, `options`, `min`/`max`/`step`,
   `unit(s)`, `level`), rendered by the existing `registry.control()`. Added:
   - `type: "object"` with `fields: {key: schema}`; `type: "list"` with `item: schema`
     (add/remove/reorder rows); `type: "oneOf"` with a discriminator (`by: "kind"` /
     `"view"`) mapping to schemas; `type: "map"` (free keys, e.g. `icons`, `headers`).
   - Widget types for the hard parts: `rule` (value rule spec), `mergeRule` (merge rule
     spec), `expr` (a `when` expression), `template` (`{{…}}` text), `action` (a `do`:
     open/menu/action/expand/focus/toast/set/…, or a list), `gesture` (gesture rule rows),
     `icon`, `source`, `card`, `dashboard`, `node`, `plugin`, `duration`, `color`, `json`
     (last resort, never for a required path).
   - `showIf` (an expression over the object being edited) to hide irrelevant fields.
   - `level: basic | advanced` as in the registry.
3. **Round-trip safety.** The form edits a plain object. Keys the schema doesn't know are
   preserved and listed under "Other fields" (editable as JSON there). Saving never drops data.
4. **JSON stays, synced.** Every object editor has Form / JSON tabs. The JSON tab shows the
   form's object live; a valid JSON edit re-renders the form. The save path is unchanged
   (`PUT /api/config/<kind>/<id>`), and the server's 422 details are mapped onto fields where
   a path matches.
5. **Validation as you go** with the existing JS twins: `expr.parse` for `when`,
   `template.render` checks for templates, `sorting` for `sort`, `registry.check` for leaves.
   Errors show on commit (as `registry.control()` does today).
6. **Plugins.** Normalise plugin `OPTIONS`: types from the registry vocabulary (`bool`, not
   `boolean`; `list`; `select` with `options` where a label lists choices; `min`/`max` where
   a label states a range). The home node also lists each **paired satellite's** plugins
   (proxied, cached), so a source with `node` set gets its plugin's options form.
7. **Door open for a live preview.** The card editor keeps the edited card as one object
   and emits a change event on every edit; a later preview pane can render it with
   `renderCard` and the source's current value without touching the form code.
8. **Constraints.** Chromium 106, no build step, no libraries; `textContent` only; the
   settings UI stays an API client; every new setting registered; Python/JS twins for any
   shared language; e2e on both builds for UI changes. The repo is public: no work-specific
   names in examples or tests.

## Phases (order: the orchestrator's)

Each phase: implementer subagent (TDD), independent review, fixes, merge to `main`, deploy
to the K88, push. The JSON views stay working throughout.

1. **Foundation + sources.** Schema format and loader (`spec/schemas/`, `GET /api/schemas`),
   the generic renderer (object/list/oneOf/map/showIf, leaves via `registry.control()`),
   Form/JSON tabs with round-trip, field-mapped errors. Source schemas per kind; plugin
   OPTIONS normalised; satellites' plugins listed; the source editor uses the form, keeping
   the Test button.
2. **Shared editors.** `rule`, `mergeRule`, `expr`, `template`, `action`, `gesture`, and the
   pickers (`icon`, `source`, `card`, `dashboard`, `node`, `plugin`). Rule-type settings
   (`cues.enabled`, `sourceEvery`, `menuIcon.style`, `gestures`, `theme`, `dashboard`) use
   them.
3. **Cards.** Card schema (common fields) plus a schema per view; table `columns` (every
   column type and option, `icons`/`colors`, `action` `do`, `drop`), `stack` sections,
   counters, clock zones, kv rows, calendar, `sort`; `style`, `visible`, `chips`, `on`,
   `items`, `focused` (an overlay form over the same view schemas), `focus`, `size`; the
   existing cues form folded in.
4. **The rest.** Dashboards (`cards` list as a picker with order, `title`, `theme`, `bare`),
   menus, webhooks, the `json` settings (`chrome`, `nodes`, `open.command`,
   `server.allowedHosts`), a theme's `css` (a code field) and `preview`.
5. **Audit.** Walk every editor and confirm nothing requires JSON; full e2e on both builds;
   docs (`config.md`, `USER-GUIDE.md`); DECISIONS; STATUS.
