# deckwall: notes for Claude

A self-hosted photo and dashboard kiosk. It has four parts:

- a Python 3.8 stdlib server (`app/`);
- a no-build ES-module browser UI (`app/ui/`);
- a CLI (`bin/deckwall`);
- an HTTP/SSE API.

First device: a ZTE K88 (Android 6, WebView 106), whose device notes live in `~/projects/k88-tablet`.

## Read first
- `docs/STATUS.md`: the current state, open items and follow-ups.
- `CONTRIBUTING.md`: architecture, layout, constraints, how to add things, and the commit and decision process.
- `docs/DECISIONS.md`: every decision, with its rationale.
  - Check it before changing behaviour.
  - Add an entry for any new decision.
  - Quote Shaun only verbatim, or write TBD. Label orchestrator decisions as such.
- Design history: `docs/plans/` (the v0 design, the v0 and v0.1 plans, the agent brief).

## Branches
- Everything (v0, v0.1 and later work; version 0.3.0) is on `main`; the `v0`/`v0.1` branches were
  fast-forwarded in and deleted on 2026-12-04. Start new work on a fresh branch off `main`.
- The remote is `origin` = `github.com/shitchell/deckwall` (public, since 2026-12-08; history was
  rewritten with `git filter-repo` before publishing to drop work-specific names, and the
  unrewritten original is in `~/projects/deckwall-history-backup.git`, a local bare mirror). Fetch
  and check which branch is newest before building on one. Never commit work-specific names,
  hosts or tokens: the repo is public.

## Tests
- Unit tests: `scripts/test` runs Python unittest on `~/.pyenv/versions/3.8.20`, then `node --test 'tests/js/**/*.test.mjs'`.
  - One Python module: `~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_<x> -v`
  - One JS file: `node --test tests/js/<x>.test.mjs`
  - No network in tests: use local stub servers.
- E2E: `tests/e2e/run-all.sh [name-filter]` runs every script on the newest Playwright Chromium **and** Chromium 106.
  - Chromium 106: `~/.cache/deckwall/c106/chrome-linux/chrome`.
  - playwright-core: `~/git/github.com/shitchell/playlite/node_modules/playwright-core`.
  - E2E is not part of `scripts/test`. UI changes must pass on 106.
- Format Python with `black`. The commit hook checks it.

## Hard constraints
- **Python 3.8, stdlib only** in `app/`. Never use:
  - `match`, `X | Y`, runtime `list[str]`;
  - `removeprefix`, dict `|`;
  - `asyncio.to_thread`, `functools.cache`, `zoneinfo`.

  ImageMagick is called only through `subprocess`. Don't assume `os.link` exists, nor git or ImageMagick ≥ 7.1: Termux has none of them.
- **Chromium 106** for UI code. Never use:
  - CSS nesting, `color-mix()`, `dvh`/`svh`/`lvh`;
  - the Popover API, View Transitions, `:has()` in critical paths;
  - `toSorted`/`toReversed`/`with`, `Object.groupBy`.
- **Registry rule:** every `--*` CSS variable and every `DEFAULT_SETTINGS` key needs an entry in `spec/registry.json`, with a human label, group, type, level and the same default as in `base.css` `:root` or `app/config.py`. The completeness tests fail otherwise. Edit the registry in small, targeted pieces.
- **Naming rule:** "deckwall" appears only in human-facing strings, docs, `bin/deckwall`, `DECKWALL_*` env vars and config. Code identifiers, cookies, wire event names and file formats stay neutral. The one wire exception is `DISCOVERY_TAG = "deckwall-node"`.
- **DRY:** the CLI and the settings UI are API clients. Shared languages (`expr`, `rules`, `template`, `duration`, `sort`, `registry` checks) have Python and JS implementations that both pass one vector file in `spec/`.
- **Secrets:**
  - Never in logs, API responses or argv.
  - Inspect a secrets file only with a parser that prints names and lengths, never with cat, grep or sed.
  - UI text goes in with `textContent` only.

## Device and deploy
- **Deploy over the LAN (no USB):** `~/projects/k88-tablet/tablet/deploy [--worktree]` (ssh to Termux's sshd; screens reload themselves when the UI changed). Over USB: `scripts/deploy --adb-termux [--worktree]`. Both restart the server under the Termux:Boot supervisor. Docs: `docs/deploy.md`.
- On the K88, `~/projects/k88-tablet/tablet/tx '<cmd>'` runs a command in Termux (adb if the tablet is attached, else ssh); `tablet/shot` takes a screenshot. All adb to the K88 goes through `tablet/adb` (it pins the tablet's serial; other adb devices may be attached), and `tablet/deploy --adb` replaces bare `scripts/deploy --adb-termux`.
  - Logs: `~/deckwall-boot.log` and `~/deckwall-data/logs/server.log`.
- **Fully Kiosk gotchas:**
  - It takes left-edge swipes for its own menu, so deckwall's left-edge gestures never arrive. Test gestures with the right edge, or turn Fully's swipe off.
  - `--open-fully` only loads the page once. Fully's Start URL is set by hand.
- Never `pkill -f <pattern>` inside `bash -c`: it matches its own shell. Kill by PID, or put the command in a script file.

## Working rules
- **A behaviour choice you had to ask Shaun about becomes a setting** (`advanced` level is fine), defaulting to his answer, rather than a hardcoded branch. His words: "any tie you have to ask, it should be a config, even if an advanced one." ("tie" = "time": "any time~") Register it in `spec/registry.json`.
- TDD: write the test, watch it fail, implement, watch it pass.
- Subagents don't commit. The orchestrator reviews, then commits through the `git` wrapper. Touch only your own files.
- If the plan is wrong or impossible, say so with evidence instead of working around it.
- Doc owners:
  - `docs/config.md` is the config reference.
  - `docs/api.md` is the API reference; keep it in step with `app/api.py`.
  - `docs/USER-GUIDE.md` is for owners.
