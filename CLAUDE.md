# deckwall — notes for Claude

Self-hosted dashboard: a Python 3.8 stdlib server (`app/`) plus a no-build ES-module
browser UI (`app/ui/`), a CLI (`bin/deckwall`) and an HTTP/SSE API.

## Read first
- Current state, open items and the task board: `docs/STATUS.md`.
- Design: `docs/plans/2026-12-03-dashboard-design.md` (§1–§6 before any task).
- v0 plan: `docs/plans/2026-12-03-v0-implementation.md` (§0 ground rules and §1 shared
  contracts are binding; §1 is what parallel tasks build against).

## Run tests
- Everything: `scripts/test` (Python unittest on 3.8.20, then `node --test`; exits non-zero
  and names the failing suite).
- One Python module: `~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_<x> -v`
- One JS file: `node --test tests/js/<x>.test.mjs`
- No network in tests: use local stub servers.
- End-to-end browser run: `node tests/e2e/screenshot.mjs` (Chromium + playwright-core; see
  `tests/e2e/README.md`). Not part of `scripts/test`.

## Run the demo
- `scripts/serve-demo [serve args]` copies `examples/demo` to `./data-demo` (or
  `$DECKWALL_DEMO_DATA`) and serves it on 127.0.0.1:8088 (`--host 0.0.0.0` for the LAN).
- Config format reference: `docs/config.md`.

## Hard constraints
- **Python 3.8, stdlib only** in `app/`. No `match`, `X | Y`, runtime `list[str]` (unless
  `from __future__ import annotations`), `removeprefix`/`removesuffix`, dict `|`,
  `asyncio.to_thread`, `functools.cache`, `zoneinfo`. ImageMagick only via `subprocess`.
- **Chromium 106** for UI code. No CSS nesting, `color-mix()`, `dvh`/`svh`/`lvh`, Popover
  API, `:has()` in critical paths, View Transitions, `toSorted`/`toReversed`/`with`,
  `Object.groupBy`.
- **Naming rule:** "deckwall" appears only in human-facing strings, docs, `bin/deckwall`,
  `DECKWALL_*` env vars and config. Code identifiers, the package (`app/`), cookie names,
  wire event names and file formats stay neutral, so a rename is a mechanical grep. The
  one allowed wire use is `DISCOVERY_TAG = "deckwall-node"` (`app/nodes.py`), the UDP
  discovery tag.
- **DRY:** one implementation per behaviour. The CLI and settings UI are clients of the
  HTTP API, never of server internals. `expr` and `template` each have Python and JS
  implementations tested against one shared vector file in `spec/`.
- **Secrets** never appear in logs or API responses; they are write-only over the API.

## Working rules
- TDD: write the test, watch it fail, implement, watch it pass.
- Touch only the files your task owns; report needed changes to other files instead.
- If the plan is wrong or impossible, say so with evidence instead of working around it.
- Node 22's `node --test` takes glob patterns, not directories.
