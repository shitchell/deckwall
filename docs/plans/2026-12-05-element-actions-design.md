---
title: Element actions, panels, row details and where links open
date: 2026-12-05
status: validated
tags: design, gestures, menus, cards, links, satellites, jira, ado
---

# Element actions, panels, row details and where links open

Validated with Shaun on 2026-12-05. Builds on the gesture rules, the card sheet,
list/table `item` context, satellites and source actions.

## Goals

- Gestures can target **elements inside a card** (list and table rows today; other
  elements later), not just whole cards, while the defaults stay as they are
  (unfocused long-press = edit mode).
- **Custom action panels**, of which the card sheet is one, opened by any rule;
  long-press on a row opens that row's panel (e.g. a Jira ticket's transitions).
- **Expandable row details**: tap a row in a focused card to see more, e.g. why a
  build failed.
- **Links open where Shaun wants**: on the tablet, or on a paired satellite's
  desktop browser.
- **Write actions** through the satellite, starting with Jira transitions.

Shaun's words, in order:
- "I love the long press idea on elements :) I'd love to be able to have custom action
  panels besides the current one for cards, and long pressing can activate that for any
  element. I'd also love to be able to do something like t[ap] a row in the ado builds
  list and see expanded details (like <detail> but animated) like why a build failed."
- "and for that, I would assume full screen. idk if it's worth trying to build gestures
  into card inner elements outside of full screen view, although I wouldn't hate at
  least leaving that door open"
- Panels as a config kind: "B if it's the existing pattern"
- Bubbling: "I would assume a fall through / first parent sort of thing. whatever
  most-child element your gesture hits, starting with that element, work your way up
  until you find an element which handles that event (stopping at the card, I suppose,
  maybe)"
- Details: "I would probably go with A" (a per-card template over data already in the
  item)
- Links and actions: "A and C are the same sort of thing — where to open. I'd have that
  as a config option: `Open Links In: local, paired device, ...` and then figure out how
  to pair a device lol. D is more about extra actions. I'd have a tap open a url
  according to the above link-opening config, and a long press (on a row which supports
  long presses) opens its action menu. for jira tickets, I'd have that action menu
  include progressing it to each next available status or opening it (redundant but
  nice to see)"
- Devices: "I might just piggy back off satellites for now. open in a satellite, and the
  satellite uses code to open in the default browser"
- Opener: "if python, doesn't it come with a default browser open function? if yes,
  I'd use that as the fallback"

## 1. Gestures bubble from the element up

A gesture starts at the innermost thing touched and walks outwards; the first level
with a matching rule wins (within a level, the last matching rule, as now):

1. **Element**: when a list/table row was hit, the card's `items.on` rules.
2. **Card**: the card's `on` rules.
3. **Global**: `settings.gestures`.

Every level sees `item`, `card`, `ui`, etc. Defaults are unchanged; a card opts in to row
gestures, typically with `"when": "card.focused"`. Unfocused element gestures stay
possible (a rule without that `when`). Edge-zone global rules keep their priority.

## 2. Panels: a `menus` config kind

`menus/<id>.json`, managed like sources/cards (API, settings, undo):

```json
{"id": "jira-ticket", "title": "{{item.key}} {{item.title}}",
 "items": [
   {"label": "Open", "do": {"open": "{{item.url}}"}},
   {"from": {"action": "transitions", "args": {"key": "{{item.key}}"}},
    "label": "→ {{entry.name}}",
    "do": {"action": "transition", "args": {"key": "{{item.key}}", "id": "{{entry.id}}"}}}
 ]}
```

- Entries: `label` (template), `do`, optional `when`, optional `confirm: true`.
- `from` entries run a source action when the panel opens and add one entry per result
  (`entry` in their templates); "loading…" until it returns, an error line if it fails.
- `{"menu": "<id>"}` opens a panel (the existing bottom-sheet chrome).
- The built-in card sheet becomes `menus/card.json`, seeded on first run (editable).

## 3. Expandable row details

```json
"items": {
  "detail": "**{{item.failure.stage}}** failed\n\n{{item.failure.text}}",
  "on": [{"gesture": "tap", "when": "card.focused", "do": "expand"}]
}
```

- `expand` toggles the tapped row's rendered `detail` (markdown) under it, animated.
- One open row at a time; `items.expandMany: true` allows several.
- Tables: a full-width row under the row; lists: a block under the text.
- Open rows survive re-renders (by item id, else index); unfocusing collapses them.

**ADO failure data**: for failed / partially succeeded builds, `ado-pipelines` adds
`failure: {stage, tasks: [{name, messages}], text}` from the build timeline (failed Task
records and their issue messages; ~300 chars per message, ≤ 5 tasks; `text` is a
markdown summary). Cached by build id: a finished build never changes.

Builds rows: tap = expand; long-press = an `ado-build` panel (Open; no Retry for now).

## 4. Where links open

`settings.links.openIn`: `"local"` (default) or a paired node's name (e.g. `"libre"`).
Every `{"open": url}` follows it; `{"open": url, "in": "local"}` overrides per use.

- **local**: same-origin links as now. External ones open in a full-screen overlay
  (framed page, close button); sites that refuse framing get "send to <node>" / "open in
  Fully" (navigate, Back returns). Exact Fully behaviour to be confirmed on the device;
  the fallback order may change.
- **a node**: the tablet posts to the satellite's `POST /api/open {url}` (node token).
  The satellite opens it with Python's `webbrowser.open(url)` (honours `$BROWSER`, then
  the desktop opener), or `settings.open.command` (argv, `{url}` substituted, no shell)
  when set, e.g. when a systemd user service can't reach the desktop session. Only
  http(s). A toast confirms "Sent to libre"; on failure, an error toast with "Open here
  instead".

## 5. Actions on the satellite

- A source with `"node"` forwards `POST /api/sources/{id}/actions/{name}` to that node
  (like runs); the result returns to the tablet, so `from` panels can list it.
  Credentials stay on the satellite.
- Jira plugin `ACTIONS`: `transitions {key}` → `[{id, name, to}]`
  (`GET /rest/api/3/issue/{key}/transitions`); `transition {key, id}`
  (`POST …/transitions`), then a source refresh; toast "OPS-16 → In Progress".
- Errors: toast with the source's message (secrets scrubbed); inline in `from` panels.

## Testing

- Unit: bubbling order; panel expansion (templates, `when`, `from` entries); detail
  expand state.
- API: satellite `/api/open` (stub opener; http(s) only), forwarded actions (stub
  satellite), menus kind CRUD and the seeded card menu.
- Plugins (stub servers): Jira transitions/transition; ADO timeline → `failure`, cached.
- e2e (newest + Chromium 106): long-press row → panel with dynamic entries; tap row →
  detail expands/collapses; open-in toast.
- Device: Fully's link handling; `webbrowser` from the satellite's systemd service.

## Settings added (per the "ask → config" rule)

`links.openIn`, `open.command` (satellite), card `items.expandMany`, entry `confirm`.
