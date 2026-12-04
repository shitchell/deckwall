# Implementer brief — deckwall v0 (read fully before starting)

You are one of several subagents building **deckwall v0** while the user sleeps. You cannot ask the user questions. The orchestrator (main session) reviews and commits your work.

## Read first
1. `/home/guy/projects/deckwall/docs/plans/2026-12-03-v0-implementation.md`: **§0 (ground rules) and §1 (shared contracts) in full**, plus **your task section in §3**. The contracts in §1 are binding: other agents build against them in parallel.
2. Skim `/home/guy/projects/deckwall/docs/plans/2026-12-03-dashboard-design.md` for intent, if your task touches behaviour (§2 data model, §3 UI).
3. The code already in the repo (`git log --oneline`, existing `app/` modules you depend on). Reuse; don't duplicate.

## Rules
- Repo: `/home/guy/projects/deckwall`, branch `v0`. **Do NOT commit, do NOT switch branches, do NOT stash or reset.** Other agents are editing other files in the same working tree right now. Touch only the files your task lists (plus new test fixtures your task needs). If you must change a file outside your list, don't. Explain why in your report.
- TDD: tests first, see them fail, implement, see them pass.
- Python: run tests with `~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_<x> -v` from the repo root (Python **3.8**, stdlib only). JS: `node --test tests/js/<x>.test.mjs`. `scripts/test` runs everything, but other agents' in-progress tests may fail. Judge only your own.
- No network in tests (use local stub servers).
- When the plan is ambiguous, pick the simplest interpretation consistent with §1, write it down as a **Decision** in your report, and move on. When the plan is wrong (contradiction, impossible on Py3.8/Chromium 106), do the closest correct thing and flag it clearly.
- Never print or log secrets. Never inspect a secrets file with grep or cat; if you must, parse it in a script that prints only key names and value lengths.
- The K88 tablet is offline (dead battery). Nothing in your task should need it.

## Conventions learned so far
- Format every Python file you touch with `black` (installed) before reporting; the commit hook checks it.
- JS tests: `node --test tests/js/<x>.test.mjs` for one file; the whole suite is `node --test 'tests/js/**/*.test.mjs'` (Node 22 takes globs, not dirs).
- CLI: add subcommands inside `build_parser()` in `app/cli.py` with `p.set_defaults(func=cmd_x)`; handlers take `args`, return int.

## Self-review before reporting
Completeness against your task's **Accept** line and §1 contracts; YAGNI (nothing beyond the task); names clear; tests verify behaviour (not mocks of themselves); Py3.8 / Chromium-106 constraints respected.

## Report (keep it under ~40 lines)
- Files created/modified (exact paths)
- Test commands run + final result lines (counts)
- Decisions made / deviations from the plan
- Anything other tasks need to know (new helpers, contract clarifications)

## v0.1 additions
- Branch was `v0.1` (now merged into `main`; new work starts on a fresh branch off `main`).
- A real **Chromium 106** (the K88 WebView's engine) is installed at `~/.cache/deckwall/c106/chrome-linux/chrome`. Run UI checks on it as well as the newest Playwright Chromium (`~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome`). playwright-core is at `/home/guy/git/github.com/shitchell/playlite/node_modules/playwright-core`.
- The registry (`spec/registry.json`, `app/ui/js/registry.js`) is the single source of truth for theme variables and settings: labels, types and basic/advanced level. Any new `--var` or setting needs an entry, with its default in `base.css` `:root` / `DEFAULT_SETTINGS`. The completeness tests fail otherwise. Make small, targeted edits to `spec/registry.json`, because parallel tasks may also be adding entries.
- Design constraint: "keep it lightweight for better performance on a wider range of devices". No new deps and no web fonts; CSS-only effects; respect `prefers-reduced-motion`.
- Never use `pkill -f <pattern>` inline in a `bash -c`; it matches its own shell. Kill by PID.
