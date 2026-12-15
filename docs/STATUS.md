# deckwall status

As of 2026-12-06. Everything is on `main`, as **version 0.3.0**; there are no other branches or worktrees. Since v0.1, `main` gained: typed table columns, fit-to-width text, the World card, Outlook/Teams counters, LAN deploys, long-press edit mode, two-finger gestures and the dashboard pager, the circle gesture, row actions and menus, row details, Jira transitions, ADO failure details, and `links.openIn` with `bin/deckwall-browser`. See `DECISIONS.md`.

Decisions and their rationale are in [`DECISIONS.md`](DECISIONS.md).

## Open items (2026-12-09, after v0.9.1)

- **All-day meetings in a table `time` column** (v0.10.0): a `type: "time"` column with `end` shows an all-day meeting as `00:00–00:00`; the calendar *view* handles `all_day`, the table doesn't. Until it does, the K88 Today card keeps the plugin's 24h `time` text (so it won't follow a 12h `clock`). Fix: honour a row's `all_day` (e.g. an `allDay` column option, routed through `units`), then move the Today card to `start`/`end`.

- **1×2 Claude card on `work`** (Shaun's deferred item): the reserved `claude` card is full-screen today; needs a slot on `work` and addressable Claude cards.
- **Unread ✓ (mark read)**: "looks good" (Shaun), but a real Graph mark-read of a chat and an email isn't confirmed yet.
- **Dashboard pager smoothness** (measure on the K88 by eye, not from screenshots).
- **Flaky e2e**: `chrome-touch` two-finger dashboard swipe failed once when run alongside the unit suite (passes alone).
- **Session hooks**: Claude Code sessions started before a new hook *event* was added (SubagentStart, StopFailure, PreCompact/PostCompact) need a restart to report those states.
- **Following a satellite to a new LAN address** (2026-12-15, `feat/node-follow`): built and tested (unit + a real home/satellite pair, incl. a relay spoof). To do on rollout: release it so the satellites get `POST /api/node/prove` (an older satellite is never followed; the home logs that it needs updating); a hand check by moving the K88 and libre to another Wi-Fi. The work laptop (tunnel/port forward) is out of scope: re-pair it. See DECISIONS "Following a satellite to a new address".
- **Accepted risk** (Shaun, 2026-12-09): a home without a PIN lets any LAN device run commands on paired satellites; set a PIN to close it.

## Open items for Shaun

**Security**
- *(Closed 2026-12-06, by Shaun)* The leaked-work-secrets item.
- *(Confirmed 2026-12-04)* Security posture: the home node with no PIN is open to the LAN by your choice; the Host and Origin checks block browser-based attacks, and satellites always require their token. Set a PIN in `/settings` → Security if the tablet's Wi-Fi isn't yours alone.

**The tablet (Fully Kiosk)**
- **Turn off Fully Kiosk's left-edge swipe menu** (deferred; Shaun couldn't find the setting and isn't worried for now, 2026-12-06). Fully takes left-edge swipes (at least 29 px in), so deckwall's left-edge drawer swipe and Back swipe never reach the page. The right-edge swipe, the ☰ icon and Android Back all work. (Decided 2026-12-04: change the Fully setting rather than widen deckwall's edge zone.)
- *(Done 2026-12-06)* Fully's Start URL is `http://localhost:8088/`.

**LAN-only operation of the K88** (done 2026-12-04)
- Deploys, a shell and logs go over ssh (Termux sshd :8022, started at boot): `k88-tablet/tablet/deploy`, `tablet/tx`. Screens reload themselves after a deploy that changes the UI. Screenshots and starting Fully use adb over Wi-Fi (`tablet/shot`, `tablet/adb`, which pins the tablet by serial), and Wi-Fi adb needs USB once after each reboot (`tablet/adb tcpip 5555`).

**Releases and auto-update** (branch `feat/auto-update`, not merged or released yet)
- Asked by Shaun: "we should add to the board some easy way to auto-update :p we should have this on github, and i wouldn't mind a quick/easy way to push and create a new release with auto updates that check or tags + pulls or something :p"
- **Built:** `scripts/release [patch|minor|major|X.Y.Z] [--dry-run]` (bump, notes into `CHANGELOG.md`, test, commit, tag, push, `gh release create` with a tarball and `.sha256`); the updater (`app/updater.py`: checks the GitHub release list every `update.every`, installs in `auto` mode, exits 75 to restart); the crash-loop rollback at startup (`app/bootguard.py`, `APP.trial.json`, `APP.prev`); refresh of unmodified plugin copies; `GET/POST /api/update…` (plus satellites through the home node); the System → Updates panel; `deckwall update status|check|apply`. Settings `update.mode` (`auto`), `update.every` (`6h`), `update.prerelease`; the repo is pinned in code (`shitchell/deckwall`, override only by the env var `DECKWALL_UPDATE_REPO`), and downloads only from GitHub's hosts. See [deploy.md](deploy.md#releases) and DECISIONS "Releases and auto-update".
- **To do on rollout:** (1) merge, then cut the first release with `scripts/release` (0.3.0 → 0.3.1); (2) the K88: `~/deckwall-app` is already an installed copy and its boot script restarts on any exit; add the mid-swap recovery line to the boot script ([deploy.md](deploy.md#recovering-from-a-crash-mid-swap)) and deploy the merged `main` once so it runs the updater; (3) `libre`'s satellite runs from the `~/projects/deckwall` checkout, which never updates itself: move it to `~/deckwall-app` ([deploy.md](deploy.md#moving-a-node-from-a-dev-checkout-to-an-installed-copy)) and change its unit's `WorkingDirectory` and `ExecStart`, and add the `ExecStartPre=` recovery line; (4) the same for the `work` satellite if it runs from a checkout; (5) a hand check: cut a second release and watch a node go `available` → `restarting` → `trial` → `up-to-date`, and the satellites' rows on the tablet's System page.

**⏭️ NEXT (requested by Shaun 2026-12-06, for a new session)**

Shaun's list, verbatim, with notes on what already exists:

1. "a small 1x2 claude card on the work page that claude can update with arbitrary stuff"
   - **Exists:** the reserved `claude` source/card/dashboard, set with `PUT /api/claude/card {title?, view?, data?, md?, html?, options?}` (`docs/api.md`, "Screen, show and the claude card"), the `deckwall card` CLI, and the Claude skill (`docs/claude-skill`). Today it's a full-screen dashboard.
   - **Needs:** a 1×2 slot on `work` (a second card with the same `claude` view, or the reserved card placed on `work`), and a decision on whether several Claude cards can be addressed by id.
2. *(Done 2026-12-06, merged to `main`, live on the K88)* "a claude status thingy tied to one or more satellites which reports the number of active claude sessions and which are idle / waiting on a response from me"
   - **Built:** `session-live.sh state` hooks write `state=` into `~/.claude/live` markers (dotfiles); the satellite plugin `claude-sessions` (`examples/satellite-work/plugins/claude_sessions.py`, [satellites.md](satellites.md)) counts live sessions (pid, comm and start-time checks) and returns `{total, working, needs_you, items}`; the generic `merge` source kind combines several satellites ([config.md](config.md#sources)).
   - **Changed 2026-12-07 (merged to `main` at d26bff7; both machines' settings now use `state stop`):** three observable states instead of `working`/`needs-you`: `working` (the parent session), `subagents` (its turn ended, subagents still run) and `idle`; parent wins. The hook also records `agents=` (subagent ids) from new `SubagentStart`/`SubagentStop` entries, and a subagent's tool calls no longer mark the parent working. The plugin returns `{total, working, subagents, idle, items}` (no `needs_you`), rows `status` `running` / `background` / `idle`; the table's `status` column has a new `background` kind (a slower dotted spinner). **To do on rollout:** the dotfiles hook + `~/.claude/settings.json` hook entries on `libre` and `work`, the plugin on both satellites, and the tablet's `claude-status` card (its `needs_you` chip and `needs-you` cue rule). See DECISIONS "Claude status: three observable states".
   - **Changed 2026-12-07 (branch `feat/claude-needs-you`, not merged or deployed yet):** a "needs you" flag again, set only by what the hooks can observe: a question on screen (`PreToolUse` `AskUserQuestion`) or a permission / input prompt (`Notification`). The marker gains `needs=<origins>` (`main` or a subagent's `agent_id`); while it is set the row's `state` is `needs-you` and `status` `warn` (the amber !), over the kept `state=`. The plugin returns `{total, working, subagents, idle, needs_you, host, items}`. See DECISIONS "Claude status: a needs-you flag for questions and permission prompts". **To do on rollout:** (1) the dotfiles hook (`session-live.sh`, branch `feat/session-live-needs-you`) on `libre` and `work`; (2) `~/.claude/settings.json` on both: add a `PreToolUse` entry, matcher `AskUserQuestion` → `state needs-you`, and split `Notification` into `permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input` → `state needs-you` and `idle_prompt` → `state stop` (hook first, then settings: the old hook would read `needs-you` as `stop`, and the new one ignores nothing it gets from the old settings); (3) the plugin on both satellites; (4) optionally, on the tablet's `claude-status` card, a cue rule (`row.state == 'needs-you' && 'state' in change.fields`) and a `data.needs_you` chip; (5) a hand check: a question and a permission prompt each show `!`, and the row returns to its state after answering.
   - **Changed 2026-12-07 (branch `feat/claude-shells`, not merged or deployed yet):** a "shell running" indicator. The hook records running shells as `shell=` marker lines (foreground Bash calls from a new `PreToolUse` `Bash` hook, background shells from `Stop`'s `background_tasks`); the plugin shows `shell` (an accent `>_`) when only a shell runs, and `shell-stuck` (a red `>_`, outranking working and subagents) when a shell has run over `shell_stuck_after` (300 s) and its command matches `shell_stuck_pattern` (grep, while, for, ...). Rows gain `shells`, `shells_bg`, `shell_stuck`, `stuck_command`; totals `shells` and `stuck`. See DECISIONS "Claude status: a shell-running indicator". **To do on rollout:** (1) the dotfiles hook (`session-live.sh`, branch `feat/session-live-shells`) on `libre` and `work`; (2) `~/.claude/settings.json` on both: append to the existing `PreToolUse` list an entry `{"matcher": "Bash", "hooks": [{"type": "command", "command": "bash ~/.claude/hooks/session-live.sh state shell-start"}]}` (libre already has `AskUserQuestion` there, work a `Bash` guard plus `AskUserQuestion`; keep them); hook first, then settings (the old hook ignores an unknown event); (3) the plugin on both satellites (the options can stay at their defaults); (4) deckwall `main` on the K88 (the `shell` / `stuck` status kinds); (5) optionally, on the `claude-status` card, a cue rule for `row.state == 'shell-stuck'`, a `data.stuck` chip, and `{{item.stuck_command}}` in the row detail; (6) a hand check: a background `sleep 30` shows `>_` after the turn ends and clears after it exits; a `while sleep 5; do grep -c x /etc/hostname; done` in the background turns red 5 minutes after it started.
   - **Changed 2026-12-08 (branch `feat/claude-compact-errors`, not merged or deployed yet):** three more shown states. `context-full` (status `full`, a filled gauge) and `errored` (status `bad`, the ✗) when the session's last turn ended on an API error (`StopFailure`; `context-full` when the context is full), ranked 2nd; `compacting` (status `compacting`, the gauge squeezing) while a compaction runs, ranked 4th. The marker gains `failure=` and `compacting=`; rows gain `failure` and `compacting`, totals `context_full`, `errored` and `compacting`. See DECISIONS "Claude status: context full, compacting and errored". **To do on rollout:** (1) the dotfiles hook (`session-live.sh`, branch `feat/session-live-compact-errors`) on `libre` and `work`; (2) `~/.claude/settings.json` on both: add `StopFailure` → `state stop-failure`, `PreCompact` → `state compact-start` and `PostCompact` → `state compact-end`, each `{"hooks": [{"type": "command", "command": "bash ~/.claude/hooks/session-live.sh state <event>"}]}` with no matcher; hook first, then settings (the old hook ignores an unknown event); (3) the plugin on both satellites; (4) deckwall `main` on the K88 (the `full` / `compacting` kinds and the `bad` word); (5) optionally, on the `claude-status` card, a cue rule for `row.state == 'context-full'` or `'errored'`, and `{{item.failure}}` in the row detail; (6) a hand check: run `/compact` in an idle session and see the gauge squeeze, then clear; a full context (or any failed turn) shows the gauge (or ✗) until `/compact` or the next prompt.
   - **Changed 2026-12-08 (branch `feat/table-drop-columns`, not merged or deployed yet):** a table column option `drop` hides a column whole when the table lacks room (it overflows, or an `ellipsis` cell is cut); see DECISIONS "Tables: a `drop` column option". **To do on rollout:** on the tablet's `claude-status` card, set the compact host column to `{"key": "host", "drop": true}` (not the `focused` overlay's).
   - **Live:** satellites `libre` and `work` (the work laptop); card `claude-status` reads the merge `claude-all`. Rows show the session name, host (`rc` for Remote Control sessions) and last update, sorted newest first; tap a row when focused to see Claude's last message.
3. *(Done 2026-12-06, merged to `main`)* "an update thingy that can be tied to any card with separate options for sound (at least 3 or 4 different options to start with) + highlighting (for some configurable duration) what changed / what is new on the card"
   - **Built:** per-card `cues` (Basic and Advanced rules on a diff; sounds `chime`, `ping`, `pop`, `alert`; highlights `tint`, `badge`, `pulse`, `field`; held while off-screen or with the screen off), `settings.cues.*`, and the cues form in `/settings` ([config.md](config.md#update-cues)). E2E `tests/e2e/cues.mjs` passes on Chromium 106 and the newest. Autoplay works in Fully with no gesture (checked on the K88).
   - **Hand check passed** (Shaun, 2026-12-06): the ping and pulse fired on the K88 when a session started needing him. `cues.holdMax` stays at 1 h (his call).
   - Design and plan: `docs/plans/2026-12-06-claude-status-and-cues{-design,}.md`.
4. *(Done 2026-12-06, per Shaun: deployed and live)* "improving the jira rows to be more information dense"
5. *(Done 2026-12-06, per Shaun: deployed and live)* "improve the unread counter to have less dead space and be more aligned"
6. *(Done 2026-12-06, branch `feat/focus-magnify-fade`, merged to `main`)* "fixing some of the cards to not maximize if there is no benefit / adding a thing so that maximized cards zoom (e.g.: tapping on the world clock right now just fills the whole screen with a lot of dead space and a tiny clock; wouldn't be so bad if the clock zoomed in)"
   - **Built:** per-card `focus`: `"expand"` (default), `"magnify"` (scale the card's own layout, centred, to fit the focus box) or `false` (a tap doesn't focus; the sheet hides "Focus"). [config](config.md#cards); design `docs/plans/2026-12-06-focus-magnify-and-overflow-fade-design.md`; e2e `tests/e2e/magnify.mjs`.
7. *(Done 2026-12-06, same branch)* "can you add one more todo for adding a fade at the bottom of containers where there is overflow content to be shown?" (2026-12-06)
   - **Built:** `overflow.js` + a 2-stop `-webkit-mask-image` on `.fade-bottom`; theme var `--fade-size` (2em; 0 = off); card bodies and `logtail`. e2e `tests/e2e/overflow-fade.mjs`.
   - **Checked on the K88 (2026-12-06):** magnify is sharp and centred (world clock); the fade shows on the ADO and Jira cards. Live cards set to `magnify`: world, btc, iss, load, weather, joke.
   - **Masks cost nothing measurable:** with the fps overlay on `work` (glass theme), 20 fps with the fade vs 18 with `--fade-size: 0` on the two fading cards.

**Unread: mark as read** *(2026-12-07, merged to `main` at `a84bf78`, live on the K88)*
- Shaun: "on the unread full/focused view, it'd be nice to have a little left-most (or right-most?) column where i can mark a message as read :)" and "can we skip the border-bottom on the last row of the table?"
- **Built:** the `m365-unread` plugin's `mark-read` action (mail `PATCH isRead`, chats `markChatReadForUser`); a generic table `action` column (a ✓ button per row; the row dims while it runs); no rule under any table's last row. See DECISIONS "Unread: a ✓ column marks a message read".
- **Rolled out 2026-12-07:** the plugin and the source's `actions` on `work` and on the tablet; the ✓ column first in the tablet's `m365` card. Shaun, 2026-12-07: "the mark-as-read feature looks good :)". Not yet confirmed: an actual mark-read of both a chat and an email through Graph.

**Outlook calendar** *(2026-12-08, branch `feat/m365-calendar`, not merged or deployed yet)*
- Shaun: "i think i want to show my outlook calendar meetings for the day :) it should be configurable to show the week, month, day, and an option to exclude any meetings past or show meetings from today even if they've passed already. for my initial run, i'd want it to show the day view and hide past meetings"; week and month: "group for week view, calendar grid for month"; then "oh, can we have it show any meeting agenda notes + invitees + organizer details in the focused / expanded view?"
- **Built:** `m365-unread` `what: calendar` (`range` day/week/month, `past` hide/show, `declined`), output `{value, label, range, today, start, end, count, items, days}` ([satellites.md](satellites.md#outlook-calendar)); focused-tap row details (Join/Open link, organizer, invitees, notes; long-press opens), a `breaks` template filter, accent-coloured links in card markdown, a new `calendar` view (month grid) and a table `empty` option ([config.md](config.md#calendar-cards)). See DECISIONS "Outlook calendar". E2E `tests/e2e/calendar.mjs`.
- **To do on rollout:** (1) the plugin (`examples/satellite-work/plugins/m365.py`) on the `work` satellite (hot-reloaded); (2) a `calendar` source on `work` (`config/sources/calendar.json`: `{"what": "calendar", "range": "day", "past": "hide"}`, `every` 2m) and its copy on the tablet with `"node": "work"`; (3) deckwall with the `calendar` view and table `empty` on the K88; (4) the `today` card (the day `table` in config.md "Calendar cards") placed on the tablet's `work` dashboard; (5) a hand check: the meetings match Outlook, the one in progress is marked, an ended one leaves within 2 minutes, a focused tap shows the organizer, invitees and agenda, and its Join link (or a long-press) opens the Teams meeting (via `links.openIn`); check a real Outlook body's notes read cleanly (the Teams block cut off). Week/month cards later, if wanted (each needs its own source).

**Graphical config** *(2026-12-08, branch `feat/graphical-config`, not merged or deployed yet)*
- Shaun: "basically everywhere where i presently have to edit settings using only JSON, i'd like a graphical way to edit those settings :p" and "it won't be done until everything that currently requires modifying json is replaced with a graphical settings changer." Design: `docs/plans/2026-12-08-graphical-config-design.md`; DECISIONS "Graphical config: schema-driven forms replace JSON-only editing".
- **Phase 1 done (foundation + sources):** schemas in `spec/schemas/` (format in its README), `GET /api/schemas`, the generic renderer `app/ui/js/schemaform.js`, Form / JSON tabs in the source editor (Save, Delete and Test from either tab; server errors on their fields), a schema for every source kind and common field, plugin `OPTIONS` normalised (`examples/satellite-work/plugins`, `docs/config.md` "Plugins"), and `GET /api/nodes/{name}/plugins` so a satellite-backed plugin source shows its plugin's options. E2E `tests/e2e/settings-forms.mjs` on both builds.
- **Phase 2 done (shared editors, 2026-12-09):** `app/ui/js/editors.js`: `expr` (parsed as you type, "now: true/false", keys hint), `template` (untrimmed, `template.check` with a Python twin and vectors, a preview), `rule` (rows of when + value, "now" on the winning row), `mergeRule` (when + CSS properties / theme variables), `action` (every `actions.js` action, or a list; a test keeps it in step), `sourceAction`, `gesture` (type, direction, zone, fingers, condition snippets, `do`), `icon`, `sort`, and the `dashboard`/`theme`/`card`/`menu` pickers. The Phase 1 stand-ins in `spec/schemas/sources.json` use them (the `todo` markers are gone). The settings `cues.enabled`, `theme`, `dashboard`, `sourceEvery`, `menuIcon.style` and `gestures` use them through a registry `schema` key, with Save and Revert. A source's Test runs on its satellite when `node` names one. E2E `settings-forms.mjs` covers the new editors on both builds.
- **Phase 3 done (cards, 2026-12-09):** `spec/schemas/cards.json` (the common fields, an options form per view through `ref`/`defs`, table columns with every type and option, stack sections, counters, clock zones, kv rows, calendar, photo fit), the `focused` overlay over the same forms (sparse; unset fields show the card's values; "Copy the card's columns"), and the update cues folded into the card form (`app/ui/js/cardeditor.js`; one card object, one Save, so the old "Save cues drops unsaved card edits" gotcha is gone). New schema format pieces: `defs`/`ref`, an object `shorthand` (string columns), `readOnly`, `blank`, `multiline`, `boolOrNumber`, boolean select options. The card editor emits `configchange` on every edit (the preview hook). Every demo card and the tablet's cards (as placeholder fixtures, `tests/fixtures/cards.json`) round-trip; each view exports `OPTION_KEYS`, checked against its schema. E2E `settings-forms.mjs` covers the card form on both builds.
- **Phase 4 done (the rest, 2026-12-09):** schemas and Form / JSON tabs for dashboards (cards as ordered card pickers, title, theme, bare; `layouts` shown in the form as a map per orientation, with "Show it on the screen" and a link to the dashboard; since v0.8.0 they are edited graphically there, in edit mode: move and resize, the Cards tray, the Grid steppers, Remove, Auto… / Create layout), menus (items as folded rows: label, `do`, `when` with condition snippets, ask first, and an optional `from` with its source action and arguments), webhooks (URL, `when` parsed as you type and now also on save, method, headers, a body that is the default, text or JSON) and themes (name, `vars` with registry controls, `css` as a text box, the picker tile `preview`). A command source's `cmd` is text (by the shell) or a list of arguments (no shell), and an http source's or request action's `body` is None / Text / JSON, so neither needs JSON. New widgets `layouts`, `themeVars`, `textOrJson`, `textOrList`; new schema keys: object `optional`/`addLabel`, map `keyOptions`, `readOnly` on structures, expr `now`/`snippets`. Every `json` setting has a registry `schema` (`chrome` as UI part → style rules, `nodes` read-only, `open.command` and `server.allowedHosts` as lists), checked by the tests, so no setting needs JSON. The whole-settings panel is "Edit as JSON: all settings". Fixtures for every kind (`tests/fixtures/{dashboards,menus,webhooks,themes}.json`, the tablet's shapes with placeholder names) round-trip byte for byte (`tests/js/kindforms.test.mjs`). E2E `settings-forms.mjs` builds a dashboard, a menu with `from`, a webhook and a theme, and edits `server.allowedHosts` and `open.command`, with forms only, on both builds. The inventory of what is edited where and what stays JSON by nature: [`graphical-config-audit.md`](graphical-config-audit.md) (Phase 5 audits against it).
- **Satellites done (2026-12-09):** a satellite has no UI, so the home's `/settings` edits it. **Editing:** at the top picks this node or a paired satellite (in the hash: `#node=<name>/sources/<id>`), with a banner "Editing satellite <name>" (its version; a note when it is older). For a satellite the page shows only what it uses: Data sources (its sources with Form / JSON, Test running on the satellite, its own plugins' options; a note when the home has a same-id copy that passes options to it, with links both ways), its settings (registry entries marked `"roles": ["home", "satellite"]`: `sourceTimeout`, `node.name`, `discovery.*`, `open.command`, `server.port`, `server.maxBodyMB`, `server.allowedHosts`, `update.*`), its secrets (write-only), its update status, its recent changes and undo, "Edit as JSON: all settings" and its plugins. The home proxies `/api/nodes/{name}/config...`, `/secrets...`, `/sources/{id}/test`, `/schemas`, `/registry`, `/health` with the stored pairing only (`app/node_config.py`); writes need the kiosk or a login. The forms use the satellite's own schemas and hide settings its registry doesn't know; an older satellite without them gets the home's, said in the banner. E2E `tests/e2e/settings-satellite.mjs` (a real satellite process) on both builds. See DECISIONS "Editing satellites from the home's settings page". **To do on rollout:** deploy to the K88 (the proxy and the page are the home's; the satellites need no update, since it calls routes every satellite already has, and the new `roles` flags come from the home's registry); a hand check from the tablet: edit a source and `open.command` on `libre`.
- **Final audit (2026-12-09, branch `fix/final-json-gaps`, on v0.9.0):** three gaps closed (the action editor offers `{"edit": "layout"}`; a satellite has a Webhooks panel; a command's Text-mode `cmd` is always multi-line), two data-loss bugs fixed (a dashboard's layouts edited in the JSON tab and saved from the Form tab were replaced by the server's; **New** with an existing id opened an empty object over it, now it opens the existing one) and `chrome["show-close"]` is applied. **The graphical-config project is complete pending this patch** (merge and release). See DECISIONS "Graphical config" (the final audit note) and [`graphical-config-audit.md`](graphical-config-audit.md).
- **Still JSON after Phase 4** (all JSON by nature; see the audit): a static source's `value`, an http or webhook body in JSON mode, a `set` action's values, a value rule row written as `{when, ...keys}`, "Other fields", and the fallbacks for shapes a form can't show (an unknown view's options, an unknown action, an unknown plugin's options, a misfit value).
- **Still JSON after Phase 3:** a card's `options` for a view with no form (only the reserved `claude` card's payload view) and an unknown view; a `set` action's values, a static source's `value`, an http `body` (any JSON by nature); a value rule row written as `{when, ...keys}`; a command `cmd` written as a list; "Other fields" (keys a schema doesn't know, by design); the phase-4 kinds below.
- **Still JSON after Phase 2** (later phases): the `json` settings (`chrome`, `nodes`, `open.command`, `server.allowedHosts`: phase 4); a static source's `value` and an http `body` (any JSON by nature; they stay JSON fields); a `set` action's values (any JSON); a value rule row written as `{when, ...keys}` (its keys as JSON); a command `cmd` written as a list (shown as JSON); the stored-settings JSON panel (an advanced view by design); cards (done in phase 3), dashboards, menus, webhooks and themes (phase 4).
- **Next phases:** 4. dashboards, menus, webhooks, the `json` settings (`chrome`, `nodes`, `open.command`, `server.allowedHosts`), a theme's `css` and `preview`; 5. the audit (nothing requires JSON; full e2e; `config.md`, `USER-GUIDE.md`).

**fps: no regression** *(closed 2026-12-07)*
- The overlay read 11–20 fps on 2026-12-06, but only in readings taken around adb-over-Wi-Fi screenshots. Shaun watched it by eye on 2026-12-07: "frame rate seems solid :)". **Lesson:** don't read fps from `tablet/shot` screenshots; the capture itself drags the number down. Watch the overlay on the device.

**Layout edit mode** *(fixed 2026-12-07, live)*: margins instead of grid gaps, real-track snapping with a preview, clamped resize, long-press then drag. Hand check passed (Shaun, 2026-12-07: "i've checked the edit mode, it works famously :)"), including vertical long-press drags on scrolling cards.

**Element actions** (built overnight 2026-12-05; design and plan in `docs/plans/2026-12-05-element-actions*.md`)
- Live on the K88. The Jira card: tap a row opens it (`links.openIn`, default the local viewer); long-press opens `menus/jira-ticket` (Open, plus live transitions). ADO builds: tap a failed build to expand why it failed; long-press opens `menus/ado-build`.
- Verified on the device's server: forwarded Jira transitions work from the kiosk (loopback); from the LAN without a login they get 403 (the new remote-write guard).
- *(Checked by Shaun 2026-12-07)* The Jira and ADO row actions work. The in-app viewer can't show Jira or ADO: the frame fails with `net::ERR_BLOCKED_BY_RESPONSE` (the sites forbid framing), so use "Send to libre" or "Open in browser" for them. Sending links to libre works (2026-12-06) through `bin/deckwall-browser` as the satellite's `open.command`.

**Dashboard pager: optimise later** (Shaun, 2026-12-04: "a little noticeably laggy but acceptable. I'd like to play with more of this in the future and see what we can do to optimize it")
- Measure first: log frame times during a drag (the fps overlay's data) to the server, with blur on/off and keep/solid, on the K88.
- Ideas, cheapest first:
  - build the neighbour on the two-finger `touchstart`, not on the first move;
  - `contain: layout paint` on cards and on `#peek`;
  - a smaller blur radius while sliding (rather than none);
  - promote card layers only during the drag;
  - throttle `touchmove` handling to one transform per animation frame;
  - skip re-rendering `#grid` while paging.

**Laptop servers**
- *(Done 2026-12-04)* The work satellite runs as the systemd user service `deckwall-satellite` (`~/.config/systemd/user/deckwall-satellite.service`, `Restart=on-failure`, linger enabled), from the repo checkout. It starts at boot without a login. After changing satellite code: `systemctl --user restart deckwall-satellite`. Logs: `journalctl --user -u deckwall-satellite`, plus `logs/` in the data dir.
- The old home stand-in (`127.0.0.1:8088`, `~/.local/share/deckwall-home`) is no longer running (gone by 2026-12-06) and isn't needed: the tablet is the home node. Its data dir is left in place.

**Data**
- *(Closed 2026-12-07)* The ADO work items card: Shaun removed it from the dashboard long ago.
- **This laptop's `~/.config/jira/config` token is stale.** It differs from the work laptop's `JIRA_TOKEN`. Left unchanged.

**Decisions**
- All decisions that were awaiting you were confirmed on 2026-12-04 (see [`DECISIONS.md`](DECISIONS.md#decisions-confirmed-by-the-user-2026-12-04)). Rationale stays TBD where none was given.

## What's done

- **Photo fit (2026-12-04):** slideshow fit/fill plus letterbox (black, see-through, blurred copy) in Settings → Photos, with per-card overrides; image cards keep their contain default.

**v0 (2026-12-03 → 04, overnight, T1–T18)**

| Area | Done |
|---|---|
| Server | The server, written with the Python 3.8 standard library only: config store with backups and undo, write-only secrets, `when` rules, templates, `pick`, event bus, sources and actions, hot-reloadable plugins, scheduler, albums, screen/show/claude card, auth, nodes, webhooks |
| API and CLI | The full HTTP/SSE API, the CLI, and the Claude skill |
| UI | The no-build UI: dashboards, 13 views, gestures, chrome, the show overlay, settings and albums pages |
| Testing and deploy | The e2e harness, passing on a real Chromium 106; `scripts/deploy` |
| Work satellite | Jira, ADO work items and ADO builds, with real data |

**K88 deploy (2026-12-04 morning)**

| Item | State |
|---|---|
| Server | Runs from Termux under the Termux:Boot supervisor. The certificates matched, so Termux:Boot is installed. |
| Photos | Album `photos` (3 photos) on the SD card. The speed-test `~/Pictures` copies were deleted. |
| Satellite | Paired with the laptop satellite `libre` (10.0.0.20:8090) |
| Python suite | Passes on the tablet's Python 3.8, after two tests stopped assuming `os.link`, git and ImageMagick ≥ 7.1 |
| Fixes from the deploy | Photo upload fell back to rename when `os.link` is missing (859f5a5) |

**v0.1 (2026-12-04, U1–U6 plus dates and times)**

| Area | Done |
|---|---|
| Registry | Every theme variable and setting has a label, type and level; completeness tests enforce it |
| Look | M3 look, glass cards, background layer, 4 presets (with overlay semantics) |
| Navigation | Drawer, card sheet, edge-swipe and tap-outside back |
| Settings | Registry-driven settings page with Advanced folds, save on change and Undo |
| Themes | Theme picker and live editor, with an album background picker |
| Dates and times | `now`, `strftime`/`strftime_utc`/`tz`, the `clock` world-clock view, a shared ticker |
| Debugging | `?fps=1` / `debug.fpsOverlay` |
| Device fix | The K88's GPU (Adreno 405) mis-renders 3-stop gradients, so the Glass preset now uses 4 stops, with a guard test (f3a8b88) |
| Tests | `tests/e2e/run-all.sh` runs all four e2e scripts on the newest Chromium and on Chromium 106, and all pass |

v0.1 was deployed to the K88 (with `--worktree`). On-device fps was 60 for solid and glass themes on main, work and photos. Glass on main had one 22 and one 51 one-second sample among 18.

## Follow-ups and polish (v0.2 candidates)

Deduplicated from the final v0 review, the v0.1 cross-module review and the K88 findings.

**Device and UX**
- Fully's left-edge swipe: turn off its swipe menu, or widen deckwall's edge zone. This is pending your choice, above.
- The clock view overflows a 2-row portrait slot when `showLocal`, `showDate` and 3 zones are all on. The big local time clips under the title.
- The demo's `iss` source times out on the K88: its card shows `*, *`.
- The BTC unit clips (`US`) in a 1×1 portrait card.
- The Jira count chip, and in landscape any card chip, sits under the ☰ icon in the top-right corner.
- The todo chip counts all items, not the remaining ones.

**Settings UI**
- The theme editor should warn about 3-stop gradients. The K88's GPU draws a 3-stop gradient's first segment in the middle colour; 2 or 4+ stops are fine.
- Show webhook pause and failure status.
- Manage node tokens.

**Server**
- `serve` should write a generated node token to a mode-600 file (`DIR/node-token`) and print only the path, not the token.
- The default node name should be `<hostname>-<role>`, because home and satellite on one machine collide.

**DRY**
- One outbound HTTP helper for sources, webhooks and nodes.
- `parse_duration(x, default=)` instead of four fallback copies.
- Shared JS helpers: `isObj` (×7), the dashboard list, a `page.js` for the settings and albums helpers, and `api.sendForm`.

**Cleanup**
- Trim the tolerant shape handling in `app.js` and `chrome.js`, now that the live contract is pinned.
- Rename `visible_cards`: it carries source ids.
- Rename the `__dw*` DOM expandos, because a grep for the product name won't find them.
- `scripts/deploy`: put the ~25 hard-coded install paths behind one NAME variable.

**Tests**
- A shared context test-vector file, so the server and client `when` contexts can't drift.
- A fake clock for `test_scheduler`, which has 12 s of real sleeps and could get flaky on slow machines.
- Silence the BrokenPipe noise in the `test_sources` stub.

**Deferred by design**
- Drag-to-arrange layout editing.
- ~~Form-based card and source editors.~~ Superseded 2026-12-08 by the graphical config work (below).
- Playlists, more transitions and a slideshow control strip.
- Folder sync from satellites.

## History

| When | What |
|---|---|
| 2026-12-03 day | K88 Plan A set up: bloat removed, WebView 46→106, ISRG root, Fully and Termux sideloaded. The speed POC measured ~61 fps on WebView 106. Design brainstormed and validated, then named deckwall. |
| 2026-12-03 23:15 | v0 plan written. T1 scaffold committed. The tablet's battery died, so the K88 deploy was deferred, with local stand-ins for the home node and the screenshots. |
| 23:35 | A session restart wiped the scratchpad, so the agent brief and this board moved into the repo. Found that the run had stalled after T1, and resumed it. |
| 12-04 00:05–01:30 | G2 and G3 committed (expr/rules, template/pick, events, httpd, config, albums, sources, plugins). `maxBodyMB` lowered to 64. |
| 02:40 | UI committed (T13–T15). Review caught: a cubic markdown regex (24 s → 35 ms), sandboxed-iframe API access (fixed with CSP and server checks), touch swipes swallowed by scrollable cards, and prototype pollution via `ui` keys. |
| 03:40 | T18B live: real Jira and ADO data through the satellite. Fixed the ado-workitems cross-project link bug. T16 passes e2e on Chromium 106. |
| 04:00–04:45 | All v0 tasks committed. Final review: no Critical issues. Fixed the docs, the demo bind address, the dead `serverUrl` setting, event-buffer memory, cached settings reads and a connection cap. 569 Python + 552 JS tests green. |
| 07:30 | Deployed to the K88. Termux:Boot installed. Fixed the missing `os.link`. 3 photos uploaded. Paired with the satellite, which now listens on 0.0.0.0:8090 with auth required. |
| ~08:40 | v0.1 asked for (back gesture; "modernize"). Designed: drawer, M3, registry, theme editor. Rationale recorded at ~09:05. |
| 09:05–10:20 | U1–U5 implemented and reviewed. Decisions recorded: common tasks are basic; the left-edge swipe opens the drawer; the quick-pick asks before replacing rules. At ~09:55, dates and times were asked for and added: `now`, `strftime`, `tz`, the world clock. Then the cross-module review: no silent UTC, DST gaps, ticker resilience. |
| 10:20 | U6: `run-all.sh` passes on both builds. Docs updated. Deployed to the K88 (`--worktree`), with fps measured on the device. Found that Fully steals the left-edge swipe. Commits then squashed for bisectability (every commit passes the tests). |
| ~10:45 | Photo-fit setting asked for, and work on it started. The user found the Glass gradient missing on the tablet; diagnosed as a 3-stop-gradient GPU quirk and fixed with 4 stops at 10:54 (f3a8b88). Documentation wrap-up started (this file, DECISIONS, the user guide, CONTRIBUTING). |

Commits: `git log --oneline v0.1`. The per-task commit hashes are in the plans and in DECISIONS.
