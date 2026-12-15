# Satellites

A **satellite** is a deckwall node that runs sources on another machine, usually
because that machine holds credentials or network access the tablet shouldn't have
(a work laptop on the VPN, for example). The home node (the tablet) pairs with the
satellite and runs selected sources through it. Values come back over HTTP; the
credentials stay on the satellite. Source actions are forwarded the same way
(`/api/sources/{id}/actions/{name}`).

```
tablet (home, :8088) --POST /api/sources/{id}/run, Bearer node token--> laptop (satellite, :8090)
                                                                              |
                                                                    Jira / Azure DevOps
```

## The work satellite example

`examples/satellite-work/` is a ready-made satellite for Jira Cloud, Azure DevOps and Microsoft 365, plus the satellite's own Claude Code sessions:

| File | Kind | Returns |
|---|---|---|
| `plugins/jira.py` | `jira-search` | `[{key, title, status, assignee, url, priority, category, category_name, updated}]` (see [below](#jira-fields)) |
| `plugins/ado_workitems.py` | `ado-workitems` | `[{id, title, state, type, url}]` |
| `plugins/ado_pipelines.py` | `ado-pipelines` | `[{id, pipeline, result, status, branch, finished, url, state, when, reason, who}]`, plus `failure` on failed builds (see [below](#ado-build-failures)) |
| `plugins/m365.py` | `m365-unread` | `{value, label, count, items, sources}` (`all`: `{teams, mail, value, label, sources}`); mail items `{from, address, subject, preview, at, url}`, teams items `{chat, from, preview, at, url}`; `sources` follows [the `sources` convention](#the-sources-convention). `what: calendar`: your Outlook meetings, `{value, label, range, today, start, end, count, items, days}` (see [below](#outlook-calendar)) |
| `plugins/claude_sessions.py` | `claude-sessions` | `{total, working, subagents, idle, needs_you, shells, stuck, context_full, errored, compacting, host, items}`; items `{id, session, project, cwd, state, agents, status, since, started, model, tmux, host, shells, shells_bg, shell_stuck, stuck_command, failure, compacting, ...}` (see [below](#claude-sessions)) |
| `config/settings.json` | | `node.role = "satellite"`, `node.name = "libre"` |
| `config/sources/*.json` | | `jira-mine`, `ado-items`, `ado-builds`, `m365` (`what: all`), `calendar` (`what: calendar`, today's meetings still to come) |

The plugins are read-only, except for the Jira transition actions and the m365 `mark-read` action (see [Plugin actions](#plugin-actions)). The example holds **no secrets**.

### Plugin options

| Kind | Option | Default |
|---|---|---|
| `jira-search` | `jql` | `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC` |
| | `max` | 20 (clamped to 1–100) |
| | `fields` | `""`: extra comma-separated Jira field ids, returned raw per issue under `fields` |
| | `total` | `false`; `true` returns `{items, total}`, `total` being every match (`POST /rest/api/3/search/approximate-count`), for a chip like `{{data.total}}` |
| `ado-workitems` | `wiql` | my items not in Closed/Done/Removed, newest change first |
| | `project` | the `ado_project` secret |
| | `max` | 20 (clamped to 1–200) |
| `ado-pipelines` | `project` | the `ado_project` secret |
| | `max` | 10 (clamped to 1–100) |
| `m365-unread` | `what` | `mail` (Focused Inbox unread), `teams` (unread chats), `all` (`{teams, mail, value}`) or `calendar` (your meetings; see [Outlook calendar](#outlook-calendar)) |
| | `max` | 5 items (0–25); the count is always the full count. `calendar`: 200 meetings (0–500) |
| | `range` | `calendar` only: `day` (today), `week` (Monday to Sunday) or `month`, around today |
| | `past` | `calendar` only: `hide` (meetings that have ended are left out; one in progress stays) or `show` (every meeting in the range, earlier today's too) |
| | `declined` | `calendar` only: `false`; `true` keeps meetings you declined. Cancelled ones are always left out |
| | `ignore` | `[]`: Teams chats to skip, by name (topic, or the other members' names; any case) or chat id. Graph can't see muted chats, so list them here |
| | `previews` | `true`; `false` leaves the message text out (`text` in `sources` items, `preview` in the old items) and, for `calendar`, the meeting `notes` (bodies aren't even fetched). See the privacy note under [the `sources` convention](#the-sources-convention) |
| | `token_file`, `config_file` | the o365 CLI's `~/.config/o365/tokens.json` and `config` |
| `claude-sessions` | `dir` | `~/.claude/live` (the live markers) |
| | `host` | `""`: the machine's hostname; sets `host` in the output and in each item |
| | `last_message`, `last_chars` | `true`, 1500 (see [Last message](#claude-sessions)) |
| | `shell_stuck_after` | 300: seconds before a loop-prone shell command counts as stuck |
| | `shell_stuck_pattern` | whole words `grep` `while` `for` `until` `tail -f` `watch` `sleep` `read` `find` `yes` (a Python regex; see [Running shells](#claude-sessions)) |
| | `commands` | `true`; `false` leaves the stuck command's text (`stuck_command`) out |

### The `sources` convention

A plugin (or any source) that reports **several channels of things to look at**, such as
unread chats and unread mail, can return them as `sources`: one entry per channel, each
carrying everything a card shows about it. Cards then repeat over the list instead of
naming channels, so a plugin that adds a channel needs no card change. `m365-unread`
returns it; any future plugin can return the same shape.

```json
{"sources": [
  {"id": "teams", "label": "Chats", "icon": "chat", "count": 3,
   "items": [{"id": "19:abc…", "at": "2026-12-06T21:04:11.52Z", "from": "Ada Lovelace",
              "context": "", "kind": "oneOnOne", "text": "Got a minute?",
              "url": "https://teams.microsoft.com/l/chat/…"}]},
  {"id": "mail", "label": "Emails", "icon": "mail", "count": 1048, "items": […]}]}
```

| field | meaning |
|---|---|
| `id` | the channel's stable id; a counters tile's and a stack section's identity |
| `label` | its human name, for headers and tooltips |
| `icon` | a built-in icon name ([icons](config.md#views)) or any short text |
| `count` | the full count (may exceed the items shown) |
| `items` | up to the plugin's `max` items, newest first |
| item `id` | the item's stable id (rows' `data-key`, so update cues and `expand` follow it) |
| item `at` | ISO-8601 **with** an offset or `Z`, so `ago` columns and `"as": "time"` sorting read it |
| item `from` | who it is from (a name) |
| item `context` | where it sits, beyond the sender: a chat's topic or members, a mail's subject; empty when the sender is the whole context (a 1:1 chat) |
| item `kind` | what it is, for an icon column; m365: `oneOnOne`, `group`, `meeting`, `chat` (another chat type), `email`; `channel` is reserved for channel posts |
| item `text` | a plain-text preview (HTML stripped), about 200 characters at most; absent when the plugin's previews are off |
| item `url` | a link to open it, or `null` |

Fields may be missing or `null`; views show nothing for them. The keys mean the same in
every plugin, so one card config fits them all: `counters` with
[`each`](config.md#views) for the compact tiles and a [`stack`](config.md#views) of
tables for the focused view (the card JSON is in [config.md](config.md#views)).

**Privacy:** item `text` (message previews) goes to whatever polls the source. Deployed as
below, that is the tablet, which serves it on its open LAN API like any other source data,
as with the Claude sessions' `last_text`. `m365-unread`'s `previews: false` leaves the text
out; the counts, senders and subjects still go.

### Outlook calendar

`m365-unread` with `"what": "calendar"` lists your Outlook meetings, in the satellite's
local time zone (the work laptop's: US Eastern). It needs the `Calendars.Read` scope,
which the o365 CLI's sign-in has. The example source `calendar` is today's meetings still
to come:

```json
{"id": "calendar", "kind": "plugin", "plugin": "m365-unread",
 "options": {"what": "calendar", "range": "day", "past": "hide"}, "every": "2m"}
```

- **`range`**: `day` is today, 00:00 to 24:00; `week` is Monday 00:00 to the next Monday;
  `month` is the 1st 00:00 to the next month's 1st.
- **`past`**: `hide` drops every meeting whose end has passed (`end <= now`). A meeting in
  progress stays. `show` keeps every meeting in the range, including earlier today's
  (with `past: true` on the ended ones).
- **`declined`** (`false`) and cancelled meetings: see the options table above.

It returns:

| field | what |
|---|---|
| `value`, `count` | the number of meetings (left, with `past: hide`), before `max`; `value`/`label` suit `bignum` |
| `label` | `meetings left today` / `this week` / `this month`, or `meetings today` (…) with `past: show` |
| `range` | the `range` option |
| `today` | today's local date, `2026-12-08` |
| `start`, `end` | the range, ISO-8601 with the local offset (`2026-12-08T00:00:00-05:00`) |
| `items` | the meetings in start order, each once (up to `max`) |
| `days` | one entry per day of the range, empty days included: `{date: "2026-12-08", label: "Tue 8 Dec", count, items}`. A meeting is listed on every day it covers (an all-day or overnight one). A month has every day of the month |

Each meeting:

| field | what |
|---|---|
| `id`, `subject` | Graph's event id (each occurrence of a series has its own); the subject, or `(no subject)` |
| `start`, `end` | ISO-8601 with the local offset; an all-day meeting runs from local midnight to midnight |
| `all_day` | `true` for an all-day meeting |
| `time` | for display, 24-hour: `09:30–10:00`; `23:30–00:30` across midnight (no weekday: the next day is implied); `22:00–24:00` when it ends at midnight; `all day` |
| `location` | the location's display name, or `""` |
| `online`, `join_url` | `true` for a Teams (online) meeting; its join link, or `null` |
| `url`, `url_label` | the join link, else the meeting in Outlook on the web (`webLink`); `Join` or `Open in Outlook`, for a link in a row detail (`[{{item.url_label}}]({{item.url}})`) |
| `where` | the location and/or `online`, joined by ` ∙ ` (`Room 4 ∙ online`), or `""` |
| `organizer` | `{name, email}` |
| `attendees` | the invitees, without the organizer: `[{name, email, type, response}]`, `type` `required`, `optional` or `resource` (a room), `response` `accepted`, `tentative`, `declined` or `none`; required first, then optional, then resources, each by name |
| `attendees_text` | the same, one line per person, ready for a template: `Rosalind Franklin (accepted)`, `Bob (no response)`, `Zed (tentative, optional)`, `Room 1 (resource)`; `""` with none. (Templates can `join` a list of strings but can't format a list of objects, hence this field.) In markdown, pipe it through the `breaks` filter to keep the lines |
| `notes` | the agenda: the meeting body as plain text, line by line (HTML stripped, each line trimmed, runs of blank lines down to one), cut where Outlook's Teams join block starts (a line of underscores) and at 1500 characters with `…`; `""` when empty. Left out with `previews: false` |
| `show_as` | Graph's `showAs`: `free`, `tentative`, `busy`, `oof`, `workingElsewhere`, `unknown` |
| `now` | `true` while it runs |
| `state` | `now`, `upcoming` or `past`, e.g. for a table `icon` column |
| `past` | only with `past: show`: `true` once it has ended |

With `previews: false` the plugin doesn't ask Graph for bodies, and `notes` is left out
(the organizer and invitees still go, as senders do for mail). The cards for it (a day `table`, a week `stack`, a month `calendar`) are in
[config.md, "Calendar cards"](config.md#calendar-cards).

### Plugin actions

| Kind | Action | Args | Returns |
|---|---|---|---|
| `jira-search` | `transitions` | `{key}` (e.g. `OPS-12`) | `[{id, name, to}]`: the transitions the issue can take now; `to` is the target status name (`GET /rest/api/3/issue/{key}/transitions`) |
| | `transition` | `{key, id}` (`id` from `transitions`, digits; an int is fine) | `{key, id}`, after `POST /rest/api/3/issue/{key}/transitions` (Jira answers 204) |
| `m365-unread` | `mark-read` | `{id, kind}`: a `sources` item's own `id` and `kind` | `{id, kind, read: true}`. `email`: `PATCH /me/messages/{id}` `{"isRead": true}`; a chat kind (`oneOnOne`, `group`, `meeting`, `chat`): `POST /chats/{id}/markChatReadForUser` for the signed-in user (Graph answers 204) |

`key` must match `PROJ-123` exactly (no trailing newline) and `id` must be ASCII digits,
else the action fails without calling Jira. `mark-read` checks `kind`, and that `id` looks
like Graph's for that kind (a chat `19:<id>@<domain>`; a message id URL-safe base64:
letters, digits, `-`, `_`, `=`; at most 512 characters), else it fails without calling
Graph. It needs the sign-in's `Mail.ReadWrite` and `Chat.ReadWrite` scopes. A chat is
marked read in the tenant of the o365 config's `[auth] tenant` when that is a GUID, else
the one `GET /organization` names (looked up once). A plugin
action has to be declared in the source's `actions`, on the satellite's source **and** on
the home copy (see step 3 of [Pairing](#pairing-from-the-home-node)):

```json
"actions": {"transitions": {"plugin": "transitions", "refresh": false}, "transition": {"plugin": "transition"}}
```

and for the Unread ✓ (the refresh that follows shows the item gone):

```json
"actions": {"mark-read": {"plugin": "mark-read"}}
```

`"refresh": false` skips the source refresh that normally follows an action (listing the
transitions changes nothing), so the panel fills sooner; set it on both copies.

### ADO build failures

`ado-pipelines` rows whose `result` is `failed` or `partiallySucceeded` carry `failure` =
`{stage, tasks, text}`, read from the build's timeline (`_links.timeline.href`, same PAT):

- `tasks`: up to 5 failed tasks, `{name, messages}`; `messages` are the task's error
  messages, each cut to 300 characters.
- `stage`: the failed stage's name, else the failed job's, else `null`.
- `text`: markdown, one `- **task**: first error` line per task, or
  `(no failed tasks reported)`.

It is meant for a card's `items.detail` template, e.g.
`"**{{item.failure.stage}}**\n\n{{item.failure.text}}"`. Timelines are fetched in parallel
and cached per build id and finish time (200 builds; a retried build keeps its id but
finishes again, so it is read afresh), so each failed build costs one extra request. The
PAT goes only to a timeline URL on the org URL's own scheme and host; any other gives
`(details unavailable: the timeline is not on the ADO host)`. If the timeline can't be
read, `text` is `(details unavailable: <error>)`, and the next fetch tries again. Other
builds, and builds without a timeline link, get no `failure`.

### Claude sessions

`claude-sessions` counts and lists the Claude Code sessions running on the satellite. It
needs no secrets and makes no network calls.

**What it reads.** The live markers that the dotfiles hook `session-live.sh` writes, one per
session process: `~/.claude/live/<session>.<pid>.live`, holding `key=value` lines
(`session_id`, `claude_pid`, `started`, `cwd`, `model`, `tmux`, ...). It also needs the
`state=`, `state_at=`, `agents=`, `needs=`, `failure=`, `compacting=` and `shell=` lines that
the hook's `state` subcommand writes. `state` is one of three things the hooks can observe:

| `state` | meaning |
|---|---|
| `working` | the session itself (the parent) is mid-turn |
| `subagents` | its turn has ended, but subagents it started are still running |
| `idle` | neither |

The parent wins: a parent that is working while its subagents run is `working`. `agents=` lists
the running subagents' ids. The hook events:

- `UserPromptSubmit` and the main session's `PostToolUse` set `working`. A hook that fires
  inside a subagent carries the parent's `session_id` plus an `agent_id`; it never changes
  the parent's state.
- `SubagentStart` adds the subagent's id to `agents=` and turns `idle` into `subagents`;
  `SubagentStop` removes it, and turns `subagents` into `idle` when none are left.
- `Stop` and `Notification` `idle_prompt` (the parent stopped) set `subagents` if any are
  running, else `idle`. `Stop` also drops stale ids: if its `background_tasks` list holds no
  running agent task, `agents=` is cleared.
- `start` sets `idle`, so a fresh session waits for its first prompt.

**Needs you.** `needs=` is a flag over the state: who is waiting on you right now, as a
comma-separated set of origins, `main` (the session itself) or a subagent's `agent_id`.
While it is non-empty the row's `state` is `needs-you`; the marker's `state=` is still kept
underneath, so when the flag clears the row goes back to the right state. Only two things
that the hooks can observe set it:

- a question on screen: `PreToolUse` for `AskUserQuestion` (subagents can't ask questions,
  so this origin is always `main`);
- a prompt: `Notification` `permission_prompt`, `elicitation_dialog`,
  `elicitation_url_dialog` or `agent_needs_input` (origin: the payload's `agent_id`, else
  `main`).

An origin clears on its next sign of life: `main` on the main session's `PostToolUse` or
`Stop`; a subagent on its own `PostToolUse` or its `SubagentStop`. `UserPromptSubmit` clears
every origin (you typed, so you're there). A set rather than one slot, so with parallel
subagents the row needs you while any of them waits. `state_at` is when the shown state last
changed: setting or clearing the flag moves it; a change of `state=` while the flag is set
does not.

Known limits:
- Claude Code has no "permission granted" hook. After you approve a prompt, the row still
  says `needs-you` until that tool's `PostToolUse` (so a long command shows it for its whole
  run), or until the next `Stop`.
- A tool that fails after approval fires `PostToolUseFailure`, not `PostToolUse`, so the flag
  waits for the next tool or `Stop`. A question dismissed with Esc interrupts the turn
  (no `Stop`); the flag waits for your next prompt.
- Whether a subagent's `Notification` carries its `agent_id` is not verified. If it doesn't,
  its prompt is filed under `main` and clears on the main session's next `PostToolUse`,
  `Stop` or prompt, not on the subagent's.

**Running shells.** Since 2026-12-07 the marker also lists the shell commands running in
the session, one `shell=` line each, tab-separated:

```
shell=<key>\t<first_seen epoch>\t<kind>\t<origin>\t<command as a JSON string>
```

- `kind` `fg`: a foreground Bash call; `key` is its `tool_use_id`. Added by a `PreToolUse`
  hook (matcher `Bash`, `state shell-start`) when `tool_input.run_in_background` isn't true;
  removed by the `PostToolUse` / `PostToolUseFailure` with that `tool_use_id`. An
  interrupted command (Esc) gets neither, so `UserPromptSubmit` and `Stop` also drop the
  main session's `fg` lines, and those of subagents no longer in `agents=`; `SubagentStop`
  drops that subagent's.
- `kind` `bg`: a running background shell; `key` is its background task id. Claude Code
  fires `PostToolUse` for a `run_in_background` call as soon as it starts, so these come
  from `Stop`'s `background_tasks` instead: each `Stop` that has the list replaces the `bg`
  lines with its running shell tasks (`type` mentions `shell` or `bash`, `status` not a
  finished word). An id already listed keeps its `first_seen`.
- `kind` `bgp`: a background Bash call that has started (its `PreToolUse`) but isn't yet
  confirmed by a `Stop`. Not counted: it may finish before the turn ends. When a new task id
  appears at `Stop` with the same command, it takes the `bgp` line's `first_seen`, so a loop
  started early in a long turn is timed from its start. Every `Stop` drops the `bgp` lines.
- `origin`: `main`, or the subagent's `agent_id` (a subagent's Bash calls count too).
- The command is the JSON string literal from the hook payload, quotes included and still
  escaped, cut to 2048 characters (a cut escape is dropped, so it stays valid JSON). It
  never holds a raw tab or newline, so the line format needs no encoding (no `base64` or
  `jq` on the hooks' hot path). The plugin decodes it with `json.loads`, and keeps the raw
  text if that fails.

`shell=` lines never change `state=`, `needs=` or `state_at`: the plugin works out the shown
state from them. A shell is **stuck** when it has run longer than `shell_stuck_after` seconds
(default 300) **and** its command matches `shell_stuck_pattern`, a Python regex searched in
the command. The default matches the loop-prone words `grep`, `while`, `for`, `until`,
`tail -f` (any `tail -…f…`), `watch`, `sleep`, `read`, `find` and `yes` as whole words (not
inside a longer word or a flag such as `--read-only`). Both a foreground and a background
shell can be stuck. An invalid regex or a non-numeric `shell_stuck_after` fails the source
with a clear error.

Each row also has `shells` (running `fg` + `bg` shells), `shells_bg`, `shell_stuck` (true
while any shell is stuck, even under `needs-you`) and `stuck_command`: the first stuck
command, whitespace collapsed, cut to 120 characters with `…` (`""` when none, or with
`commands: false`).

Known limits:
- A background shell is first seen at the `Stop` that lists it. One whose Bash call wasn't
  seen (a foreground command moved to the background with Ctrl+B, or a `bgp` whose command
  doesn't match the task's) is timed from that `Stop`, so it reads stuck up to one turn late.
- A finished background shell stays listed until the next `Stop`. Claude Code wakes the
  session when one exits, so that `Stop` follows soon, and the row is `working` meanwhile.
- A Bash call that another `PreToolUse` hook denies (a guard hook) gets no `PostToolUse`, so
  its `fg` line stays until the next `Stop` or prompt. If the turn then runs past
  `shell_stuck_after` and the command matched the pattern, the row reads stuck for the rest
  of the turn.
- While a Bash call waits on a permission prompt it is already listed (`PreToolUse` fires
  before the prompt); the row shows `needs-you` over it, as it does for the whole run (see
  "Needs you").
- The pattern is a heuristic: a long `find` over a big tree is red after 5 minutes, and a
  loop in a script whose command line has none of the words is never red.

**Context full, errors and compaction.** Since 2026-12-08 the marker has two more flags,
both about the session itself (a hook payload with an `agent_id` is ignored: a subagent's
failure or compaction is not the parent's):

- `failure=<kind>`: the parent's last turn ended on an API error. The `StopFailure` hook
  (`state stop-failure`) sets it and ends the turn as `Stop` does. `kind` is `context` when
  the context is full, otherwise `StopFailure`'s `error` value (`rate_limit`,
  `server_error`, `max_output_tokens`, …; `unknown` if missing), lower-cased, letters,
  digits and `_` only. Context full means `error` is `invalid_request` (or missing) and
  `last_assistant_message` or `error_details` says "prompt is too long", or says "context"
  together with "limit" or "window" (any case). At the limit, Claude Code 2.1.319 fails the
  turn with `error: "invalid_request"` and the text `Prompt is too long`.
- `compacting=<trigger>`: a compaction runs, `manual` (`/compact`) or `auto`. Set by
  `PreCompact` (`state compact-start`), cleared by `PostCompact` (`state compact-end`).
  After a compaction `SessionStart` fires again with `source: "compact"`; the hook's `start`
  treats that re-entry as `compact-end` too, in case `PostCompact` was missed.

What clears them:

| event | `failure=` | `compacting=` |
|---|---|---|
| `PreCompact` (`compact-start`) | cleared (you, or auto-compact, acted on it) | set |
| `PostCompact` (`compact-end`), `SessionStart` `compact` | cleared (a compaction frees the context) | cleared |
| `UserPromptSubmit`, the main session's `PostToolUse` (`working`) | cleared (the session runs again) | cleared (nothing runs mid-compaction) |
| `Stop`, `Notification` `idle_prompt` (`stop`) | **kept** | cleared |
| `StopFailure` (`stop-failure`) | set | cleared |
| a subagent's events | kept | kept |

`Stop` keeps the failure because an `idle_prompt` notification maps to `stop` and can land
after the `StopFailure` of the same turn end; either order leaves the failure set.
`PreCompact` clears it because context-full ranks above compacting: a kept failure would
hide the compaction that fixes it.

Known limits:
- A `/compact` that fails fires no `PostCompact`, so the row shows `compacting` until your
  next prompt, the session's next tool call or its next turn end.
- The context-full test reads the error text. If a Claude Code version words it
  differently, the row shows `errored` (with `failure` `invalid_request`) instead.

**The shown state.** The plugin works it out from the marker, highest first:

| `state` | when | `status` | table badge |
|---|---|---|---|
| `needs-you` | `needs=` is set | `warn` | amber `!` |
| `context-full` | `failure=context` | `full` | a filled gauge |
| `errored` | `failure=` is any other kind | `bad` | `✗` |
| `shell-stuck` | any shell is stuck | `stuck` | `>_` white on red |
| `compacting` | `compacting=` is set | `compacting` | the gauge, its fill squeezing |
| `working` | the parent is mid-turn | `running` | spinner |
| `subagents` | subagents still run | `background` | pulsing two squares |
| `shell` | a shell runs, nothing else | `shell` | `>_` in the accent colour |
| `idle` | nothing | `idle` | `–` |

`context-full` and `errored` rank the same (a marker holds one failure kind). `state_at`
(the row's `since`) is when this shown state last changed, by the same order without the
shell states: the hook sets it whenever setting or clearing a flag, or a change of `state=`,
changes the shown state; a change underneath a higher flag doesn't move it. Shell lines
never move it, because they turn stuck on the plugin's clock.

**Prerequisite:** the hook must have that `state` subcommand and those hook entries in
`~/.claude/settings.json`. A marker with no `state=`, an unknown one, or `state=needs-you`
(from the hook before 2026-12-07, where it only meant "stopped") counts as `idle`, with
`since` = `started` when there is no `state_at=`. A marker with no `agents=` has `agents` 0;
one with no `needs=`, `failure=` or `compacting=` is not flagged.

**Liveness.** A marker counts only if all three checks pass:

1. `/proc/<pid>` exists;
2. `/proc/<pid>/comm` is `claude`, `claude.exe` or `node`;
3. the process started no later than the marker's `started=` (plus 60 s). A pid reused after
   a crash always started later, so it doesn't count. The plugin reads the start time from
   `/proc/<pid>/stat` field 22 and `btime` in `/proc/stat`. The 60 s allows for clock steps:
   `btime` is recomputed from the wall clock, so an NTP correction after a session starts
   can make a live process look like it started a few seconds after its marker, and
   `started=` is truncated to the second. A pid reused within 60 s of a crash is
   implausible.

**Remote Control.** Each row has `via`: `"rc"` for a Remote Control session, `"cli"`
otherwise. `claude rc` (comm `claude`) keeps one pre-spawned bridge child per session,
`claude.exe --print --sdk-url https://…/code/sessions/cse_… --session-id cse_…` (comm
`claude.exe`). The child fires the hooks, with a UUID `session_id`, and its transcript starts
with `mode`, `session-owner`, `permission-mode` and `cost-state` entries. A marker is RC when
its pid's `/proc/<pid>/cmdline` has `--sdk-url`, or is a `claude rc` / `claude
remote-control` host (the argument right after the claude executable; `claude --resume rc`
is CLI). The second case covers markers from hooks older than the `session-live.sh`
`claude.exe` fix, which skipped the child and filed its marker under the long-lived host's
pid. The transcript can't tell them apart: interactive CLI transcripts carry
`session-owner` entries too.

An RC session is hidden until its transcript has a first prompt, a title or an assistant
message. Until then it is the idle bridge waiting for the phone or web to connect, and would
show as an empty `~` row. The check uses the cached head and tail reads described below, so
it costs nothing extra. CLI sessions are always shown.

**Read-only.** The plugin never deletes or edits markers. The markers left by crashed
sessions are what session recovery (`session-live.sh list`) uses.

**Output.** `working`, `subagents`, `idle`, `needs_you`, `shells`, `stuck`, `context_full`,
`errored` and `compacting` count the items in each shown state (`shells` the rows in state
`shell`, `stuck` those in `shell-stuck`; a row counts once, in its shown state); `total`
counts them all. Each row reports both flags as written, `failure` (the kind, or `""`) and
`compacting` (the trigger, or `""`), whatever state it shows. The items are
sorted most recent `since` first; `needs-you` rows are not pulled to the top. `since` is
`state_at`, or `started` if there is none. `agents` is the number of running subagents.
`project` is the last part of `cwd`, `~` for the home directory, or `?` if the marker has no
`cwd`. `status` is `running` for `working`, `background` for `subagents`, `idle` for
`idle`, `warn` for `needs-you`, `shell` for `shell`, `stuck` for `shell-stuck`, `full` for
`context-full`, `bad` for `errored` and `compacting` for `compacting`, so a `table` column of
type `status` shows a spinner, a pulsing two-squares mark, a quiet `–`, an amber `!`, an
accent `>_`, a red `>_`, a filled gauge, a `✗` or a gauge whose fill squeezes. A missing markers dir gives zero counts, not an error.

**Last message.** Each row also has `last_text`, Claude's most recent message in that
session, and `last_at`, that message's ISO timestamp. The plugin reads the transcript JSONL
named by the marker's `transcript=` line and takes the newest `"type": "assistant"` entry
whose `message.content` has `text` blocks (joined with a blank line). Entries with only
`tool_use` or `thinking` blocks are skipped. It reads only the transcript's last 256 KiB, then
the last 2 MiB if that window has no text, and then gives up. It caches the result per
transcript by size and mtime, so an unchanged transcript isn't read again on the next poll.
`last_text` is cut to `last_chars` characters, with `…` appended when cut. A missing,
unreadable or malformed transcript gives `""` and `null`, not an error. Two options control
it:

| option | default | |
|---|---|---|
| `last_message` | `true` | `false` reads no transcripts; `last_text` is `""` and `last_at` is `null` |
| `last_chars` | `1500` | the most characters of `last_text` |

**Privacy:** the message text goes to whatever polls the source. Deployed as below, that is
the tablet, which serves it on its LAN API like any other source data. Set `last_message` to
`false` if that's not acceptable.

**Name and updated.** Each row also has `name`, the session's display name, and `updated`,
when its transcript last changed. `name` comes from the transcript, in this order:

1. the latest `{"type": "custom-title", "customTitle": ...}` entry (from `/rename`, or a
   session started with a name);
2. the latest automatic title: `{"type": "ai-title", "aiTitle": ...}`, or
   `{"type": "summary", "summary": ...}` from older Claude Code versions (the later of the
   two wins);
3. the text of the first real user prompt, whitespace collapsed, cut to 60 characters with
   `…`. Entries marked `isMeta`, slash-command echoes (`<command-...>`,
   `<local-command-...>`) and tool results are skipped. With `last_message: false` this
   step is skipped, since it is message text;
4. `project`.

Claude Code re-appends its title entries as a session goes on, so the latest one is
normally near the end of the file; the same tail read that finds `last_text` picks it up,
under the same size-and-mtime cache. The first prompt and any early titles come from the
transcript's first 64 KiB. That head is read once and cached by path. It is read again only
while it isn't settled (the file is still under 64 KiB and has no prompt yet, so it's read
again when the file grows) or when the file is replaced or shrinks. A first prompt longer
than 64 KiB is skipped. Titles that sit between the head and the tail window aren't seen.
No poll reads a whole multi-MB transcript.

`updated` is the transcript's mtime as local ISO-8601 with an offset (for example
`2026-12-06T14:03:11-05:00`), or `since` if the marker has no `transcript=` or the file is
missing. Sorting on it puts the most recently active sessions first.

**Known limitations:**

- No hook fires when a permission is *granted*: after an approval the row shows `needs-you`
  until the tool's `PostToolUse` (see "Needs you" above for this and the flag's other
  limits).
- `Stop`'s `background_tasks` entries have a `type`, but the value for a background subagent
  hasn't been seen live. The hook treats an entry as a running subagent when its `status` is
  not a finished word (`completed`, `failed`, `killed`, ...) and its `type` mentions
  `agent`, it has an `agent_type`, or its `id` is one of the ids in `agents=`. If that guess
  is wrong, a parent whose background subagents outlive its turn shows `idle` instead of
  `subagents` until the next `SubagentStart`.

**Example** (as deployed: the K88 tablet showing the laptop `libre`). The source, on the
tablet:

```json
{"id": "claude-libre", "kind": "plugin", "plugin": "claude-sessions", "node": "libre",
 "every": "5s", "options": {"host": "libre"}}
```

and the same source on the satellite, without `node`:

```json
{"id": "claude-libre", "kind": "plugin", "plugin": "claude-sessions",
 "every": "5s", "options": {"host": "libre"}}
```

A satellite-backed plugin source needs its copy on both nodes: the tablet calls the
satellite's `/api/sources/{id}/run` by source id (sending its `options`), and the
satellite runs its own copy.

The card, on the tablet: a status table with a "working" chip, a red background while the
satellite is unreachable, and a ping plus a pulse when a session goes idle (its turn, and
any subagents', are done). The
compact card shows each session's status, name, host and last activity, most recent first.
The focused overlay adds a header row and the project after the name. Once the card is
focused, tapping a row expands it to show the session's last message (see "Row details"
and "Focused overlays" in [config.md](config.md)):

```json
{"id": "claude-status", "source": "claude-libre", "view": "table",
 "title": "Claude · {{data.total}}", "size": "t",
 "options": {"header": false,
             "sort": {"by": "updated", "desc": true, "as": "time"},
             "columns": [{"key": "status", "type": "status", "label": ""},
                         {"key": "name", "label": "Name", "strong": true, "ellipsis": true},
                         {"key": "host", "label": "Host"},
                         {"key": "updated", "type": "ago", "label": "Updated", "nowrap": true}]},
 "focused": {"options": {"header": true,
                         "columns": [{"key": "status", "type": "status", "label": ""},
                                     {"key": "name", "label": "Name", "strong": true},
                                     {"key": "project", "label": "Project"},
                                     {"key": "host", "label": "Host"},
                                     {"key": "updated", "type": "ago", "label": "Updated"}]}},
 "items": {"detail": "{{item.last_text}}",
           "on": [{"gesture": "tap", "when": "card.focused", "do": "expand"}]},
 "chips": [{"corner": "tr", "when": "data.working > 0", "text": "{{data.working}} working"}],
 "style": [{"when": "source.state == 'error'", "--card-bg": "#4a1d1d"}],
 "cues": {"mode": "advanced",
          "rules": [{"when": "row.state == 'idle' && 'state' in change.fields",
                     "sound": "ping", "highlight": {"style": "pulse", "for": "2m"}}]}}
```

Rows change whenever Claude writes a message (`last_text`, `last_at`), but the cue rule
still fires only when a row's `state` changes to `idle`. A rule for the needs-you flag has
the same shape, `row.state == 'needs-you' && 'state' in change.fields`, and a chip can read
`data.needs_you`.

### Secrets

Set these in the satellite's secrets store: once it is paired, from the home node's
settings page ([Editing a satellite from the home node](#editing-a-satellite-from-the-home-node):
Security → Secrets), or on the satellite with `PUT /api/secrets/{name}` and `{"value": ...}`,
or `deckwall secret set NAME` reading stdin. Never put them in config files.

| Secret | Example | Notes |
|---|---|---|
| `jira_url` | `https://acme.atlassian.net` | |
| `jira_email` | `me@acme.com` | the Atlassian account email |
| `jira_token` | | an Atlassian API token (basic auth `email:token`) |
| `ado_org_url` | `https://dev.azure.com/acme` | |
| `ado_project` | `Platform` | the default project; spaces are fine |
| `ado_pat` | | a PAT with *Work Items: Read* and *Build: Read* (basic auth, empty user) |

`m365-unread` uses no deckwall secrets: it reuses the
[o365 CLI](https://github.com/shitchell/o365-cli)'s sign-in (run `o365 auth login` once on
the satellite). It refreshes an expired token itself and writes it back to the CLI's
token file (mode 600, atomically), so both stay signed in.

### Jira fields

Each `jira-search` row has:

| Field | From Jira | Example |
|---|---|---|
| `key` | `key` | `OPS-12` |
| `title` | `fields.summary` | `Fix the thing` |
| `status` | `fields.status.name`: the issue's actual status | `In Review` |
| `category` | `fields.status.statusCategory.key`: one of `new`, `indeterminate`, `done` | `indeterminate` |
| `category_name` | `fields.status.statusCategory.name` | `To Do`, `In Progress`, `Done` |
| `updated` | `fields.updated`, as ISO-8601 with a `±hh:mm` offset | `2026-12-06T10:15:30.123-05:00` |
| `assignee` | `fields.assignee.displayName` | `Guy Hitchell` |
| `priority` | `fields.priority.name` | `High` |
| `url` | `{jira_url}/browse/{key}` | |

Missing values are `null`. Jira sends `updated` as `2026-12-06T10:15:30.123-0500`; the
plugin adds the colon to the offset, so a table's `ago` column and `"as": "time"` sorting
read it everywhere. `category` suits a table [`icon` column](config.md#views), e.g. a
hollow, half and checked circle for to do, in progress and done.

### APIs used

- Jira: `GET {jira_url}/rest/api/3/search/jql?jql=…&fields=…&maxResults=N`. The old
  `/rest/api/3/search` endpoint is deprecated. Issue links are `{jira_url}/browse/{key}`.
- ADO work items: `POST {org}/{project}/_apis/wit/wiql?api-version=7.0&$top=N` with
  `{"query": …}`, then `GET {org}/_apis/wit/workitems?ids=…&fields=System.Title,System.State,System.WorkItemType,System.TeamProject&api-version=7.0`.
  The results keep the WIQL order. The default WIQL is org-wide, so links use each item's own
  project: `{org}/{System.TeamProject}/_workitems/edit/{id}`.
- ADO builds: `GET {org}/{project}/_apis/build/builds?$top=N&api-version=7.0`. `branch`
  drops `refs/heads/`, `result` is null while a build runs, and `url` is `_links.web.href`.

- Outlook: `GET /v1.0/me/mailFolders/inbox/messages?$filter=receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false and inferenceClassification eq 'focused'&$orderby=receivedDateTime desc&$count=true&$top=N`
  with `ConsistencyLevel: eventual`; the count is `@odata.count`. (`$orderby` needs its
  property first in `$filter`.)
- Teams: `GET /v1.0/me` once (your id), then `GET /v1.0/me/chats?$expand=members,lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc&$top=50`.
  A chat is unread when its last message is newer than `viewpoint.lastMessageReadDateTime`,
  isn't from you, is a `message` (not a system event), and the chat isn't hidden. Only
  the 50 most recent chats are checked. `sources` items need nothing more: the chat's
  `chatType`, `topic` and `webUrl`, and the last message's `from.user.displayName` and
  `body` (HTML, stripped with `html.parser`) come with that request; mail's `id`,
  `subject`, `bodyPreview` (plain text) and `webLink` with its `$select`.
- Calendar: `GET /v1.0/me/calendarView?startDateTime=…Z&endDateTime=…Z&$select=id,subject,start,end,isAllDay,location,isOnlineMeeting,onlineMeeting,webLink,organizer,showAs,responseStatus,isCancelled,attendees,body&$orderby=start/dateTime&$top=100`
  with `Prefer: outlook.timezone="UTC"`, so timed meetings come back in UTC and are
  converted to the local zone (`body` only with `previews` on; Python 3.8 has no `zoneinfo`; `datetime.astimezone()`
  uses the system's zone). All-day meetings are floating midnights and are read as local
  dates. `@odata.nextLink` is followed for up to 10 pages, and only when it points at the
  same Graph base URL (the token is never sent elsewhere). Meetings outside the range are
  dropped even if Graph returns them.
- Token refresh: `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`
  (`grant_type=refresh_token`, the token file's scopes plus `offline_access`), when the
  token is within 5 minutes of expiry or Graph answers 401.

### Errors

Every failure raises a `SourceError` whose message names the service and the cause, and
never contains a token:

- `jira: missing secret 'jira_token'` means the secret isn't set.
- `jira search: HTTP 401: …` means bad credentials. Check the email and token pair.
- `ado builds: invalid JSON response (ADO answers with an HTML sign-in page …)` means the
  PAT is wrong, expired or missing a scope. ADO replies `203` with a login page instead
  of a `401`.

## Running a satellite

1. Make a data dir and copy the example into it:
   ```sh
   D=~/.local/share/deckwall-satellite
   mkdir -p "$D"
   cp -r examples/satellite-work/config examples/satellite-work/plugins "$D"/
   ```
2. Start it so the tablet can reach it over the LAN:
   `bin/deckwall serve --role satellite --data "$D" --port 8090 --host 0.0.0.0`
   (`0.0.0.0` is also the default). Binding the LAN is safe here because a satellite
   requires auth on every route except `GET /api/health`. Bind `127.0.0.1` only when the
   home node runs on the same machine.
   To keep it running across reboots, make it a systemd user service with
   `Restart=on-failure`, and run `loginctl enable-linger $USER` so it starts without a
   login. The `libre` satellite does this; its unit is
   `~/.config/systemd/user/deckwall-satellite.service`, and it sets `PY=` to pick the
   interpreter.
3. Set the six secrets (see above). Test each source with
   `POST /api/sources/{id}/test` on the satellite before you pair it, or pair it first and
   do both from the home node's settings page
   ([Editing a satellite](#editing-a-satellite-from-the-home-node)).
4. The node token: a satellite without one generates it on first start and `serve`
   prints it **once to stderr** (never to the log), with a ready-made
   `deckwall nodes pair ...` line. Treat that stderr as secret (see below). To replace
   it, `POST /api/auth/node-token` (`{}` generates one) returns `{"token"}`, shown only
   then; this call needs a session or API token. From then on every route but health
   requires `Authorization: Bearer <token>` (or an API token / PIN session).

## Pairing from the home node

1. On the home node, either over the API:
   `POST /api/nodes/pair` with `{"name": "libre", "url": "http://<laptop-ip>:8090", "token": "<node token>"}`,
   or with the CLI, giving the token on **stdin** so it stays out of argv and shell
   history: `deckwall nodes pair libre http://<laptop-ip>:8090 --server http://<tablet>:8088 < token-file`
   (a third positional TOKEN argument also works but is visible to other users).
   The token is stored in the home node's reserved secret `_nodes.libre.token`. Use
   the satellite's **IP address** in the URL: IP literals always pass the satellite's
   Host allowlist, while a hostname must be the satellite's node name, `<name>.local`,
   or listed in its `settings.server.allowedHosts` (else 421).
2. Add sources on the home node that point at the satellite with `"node": "libre"`. The
   home node then calls the satellite's `/api/sources/{id}/run` instead of fetching
   locally, so the source `id` must match one on the satellite. The easiest way is to copy
   the satellite's source JSON and add `"node": "libre"`. The home copy still has to pass
   validation, so it keeps its `kind` and `plugin`, but the home node never loads the plugin.
   The home copy's `options` travel with each run and are merged over the satellite's
   (for plugin sources), so options such as Jira's `jql` can be edited on the home node,
   e.g. in its `/settings` → Data sources. Credentials stay on the satellite.
3. Source **actions** run on the satellite too. `POST /api/sources/{id}/actions/{name}`
   on the home node, for a source whose `node` is a satellite, is forwarded to the same
   endpoint on the satellite (with the node token) and returns its `result`, so the
   credentials and the plugin stay there. Both copies must declare the action: the home
   copy's `actions` decide which names the home node accepts (404 otherwise, without
   asking the satellite), and the satellite's own copy decides what the action does.
   The satellite's saved `options` apply (the home copy's options travel with runs, not
   actions), and `action.done` / `action.failed` are emitted on the satellite. A
   satellite error, or an unreachable satellite, is a 502 on the home node. The home node
   forwards only for the kiosk on its own device or a logged-in / API-token request (else
   403; see [who may send](#opening-links-on-a-satellite)).
4. Point cards at those sources as usual. For example: `jira-mine` as a list with a count
   chip, `ado-items` as a list, `ado-builds` as a table. `ado-pipelines` rows carry `state`,
   `when` and `who` for the table's typed columns:
   `[{"key": "state", "type": "status", "label": ""}, "pipeline", "branch", {"key": "who", "type": "avatar", "label": "Who"}, {"key": "when", "type": "ago", "label": "When"}]`.
   ADO avatar URLs need no auth, so the screen loads them directly. Builds run for ADO's
   service identity show ⏱ (scheduled) or ⚙ instead of its stock avatar.

`GET /api/nodes` on the home node shows whether the satellite is `online` (reachable at
its stored URL).

### Moving to another network

When the home and a satellite move to another LAN together (new Wi-Fi, new DHCP
addresses), the home follows the satellite by itself:

- The satellite keeps announcing itself (UDP discovery). When the home hears it from an
  address other than the one it paired with, and the stored address no longer answers,
  it asks the new address to prove it holds the satellite's node token
  (`POST /api/node/prove`; the token itself is never sent there). On a good proof it
  stores the new address, keeps the token, and emits `node.moved` (a webhook can react).
  The log says `node libre moved: <old> -> <new> (proved)`.
- Until then the satellite shows as offline, even though it is listed under
  "discovered": online means reachable at the stored address.
- `settings.discovery.follow` (advanced): `"unreachable"` (default), `"always"` or
  `"off"`.
- A satellite paired under a **hostname** URL (`http://libre.local:8090`) is followed
  too, and is then stored by IP (`http://10.0.0.202:8090`). Since its announcements
  never come from the hostname literally, each one starts a health check of the stored
  URL, at most once per 30 s per announcing host (cheap; set `discovery.follow` to
  `"off"` to stop it).

What doesn't follow automatically:

- **A satellite on another network** (not the same broadcast domain), such as a laptop
  reached through a tunnel or a port forward: discovery doesn't reach the home, and a
  proof answered through a forward is for the wrong address, so it fails. Re-pair it with
  its reachable URL (or keep the tunnel's address stable).
- **A satellite older than the proof route** (it answers 404): the home logs once that it
  needs updating and keeps the old address. Update it, or re-pair by hand.
- **A satellite paired with an `https://` URL** (behind a TLS proxy): following would
  turn it into plain `http://<ip>`, so it is never followed. Re-pair it.
- **A satellite whose node token is shorter than 24 characters** (set by hand): it
  refuses to prove itself. Generated tokens are long enough.
- **The satellite's own record of the home** isn't needed: the home always initiates.
- Discovery off on either side (`discovery.enabled: false`), or a network that drops
  UDP broadcasts (some guest Wi-Fi): re-pair by hand.

## Editing a satellite from the home node

A satellite has no settings page of its own. Once it is paired, the home node's
`/settings` edits it: pick it under **Editing:** at the top of the page (or open
`/settings#node=libre`). A banner says "Editing satellite libre", and everything you save
goes to the satellite itself, through the home node with the node token it already holds.
The page shows only what a satellite uses:

- **Data sources**: its own sources (`config/sources/*.json` on the satellite), with the
  same Form / JSON editor as the home's. **Test** runs the draft on the satellite, with its
  plugins and secrets; a plugin source lists the satellite's plugins and shows their
  options as fields. When the home has a source of the same id with `"node": "libre"`, the
  editor says so: the home's copy passes its options to this one (links go both ways).
- **Settings** that matter on a satellite: `sourceTimeout`, `node.name`,
  `discovery.*`, `open.command`, `server.port`, `server.maxBodyMB`, `server.allowedHosts`,
  `update.*` and `todo.*` (its Todo group) (the registry marks them `"roles": ["home", "satellite"]`), plus "Edit as
  JSON: all settings" for the whole file. `server.port` and `server.maxBodyMB` apply when
  the satellite restarts.
- **Secrets**: names, set and delete (write-only, as on the home node).
- **Webhooks** (System → Advanced): the satellite's own, with the same form as the
  home's. A satellite runs its webhooks on the events of its own bus, such as its
  actions' `action.done` and `action.failed`.
- **Updates**: its version, Check now and Update now.
- **Recent changes** and **Undo**, of the satellite's own config.

Cards, dashboards, menus, themes, gestures, photos and pairing belong to the home node and
are not shown. `node.role` and `auth` are never changed through the home node (change them
on the satellite itself).

**Who can do this.** On a home without a PIN, every device on the LAN can run commands on
every paired satellite and read its config, through the home; set a PIN to require a
login. (Without a PIN the home's API is open to the LAN, including creating API tokens,
so the home's "kiosk or a login" check stops nothing then. With a PIN, saving from a
browser other than the kiosk needs that browser to log in.) This was accepted as the
LAN-is-trusted default (DECISIONS "Editing satellites from the home's settings page").
The satellite's pairing (its URL, where the node token goes) changes only by pairing and
unpairing, never by a settings write.

If the satellite is offline the page says so;
if it runs an older version without its own form schemas, the home's are used and the
banner says so (fields it doesn't know are kept as they are). The routes are in
[api.md](api.md#a-satellites-config-through-the-home-node).

**Fallback, without the home node:** edit the JSON files in the satellite's data dir
(`config/settings.json`, `config/sources/*.json`), or call its own API
with its node token, e.g. `curl -X PATCH -H "Authorization: Bearer $TOKEN" -H
'Content-Type: application/json' -d '{"open": {"command": [...]}}'
http://<laptop-ip>:8090/api/config/settings`.

## Todo lists on a satellite

A satellite keeps its own todo lists, and the home merges them with its own and other
satellites' into one card. Each node has **todo providers** (its `todo.providers`
setting): for example a markdown file on each laptop. The format, the rules and the
card are in [config.md → Todo lists](config.md#todo-lists).

**Give the satellite a provider** from the home's settings page: pick the satellite
under **Editing:**, open its **Todo** group, add a provider (a name such as `text`,
Kind `text`, File `~/todo.md`) and save. It is saved in the satellite's own settings, and
the file lives on the satellite: `~/todo.md` is in the home directory of the user the
satellite runs as; a relative path is under the satellite's data dir. A missing file is
an empty list until an item is added. (Without the home node: `"todo": {"providers":
{"text": {"kind": "text", "path": "~/todo.md"}}}` in its `config/settings.json`.)

**Merge it on the home** with a `todo` source naming providers as `<node>:<provider>`,
the node being the name the satellite is paired under:

```json
{"id": "todo-main", "kind": "todo", "from": ["k88:text", "libre:text"], "addTo": "k88:text"}
{"id": "todo-work", "kind": "todo", "from": ["work:text"], "addTo": "work:text"}
```

`k88` is the home's own `node.name` (or write `home:text`). `addTo` is where the card's
➕ row adds items; sub-items go to their parent's provider, wherever it lives; a tap or
Remove goes to the item's own provider. No source needs to exist on the satellite: the
home calls the satellite's `/api/todo/*` routes with the node token it already holds
([api.md](api.md#todo-lists)), reading every provider of a node in one request (8 s
at most).

**Not every provider can add.** A provider says what it supports (add, remove, archive).
A read-only one, such as a Jira provider that lists your tickets, can be in `from` but
not be the `addTo`: saving the source then fails with `addTo: work:jira can't add items`.
Its items still toggle (that is up to the provider) and show with the others.

**Offline.** When the laptop sleeps, its items stay on the card, greyed, from the last
good read, and can't be checked, removed or given sub-items until it is back. If it is
the `addTo`, the ➕ row says `libre:text is offline` and keeps what you typed. Saving a
todo source while a satellite is offline works, with a warning that its providers
weren't checked.

**Old satellites.** A satellite older than todo lists has no `/api/todo/*` routes; its
providers show the error `node libre doesn't support todo (update it)` (and saving a
source that names it warns about it). Update it ("Check now" under its System → Updates, or let
auto-update do it).

**Who can change it.** Checking, adding or removing an item on a satellite's list
through the home needs the kiosk on the home's device or a login (PIN session or API
token), as other satellite writes do; from any other browser without a login it is
refused (403). The home's own lists follow its normal rules.

**Plugin providers** (a Jira list, say) are plugin files with `PROVIDER = ...` in the
satellite's own `plugins/` dir; the provider entry names its `kind` and carries its
options. See CONTRIBUTING "A todo provider".

## Opening links on a satellite

The tablet's kiosk browser can't open other sites in a new window, so a link on the
screen opens either in a viewer on the screen (`settings.links.openIn: "local"`, the
default) or on a satellite: set `links.openIn` to the satellite's name (or give an
`open` action `"in": "libre"`), and the home node forwards it to the satellite's
`POST /api/open`, which opens it in the laptop's desktop browser. The viewer's bar also
has a "Send to <name>" button for each online satellite.

With `open.command` unset (`[]`), the satellite opens links with Python's `webbrowser`
(the desktop's default browser). That needs the satellite to see the desktop session: a
systemd **user** service usually lacks `DISPLAY` / `WAYLAND_DISPLAY` (and a lingering
one started before login never has them), so `webbrowser` finds no browser and the home
gets a 502 `could not open: …`, or it silently picks a text browser.

### On Linux: `bin/deckwall-browser`

Set the satellite's `open.command` (from the home node's settings page: Editing → the
satellite → Nodes → Advanced → "Browser command", one argument per row; or, as a
[fallback](#editing-a-satellite-from-the-home-node), in its `config/settings.json` or with
`PATCH /api/config/settings` and its node token) to the bundled wrapper, using the
satellite's own checkout path:

```json
{"open": {"command": ["/home/guy/projects/deckwall/bin/deckwall-browser", "{url}"]}}
```

It is a standalone stdlib Python 3 script that opens the link wherever you are looking
at the moment:

- **Without a terminal** (the satellite service, a GUI app), it reads the active VT
  (`/sys/class/tty/tty0/active`):
  - your logind session on that VT is graphical (`wayland` / `x11`): it starts a GUI
    browser in that session's environment (`XDG_RUNTIME_DIR=/run/user/<uid>`, the
    display and D-Bus address from the session's processes or the systemd user manager,
    falling back to the session's `Display` or the single `wayland-*` socket);
  - else, one of your tmux clients is on that VT (e.g. fbterm + tmux on tty6): it opens
    a text browser in a new window of that client's session (`tmux new-window`), the
    most recently active client if several are;
  - else it fails: `deckwall-browser: tty3: no graphical session or tmux client of
    yours`, which the screen shows as the toast. Another user's session on the active
    VT is never used.
- **At a terminal** (stdin and stdout are TTYs): a GUI browser when the shell has
  `WAYLAND_DISPLAY` or `DISPLAY`, else a text browser in the foreground, in or out of
  tmux. So it also works as `$BROWSER` in your shells: `export
  BROWSER=/path/to/deckwall/bin/deckwall-browser`.

GUI browsers tried: the xdg default (`xdg-settings get default-web-browser`, its desktop
file's `Exec=`), then `brave-browser,firefox,chromium,chromium-browser,google-chrome`.
Text browsers: `www-browser,w3m,elinks,lynx,links,carbonyl`. Override the lists with
`--gui LIST` / `--cli LIST` (comma-separated) or `DECKWALL_GUI_BROWSERS` /
`DECKWALL_CLI_BROWSERS`; flags win. The first on `PATH` is used. It never calls itself:
anything it starts gets no `$BROWSER`, and a candidate that resolves to the script
(e.g. `www-browser` pointing back at it) is skipped. A GUI browser that exits non-zero
within half a second counts as a failure; otherwise it is left running, detached. Several
URLs open one after another.

### Any other command

`open.command` is an argv, e.g. `["setsid", "-f", "firefox", "{url}"]` or
`["env", "DISPLAY=:0", "setsid", "-f", "xdg-open", "{url}"]` (or import the session's
environment instead: `systemctl --user import-environment DISPLAY WAYLAND_DISPLAY
XAUTHORITY` from the desktop session, e.g. in its autostart, and leave `open.command`
empty). The command runs directly (never through a shell), with its output discarded,
and the satellite **waits for it** (up to 15 s): a non-zero exit fails the request with
the command's last stderr line (or `exit status N`), and so does running longer
(`timed out after 15s`; the command is killed). So the command must detach any
long-running child itself and exit: a plain `["firefox", "{url}"]` blocks when Firefox
isn't already running. **Never put `{url}` inside a shell string**, e.g.
`["sh", "-c", "firefox {url}"]`: the shell would parse the URL. URLs with whitespace,
control characters, quotes or backticks are refused before anything runs.

If sending fails (satellite offline, no browser), the screen toasts the error and shows
the page in its local viewer instead. A failing "Send to <name>" in the viewer only
toasts; the viewer stays open.

**Who may send.** The home node forwards a link (or a source action) to a satellite, and
opens a link on its own desktop, only for the kiosk on the same device (a loopback
client) or a request with a real credential. With a PIN, a logged-in browser may too; an
API token always counts. Anything else gets **403** `remote actions need the kiosk or a
login`. This stops a browser page on the LAN from doing it by accident, but **without a
PIN it is no barrier**: anyone on the LAN can create an API token (the home's API is open
then) and use it. So on a home without a PIN, every device on the LAN can run commands on
every paired satellite and read its config, through the home; set a PIN to require a
login. The satellite itself still requires the node token for everything.

## Notes from the first real run (2026-12-03/04)

The work satellite has run on the laptop since the first night; the K88 paired with it
on 2026-12-04 and shows live Jira and ADO data on its `work` dashboard.

| Topic | What happened / what to do |
|---|---|
| Binding | It first ran on `127.0.0.1:8090` next to a local stand-in home node. For the tablet it was restarted on `0.0.0.0:8090`; unauthenticated requests get 401. |
| Host allowlist | The tablet pairs by IP (`http://10.0.0.20:8090`), which always passes. Pairing by a hostname that isn't the node name needs `settings.server.allowedHosts` on the satellite, else 421. |
| Pairing | Done with `POST /api/nodes/pair` on the tablet's API (over the LAN). `GET /api/nodes` on the tablet then shows `online: true`; the drawer shows node status too. |
| Node name collision | The default node name is the hostname, so a home node and a satellite on the same machine are both `libre`. The example sets `node.name = "libre"` explicitly; give a same-machine home node a different `node.name`. (Follow-up: default to `<hostname>-<role>`.) |
| ado-workitems links | The default WIQL is org-wide, so items from other projects linked to the wrong project. Fixed: links use each item's `System.TeamProject` (commit d8e11cc). |
| Empty ADO items | The default WIQL finds items *assigned to you*; if your work lives in Jira the card is empty. Set the source's `options.wiql`. |
| Offline laptop | When the laptop sleeps or leaves the LAN, the tablet's satellite-backed cards go grey with their last value and a timestamp; they recover on their own. |
| Testing | `POST /api/sources/{id}/test` on the **satellite** tests a source against the real service. On the home node, `test` runs locally even for a `"node"` source, so it can't exercise the satellite's plugins; after pairing, check the home node's `GET /api/values` (`state: ok`) instead. |

### Secret values are never printed

- Secrets go in with `deckwall secret set NAME --server http://127.0.0.1:8090` reading
  the value from **stdin**, or `PUT /api/secrets/NAME`. They're never readable back
  (only names), and resolved values are scrubbed from errors and test output.
- The satellite's six secrets were imported from a staging JSON file by a script that
  printed only names and value lengths. Never inspect a secrets file with
  `cat`/`grep`/`sed` (masking regexes fail open: that is how work secrets leaked once).
  Delete the staging file once imported.
- The generated node token is printed to `serve`'s stderr on first start. Don't tail
  that stream in a shared terminal or a Claude session; if it leaks, rotate it with
  `POST /api/auth/node-token` and re-pair. (Follow-up: write it to a mode-600 file.)
