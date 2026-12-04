# deckwall v0 — build status

Live board for the overnight build (2026-12-03 → 04). Newest at top of "Log".

## Open items for Shaun
- ✅ **Live now on this laptop:** home node http://127.0.0.1:8088/ (tablet stand-in) + work satellite `libre` on :8090 (127.0.0.1 only), serving REAL Jira (20 issues) and ADO builds (10, one failed) on the `work` dashboard. Screenshots: `~/.local/share/deckwall-home/screenshots/` (kept out of git — work data). PIDs/commands in the T18B report; started with nohup, so they won't survive a reboot.
- ADO work items card is empty because nothing is assigned to you in ADO (you track work in Jira). Give the satellite's `ado-items` source a different `wiql` if you want it populated.
- Another self-inflicted token print: the T18B agent printed the satellite's own auto-generated node token while tailing its stderr. It was rotated immediately (the old token gets 401). Follow-up: `serve` should write the generated node token to a mode-600 file (`DIR/node-token`) and print only the path.
- Default node name = hostname, so home and satellite on the same machine collide (`libre`). The tablet will have a different hostname, but the default should probably be `<hostname>-<role>`.
- Security posture to confirm: the home node with no PIN lets anyone on the LAN run anything (command sources via the API), per your "can trust the lan if wanted". Browser-based attacks (rebinding, CSRF) are blocked by the Host and Origin checks. Satellites always require their token. Set a PIN on the tablet if the Wi-Fi isn't yours alone.
- UI follow-up: with a PIN set, the kiosk needs one login (365-day session). The UI should route 401s to a login screen (T16 is adding the login box to the settings page).
- ⚠️ **Rotate leaked work secrets.** The credential-discovery agent printed them into the session transcript (masking regex failed): WORK_AZURE_PAT/AZURE_PAT, JIRA_TOKEN/JIRA_PAT, CLIENT_AZURE_PAT, TAILSCALE_TOKEN, AZURE_EMAIL_CLIENT_SECRET, plus an old commented-out AZURE_PAT. The local log copies are scrubbed, but the values already reached the model API. Rotating the Jira or work PAT means re-staging them for the satellite.
- This laptop's `~/.config/jira/config` token is stale (it differs from work-laptop's JIRA_TOKEN). Left unchanged.
- The K88 died (battery) at ~23:30. Task 17 (deploy) is deferred until it's charged.
- Manual step after the deploy: set Fully Kiosk's Start URL to `http://localhost:8088/`.

## Task board
| T | name | state |
|---|---|---|
| 1 | scaffold | ✅ 30f1041 |
| 2 | expr + rules | ✅ e8cea30 |
| 3 | template + pick | ✅ b8875c4 |
| 4 | events | ✅ 1d13ca7 |
| 5 | httpd | ✅ 61a348c |
| 6 | config | ✅ 3f93a2e |
| 7 | albums | ✅ 30af94e |
| 8 | sources + actions | ✅ 39f07bf |
| 9 | plugins | ✅ e7db839 |
| 10 | scheduler | ✅ 2806cb5 |
| 11 | api/server | ✅ c2058bb |
| 12 | cli | ✅ 02f119b |
| 13 | ui core | ✅ d86955b |
| 14 | views | ✅ d86955b |
| 15 | gestures/demo | ✅ d86955b |
| 16 | settings/e2e | ✅ 6ebbbe7 |
| 17 | deploy K88 | A ✅ adb643d; device run waits for the tablet |
| 18 | work satellite | ✅ A 6ce2b0e, B live run + fix b2b0588 |

## Notes to pass to later tasks
- T11: the SSE writer must skip the `id:` line when an event has no `id` (the bus's `subscriber.dropped` marker carries `last_id` instead).
- T11: validate `when` up front with `expr.parse` and return 400 on a bad filter (the bus silently matches nothing).
- T11: use `httpd.content_disposition()` for zip downloads; pass `max_body=maxBodyMB*1024*1024` (default now 64).
- T11: emit snapshots, not live dicts (e.g. `screen.changed`).
- T11: §1.9's `settings.auth.pin` / `settings.node.token` now live in secrets (`_auth.pin`, `_auth.tokens`, `_node.token`, `_nodes.<name>.token`), per the §1.6 T6-review decisions. `undo()` returns None when empty → 409. Map albums `.status` errors straight through. Run config writes, album media and zip in the executor.
- T11: call `scheduler.context_changed()` on `POST /api/client/state`, screen changes and settings changes. The server-side context must carry `screen.on`, `orientation` and similar keys from client reports. `/api/live` sends values from `scheduler.snapshot()`. Run `plugins.poll()` and `load_all()` in the executor (the swap is safe).
- T13/T15: the checklist toggle action must send BOTH `id` and `text` (the server rejects stale ids with "checklist changed, refresh").
- T16: plugin OPTIONS format is `{name: {type, default, label}}` (de facto, from the hackernews example).
- T13: layout placements count from 0, with `col + colspan <= cols` (validated server-side).

## Log
- 04:00 All v0 tasks committed except the on-device deploy. Full suite: 559 Python + 545 JS tests green. Both local nodes restarted on the final code (Jira 20 / ADO builds 10 ok). Final cross-module review running.
- 03:40 T18B live: real Jira and ADO data on the work dashboard via the satellite. Fixed the ado-workitems cross-project link bug. T16 passes e2e on real Chromium 106.
- 02:40 UI batch committed (T13–T15; 544 JS tests). Review catches: cubic markdown regex (24 s → 35 ms), sandboxed-iframe API access (CSP + server checks), touch swipes swallowed by scrollable cards, prototype pollution via ui keys. Remaining: T7 fixes, T11 implementing, then T12, T16, T18B.
- 01:30 T6, T8 and T9 committed (secret redaction, stale-checklist guard, same-second reload fix). T11 started. T14 in review; T7 and T10 fixing.
- 00:40 G2 complete (T2–T5 committed). T8 in review; T9, T10, T13 and T14 implementing; T6 and T7 fixing review findings.
- 00:05 Reviews returned fixes for T3, T4 and T5; maxBodyMB default lowered to 64. G3 (T6, T7) started early.
- 23:35 Session restart wiped the scratchpad, so the brief moved to `docs/plans/2026-12-03-v0-agent-brief.md` and this board moved here. G2 (T2–T5) is running in parallel.
- 23:25 Found that the run had stalled after T1: the orchestrator ended its turn without launching G2. Resumed.
- 23:15 T1 scaffold committed.
