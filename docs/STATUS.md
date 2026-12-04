# deckwall v0 — build status

Live board for the overnight build (2026-12-03 → 04). Newest at top of "Log".

## Open items for Shaun
- ⚠️ **Rotate leaked work secrets.** The credential-discovery agent printed them into the session transcript (masking regex failed): WORK_AZURE_PAT/AZURE_PAT, JIRA_TOKEN/JIRA_PAT, CLIENT_AZURE_PAT, TAILSCALE_TOKEN, AZURE_EMAIL_CLIENT_SECRET, plus an old commented-out AZURE_PAT. The local log copies are scrubbed, but the values already reached the model API. Rotating the Jira or work PAT means re-staging them for the satellite.
- This laptop's `~/.config/jira/config` token is stale (it differs from work-laptop's JIRA_TOKEN). Left unchanged.
- The K88 died (battery) at ~23:30. Task 17 (deploy) is deferred until it's charged.
- Manual step after the deploy: set Fully Kiosk's Start URL to `http://localhost:8088/`.

## Task board
| T | name | state |
|---|---|---|
| 1 | scaffold | ✅ 30f1041 |
| 2 | expr + rules | in review |
| 3 | template + pick | fixing review items |
| 4 | events | fixing review items |
| 5 | httpd | fixing review items (auth-bypass path, header injection, memory) |
| 6 | config | implementing |
| 7 | albums | implementing |
| 8 | sources + actions | — |
| 9 | plugins | — |
| 10 | scheduler | — |
| 11 | api/server | — |
| 12 | cli | — |
| 13 | ui core | — |
| 14 | views | — |
| 15 | gestures/demo | — |
| 16 | settings/e2e | — |
| 17 | deploy K88 | deferred (tablet dead) |
| 18 | work satellite | — (creds staged: Jira ✓, ADO work ✓) |

## Notes to pass to later tasks
- T11: the SSE writer must skip the `id:` line when an event has no `id` (the bus's `subscriber.dropped` marker carries `last_id` instead).
- T11: validate `when` up front with `expr.parse` and return 400 on a bad filter (the bus silently matches nothing).
- T11: use `httpd.content_disposition()` for zip downloads; pass `max_body=maxBodyMB*1024*1024` (default now 64).
- T11: emit snapshots, not live dicts (e.g. `screen.changed`).
- T11: §1.9's `settings.auth.pin` / `settings.node.token` now live in secrets (`_auth.pin`, `_auth.tokens`, `_node.token`, `_nodes.<name>.token`), per the §1.6 T6-review decisions. `undo()` returns None when empty → 409. Map albums `.status` errors straight through. Run config writes, album media and zip in the executor.
- T13: layout placements count from 0, with `col + colspan <= cols` (validated server-side).

## Log
- 00:05 Reviews returned fixes for T3, T4 and T5; maxBodyMB default lowered to 64. G3 (T6, T7) started early.
- 23:35 Session restart wiped the scratchpad, so the brief moved to `docs/plans/2026-12-03-v0-agent-brief.md` and this board moved here. G2 (T2–T5) is running in parallel.
- 23:25 Found that the run had stalled after T1: the orchestrator ended its turn without launching G2. Resumed.
- 23:15 T1 scaffold committed.
