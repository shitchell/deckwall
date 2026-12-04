# deckwall

A self-hosted photo and dashboard kiosk for old tablets or any screen. A small Python 3.8
(stdlib-only) server runs on the screen device itself (Termux on Android, or any desktop)
and serves a no-build browser UI of configurable cards (photo slideshows, API results,
checklists, logs, arbitrary text) laid out per orientation, switched by `when` rules,
and controllable over an HTTP API and the `deckwall` CLI.

**Status:** v0, on branch `v0`. Current state and open items: `docs/STATUS.md`.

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

Gestures on the dashboard: tap a card to focus it, tap outside to unfocus, swipe left or
right to change dashboards, long-press for the menu (or use the corner menu icon).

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
| `docs/config.md` | The config format: sources, cards, dashboards, themes, rules, gestures, settings, plugins |
| `docs/api.md` | The HTTP/SSE API |
| `docs/deploy.md` | `scripts/deploy`: adb + Termux, ssh, local |
| `docs/satellites.md` | Running sources on another machine (e.g. a work laptop) |
| `docs/claude-skill/SKILL.md` | A Claude Code skill for driving a deckwall from Claude |
| `docs/plans/` | The design and the v0 implementation plan, with rationale |
| `spec/expr.md` | The `when` expression language |

## Tests

```sh
scripts/test                     # Python unittest (3.8.20) + node --test
node tests/e2e/screenshot.mjs    # end-to-end browser run against the demo (not in scripts/test)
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
