# deckwall

deckwall is a self-hosted photo and dashboard kiosk for old tablets, or for any screen.

A small Python 3.8 server, written with the standard library only, runs on the screen device itself: Termux on Android, or any desktop. It serves a browser UI with no build step. The UI shows cards for:

- photo slideshows and API results;
- checklists and logs;
- world clocks and arbitrary text.

Each orientation gets its own card layout. `when` rules switch between dashboards and themes. An HTTP/SSE API controls everything, as does the `deckwall` CLI, so Claude can drive it too.

**Status: version 0.3.0** (v0.1 plus the work listed in `docs/STATUS.md`), on `main`. It runs on its first device, a ZTE K88 tablet on Android 6, behind the Fully Kiosk browser. It pulls live Jira and Azure DevOps data from a work-laptop satellite. Current state and open items are in [`docs/STATUS.md`](docs/STATUS.md).

## Features

**Dashboards and cards**
- Cards come in these views:
  - `bignum`, `list` (including checklists), `table`, `kv`;
  - `text` and markdown, `template`, `logtail` (the "fallback shell" for arbitrary text);
  - `image`, `slideshow`, `sparkline`, `clock` (a world clock);
  - sandboxed `html`.
- Each card can have corner chips, per-card styles and gesture rules.
- Each dashboard has a grid layout per orientation (landscape and portrait), with an auto-flow fallback. Rotating the device switches the arrangement live.
- `when` rules (last match wins) apply throughout: which dashboard or theme shows, card styles and visibility, source intervals, and gestures.

**Sources**
- Built-in kinds: `http`, `command`, `file` (including markdown checklists), `static`, `album` and `merge` (several sources combined into one).
- Hot-reloadable Python **plugins** add more kinds.
- Sources run on the server and push changes to the UI over SSE. Only sources on a visible card are polled.
- **Source actions** make cards interactive: tick off a todo, call an http endpoint, run a plugin action.

**Photos**
- Albums live in folders (for example on an SD card). The `/albums` page handles upload, download as zip, rename and delete.
- The server resizes photos to screen size with ImageMagick. Full-size decodes stall old tablets.
- The slideshow crossfades, with a set interval and order.
- A photo-fit setting chooses fit (contain) or fill (cover). In fit mode, the empty space can be black, transparent or a blurred copy of the photo.

**Look and feel (v0.1)**
- A Material 3-style look, built by hand on deckwall's own CSS variables.
- Four built-in themes: Midnight, Daylight, Glass and High contrast.
- Card styles: solid, tonal, outlined and **glass** (a translucent blur). The background can be a colour, a gradient or a photo, with dim and blur.
- A **theme picker and live editor** in `/settings` → Appearance. Every variable is listed with a human label, and saving pushes the theme to every screen.
- A **drawer** slides in from the left, and long-pressing a card opens a **bottom sheet**.
- **Back gestures:** tap outside a focused card, swipe in from a side edge, or press Android Back.
- A **settings page** generated from one registry ([`spec/registry.json`](spec/registry.json)). Basic settings come first, with an Advanced fold per section. Changes save on change, and each save can be undone.

**Dates and times (v0.1)**
- Templates have `now` and the filters `strftime:'FMT'`, `strftime_utc` and `tz:'Area/City'`.
- The `clock` view shows one row per zone, with an optional big local time.

**Control**
- An HTTP API for everything ([`docs/api.md`](docs/api.md)), and the `deckwall` CLI over it.
- A `claude` card and a `claude` canvas dashboard for pushed content.
- An event bus with `when` filters, replay and webhooks.
- **Satellites:** run sources on another machine that holds the credentials, such as a work laptop on the VPN.

## Quickstart

Requirements: Python 3.8 or newer. ImageMagick is optional and used for photo resizing.

```sh
scripts/serve-demo                      # then open http://127.0.0.1:8088/
scripts/serve-demo --port 8099          # extra args go to `deckwall serve`
scripts/serve-demo --host 0.0.0.0       # expose it on the LAN (set a PIN first)
DECKWALL_DEMO_DATA=/tmp/dw scripts/serve-demo   # use another data dir
```

On first run, the script:

1. copies `examples/demo` to a data dir (`./data-demo`, or `$DECKWALL_DEMO_DATA`);
2. generates three demo photos if the album is empty;
3. binds `127.0.0.1` unless you pass `--host`.

The demo's network cards (Bitcoin, weather, ISS, Hacker News, dad jokes) need internet access.

On the dashboard:

| To | Do this |
|---|---|
| Focus a card | Tap it |
| Unfocus | Tap outside it, swipe in from a side edge, or press Android Back |
| Change dashboards | Swipe left or right |
| Open the drawer | Tap the corner ☰, long-press empty space, or swipe in from the left edge |
| Open a card's sheet | Long-press the card |

For a real install (desktop, Linux box, or an Android tablet), see the [user guide](docs/USER-GUIDE.md).

## Pages

| Page | What |
|---|---|
| `/` | The dashboard (`?fps=1` adds a frame-rate readout) |
| `/settings` | Appearance (theme picker and editor), dashboards, cards, data sources (with a Test panel), photos, gestures, nodes, security (PIN, tokens), system (backups and undo, logs, plugins) |
| `/albums` | Photo albums: thumbnails, create, upload, download as zip |

## CLI

`bin/deckwall --help` lists every command. The ones you'll use most:

```sh
bin/deckwall serve --data ./data --port 8088        # run a server
bin/deckwall show "Dinner's ready" --ttl 5m         # put something on the screen now
bin/deckwall screen --dashboard work                # switch dashboards ("auto" resumes the rules)
bin/deckwall config set cards clock @clock.json     # create or replace a config object
bin/deckwall config undo                            # undo the last config change
bin/deckwall sources test weather                   # dry-run a source: raw vs picked
bin/deckwall get values                             # every source's latest value
bin/deckwall albums put photos *.jpg                # upload photos
bin/deckwall events watch --when "type == 'action.done'"   # stream events as JSON lines
```

The CLI looks for the server in this order:

1. `--server`
2. `$DECKWALL_SERVER`
3. `~/.config/deckwall/cli.json`
4. LAN discovery
5. `http://localhost:8088`

With a PIN set, run `bin/deckwall login --server URL` once. [`docs/claude-skill/SKILL.md`](docs/claude-skill/SKILL.md) is a Claude Code skill built on the CLI.

## Deploy

`scripts/deploy` ships the code and restarts the server. It never touches config or albums, and it seeds a fresh data dir from the demo on the first deploy only. It has three modes:

- `--adb-termux` (an Android tablet over USB);
- `--ssh HOST`;
- `--local`.

```sh
scripts/deploy --adb-termux --albums-root /storage/XXXX-XXXX/photos --open-fully
scripts/deploy --adb-termux --worktree       # ship uncommitted changes (testing on the device)
```

Start-at-boot (Termux:Boot plus a supervisor), the Fully Kiosk settings and troubleshooting are covered in [`docs/deploy.md`](docs/deploy.md). The K88-specific notes live in the separate `k88-tablet` repo.

## Satellites

A satellite is the same server run with `--role satellite`. It has no UI, and it runs sources with credentials the tablet shouldn't hold. The tablet pairs with it once, using a node token. Sources marked `"node": "<name>"` then run there, and only the values come back. [`examples/satellite-work/`](examples/satellite-work/) has Jira and Azure DevOps plugins. See [`docs/satellites.md`](docs/satellites.md).

## Security

- **A home node without a PIN is open to anyone who can reach it.** Command sources run shell commands, so API access means shell access as the server's user. Unless the network is yours alone, either:
  - set a PIN in `/settings` → Security (or `POST /api/auth/pin`), or
  - bind to localhost with `--host 127.0.0.1`.
- **Satellites always require their node token**, with or without a PIN.
- **The Host and Origin checks block browser-based attacks:**
  - Unknown `Host` headers get 421, which stops DNS rebinding. Add extra names to `settings.server.allowedHosts`.
  - Cross-origin writes get 403, which stops CSRF.
  - `html` cards run in a sandboxed frame with no access to the API.
- **Secrets are write-only over the API.** They are scrubbed from logs, errors and test output.

The reasons behind each of these are in [`docs/DECISIONS.md`](docs/DECISIONS.md#security).

## Docs

| File | For | What |
|---|---|---|
| [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md) | owners | Install and use: desktop and Android, gestures, photos, themes, cards, satellites, PIN, troubleshooting |
| [`docs/config.md`](docs/config.md) | owners | Config reference: sources, templates, cards, dashboards, themes, rules, gestures, settings, registry, plugins |
| [`docs/deploy.md`](docs/deploy.md) | owners | `scripts/deploy` (adb + Termux, ssh, local), start at boot, Fully Kiosk |
| [`docs/satellites.md`](docs/satellites.md) | owners | Running sources on another machine |
| [`docs/api.md`](docs/api.md) | both | The HTTP/SSE API |
| [`docs/claude-skill/SKILL.md`](docs/claude-skill/SKILL.md) | Claude | A skill for driving a deckwall from Claude Code |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | developers | Architecture, constraints, dev setup, tests, how to add things, commit and decision process |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | everyone | Every decision so far, with rationale and status |
| [`docs/STATUS.md`](docs/STATUS.md) | everyone | Current state, open items, follow-ups, history |
| [`docs/plans/`](docs/plans/) | developers | The v0 design, the v0 and v0.1 plans, and the agent brief |
| [`spec/expr.md`](spec/expr.md) | developers | The `when` expression language |
| [`tests/e2e/README.md`](tests/e2e/README.md) | developers | The browser end-to-end harness |

## Tests

```sh
scripts/test              # Python unittest (3.8.20) + node --test; unit tests only
tests/e2e/run-all.sh      # every e2e script on the newest Chromium and on Chromium 106
```

The e2e harness needs playwright-core and Chromium. Chromium 106 is the K88 WebView's engine. Setup is in [`tests/e2e/README.md`](tests/e2e/README.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Project layout

```
app/                 server (Python 3.8, stdlib only)
  api.py httpd.py    HTTP API + asyncio HTTP/1.1 transport
  config.py          config store, defaults, validation, backups, built-in themes
  registry.py        the registry (labels/types/levels) helpers
  expr.py rules.py template.py pick.py   the mini-languages
  sources/ plugins.py scheduler.py       data fetching
  albums.py screen.py events.py nodes.py webhooks.py auth.py cli.py server.py
  themes/            built-in presets (midnight, daylight, glass, contrast)
  ui/                browser UI: index/settings/albums.html, css/, js/, js/views/
bin/deckwall         CLI shim
bin/deckwall-browser a $BROWSER that opens links where you are (satellite open.command)
spec/                expr grammar, registry.json, shared test vectors (py + js)
examples/demo/       demo data dir; examples/satellite-work/ Jira + ADO satellite
scripts/             test, serve-demo, deploy
tests/               unittest (test_*.py), js/ (node --test), e2e/ (playwright)
docs/                user and developer docs, plans, decisions, status
```

## Known limitations

| Limitation | Details |
|---|---|
| **Fully Kiosk takes left-edge swipes** | On the K88, Fully opens its own menu from the left edge, so deckwall's left-edge swipe (drawer or Back) never arrives. Use the right edge, the ☰ icon or Android Back, or turn off Fully's swipe menu ([deploy.md](docs/deploy.md#fully-kiosk)). |
| **3-stop gradients render wrong on the K88's GPU** | On the Adreno 405 (WebView 106), a gradient with exactly 3 colour stops draws its first segment in the middle colour, which looks wrong or flat. Use 2 stops, or 4 or more. The built-in themes follow this, and a test enforces it. |
| **`--card-style` is read from `:root` only** | A theme's per-selector `--card-style` in its `css` is ignored. Set it in `vars`, or in a card's `style`. |
| **IANA time zones work only in the browser** | Server-side templates (sources, actions, webhooks) run on Python 3.8, which has no zone database. Use fixed offsets (`+08:00`) there. An unresolvable zone renders blank, never silently as UTC. |
| **The UI only talks to the server that served it** | There's no "point this browser at another server" option. |
| **Some sources fail on the K88** | The demo `iss` source times out there. On a 1×1 portrait card, some values clip (the BTC unit). On a 2-row portrait slot, the clock view overflows with every option on. |
| **No drag-to-arrange layout editor** | Layouts are JSON (`/settings` or `deckwall config set`). |
| **No playlists, extra transitions or slideshow controls** | Designed in, not built. |
| **Webhooks are never retried** | Repeated failures pause them. |
| **`deckwall serve` prints a satellite's generated node token to stderr** | Planned: write it to a mode-600 file instead. |
