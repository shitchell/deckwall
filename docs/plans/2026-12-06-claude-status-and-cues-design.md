# Claude-sessions status, the `merge` source, and update cues: design

Validated with Shaun on 2026-12-06 (brainstorming session). It covers items 2 and 3 of his
2026-12-06 next-session list in `docs/STATUS.md`:

- 2: "a claude status thingy tied to one or more satellites which reports the number of active
  claude sessions and which are idle / waiting on a response from me"
- 3: "an update thingy that can be tied to any card with separate options for sound (at least 3
  or 4 different options to start with) + highlighting (for some configurable duration) what
  changed / what is new on the card"

There are three parts: **A** session state hooks plus the `claude-sessions` plugin, **B** a
generic `merge` source kind, and **C** update cues on any card.

---

## A. Claude-sessions status

### States

There are three states: **working** (Claude is mid-turn), **needs-you** (the turn ended, or a
permission prompt is waiting), and a total count. "Idle" and "waiting on me" are the same
state.

### Where the state comes from: hooks

This extends the dotfiles hook `session-live.sh`
(`~/code/git/github.com/shitchell/dotfiles/packages/claude/.claude/hooks/`) and the hook
entries in `~/.claude/settings.json`.

- The new subcommand `session-live.sh state <working|needs-you>` rewrites one `state=` line and
  one `state_at=` line (ISO time) in this process's marker
  `~/.claude/live/<session>.<pid>.live`. It finds the marker the same way `start` does. If the
  marker is missing, it does nothing (and never creates one).
- The hooks that call it:
  - `UserPromptSubmit` → `working`;
  - `PostToolUse` → `working` (this clears needs-you once a permission is granted);
  - `Stop` → `needs-you`;
  - `Notification` → `needs-you` (permission prompts and the idle notice).
- `start` writes `state=needs-you` (a fresh session is waiting for its first prompt).
- The hooks must stay cheap (no network). A failure is silent and never blocks Claude.

Reading transcript tails was rejected as the main source: a pending `tool_use` looks the same
whether it is running or waiting for a permission prompt.

### Never counting a crashed or exited session

The plugin counts a marker only if all three checks pass:

1. `/proc/<pid>` exists.
2. `/proc/<pid>/comm` is `claude` or `node` (the hook's own check).
3. The process start time is no later than the marker's `started=`, plus a 60 s tolerance.
   The start time is `/proc/<pid>/stat` field 22 divided by `CLK_TCK`, plus `btime` from
   `/proc/stat`. A pid reused after a crash always started after its marker was written, even
   if the new process is also a `node`. No new marker field is needed, so existing markers work.
   *(Changed in the A2 review from 1 s: `btime` is recomputed from the wall clock, so an NTP
   step after a session started made a live session look newer than its marker and vanish;
   `started=` is also truncated to the second. A pid reused within 60 s of a crash is
   implausible. See DECISIONS.)*

The plugin is **read-only**: it never deletes markers. The crashed ones are what
`claude-session-recovery` relies on. A clean exit and `/clear` already remove the marker
through `SessionEnd`.

### Plugin `claude-sessions`

It is one Python 3.8 file in the satellite's `DATA/plugins/`, with `KIND = "claude-sessions"`.

- **Options:**
  - `dir` (default `~/.claude/live`);
  - `host` (a label; default the hostname, since plugins don't get the node name).
- **Output** (the structure is the interface, so the card is tuned in JSON alone):

```json
{"total": 5, "working": 3, "needs_you": 2, "host": "libre",
 "items": [{"id": "<session>.<pid>", "session": "<uuid>", "project": "deckwall",
            "cwd": "/home/guy/projects/deckwall", "state": "needs-you",
            "since": "2026-12-06T14:02:11-05:00", "started": "...",
            "model": "claude-opus-5-5", "tmux": "...", "host": "libre"}]}
```

- `items` are sorted needs-you first, then by `since`, oldest first.
- `since` is `state_at`, or `started` when that's missing.
- A marker without `state=` (written before the hook change) counts as `working`.
- `project` is the basename of `cwd`, and `~` for `$HOME`.
- `id` is the row key that update cues use (C).

### The card (config only, no new view)

It is a `table` (size `t`, 1×2) on the `work` dashboard:

- **Columns:**
  - `state`: a dot, styled per value;
  - `project`;
  - `host`;
  - `since`, with type `ago`.
- **Title:** a template, e.g. `Claude · {{data.total}}`.
- **Chip:** `{{data.needs_you}} need you`, styled `--warn` when `data.needs_you > 0`.
- **Source:** `claude-libre` (`node: "libre"`) for now, or `claude-all` (a merge) once there
  is a second satellite.

---

## B. The `merge` source kind

A source runs on one node, so a card that covers several satellites, or combines different
feeds, needs a merge. The kind is generic, built into `app/sources/`, and runs on the node
that defines it.

### Scenarios it must serve

| Scenario | Example | What it needs |
|---|---|---|
| Same shape, N nodes | Claude sessions on two laptops; ADO builds from two orgs | Concatenated `items`, summed counters, a source tag on each row |
| Different shapes, one view | A "needs me" card: assigned Jira tickets, failed builds and Claude sessions waiting on you | A per-input `pick` to a common row shape |
| Grouped display | Sessions per host, with subheaders | Each input's rows kept apart (`groups`) |
| Scalars | Outlook unread plus Teams unread | Summed counters, plus each input's own `data` |
| Partial failure | libre offline, the second laptop fine | Keep the good inputs; expose each input's state and error |
| Overlap | The same ticket from two sources | `dedupe` on a key |
| Ordering | Newest first across inputs | `sort`, `limit` |

### Config

```json
{"id": "claude-all", "kind": "merge",
 "inputs": [{"source": "claude-libre", "label": "libre"},
            {"source": "claude-work2", "label": "work2", "pick": "$.items[*].{...}"}],
 "dedupe": "id", "sort": {"by": "since", "desc": false}, "limit": 50}
```

- **`inputs`:**
  - `source`, required;
  - `label` (default: the source id);
  - `pick`, optional: an existing `pick` expression applied to that input's value before
    merging.
- **Input value:**
  - a list → its rows;
  - an object with `items` → those rows;
  - any other object → no rows, but its numeric fields still count.
- **`dedupe`**: a dotted key. The first row wins, in input order.
- **`sort`**: `{by, desc}`. Rows with no value go last.
- **`limit`**: applied after the sort.
- **Validation** rejects bad shapes and a merge that lists itself as an input. Unknown input
  sources and cycles are **run-time errors** (validation sees one object at a time): only the
  merges on a cycle fail; a merge that merely has one as an input shows it as a failed input.
  A merge of merges is allowed.

### Output

```json
{"items": [{"...row...": "...", "_source": "claude-libre", "_label": "libre"}],
 "groups": [{"source": "claude-libre", "label": "libre", "state": "ok", "error": null,
             "at": "...", "count": 3, "items": ["..."], "data": {"...": "..."}}],
 "count": 5, "ok": 2, "failed": 0,
 "total": 5, "working": 3, "needs_you": 2}
```

- `items` is flat and tagged with `_source` and `_label`. Row ids are left untouched.
- `groups` keeps each input's state, error, time, rows and raw `data`. It is for grouped
  views, "X offline" chips and per-input scalars.
- Every numeric top-level field of the inputs is **summed**, with a missing value counting as
  0. Strings are not merged, so titles come from card templates. `count`, `ok` and `failed`
  are the merge's own fields and are never summed from the inputs.
- A failed or stale input keeps its last good rows in `items`, and `groups[i].state` says so.
  It never empties the merge.

### Scheduling

A merge doesn't poll. The scheduler re-runs it whenever one of its inputs publishes a new
value, coalesced to one run per tick. It also runs once at start from cached values.

---

## C. Update cues on any card

### Config

`cues` can go on any card. **Basic** mode compiles to a single rule:

```json
"cues": {"mode": "basic", "on": "added", "watch": ["status"],
         "sound": "chime", "highlight": {"style": "tint", "for": "30s"},
         "toast": "{{row.key}} {{row.status}}"}
```

- `on`: `added` | `changed` | `any`.
- `watch`: optional; limits which fields count as a change.
- `sound`: optional.
- `highlight`: optional.
- `toast`: optional; a template.

**Advanced** mode is a list of rules:

```json
"cues": {"mode": "advanced", "rules": [
  {"when": "change.kind == 'changed' && 'state' in change.fields && row.state == 'needs-you'",
   "sound": "ping", "highlight": {"style": "pulse", "for": "2m"}}]}
```

In the settings UI, each card has a Cues section with a Basic/Advanced switch. Switching to
Advanced fills in the rule that Basic compiled to.

### The diff

The diff runs in the UI, in the store, whenever a source's value changes.

- Rows are matched by `itemKey` (`id`, else `key`, else the index). Each changed row gives
  `{kind: "added"|"changed"|"removed", row, old, fields}`.
- Views without rows (bignum, kv, clock, text) diff the whole value as one row, with its
  top-level keys as the fields.
- `watch` and the rules see only real changes. Fields that are timestamps, or change every
  poll, are excluded only through `watch` or rule logic; nothing is excluded silently.
- **Rule scope:** each rule is evaluated per changed row, with:
  - `row`, `old`, and `change` (`{kind, key, fields}`);
  - the usual `data`, `card` and `time`;
  - `changes`, the card-level counts `{added, changed, removed}`.
- A field test is `'state' in change.fields`, with the existing `in` operator. (The draft
  proposed a `changed('field')` function; the `expr` language has no function calls, so it
  was dropped in planning and `expr` is unchanged.)
- For an `{items, total}` value only the rows are compared.

### Effects

- **Highlight:** shown on the matched rows, or on the whole card for row-less views.
  - **Styles:**
    - `tint`: an accent background that fades out over `for`;
    - `badge`: a "new" dot that stays for `for`, or until the card is tapped;
    - `pulse`: the card outline pulses a few times, then the rows keep a faint tint for `for`;
    - `field`: only the changed cells flash. Table cells get `data-col` for this. A view
      without cells falls back to the whole row.
  - **Off-screen:** if the card isn't on the visible dashboard, or the screen is off, the
    highlight is **held** and runs for its full `for` when the card next shows, as long as
    that is within `settings.cues.holdMax` (default `1h`) of the latest held change. Held
    changes merge: every row changed while away is highlighted.
  - **Tap:** tapping a card clears its badges.
  - **GPU:** highlight CSS must avoid 3-stop gradients (Adreno 405).
- **Sound:**
  - one per card per update;
  - it plays even when the card is off-screen;
  - updates from several cards within 1 s play a single sound, the most urgent preset winning
    (`alert` > `ping` > `chime` > `pop`);
  - `settings.cues.cooldown` (default `5s`) applies globally.
- **Toast:** an optional template, shown from any dashboard.

### Sounds

The presets are synthesized with WebAudio, with no audio files:

| Preset | Sound |
|---|---|
| `chime` | two soft notes |
| `ping` | one bright tone |
| `pop` | a short bubble click |
| `alert` | a rising triple |

They share one `settings.cues.volume`. The code keeps it easy to add presets.

### Global settings

Each of these needs a registry entry.

- `cues.enabled`: a value rule spec, so quiet hours are a rule, e.g.
  `[true, {"when": "time.hour >= 22 || time.hour < 7", "value": false}]`.
- `cues.volume`
- `cues.cooldown`
- `cues.holdMax`

### Guards (no false cues)

The diff baseline is reset, and no cue fires, on:

- a source's first value;
- the `/api/live` snapshot;
- an SSE reconnect;
- a page reload;
- a change to the card's own config.

### Autoplay

**Checked on the K88 on 2026-12-06.** A page that Fully loaded fresh, with no tap, got an
`AudioContext` that was already `running`, and its oscillator beeps were audible. An HTML
`Audio().play()` of a generated WAV resolved too. So Fully plus WebView 106 needs no user
gesture. The UI still calls `resume()` on the first touch, which is cheap insurance for other
browsers.

---

## Testing

- **Python unit tests:**
  - the `merge` kind: shapes, picks, sums, dedupe, sort, limit, failed inputs, cycle
    validation;
  - the `claude-sessions` plugin against a fake `/proc` and a fake markers dir: a dead pid, a
    wrong comm, a reused pid, a missing `state=`.
- **JS unit tests:**
  - the diff (rows, row-less views, `watch`);
  - compiling Basic to a rule;
  - rule evaluation;
  - the sound burst and priority logic;
  - the hold queue.
- **E2E on Chromium 106 and the newest Chromium:** push a source update, then check the
  highlight class, the held highlight after a dashboard switch, and that a sound was played
  (with a stub `AudioContext`); confirm there's no cue on a reload.
- **Hand checks on the K88:** sound with and without a prior tap, the look of each highlight
  style, and the Claude card with real sessions on libre.
- **Hook test:** run `session-live.sh state …` against a temporary `CLAUDE_SESSION_LIVE_DIR`.

## Decision record

Shaun's own words are quoted verbatim. Where he picked an option Claude wrote, the option text
is not his rationale, so the rationale is TBD.

### Three session states (working / needs-you / total)
* **Status**: Accepted
* **Decision**: "Idle" and "waiting on me" are one state.
* **Rationale**: TBD (picked "3 states" from Claude's options).

### Session state comes from hooks, with a crash-safe liveness check
* **Status**: Accepted
* **Decision**: hooks write `state=` into the live markers. The plugin counts a marker only
  after the pid, comm and start-time checks. Transcript-tail inference was rejected.
* **Shaun**: "A + some mechanism which ensures we don't mistakenly count a crashed/exited session"
* **Rationale**: TBD beyond the quote.

### Counts plus rows; the data shaped for JSON tweaking
* **Status**: Accepted
* **Shaun**: "i'd go with counts + rows, but it should be set up such that the data is readily
  available to tweak the card easily via json (i.e.: expose some {{data.idle}} variable style
  counters and titles and items)"

### A generic `merge` source, designed for many scenarios
* **Status**: Accepted
* **Shaun**: "generic merge, but i'd take a moment to consider any other ways this might come
  up (merging data from multiple sources in one card) and how we might want to display that
  information to ensure our merge mechanism is set up and exposes the data in a structure that
  handles many different types of contexts/scenarios"

### Update cues are rules on a diff, with a Basic preset
* **Status**: Accepted
* **Shaun**: "let's do rules on a diff, but i'd like a base default \"simple\" rule that
  behaves like #2. i should be able to add update notifications or highlights to any card and
  select \"basic\" to get effectively #2 OR advanced to tweak it with more complex expressions."
  (#2 was: per-card toggles for new rows / changed rows / any change, plus a `watch` field list.)

### Synthesized sounds
* **Status**: Accepted
* **Rationale**: TBD (picked "Synthesized" from Claude's options).

### All four highlight styles (tint, badge, pulse, field)
* **Status**: Accepted
* **Rationale**: TBD.

### Off-screen cards: the sound plays, the highlight is held
* **Status**: Accepted
* **Rationale**: TBD.

### Decided by the orchestrator (Claude) while drafting
These were not Shaun's decisions, so the rationale is Claude's own (Shaun, 2026-12-06: "i
didn't make those decisions, so the rationale should be yours"). Each is marked
**Decided by**: orchestrator (Claude) during drafting. Later orchestrator decisions, from
planning and the task reviews, are in `docs/DECISIONS.md`.

- **The diff runs client-side.** Claude's rationale: highlights are visual, and the UI store
  already holds the previous value, so no server state or protocol change is needed. A
  server-side diff (which webhooks could use) is deferred until something needs it.
- **No new card view for the Claude card**; it uses `table` plus templates. Claude's
  rationale: `table` with typed columns, title and chip templates already shows counts and
  rows, and keeping the card in JSON is what Shaun asked for ("readily available to tweak the
  card easily via json"); a new view would be code to maintain for one card.
- **The merge sums numeric fields and doesn't merge strings; `count`, `ok` and `failed` are
  reserved.** Claude's rationale: there is no meaningful way to merge two strings, and titles
  come from card templates; reserving the merge's own counters stops an input's same-named
  field from overwriting them.
- **A failed merge input keeps its last good rows.** Claude's rationale: one offline laptop
  shouldn't blank a card that covers several; `groups[i].state` still tells the view.
- **A merge re-runs on input updates and doesn't poll.** Claude's rationale: its value can
  only change when an input changes, so polling would only add latency or repeat work.
- **Sound priority is `alert` > `ping` > `chime` > `pop`, with a global cooldown of 5 s.**
  Claude's rationale: the order follows how urgent each preset sounds; the cooldown keeps a
  burst of updates from beeping repeatedly on a wall screen.
- **`holdMax` defaults to 1 h.** Claude's rationale: long enough to cover stepping away from
  the screen; a highlight for a change older than that is stale news. It is a setting.
- **The plugin never deletes markers.** Claude's rationale: the markers of crashed sessions
  are what `claude-session-recovery` relies on.
