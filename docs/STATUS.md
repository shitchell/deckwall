# deckwall build status (v0, v0.1)

Live board for the v0 overnight build (2026-12-03 → 04) and v0.1 (2026-12-04). Newest at top of "Log".

## Open items for Shaun
- ✅ **On the K88 (2026-12-04 morning):** deployed and running from Termux under the Termux:Boot supervisor (cert matched; reboot untested). 3 photos in album `photos`. Paired with the laptop satellite `libre`, now on the LAN at 10.0.0.20:8090 (token required; unauthenticated gets 401), so the work dashboard shows live Jira and ADO data. Those cards go grey when the laptop is away or asleep. The `~/Pictures` copies from the speed test were deleted from the SD card at your request.
- Found on the device: Termux's Python has no `os.link` (Android forbids hard links), so photo upload 500'd. Fixed with a test (rename fallback).
- ✅ **Live now on this laptop:** home node http://127.0.0.1:8088/ (tablet stand-in) + work satellite `libre` on :8090 (127.0.0.1 only), serving REAL Jira (20 issues) and ADO builds (10, one failed) on the `work` dashboard. Screenshots: `~/.local/share/deckwall-home/screenshots/` (kept out of git — work data). Running as PIDs 815906 (satellite :8090) and 815908 (home :8088), started with nohup from the repo with `bin/deckwall serve [--role satellite] --data ~/.local/share/deckwall-{satellite,home} --port … --host 127.0.0.1`; output in each data dir's serve.out/serve.err; they won't survive a reboot.
- ADO work items card is empty because nothing is assigned to you in ADO (you track work in Jira). Give the satellite's `ado-items` source a different `wiql` if you want it populated.
- Another self-inflicted token print: the T18B agent printed the satellite's own auto-generated node token while tailing its stderr. It was rotated immediately (the old token gets 401). Follow-up: `serve` should write the generated node token to a mode-600 file (`DIR/node-token`) and print only the path.
- Default node name = hostname, so home and satellite on the same machine collide (`libre`). The tablet will have a different hostname, but the default should probably be `<hostname>-<role>`.
- Security posture to confirm: the home node with no PIN lets anyone on the LAN run anything (command sources via the API), per your "can trust the lan if wanted". Browser-based attacks (rebinding, CSRF) are blocked by the Host and Origin checks. Satellites always require their token. Set a PIN on the tablet if the Wi-Fi isn't yours alone.
- With a PIN set: the settings and albums pages show a login box and retry after it; dashboard actions toast "login required — open /settings"; the kiosk's own client reports stay unauthenticated by design (sessions last 365 days).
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

## v0.1 task board
| U | name | state |
|---|---|---|
| 1 | registry | ✅ 96f3239 |
| 2 | visual system + presets | ✅ ba9de69 |
| 3 | drawer, sheets, back gesture | ✅ 8010e24 |
| 4 | settings page | ✅ bbcd715 |
| 5 | theme picker + editor | ✅ 9885ecf |
| — | world clock, strftime/tz, ticker | ✅ ae189c0, 5468edf |
| — | config/api support (presets, overlays, focus margin) | ✅ 6b36c09 |
| 6 | e2e, docs, fps overlay, K88 deploy | ✅ (uncommitted at time of writing) |

## K88 findings (v0.1 deploy)
- **Fully Kiosk takes left-edge swipes** for its own menu, at least 29 px in, so deckwall's left-edge swipe (drawer / Back) never reaches the page on the tablet. The right-edge swipe Back works, and so do the ☰ icon and Android Back. Fix on the device: turn off Fully's swipe-to-open-menu (it's a Fully setting, or Kiosk mode), or widen deckwall's edge zone. Not changed.
- The `world` clock card was added to the tablet's `work` dashboard (landscape grid 5×3, world in column 5; portrait grid 2×8, world in rows 7–8). In portrait the big local time is clipped under the card title: the clock view overflows a 2-row slot when `showLocal` + `showDate` + 3 zones are all on.
- The `iss` source times out on the tablet (its card shows `*, *`); the BTC unit is clipped (`US`) in a 1×1 portrait card; the Jira count chip sits under the ☰ icon.

## Before merging v0.1
- Make commit ae189c0 self-contained: move the `nowTickOf`/`viewTick`/tick-slot part of card.js from 6b36c09 into it (fixup rebase while no agents are editing the tree), or squash-merge v0.1.

## v0.1 follow-ups (from the final cross-module review)
- DRY: one outbound HTTP helper (sources/webhooks/nodes); `parse_duration(x, default=)` instead of four fallback copies; shared JS helpers (`isObj` ×7, dashboard list, a `page.js` for the settings/albums helpers, `api.sendForm`).
- Trim the tolerant shape handling in `app.js`/`chrome.js` now that the live contract is pinned; rename `visible_cards` (it carries source ids); rename the `__dw*` DOM expandos (a grep for the name won't find them).
- A shared context test-vector file so the server and client `when` contexts can't drift.
- A fake clock for `test_scheduler` (12 s of real sleeps; could get flaky on slow machines); silence the BrokenPipe noise in the `test_sources` stub.
- `scripts/deploy`: put the ~25 hard-coded install paths behind one NAME variable.
- `serve` writes a generated node token to a mode-600 file instead of stderr; default node name `<hostname>-<role>`.
- Polish seen in screenshots: the todo chip counts all items, not remaining; in landscape the faint menu icon shares the top-right corner with card chips.
- Webhook pause/failure status and node-token management in the settings UI.

## Log
- 10:20 v0.1 U6: `tests/e2e/run-all.sh` runs all four e2e scripts on Chromium (newest) and 106: all pass (screenshot now also checks the world clock's 3 rows and `?fps=1`). docs/config.md: presets, 409, overlays, `{"theme"}` action, default gestures, `focus.margin`, drawer/sheet/scrim, `--card-style` `:root` limit, registry, IANA/%Z server rules. `?fps=1` / `debug.fpsOverlay` added. Deployed to the K88 (`--worktree`); on-device rAF fps 60 for solid and glass on main/work/photos (glass main had one 22 and one 51 one-second sample among 18). Fully's left-edge swipe steals deckwall's drawer gesture (see K88 findings).
- 07:30 Deployed to the K88; Termux:Boot installed; fixed the missing os.link on Android; 3 photos uploaded; tablet paired with the work satellite (satellite now listens on 0.0.0.0:8090, auth required).
- 04:45 Final-review fixes committed (README + docs/config.md, demo on 127.0.0.1, serverUrl removed, 2 KB event values, cached settings, connection cap). 569 Python + 552 JS tests green; e2e passes on Chromium 158 and 106. 41 commits on `v0`, not merged to `main`. Both local nodes restarted on the final code.
- 04:15 Final review: no Critical issues. Fixing README/config docs, demo binding to 127.0.0.1, the dead serverUrl setting, event-buffer memory and cached settings reads; the rest is listed as v0.1 follow-ups.
- 04:00 All v0 tasks committed except the on-device deploy. Full suite: 559 Python + 545 JS tests green. Both local nodes restarted on the final code (Jira 20 / ADO builds 10 ok). Final cross-module review running.
- 03:40 T18B live: real Jira and ADO data on the work dashboard via the satellite. Fixed the ado-workitems cross-project link bug. T16 passes e2e on real Chromium 106.
- 02:40 UI batch committed (T13–T15; 544 JS tests). Review catches: cubic markdown regex (24 s → 35 ms), sandboxed-iframe API access (CSP + server checks), touch swipes swallowed by scrollable cards, prototype pollution via ui keys. Remaining: T7 fixes, T11 implementing, then T12, T16, T18B.
- 01:30 T6, T8 and T9 committed (secret redaction, stale-checklist guard, same-second reload fix). T11 started. T14 in review; T7 and T10 fixing.
- 00:40 G2 complete (T2–T5 committed). T8 in review; T9, T10, T13 and T14 implementing; T6 and T7 fixing review findings.
- 00:05 Reviews returned fixes for T3, T4 and T5; maxBodyMB default lowered to 64. G3 (T6, T7) started early.
- 23:35 Session restart wiped the scratchpad, so the brief moved to `docs/plans/2026-12-03-v0-agent-brief.md` and this board moved here. G2 (T2–T5) is running in parallel.
- 23:25 Found that the run had stalled after T1: the orchestrator ended its turn without launching G2. Resumed.
- 23:15 T1 scaffold committed.
