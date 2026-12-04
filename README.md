# deckwall

A self-hosted photo and dashboard kiosk for old tablets or any screen. A small Python 3.8
(stdlib-only) server runs on the screen device itself (Termux on Android, or any desktop)
and serves a no-build browser UI of configurable cards (photo slideshows, API results,
checklists, logs, arbitrary text) laid out per orientation, switched by `when` rules,
and controllable over an HTTP API and the `deckwall` CLI.

**Status:** v0.1, on branch `v0.1`. Current state and open items: `docs/STATUS.md`.

## Quickstart

```sh
scripts/serve-demo                      # then open http://127.0.0.1:8088/
scripts/serve-demo --port 8099          # extra args go to `deckwall serve`
scripts/serve-demo --host 0.0.0.0       # expose it on the LAN (set a PIN first)
DECKWALL_DEMO_DATA=/tmp/dw scripts/serve-demo   # use another data dir
```

The script copies `examples/demo` to a data dir (`./data-demo`, or `$DECKWALL_DEMO_DATA`)
the first time, generates three demo photos with ImageMagick if the album is empty, and
binds `127.0.0.1` unless you pass `--host`. The demo's network cards (Bitcoin, weather,
ISS, Hacker News, dad jokes) need internet access.

Gestures on the dashboard: tap a card to focus it, tap outside it (or swipe in from a
side edge, or Android Back) to unfocus, swipe left or right to change dashboards, swipe
in from the left edge for the drawer, long-press a card for its sheet (or use the corner
menu icon).

## What's new in v0.1

- **Themes:** four built-in presets (Midnight, Daylight, Glass, High contrast), a
  Material 3-style look, card styles (solid, tonal, outlined, glass) and a background
  image layer (an album photo, a URL or a gradient, with dim and blur).
- **Theme picker and live editor** in `/settings` → Appearance: preview tiles, "Edit a
  copy", every variable with a human label, a live preview, and Save to push it to
  every screen.
- **Drawer and card sheet** replace the dialog menus; edge swipes and Back unfocus.
- **Settings page** rebuilt from one registry (`spec/registry.json`, also
  `GET /api/registry`): basic settings up front, the rest in Advanced folds, save on
  change with Undo.
- **World clock** card (`clock` view) and the `strftime`, `strftime_utc` and `tz`
  template filters.
- **`?fps=1`** on the dashboard (or the `debug.fpsOverlay` setting) shows a frame-rate
  readout.

Screenshots (written by `tests/e2e/run-all.sh`, not committed; each name ends in
`-newest` or `-c106`, Chromium 106 being the K88's engine):
`tests/e2e/out/dashboard-landscape-*.png`, `dashboard-work-*.png` (world clock),
`preset-<midnight|daylight|glass|contrast>-*.png`, `preset-glass-photo-*.png`,
`touch-drawer-*.png`, `touch-sheet-*.png`, `theme-picker-*.png`, `theme-editor-*.png`,
`settings-*.png`. From the tablet: `tests/e2e/out/k88-*.png`.

## Pages

- `/` — the dashboard.
- `/settings` — every config object as validated JSON, with "why?" explanations for
  rules, a source Test panel (raw vs picked value), secrets, plugins, logs and undo.
- `/albums` — photo albums: thumbnails, create, upload, download as zip.

## CLI

`bin/deckwall --help` lists every command. The ones you'll use most:

```sh
bin/deckwall serve --data ./data --port 8088        # run a server
bin/deckwall show "Dinner's ready" --ttl 5m         # put something on the screen now
bin/deckwall config set cards clock @clock.json     # create or replace a config object
bin/deckwall sources test weather                   # dry-run a source: raw vs picked
bin/deckwall get values                             # every source's latest value
```

The CLI finds the server via `--server`, `$DECKWALL_SERVER`, `~/.config/deckwall/cli.json`,
LAN discovery, then `http://localhost:8088`. With a PIN set, run `bin/deckwall login` once.

## Docs

| File | What |
|---|---|
| `docs/config.md` | The config format: sources, cards, dashboards, themes, rules, gestures, settings, the registry, plugins |
| `docs/api.md` | The HTTP/SSE API |
| `docs/deploy.md` | `scripts/deploy`: adb + Termux, ssh, local |
| `docs/satellites.md` | Running sources on another machine (e.g. a work laptop) |
| `docs/claude-skill/SKILL.md` | A Claude Code skill for driving a deckwall from Claude |
| `docs/plans/` | The design, and the v0 and v0.1 plans, with rationale |
| `spec/expr.md` | The `when` expression language |

## Tests

```sh
scripts/test                     # Python unittest (3.8.20) + node --test
tests/e2e/run-all.sh             # every e2e script on Chromium (newest) and 106 (not in scripts/test)
```

The e2e harness needs Chromium and playwright-core; see `tests/e2e/README.md`.

## Security

- **A home node without a PIN is open to anyone who can reach it.** Command sources run
  shell commands, so API access means shell access as the server's user. Set a PIN in
  `/settings` (or `POST /api/auth/pin`), or bind `127.0.0.1` (`--host 127.0.0.1`),
  unless the network is yours alone.
- **Satellites always require their node token**, PIN or not.
- **The Host and Origin checks block browser-based attacks.** Unknown `Host` headers get
  421 (DNS rebinding; add names to `settings.server.allowedHosts`), and cross-origin
  writes get 403 (CSRF). `html` cards run in a sandboxed frame with no access to the API.
- Secrets are write-only over the API and are scrubbed from logs, errors and test output.

## Limitations (v0)

- The UI always talks to the server that served it (same-origin). Pointing a browser at
  another server's API is not supported; a dashboard-only opt-in exists in `api.js` but is
  not wired up (it would also need CORS on the server).
