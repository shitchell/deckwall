# Changelog

## v0.12.2 (2026-12-16)

### Fixes

- **claude-sessions:** updated is the newest timestamped entry, not the mtime (e07c65e)

## v0.12.1 (2026-12-15)

### Fixes

- **todo:** a parent whose sub-items are all done is completed on read (83b9ef2)

## v0.12.0 (2026-12-15)

### Features

- **nodes:** a paired satellite is followed to a new LAN address (02d8af5)

### Documentation

- design for paired nodes following a satellite to a new LAN address (b75a0e1)

## v0.11.2 (2026-12-11)

### Features

- **cards:** showTitle hides a card's title bar, keeping its name (51ce7b6)

## v0.11.1 (2026-12-10)

### Fixes

- **todo:** no fill behind the Add item row (fc48376)

## v0.11.0 (2026-12-10)

### Features

- **todo:** the todo card view (cdd7f7e)
- **todo:** todo settings on every node, the input action, todo-item menu (b2b5ce8)
- **todo:** providers across nodes, addTo checked on save, plugin providers (8de9fd0)
- **todo:** the todo source kind, TodoService and the /api/todo routes (307ee89)
- **todo:** TodoProvider base, shared rules and the text provider (f033e0f)

### Documentation

- todo providers implementation plan (6c6f2f5)
- todo providers design (c39653c)

### Other

- docs+test(todo): docs, the todo e2e, and an empty from means absent (99764a9)
- status: all-day meetings in table time columns (after v0.10.0) (313e72b)

## v0.10.0 (2026-12-09)

### Features

- **units:** every surface formats through units (8fcd85c)
- **units:** clock and units settings, prefs in every context, card override (e6334e8)
- **units:** one formatter for time, date, temp, speed, precip, distance (55ec2f9)

### Documentation

- units implementation plan (fbe050e)
- units design (24h clock and Imperial/Metric through one formatter) (f25d928)

### Other

- test+docs(units): drift guard, units e2e, kinds derived from the registry, docs (5509862)
- status: open items after v0.9.1 (f0b3188)

## v0.9.1 (2026-12-09)

### Fixes

- **settings:** close the final audit's gaps (graphical config complete) (4063828)

## v0.9.0 (2026-12-09)

### Features

- **settings:** edit satellites from the home's settings page (8c5c2a3)

### Fixes

- **settings:** satellite editor security review (2a7b93c)

## v0.8.0 (2026-12-09)

### Features

- **layout-edit:** place unplaced cards, grid size, remove from layout, automatic layout (08099bf)

### Fixes

- **layout-edit:** review findings (5d8c2de)

## v0.7.0 (2026-12-09)

### Features

- **settings:** graphical dashboards, menus, webhooks, themes and the remaining JSON settings (a878203)

### Fixes

- **settings:** phase 4 review findings (adb26b3)

## v0.6.0 (2026-12-09)

### Features

- **settings:** graphical card editor (every view's options, columns, focused overlay, cues) (b56a743)

### Fixes

- **settings:** phase 3 review findings (a14211d)

## v0.5.0 (2026-12-09)

### Features

- **settings:** shared editors (rule, mergeRule, expr, template, action, gesture, sort, pickers) (58d7d69)

### Fixes

- **settings:** phase 2 review findings (28fced4)

## v0.4.1 (2026-12-09)

### Fixes

- **update:** allow GitHub's signed CDN redirect URLs (ad001c1)
- **update:** auto mode installs a release found by a manual check (476856a)

## v0.4.0 (2026-12-09)

### Features

- **update:** releases (scripts/release) and auto-update with crash-loop rollback (e74fd14)

### Fixes

- **update:** security review findings (304068a)
