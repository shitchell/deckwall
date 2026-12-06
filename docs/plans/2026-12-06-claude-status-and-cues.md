# Claude-sessions status, `merge` source, and update cues: implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or
> superpowers:subagent-driven-development) to implement this plan task by task.

**Goal:**
- A Claude-sessions status card on `work`, fed by live-marker hooks and a satellite plugin.
- A generic `merge` source kind.
- Per-card update cues (sounds and highlights) with Basic and Advanced modes.

**Design:** `docs/plans/2026-12-06-claude-status-and-cues-design.md`, which has the rationale
and the decision record. Read it first. Where it differs from this plan, **this plan wins**;
the differences are listed under "Changes from the design".

**Architecture:**
- **A:** a bash hook writes `state=` into `~/.claude/live` markers. A Python 3.8 plugin on the
  satellite reads them, checks that each process is alive, and returns counts plus rows.
- **B:** a pure `combine()` in `app/sources/merge.py`. The scheduler runs merges from its
  cache and re-runs them when an input changes.
- **C:** pure JS modules (`cues/diff.js`, `cues/rules.js`, `cues/sound.js`) plus a
  `cues/manager.js` that is wired into `app.js`, CSS for the highlights, settings and registry
  entries, and a cues form in settings.

**Tech stack:**
- Python 3.8, stdlib only (`app/`);
- no-build ES modules for Chromium 106 (`app/ui/`);
- bash for the hook;
- `node --test`, `unittest`, and the Playwright e2e on Chromium 106 and the newest Chromium.

**Ground rules** (from `CLAUDE.md` and `CONTRIBUTING.md`; implementers must read both):
- Work on branch `feat/claude-status-cues`, which already holds the design. Every commit
  passes `scripts/test`, and Python is formatted with `black`.
- **Python 3.8:** no `match`, `X | Y`, `removeprefix` or `functools.cache`.
- **Chromium 106:** no CSS nesting, `color-mix()` or `:has()`.
- **No 3-stop gradients.**
- Insert text with `textContent` only.
- **Registry rule:** each new `DEFAULT_SETTINGS` key and `--*` CSS var gets a matching
  `spec/registry.json` entry.
- **Naming rule:** "deckwall" only in human-facing strings.
- **Commits:** agents don't commit. The orchestrator reviews, then commits with a conventional
  message and the session's attribution lines, through the `git` wrapper.
- **Decisions:** new decisions go in `docs/DECISIONS.md`, with Shaun quoted verbatim or "TBD".
- **pkill:** never run `pkill -f` inline through `bash -c`.

## Changes from the design (found while planning)

1. **No `changed('f')` function.** The expr language has no function calls (`spec/expr.md`
   grammar). Rules use the existing `in` operator instead: `'state' in change.fields`. So
   `expr` and its vectors don't change.
2. **Merge cycles and unknown inputs are run-time errors**, shown as the merge source's
   `state: error`. `validate()` checks one object at a time and can't see other sources. It
   still rejects bad shapes and a source that lists itself as an input.
3. **In-use expansion (missing from the design).** The server polls only the sources that
   visible cards use, and pauses the rest after 30 s (`server.in_use_sources`,
   `scheduler.PAUSE_AFTER`). Without a fix, an off-screen card would never change, and so
   could never cue. While any client is connected, `in_use_sources` also adds:
   - the source of every card that has `cues`;
   - recursively, the inputs of every in-use `merge` source.
4. **Known limitation of the hooks:** no hook fires when a permission is *granted*. The state
   goes back to `working` at the tool's `PostToolUse`, so a long tool run after an approval
   still shows needs-you until it finishes. This is accepted for now and documented.

---

## Part A: Claude-sessions status

### Task A1: `session-live.sh state` subcommand

**Repo:** dotfiles, `~/code/git/github.com/shitchell/dotfiles`. `~/.claude/hooks/session-live.sh`
symlinks into it. Run `git fetch` there first. The tree has unrelated uncommitted changes
(`.gitignore`, a skill): leave them alone and commit only the files this task lists.

**Files:**
- Modify: `packages/claude/.claude/hooks/session-live.sh`
- Create: `packages/claude/.claude/hooks/session-live.test.sh`

**Step 1: Write the failing test.** `session-live.test.sh` runs the hook against a temporary
`CLAUDE_SESSION_LIVE_DIR`. Hooks find the claude pid by walking up from `$PPID`, which a test
doesn't have, so the test forces it with a new env override, `CLAUDE_LIVE_PID`, used only when
set.

```bash
#!/usr/bin/env bash
# Tests for session-live.sh's state subcommand. Run: bash session-live.test.sh
set -u
HOOK="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/session-live.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export CLAUDE_SESSION_LIVE_DIR="$T" CLAUDE_LIVE_PID=4242
SID=11111111-2222-3333-4444-555555555555
P="{\"session_id\":\"$SID\",\"cwd\":\"/x\"}"
fail=0; check() { if eval "$2"; then echo "ok - $1"; else echo "FAIL - $1"; fail=1; fi; }
M="$T/$SID.4242.live"

printf '%s' "$P" | bash "$HOOK" start
check "start writes state=needs-you" "grep -qx 'state=needs-you' '$M'"
check "start writes state_at" "grep -q '^state_at=' '$M'"
printf '%s' "$P" | bash "$HOOK" state working
check "state working replaces the line" "grep -qx 'state=working' '$M' && [ \$(grep -c '^state=' '$M') = 1 ]"
check "other lines kept" "grep -qx 'session_id=$SID' '$M'"
before="$(grep '^state_at=' "$M")"; sleep 1
printf '%s' "$P" | bash "$HOOK" state working
check "same state keeps state_at" "[ \"\$(grep '^state_at=' '$M')\" = '$before' ]"
printf '%s' "$P" | bash "$HOOK" state needs-you
check "state needs-you" "grep -qx 'state=needs-you' '$M'"
printf '%s' "$P" | bash "$HOOK" state bogus; rc=$?
check "bad state exits 0 and changes nothing" "[ $rc = 0 ] && grep -qx 'state=needs-you' '$M'"
rm -f "$M"
printf '%s' "$P" | bash "$HOOK" state working
check "no marker -> none created" "[ ! -e '$M' ]"
exit $fail
```

**Step 2: Run it and check that it fails.**
`bash packages/claude/.claude/hooks/session-live.test.sh`. Expected: FAIL lines, because the
`state` subcommand doesn't exist yet.

**Step 3: Implement it** in `session-live.sh`:
- In `find_claude_pid`, as its first line:
  `[[ -n "${CLAUDE_LIVE_PID:-}" ]] && { printf '%s' "$CLAUDE_LIVE_PID"; return; }`.
  Document it in the header as a test override.
- In `cmd_start`'s marker block, after `tty=`:
  `printf 'state=needs-you\n'` and `printf 'state_at=%s\n' "$now"`.
- Add `cmd_state`:

```bash
# state <working|needs-you>: record what this session is doing, for status displays
# (deckwall's claude-sessions plugin). Rewrites one state= and one state_at= line in
# this process's marker; a no-op when the state is unchanged or the marker is missing
# (never creates one). Runs on UserPromptSubmit/PostToolUse/Stop/Notification, so it
# must stay cheap and silent.
cmd_state() {
    local want="${1:-}" input session_id pid marker tmp now
    [[ "$want" == working || "$want" == needs-you ]] || { _debug "bad state '$want'"; exit 0; }
    input="$(cat)"
    [[ -n "${CLAUDE_SESSION_LOG_ACTIVE:-}" ]] && exit 0
    session_id="$(resolve_session_id "$input")"
    [[ -z "$session_id" ]] && exit 0
    pid="$(find_claude_pid)"
    marker="$(marker_path "$session_id" "$pid")"
    [[ -f "$marker" ]] || { _debug "no marker $marker"; exit 0; }
    grep -qx "state=$want" "$marker" && exit 0
    now="$(date -Iseconds)"
    tmp="$marker.tmp.$$"
    { grep -v -e '^state=' -e '^state_at=' "$marker"
      printf 'state=%s\nstate_at=%s\n' "$want" "$now"; } > "$tmp" && mv -f "$tmp" "$marker"
}
```

- Add `state) cmd_state "${2:-}" ;;` to the `case`, and update the usage line.

**Step 4: Run the test and check that it passes.** Same command; expected: every line `ok`,
exit 0. Also run `bash -n` on the hook, and `shellcheck` if it's installed.

**Step 5: Wire up the hooks.** `~/.claude/settings.json` is a real file, not in dotfiles. Read
it first, then add command hooks (same shape as the existing `session-live.sh start` entry):

| Event | Command |
|---|---|
| `UserPromptSubmit` | `bash ~/.claude/hooks/session-live.sh state working` |
| `PostToolUse` (matcher `*`) | `bash ~/.claude/hooks/session-live.sh state working` |
| `Stop` | `bash ~/.claude/hooks/session-live.sh state needs-you` |
| `Notification` | `bash ~/.claude/hooks/session-live.sh state needs-you` |

Merge these into the existing event arrays; don't replace them. Check the result with
`python3 -m json.tool ~/.claude/settings.json >/dev/null`. Use the `claude-code-hooks` skill
for the exact schema.

**Step 6: Commit** in dotfiles: only `session-live.sh` and `session-live.test.sh`, as
`feat(claude): session-live state subcommand for status displays`. `settings.json` isn't
tracked, so record its change in the hand-off notes.

**Step 7: Live check**, in a new Claude session: the marker shows `state=needs-you`, then
`working` after you send a prompt, then `needs-you` when the turn ends.

---

### Task A2: The `claude-sessions` plugin

**Files:**
- Create: `examples/satellite-work/plugins/claude_sessions.py`
- Create: `tests/test_claude_sessions_plugin.py`

**Plugin contract** (`CONTRIBUTING.md` → "A plugin"):
- `KIND = "claude-sessions"`
- `OPTIONS = {"dir": ..., "host": ...}`
- `async def fetch(options, ctx)`
- Pure helpers take a `proc` root so they can be tested.

**Step 1: Write the failing tests.** Build a fake `/proc` and a fake markers dir in a
`tempfile.mkdtemp()`. Load the plugin the way `tests/test_work_plugins.py` loads the work
plugins (via `importlib.util.spec_from_file_location`; check that file for the helper).

```python
"""claude-sessions plugin: live-marker parsing, liveness checks, output shape."""

import asyncio, importlib.util, os, shutil, tempfile, unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(REPO, "examples", "satellite-work", "plugins", "claude_sessions.py")
spec = importlib.util.spec_from_file_location("claude_sessions", PATH)
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

BTIME = 1796500000  # boot time (epoch s)
HZ = 100


def stat_line(pid, comm, start_ticks):
    # field 22 = starttime (ticks since boot); comm may contain spaces/parens
    rest = ["S", "1"] + ["0"] * 18 + [str(start_ticks)] + ["0"] * 10
    return "%d (%s) %s\n" % (pid, comm, " ".join(rest))


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.proc = os.path.join(self.root, "proc")
        self.live = os.path.join(self.root, "live")
        os.makedirs(self.proc)
        os.makedirs(self.live)
        with open(os.path.join(self.proc, "stat"), "w") as f:
            f.write("cpu 1 2 3\nbtime %d\n" % BTIME)

    def tearDown(self):
        shutil.rmtree(self.root)

    def proc_pid(self, pid, comm, started_epoch):
        d = os.path.join(self.proc, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "comm"), "w") as f:
            f.write(comm + "\n")
        with open(os.path.join(d, "stat"), "w") as f:
            f.write(stat_line(pid, comm, int((started_epoch - BTIME) * HZ)))

    def marker(self, sid, pid, started, **extra):
        lines = {"session_id": sid, "claude_pid": str(pid), "started": started,
                 "cwd": "/home/guy/projects/deckwall", "model": "claude-opus-5-5",
                 "tmux": "/tmp/tmux-1000/default,1,2", "host": "libre"}
        lines.update(extra)
        with open(os.path.join(self.live, "%s.%d.live" % (sid, pid)), "w") as f:
            for k, v in lines.items():
                f.write("%s=%s\n" % (k, v))
            f.write("reentered=2026-12-06T10:00:00-05:00\tsource=clear\n")  # ignored


class TestLiveness(Base):
    # 2026-12-06T10:00:00-05:00 == 1796569200
    def test_alive(self):
        self.proc_pid(10, "claude", 1796569100)
        self.marker("a", 10, "2026-12-06T10:00:00-05:00", state="working")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(out["total"], 1)

    def test_dead_pid(self):
        self.marker("a", 11, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_wrong_comm(self):
        self.proc_pid(12, "bash", 1796569100)
        self.marker("a", 12, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_reused_pid_started_after_marker(self):
        self.proc_pid(13, "node", 1796569300)  # 100 s after the marker
        self.marker("a", 13, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_one_second_tolerance(self):
        self.proc_pid(14, "claude", 1796569200.5)
        self.marker("a", 14, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 1)

    def test_never_deletes_markers(self):
        self.marker("a", 11, "2026-12-06T10:00:00-05:00")
        cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(len(os.listdir(self.live)), 1)


class TestShape(Base):
    def test_counts_rows_and_sort(self):
        self.proc_pid(20, "claude", 1796569000)
        self.proc_pid(21, "claude", 1796569000)
        self.proc_pid(22, "claude", 1796569000)
        self.marker("w", 20, "2026-12-06T10:00:00-05:00", state="working",
                    state_at="2026-12-06T10:05:00-05:00")
        self.marker("n1", 21, "2026-12-06T10:00:00-05:00", state="needs-you",
                    state_at="2026-12-06T10:09:00-05:00")
        self.marker("n2", 22, "2026-12-06T10:00:00-05:00", state="needs-you",
                    state_at="2026-12-06T10:02:00-05:00", cwd="/home/guy")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ, home="/home/guy")
        self.assertEqual((out["total"], out["working"], out["needs_you"]), (3, 1, 2))
        self.assertEqual(out["host"], "libre")
        self.assertEqual([r["session"] for r in out["items"]], ["n2", "n1", "w"])
        row = out["items"][0]
        self.assertEqual(row["id"], "n2.22")
        self.assertEqual(row["project"], "~")
        self.assertEqual(row["since"], "2026-12-06T10:02:00-05:00")
        self.assertEqual(out["items"][1]["project"], "deckwall")
        for k in ("cwd", "model", "tmux", "host", "started", "state"):
            self.assertIn(k, row)

    def test_missing_state_counts_as_working_since_started(self):
        self.proc_pid(30, "claude", 1796569000)
        self.marker("old", 30, "2026-12-06T10:00:00-05:00")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(out["working"], 1)
        self.assertEqual(out["items"][0]["since"], "2026-12-06T10:00:00-05:00")

    def test_missing_dir_is_empty_not_error(self):
        out = cs.collect(os.path.join(self.root, "nope"), self.proc, "libre", hz=HZ)
        self.assertEqual(out, {"total": 0, "working": 0, "needs_you": 0,
                               "host": "libre", "items": []})


class TestFetch(Base):
    def test_fetch_uses_options(self):
        class Ctx:  # minimal ctx; fetch must not need secrets or http
            log = None
        out = asyncio.get_event_loop().run_until_complete(
            cs.fetch({"dir": self.live, "host": "box"}, Ctx()))
        self.assertEqual(out["host"], "box")
```

**Step 2: Run them and check that they fail.**
`~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_claude_sessions_plugin -v`.
Expected: an error, because the file doesn't exist yet.

**Step 3: Implement the plugin.**

```python
"""claude-sessions: count and list the live Claude Code sessions on this machine.

Reads the live markers that ~/.claude/hooks/session-live.sh writes
(~/.claude/live/<session>.<pid>.live: key=value lines, plus state=working|needs-you
and state_at= from its `state` subcommand). Read-only: never deletes markers (the
crashed ones are what session recovery uses).

A marker counts only while its process is alive and is the same process:
  1. /proc/<pid> exists;
  2. /proc/<pid>/comm is claude or node;
  3. the process started no later than the marker's started= (+1 s), so a pid
     reused after a crash (always started later) is not counted.
"""

import datetime
import os
import socket

KIND = "claude-sessions"
OPTIONS = {
    "dir": {"type": "string", "default": "~/.claude/live", "label": "Live markers dir"},
    "host": {"type": "string", "default": "", "label": "Host label (default: hostname)"},
}
COMMS = ("claude", "node")
TOLERANCE = 1.0


def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return None


def parse_marker(text):
    out = {}
    for line in text.splitlines():
        if "\t" in line or "=" not in line:
            continue  # reentered=...\tsource=... lines and junk
        k, _, v = line.partition("=")
        out.setdefault(k, v)
    return out


def _epoch(iso):
    try:
        return datetime.datetime.fromisoformat(iso).timestamp()
    except (TypeError, ValueError):
        return None


def _btime(proc):
    for line in (_read(os.path.join(proc, "stat")) or "").splitlines():
        if line.startswith("btime "):
            return int(line.split()[1])
    return None


def process_start(pid, proc, hz, btime):
    """Epoch seconds the process started, or None."""
    text = _read(os.path.join(proc, str(pid), "stat"))
    if text is None or btime is None:
        return None
    fields = text[text.rfind(")") + 2 :].split()
    try:
        return btime + int(fields[19]) / float(hz)  # field 22 overall
    except (IndexError, ValueError):
        return None


def is_live(pid, started_iso, proc, hz, btime):
    if not str(pid).isdigit():
        return False
    comm = (_read(os.path.join(proc, str(pid), "comm")) or "").strip()
    if comm not in COMMS:
        return False
    began, marked = process_start(pid, proc, hz, btime), _epoch(started_iso)
    if began is None or marked is None:
        return False
    return began <= marked + TOLERANCE


def _project(cwd, home):
    if not cwd or cwd == "?":
        return "?"
    if home and os.path.normpath(cwd) == os.path.normpath(home):
        return "~"
    return os.path.basename(os.path.normpath(cwd)) or cwd


def collect(live_dir, proc="/proc", host="", hz=None, home=None):
    hz = hz or os.sysconf("SC_CLK_TCK")
    home = home if home is not None else os.path.expanduser("~")
    host = host or socket.gethostname()
    btime = _btime(proc)
    items = []
    try:
        names = sorted(os.listdir(live_dir))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".live"):
            continue
        m = parse_marker(_read(os.path.join(live_dir, name)) or "")
        base = name[: -len(".live")]
        pid = m.get("claude_pid") or (base.rsplit(".", 1)[1] if "." in base else "")
        if not is_live(pid, m.get("started"), proc, hz, btime):
            continue
        state = "needs-you" if m.get("state") == "needs-you" else "working"
        items.append(
            {
                "id": base,
                "session": m.get("session_id", base.split(".")[0]),
                "project": _project(m.get("cwd"), home),
                "cwd": m.get("cwd"),
                "state": state,
                "since": m.get("state_at") or m.get("started"),
                "started": m.get("started"),
                "model": m.get("model"),
                "tmux": m.get("tmux"),
                "host": host,
            }
        )
    items.sort(key=lambda r: (r["state"] != "needs-you", _epoch(r["since"]) or 0))
    needs = sum(1 for r in items if r["state"] == "needs-you")
    return {
        "total": len(items),
        "working": len(items) - needs,
        "needs_you": needs,
        "host": host,
        "items": items,
    }


async def fetch(options, ctx):
    import asyncio

    live = os.path.expanduser(options.get("dir") or OPTIONS["dir"]["default"])
    host = options.get("host") or ""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, lambda: collect(live, "/proc", host))
```

Python 3.8 note: `datetime.fromisoformat` accepts `2026-12-06T10:00:00-05:00` on 3.7 and
later, so it's fine.

**Step 4: Run the tests and check that they pass.** Same command; expected: all pass. Then
run `black` on both files and `scripts/test`.

**Step 5: Docs.** In `docs/satellites.md`, under the work example, add a "Claude sessions"
subsection. It covers what the plugin reads, the three checks, that markers are read-only,
the hook prerequisite (A1), and the limitation from "Changes from the design" (4).

**Step 6: Commit:** `feat(satellite): claude-sessions plugin (live markers, crash-safe liveness)`.

---

## Part B: the `merge` source kind

### Task B1: The pure `combine()`

**Files:**
- Create: `app/sources/merge.py`
- Create: `tests/test_merge.py`

**Step 1: Write the failing tests** (unittest; no server needed):

```python
"""merge source: pure combine() over cached input entries."""

import unittest

from app.sources.merge import combine


def entry(value, state="ok", error=None, at=100.0):
    return {"value": value, "state": state, "error": error, "at": at}


class TestCombine(unittest.TestCase):
    def test_concat_tags_and_sums(self):
        spec = {"inputs": [{"source": "a", "label": "libre"}, {"source": "b"}]}
        out = combine(spec, {
            "a": entry({"total": 2, "needs_you": 1, "host": "libre",
                        "items": [{"id": "x"}, {"id": "y"}]}),
            "b": entry({"total": 1, "needs_you": 0, "items": [{"id": "z"}]}),
        })
        self.assertEqual([r["id"] for r in out["items"]], ["x", "y", "z"])
        self.assertEqual(out["items"][0]["_source"], "a")
        self.assertEqual(out["items"][0]["_label"], "libre")
        self.assertEqual(out["items"][2]["_label"], "b")  # label defaults to source id
        self.assertEqual((out["total"], out["needs_you"]), (3, 1))
        self.assertNotIn("host", out)  # strings are not merged
        self.assertEqual((out["count"], out["ok"], out["failed"]), (3, 2, 0))

    def test_list_value_and_scalar_object(self):
        spec = {"inputs": [{"source": "l"}, {"source": "s"}]}
        out = combine(spec, {"l": entry([1, 2]), "s": entry({"outlook": 3, "teams": 4})})
        self.assertEqual(out["items"], [1, 2])  # non-dict rows are not tagged
        self.assertEqual((out["outlook"], out["teams"]), (3, 4))

    def test_groups(self):
        spec = {"inputs": [{"source": "a", "label": "A"}]}
        out = combine(spec, {"a": entry({"items": [{"id": 1}], "n": 5}, at=7.0)})
        g = out["groups"][0]
        self.assertEqual(g["source"], "a")
        self.assertEqual(g["label"], "A")
        self.assertEqual(g["state"], "ok")
        self.assertIsNone(g["error"])
        self.assertEqual(g["at"], 7.0)
        self.assertEqual(g["count"], 1)
        self.assertEqual(g["items"], [{"id": 1, "_source": "a", "_label": "A"}])
        self.assertEqual(g["data"], {"items": [{"id": 1}], "n": 5})

    def test_failed_input_keeps_last_rows(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}]}
        out = combine(spec, {
            "a": entry({"items": [{"id": 1}]}, state="error", error="offline"),
            "b": entry({"items": [{"id": 2}]}),
        })
        self.assertEqual(len(out["items"]), 2)
        self.assertEqual((out["ok"], out["failed"]), (1, 1))
        self.assertEqual(out["groups"][0]["error"], "offline")

    def test_missing_input_entry_is_pending(self):
        out = combine({"inputs": [{"source": "a"}]}, {})
        self.assertEqual(out["groups"][0]["state"], "pending")
        self.assertEqual(out["items"], [])
        self.assertEqual(out["failed"], 0)

    def test_pick_per_input(self):
        spec = {"inputs": [{"source": "a", "pick": "$.issues[*].{id: key}"}]}
        out = combine(spec, {"a": entry({"issues": [{"key": "K-1"}]})})
        self.assertEqual(out["items"][0]["id"], "K-1")

    def test_dedupe_sort_limit(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}],
                "dedupe": "id", "sort": {"by": "t", "desc": True}, "limit": 2}
        out = combine(spec, {
            "a": entry({"items": [{"id": 1, "t": 5}, {"id": 2, "t": 9}]}),
            "b": entry({"items": [{"id": 1, "t": 99}, {"id": 3}]}),
        })
        self.assertEqual([r["id"] for r in out["items"]], [2, 1])  # first id 1 wins (t=5)
        self.assertEqual(out["count"], 2)

    def test_sort_missing_last_and_mixed_types(self):
        spec = {"inputs": [{"source": "a"}], "sort": {"by": "t"}}
        out = combine(spec, {"a": entry({"items": [{"t": "b"}, {}, {"t": "a"}, {"t": 1}]})})
        self.assertEqual([r.get("t") for r in out["items"]], [1, "a", "b", None])

    def test_reserved_counters_not_summed(self):
        out = combine({"inputs": [{"source": "a"}]}, {"a": entry({"count": 50, "ok": 9})})
        self.assertEqual((out["count"], out["ok"]), (0, 1))

    def test_bool_not_summed(self):
        out = combine({"inputs": [{"source": "a"}]}, {"a": entry({"flag": True})})
        self.assertNotIn("flag", out)
```

**Step 2: Run them and check that they fail.**
`~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_merge -v`. Expected:
`ModuleNotFoundError`.

**Step 3: Implement `combine()`.**

```python
"""merge: combine other sources' cached values into one (design 2026-12-06 §B).

Pure: combine(spec, entries) where entries = {source_id: scheduler cache entry}.
The scheduler supplies the entries and re-runs a merge when an input changes; a
merge never fetches anything itself.
"""

from app.pick import PickError, pick
from app.sources import SourceError

RESERVED = ("items", "groups", "count", "ok", "failed")


def _rows(value):
    if isinstance(value, list):
        return list(value)
    if isinstance(value, dict) and isinstance(value.get("items"), list):
        return list(value["items"])
    return []


def _get(obj, dotted):
    cur = obj
    for k in str(dotted).split("."):
        if not isinstance(cur, dict) or k not in cur:
            return None
        cur = cur[k]
    return cur


def _sort_key(v):
    # numbers < strings < missing; never compares across types
    if isinstance(v, bool) or v is None:
        return (2, 0, "")
    if isinstance(v, (int, float)):
        return (0, v, "")
    return (1, 0, str(v))


def combine(spec, entries):
    items, groups, sums = [], [], {}
    ok = failed = 0
    for inp in spec.get("inputs") or []:
        sid = inp["source"]
        label = inp.get("label") or sid
        e = entries.get(sid)
        state = e.get("state", "ok") if e else "pending"
        value = e.get("value") if e else None
        if inp.get("pick") and value is not None:
            try:
                value = pick(value, inp["pick"])
            except PickError as err:
                raise SourceError("merge input %s: pick: %s" % (sid, err))
        rows = []
        for r in _rows(value):
            rows.append(dict(r, _source=sid, _label=label) if isinstance(r, dict) else r)
        if isinstance(value, dict):
            for k, v in value.items():
                if k in RESERVED or isinstance(v, bool):
                    continue
                if isinstance(v, (int, float)):
                    sums[k] = sums.get(k, 0) + v
        if state == "ok":
            ok += 1
        elif state == "error":
            failed += 1
        groups.append(
            {
                "source": sid,
                "label": label,
                "state": state,
                "error": e.get("error") if e else None,
                "at": e.get("at") if e else None,
                "count": len(rows),
                "items": rows,
                "data": value,
            }
        )
        items.extend(rows)
    key = spec.get("dedupe")
    if key:
        seen, kept = set(), []
        for r in items:
            k = _get(r, key) if isinstance(r, dict) else None
            if k is not None and repr(k) in seen:
                continue
            if k is not None:
                seen.add(repr(k))
            kept.append(r)
        items = kept
    sort = spec.get("sort")
    if isinstance(sort, dict) and sort.get("by"):
        by = sort["by"]
        present = [r for r in items if _get(r, by) is not None]
        missing = [r for r in items if _get(r, by) is None]
        present.sort(key=lambda r: _sort_key(_get(r, by)), reverse=bool(sort.get("desc")))
        items = present + missing
    if isinstance(spec.get("limit"), int):
        items = items[: spec["limit"]]
    out = dict(sums)
    out.update(items=items, groups=groups, count=len(items), ok=ok, failed=failed)
    return out


async def fetch(src, ctx):  # pragma: no cover - the scheduler runs merges itself
    raise SourceError("merge sources are run by the scheduler")
```

Check `app/pick.py`'s actual function name and signature before relying on `pick(value, expr)`.
`app/sources/__init__.py` uses `pick(raw, src.get("pick"))`, so the call above matches.

**Step 4: Run the tests and check that they pass.** Then `black`.

**Step 5: Commit:** `feat(sources): pure merge combine()`.

### Task B2: Config validation for `merge`

**Files:**
- Modify: `app/config.py` (`SOURCE_KINDS`, `_validate_source`)
- Modify: `app/sources/__init__.py` (`KINDS`: `"merge": ("merge", None)`)
- Test: `tests/test_config.py`

**Step 1: Write the failing tests** (add them to `tests/test_config.py`, following its style
of calling `validate("sources", obj)`):
- Valid: `{"id":"m","kind":"merge","inputs":[{"source":"a"}]}`.
- Rejected, each with its own message:
  - a missing or empty `inputs`;
  - an input that isn't an object;
  - a missing or non-string `source`;
  - `source == obj["id"]` ("merge cannot include itself");
  - a non-string `label` or `pick`;
  - a `pick` that fails `_pick.parse`;
  - a `dedupe` that isn't a string;
  - a `sort` that isn't `{by: str, desc?: bool}`;
  - a `limit` that isn't a positive int;
  - a `node` set on a merge ("merge runs on the node that defines it").

**Step 2: Run them and check that they fail.**
`~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_config -v`.

**Step 3: Implement it.** Add `"merge"` to `SOURCE_KINDS`, and add an
`elif kind == "merge":` branch with the checks above (reuse `_opt_type` and `_is_int`).

**Step 4: Check that they pass.** Run `scripts/test`: the registry and completeness tests
must stay green.

**Step 5: Commit:** `feat(config): validate merge sources`.

### Task B3: Scheduler and server integration

**Files:**
- Modify: `app/scheduler.py`
- Modify: `app/server.py` (`in_use_sources`)
- Test: `tests/test_scheduler.py`, `tests/test_api.py` (or whichever test covers
  `in_use_sources`; grep for it)

**Behaviour:**
- **Running a merge** (`_run`, when `src["kind"] == "merge"`): don't call the runner. Build
  `entries = {i["source"]: self._cache.get(i["source"]) for i in inputs}` and call
  `combine(src, entries)`. Record the result with `_record_ok` and the usual fingerprint
  dedupe. Before combining, check for **cycles and unknown inputs**: walk the input graph
  through `_get_source`, and raise `SourceError("merge cycle: a -> b -> a")` or
  `SourceError("unknown input source: x")`. That records `state: error`.
- **No polling** (`_poll`): a merge waits on its wake event with no timeout
  (`await wake.wait()`). It runs once when its task starts, then whenever it's woken.
- **Waking on input changes** (`_announce(id)`): after emitting, call `self._wake_merges(id)`.
  For each id in `self._tasks` whose source is a merge listing `id` as an input, set
  `self._last_start.pop(mid, None)` and `self._wake(mid)`. Coalescing comes from the wake
  event: several announces before the task runs give one run.
- **`refresh(merge_id)`**: refresh each input first (`await asyncio.gather(*(self.refresh(i)
  for i in inputs), return_exceptions=True)`), then run the merge.
- **In-use expansion** (`server.in_use_sources`, after the visible-cards loop), only when
  `self.clients.visible()` is non-empty, i.e. some client is connected:
  1. Add the `source` of every card that has a truthy `cues`.
  2. Expand repeatedly until nothing changes: for each in-use source with
     `kind == "merge"`, add its inputs' `source` ids. Guard against cycles with the
     until-nothing-changes loop.

**Step 1: Write the failing tests.** Follow the existing `tests/test_scheduler.py` patterns:
a fake store, a fake runner and a fake bus.
- A merge over two static-like inputs gives combined output once both have run.
- Changing input `a`'s runner value and triggering `a` re-runs the merge, and the new sum is
  visible without waiting for any interval.
- With no input changes, the merge runner count stays at 1 over a simulated long interval.
- A cycle (`m1` → `m2` → `m1`) gives `state == "error"` with `"cycle"` in the error.
- An unknown input gives an error.
- `in_use_sources`:
  - a visible card on merge `m` makes `m` and its inputs in use;
  - a card with `cues` on no visible dashboard is in use while a client is connected;
  - with no clients, the expansion adds nothing.

**Step 2: Run them and check that they fail.**
`~/.pyenv/versions/3.8.20/bin/python -m unittest tests.test_scheduler -v`.

**Step 3: Implement it.**

**Step 4: Check that they pass.** Run `scripts/test`.

**Step 5: Docs.** In `docs/config.md` → Sources → Kinds, add `merge` with the config fields,
the output fields (`items` with `_source`/`_label`, `groups`, summed counters,
`count`/`ok`/`failed`), the input shapes, no polling, run-time cycle errors, and one example
for each scenario in the design's table. Also note the in-use rule for cards with `cues`.

**Step 6: Commit:** `feat(scheduler): run merge sources from the cache; keep cue cards' sources in use`.

---

## Part C: Update cues

New directory `app/ui/js/cues/`. Every module is pure and takes its clock and DOM through
parameters, so it can be tested in node with `tests/js/fakedom.mjs`.

### Task C1: The diff (`cues/diff.js`)

**Files:**
- Create: `app/ui/js/cues/diff.js`
- Create: `tests/js/cues-diff.test.mjs`

**Contract:** `diffValue(prev, next, {watch} = {}) -> [{kind, key, row, old, fields}]`
- If both values have rows (`itemsOf` from `views/util.js`: a list, or `{items:[...]}`):
  match by `itemKey(row, index)`.
  - A new key gives `added`, with `fields` = all of the row's keys.
  - A missing key gives `removed`, with `row` = the old row.
  - Both present and not deep-equal gives `changed`, with `fields` = the top-level keys whose
    values differ.
- Otherwise (scalars or objects without rows) the whole value is treated as one row with key
  `''`. An object compares its top-level keys; a scalar uses `fields: ['value']`.
- With `watch` (a list of field names), a `changed` entry whose `fields` don't intersect
  `watch` is dropped, and the kept entries' `fields` are narrowed to `watch`. `added` and
  `removed` aren't affected.
- Keys starting with `_` (merge tags) are ignored when comparing.
- Output order: removed, then added and changed in the order of `next`.

**Step 1: Write the failing tests**, covering:
- an added, removed and changed row in one diff;
- an unchanged row giving nothing;
- `watch` filtering and narrowing;
- a scalar `5 → 6`;
- an object `{a:1,b:2} → {a:1,b:3}` giving fields `['b']`;
- `{items:[...]}` versus a list;
- a row without an id falling back to the index key;
- deep-equal nested objects not counting as changed;
- `_source` changes being ignored.

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffValue } from '../../app/ui/js/cues/diff.js';

test('rows: added, removed, changed by id', () => {
  const prev = [{ id: 'a', s: 1 }, { id: 'b', s: 1 }];
  const next = [{ id: 'b', s: 2 }, { id: 'c', s: 1 }];
  assert.deepEqual(diffValue(prev, next).map((c) => [c.kind, c.key, c.fields]), [
    ['removed', 'a', ['id', 's']], ['changed', 'b', ['s']], ['added', 'c', ['id', 's']]]);
});
test('watch narrows changed rows', () => {
  const d = diffValue([{ id: 1, s: 1, t: 1 }], [{ id: 1, s: 1, t: 2 }], { watch: ['s'] });
  assert.deepEqual(d, []);
});
test('scalar value', () => {
  assert.deepEqual(diffValue(5, 6), [{ kind: 'changed', key: '', row: 6, old: 5, fields: ['value'] }]);
});
// ... the remaining cases above
```

**Step 2: Run them and check that they fail.** `node --test tests/js/cues-diff.test.mjs`.

**Step 3: Implement it.** Write a small `deepEqual(a, b)` (structural, own keys) local to the
module; check first whether `store.js` or `util.js` already exports one you can reuse.

**Step 4: Check that they pass.** **Step 5: Commit:** `feat(cues): row diff`.

### Task C2: The rules (`cues/rules.js`)

**Files:**
- Create: `app/ui/js/cues/rules.js`
- Create: `tests/js/cues-rules.test.mjs`

**Contract:**
- `compileBasic(cues) -> rules[]`:
  - `on: 'added'` → `when: "change.kind == 'added'"`;
  - `'changed'` → `"change.kind == 'changed'"`;
  - `'any'` (the default) → `"change.kind != 'removed'"`.
  - `sound`, `highlight` and `toast` are copied across.
  - `watch` isn't put in the rule; it's applied by `diffValue` (C1).
- `rulesOf(cues)`: in `advanced` mode, `cues.rules` (an array, else `[]`); otherwise
  `compileBasic(cues)`.
- `evaluateCues(cues, changes, baseCtx) -> {sound, rows: Map<key, {style, ms, fields}>, card:
  {style, ms} | null, toasts: string[]}`:
  - For each change and each rule, build
    `ctx = {...baseCtx, row, old, change: {kind, fields}, changes: {added, changed, removed}}`.
    If `matches(rule.when, ctx)` (from `expr.js`; a missing `when` matches), the rule fires.
  - `sound`: the highest-priority sound among the fired rules
    (`alert` > `ping` > `chime` > `pop`; an unknown sound is ignored).
  - `highlight`: `{style, for}`, with `style` one of `tint|badge|pulse|field` (default
    `tint`) and `for` a duration (default `"30s"`, parsed with `parseDuration` from
    `views/util.js`).
    - A change with key `''` (row-less) goes to `card`.
    - Otherwise it goes to `rows.set(key, ...)`. On a second match the first rule wins.
    - `removed` changes never highlight (the row is gone).
  - `toast`: render with `template.js` `render(tpl, ctx)`, de-duplicate, and cap at 3 per
    evaluation.
  - A rule whose `when` fails to parse is skipped (`console.warn` once per rule string).

**Step 1: Write the failing tests:**
- compiling each `on` value;
- that Basic and the equivalent Advanced rules give the same result;
- a per-row `when` using `row.state == 'needs-you' && 'state' in change.fields`;
- the sound priority;
- that removed rows don't highlight;
- a row-less change going to `card`;
- toast rendering and the cap;
- that a bad `when` is skipped.

**Step 2: Run them and check that they fail.** **Step 3: Implement it.** **Step 4: Check that
they pass.**

**Step 5: Commit:** `feat(cues): basic/advanced rules over a diff`.

### Task C3: Sounds (`cues/sound.js`)

**Files:**
- Create: `app/ui/js/cues/sound.js`
- Create: `tests/js/cues-sound.test.mjs`

**Contract:**
- `PRESETS`: `{chime, ping, pop, alert}`. Each is a function `(ac, t0, gain)` that schedules
  oscillators and gain envelopes on an `AudioContext`-like object:
  - `chime`: two sine notes, 660 then 880 Hz, 0.18 s each, soft attack;
  - `ping`: one 1320 Hz sine with a 0.35 s exponential decay;
  - `pop`: a 0.06 s sine sweep from 400 to 120 Hz;
  - `alert`: three square-ish notes rising 520, 660, 880 Hz, 0.12 s each.

  Keep each preset to about 10 lines; envelopes use `setValueAtTime`/`exponentialRampToValueAtTime`
  (never down to 0, use 0.0001).
- `PRIORITY = ['alert', 'ping', 'chime', 'pop']`.
- `createPlayer({audioContext = () => new AudioContext(), now = () => Date.now(),
  setTimeout}) -> {request(name, {volume, cooldownMs}), unlock()}`:
  - `request` queues a name. Requests within a **1 s** window collapse into one playback, of
    the highest-priority name requested in that window. It plays when the window closes.
  - After a playback, any request within `cooldownMs` (default 5000) is dropped.
  - The AudioContext is created lazily on the first playback. If its `state` is `suspended`,
    call `resume()` and play when that resolves.
  - `unlock()` creates the context and resumes it (called on the first touchstart).

**Step 1: Write the failing tests**, with a fake AudioContext that records
`createOscillator`/`createGain` calls and `frequency.value` settings, plus fake timers:
- three requests (`pop`, `alert`, `chime`) within 1 s play `alert` once;
- a request inside the cooldown is dropped, and one after it plays;
- the volume scales the gain;
- an unknown name is ignored;
- a suspended context is resumed.

**Steps 2–4: Fail, implement, pass.**

**Step 5: Commit:** `feat(cues): synthesized sound presets with burst and cooldown`.

### Task C4: Settings, registry and card validation

**Files:**
- Modify: `app/config.py` (`DEFAULT_SETTINGS`, `_validate_card`)
- Modify: `spec/registry.json`
- Test: `tests/test_config.py`, `tests/test_registry.py` (the completeness tests run as they
  are)

**Settings** (in a `"cues"` block in `DEFAULT_SETTINGS`):

| Key | Default | Registry |
|---|---|---|
| `cues.enabled` | `true` | type `rule`, level `basic`, group: the group used for screen/notifications (check `groups` in the registry); help: "Update sounds and highlights; rules can turn them off, for example at night" |
| `cues.volume` | `0.6` | number 0–1, basic |
| `cues.cooldown` | `"5s"` | duration, advanced |
| `cues.holdMax` | `"1h"` | duration, advanced; help: "How long a change on another dashboard stays highlighted for when you open it" |

**Card validation** (`_validate_card`): `cues` is optional. When it's present it must be an
object, and:
- `mode` is `basic` or `advanced` (default `basic`);
- `on` is `added`, `changed` or `any`;
- `watch` is a list of strings;
- `sound` is one of the four presets;
- `highlight` is `{style in tint|badge|pulse|field, for: duration}`;
- `toast` is a string;
- in advanced mode, `rules` is a list of objects, each with an optional string `when` (which
  must parse with `app.expr`), optional `sound`, `highlight` and `toast`.

**Steps 1–4: Tests first, then implement, then green.** Run `scripts/test`, which includes the
registry completeness tests.

**Step 5: Commit:** `feat(cues): settings, registry entries, card validation`.

### Task C5: Highlight CSS

**Files:**
- Modify: `app/ui/css/base.css` (find the file that holds the card styles: grep for `.card-title`)
- Modify: `spec/registry.json` (themeVars) for any new `--*` var

**Classes**, set by C6:
- **`tint`:** `.cue-tint` on a row, or on `.card` for whole-card highlights:
  `background-color: var(--cue-tint)`, with
  `transition: background-color var(--cue-fade, 30s) linear`. C6 adds the class, then on the
  next frame adds `.cue-fading`, which sets `background-color: transparent`, so the fade runs
  over the cue's `for`. C6 sets `--cue-fade` inline per element.
- **`badge`:** `.cue-badge` adds a `::after` dot (8 px, `var(--accent)`) at the row's end, or
  in the card's top-left corner.
- **`pulse`:** `.cue-pulse` on `.card`: a `@keyframes cue-pulse` box-shadow ring in
  `var(--accent)`, 3 iterations over 0.8 s, plus `.cue-tint`-style faint rows.
- **`field`:** `.cue-field` on a table `td[data-col]`: the same flash as tint, on the cell
  only.

New theme vars: `--cue-tint`, default the accent at low alpha (`rgba(...)`, since
`color-mix()` isn't allowed), and `--cue-fade`. Register both. **No gradients** in this CSS.

**Table cells:** in `app/ui/js/views/table.js`, give each body `td` `data-col` set to its
column key. Extend the existing table view tests to assert this.

**Steps:** a test for `data-col`, then the CSS. The CSS is checked visually in C8.

**Commit:** `feat(cues): highlight styles; table cells carry data-col`.

### Task C6: The cues manager, wired into the app

**Files:**
- Create: `app/ui/js/cues/manager.js`
- Create: `tests/js/cues-manager.test.mjs`
- Modify: `app/ui/js/app.js`

**Contract:** `createCues({store, player, now, setTimeout, root, toast, visibleCardIds})`
returns `{onValue(sourceId, prevEntry, nextEntry), onSnapshot(), onCardConfig(cardId),
onRendered(), clearBadges(cardId)}`.

- **Baselines:** keep `last[cardId] = {cardRef, value}`.
  - `onSnapshot()` clears every baseline.
  - `onValue` for a card with no baseline, or whose `config.cards[id]` object changed identity
    since its baseline (`cardRef !==`), only records the baseline, and no cue fires.
  - An entry with `state != 'ok'` that keeps its old `value` makes no diff (the value is
    unchanged).
- **Firing:** for each card with `cues` whose `source === sourceId`, and only if
  `truthy(resolve_value(settings.cues.enabled, store.context(), true))`:
  1. `changes = diffValue(prev.value, next.value, {watch: cues.watch})`; stop if it's empty.
  2. `result = evaluateCues(cues, changes, store.cardContext(card))`.
  3. If `result.sound`, call `player.request(sound, {volume: settings.cues.volume,
     cooldownMs: parseDuration(settings.cues.cooldown)})`. This happens whether or not the
     card is visible.
  4. Show each of `result.toasts` with `toast(t)`.
  5. Highlights: if the card is in `visibleCardIds()`, apply them now. Otherwise push
     `{cardId, result, at: now()}` onto `held[cardId]`, replacing the previous entry and
     keeping only the newest.
- **Applying a highlight** in the card element `root.querySelector('[data-card="ID"]')`:
  - rows: `[data-key="K"]`, using `CSS.escape` when it exists, or a manual attribute match
    otherwise;
  - `field` style: the row's `td[data-col="F"]` for each changed field, falling back to the
    row;
  - whole card: the element itself.
  - Add the classes from C5, set `--cue-fade` to the duration, and remove the classes after
    `ms`.
  - Re-renders: views rebuild rows. So the manager keeps `active[cardId] = [{key, style,
    until}]`, and `onRendered()` re-applies any unexpired entries (with the remaining time)
    after each `renderAll`/`redraw`.
- **`onRendered()`** also flushes `held`: for each held card that is now visible, if
  `now() - at <= holdMax`, apply its highlights with their full durations; drop it either way.
- **`clearBadges(cardId)`** removes `.cue-badge` entries and classes for that card.
- **Wiring in `app.js`:**
  - In `onLive`: on `snapshot`, call `cues.onSnapshot()` *before* `store.set('values', …)`.
    On `value`, read `prev = store.get('values.ID')` before `setValue`, then call
    `cues.onValue(id, prev, entry)` after it.
  - On `config` deltas for `cards`, call `cues.onCardConfig(id)`. Identity already resets the
    baseline; this is a no-op hook kept for clarity, or drop it if identity is enough.
  - At the end of `renderAll()` and `redraw()`, call `cues.onRendered()`.
    `visibleCardIds()` returns `rendered.filter(r => r.visible).map(r => r.id)`.
  - Add a capture-phase `touchstart` on `#grid` that calls `player.unlock()` once, and
    `cues.clearBadges(cardId)` for the touched `[data-card]`.
  - A page reload starts with empty baselines, so it needs no special code.

**Step 1: Write the failing tests**, with fakedom, a fake store, a fake player and fake timers:
- no cue on the snapshot, or on the first value;
- a second value with a new row requests the sound and adds `.cue-tint` to that row;
- an off-screen card requests the sound with no DOM change; after `visibleCardIds` includes
  it, `onRendered` applies the highlight;
- a held highlight older than `holdMax` is dropped;
- a card config change resets the baseline (no cue);
- `cues.enabled` false gives nothing;
- re-applying after a re-render keeps the class until it expires;
- `clearBadges`.

**Steps 2–4: Fail, implement, pass.** Run `scripts/test`.

**Step 5: Commit:** `feat(cues): manager: baselines, held highlights, wiring`.

### Task C7: The cues form in settings

**Files:**
- Modify: `app/ui/js/settings.js` (`objEditor`: for `kind === 'cards'`, add `cuesForm(id, obj)`
  next to `cardRules`)
- Test: `tests/js/settings.test.mjs`

**Form:**
- A **Basic | Advanced** switch.
- **Basic:**
  - `on` (a select: New rows / Changed rows / Any change);
  - `watch` (comma-separated field names);
  - `sound` (a select: none, chime, ping, pop, alert), with a **▶ preview** button that plays
    through `createPlayer().request(name, {cooldownMs: 0})`;
  - highlight style (a select: none, tint, badge, pulse, changed fields only);
  - duration (text, e.g. `30s`);
  - toast (text).
- **Advanced:** a JSON textarea for `rules`. When you switch from Basic, it's prefilled with
  `JSON.stringify(compileBasic(current), null, 2)`.
- **Save** merges `{cues}` into the card object and PUTs it, the same way `objEditor`'s save
  does. Show errors the same way.
- **Remove cues** deletes the key.
- Text goes in with `textContent`/`h()` only.

**Tests** (in fakedom):
- the Basic form round-trips a `cues` object;
- switching to Advanced prefills the compiled rules;
- Save PUTs the merged card (with a stubbed `apiSend`).

**Commit:** `feat(settings): cues form (basic/advanced) with sound preview`.

### Task C8: E2E, docs, deploy, hand checks

**Files:**
- Create: `tests/e2e/cues.mjs` (copy the structure of an existing e2e script, and register it
  wherever `run-all.sh` picks scripts up)
- Modify: `docs/config.md` (Cards → `cues`; Settings → `cues.*`), `docs/USER-GUIDE.md` (a
  short "Update cues" section), `docs/STATUS.md`, `docs/DECISIONS.md`

**E2E:** start the demo server with a `static` source and a card with
`cues: {on: 'added', sound: 'ping', highlight: {style: 'tint', for: '3s'}}`. Stub
`AudioContext` with `page.addInitScript` so it records calls. Then:
1. Load the page. Assert no sound and no `.cue-tint`.
2. PUT the source with one more row. Assert `.cue-tint` on the new row's `[data-key]` and one
   recorded oscillator start.
3. Switch to a dashboard without the card, PUT again, and switch back. Assert the highlight
   appears on return.
4. Reload. Assert no cue.

Run it with `tests/e2e/run-all.sh cues` on both browsers.

**Deploy:**
- Satellite: copy `examples/satellite-work/plugins/claude_sessions.py` into
  `~/.local/share/deckwall-satellite/plugins/`. Plugins hot-reload, so no restart is needed.
  Then restart the satellite to pick up the server code: `systemctl --user restart
  deckwall-satellite`.
- Tablet: `~/projects/k88-tablet/tablet/deploy` (the commit is on the branch; use
  `--worktree` if anything is uncommitted).

**Live config.** This is user data, so it isn't committed; set it through the API or the CLI
against the tablet:
- Source `claude-libre`:
  `{"kind": "plugin", "plugin": "claude-sessions", "node": "libre", "every": "5s"}`.
  Check how existing satellite-backed plugin sources are written in the tablet's config
  (`GET /api/config`) and copy their shape.
- Card `claude-status` (size `t`, view `table`):
  - columns `state` (status-like dot; map `needs-you`/`working` with a `style` rule or the
    `status` type), `project`, `host`, `since` (type `ago`);
  - title `Claude · {{data.total}}`;
  - chip `{{data.needs_you}} need you`, with a `--warn` style when `data.needs_you > 0`;
  - cues (advanced): `{when: "row.state == 'needs-you' && (change.kind == 'added' ||
    'state' in change.fields)", sound: "ping", highlight: {style: "pulse", for: "2m"}}`.
- Add the card to the `work` dashboard's cards and layouts, in a 1×2 slot.

**Hand checks on the K88** (record the results in STATUS):
1. The Claude card shows the real sessions on libre.
2. Ending a turn in a session gives a ping and a pulse within about 5 s.
3. The ping still plays while the photos dashboard is showing, and the pulse appears on
   switching to `work`.
4. Each highlight style looks right (no gradient artefacts).
5. No cue after `tablet/deploy` reloads the screen.

**Docs and status:**
- Mark items 2 and 3 as built in `STATUS.md`.
- Add DECISIONS entries for "Changes from the design" 1–4. They're orchestrator decisions,
  with user rationale TBD.

**Commit:** `test(e2e): cues; docs: merge, cues, claude-sessions`.

---

## Order and dependencies

```
A1 (hooks) ──► A2 (plugin) ──────────────────────────────┐
B1 ──► B2 ──► B3 (scheduler and in-use) ─────────────────┤
C1 ──► C2 ──┐                                            ├──► C8 (e2e, deploy, live config)
C3 ─────────┼──► C6 (manager) ──► C7 (settings form) ────┘
C4, C5 ─────┘
```

A, B and C are independent until C8. Within C: C1, C3, C4 and C5 can run in parallel; C2
needs C1; C6 needs C1–C5; C7 needs C2, C3 and C4.
