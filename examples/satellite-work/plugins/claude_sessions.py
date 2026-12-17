"""claude-sessions: count and list the live Claude Code sessions on this machine.

Reads the live markers that ~/.claude/hooks/session-live.sh writes
(~/.claude/live/<session>.<pid>.live: key=value lines, plus state=, state_at=,
agents=, needs=, failure=, compacting= and shell= from its `state` subcommand). Read-only: never deletes markers (the crashed
ones are what session recovery uses).

state is one of three observable states: working (the parent session is mid-turn),
subagents (its turn ended but subagents it started still run) or idle. The parent
wins: parent working with subagents running is working. A marker from the older
hook says state=needs-you, which only meant "stopped", so it reads as idle, as does
a missing or unknown state. agents is the number of running subagent ids in agents=.

needs= is a flag over that state: the origins waiting on the user (main, or a
subagent's agent_id) because a question (AskUserQuestion) or a permission / input
prompt is on screen. While it is non-empty the row's state is needs-you; the
marker's state= is still kept underneath, so the row goes back to it when the flag
clears. state_at (since) is when the shown state last changed, flag included.

Running shells come from the marker's shell= lines (since 2026-12-07), one per
shell: key, first_seen epoch, kind (fg: a foreground Bash call; bg: a running
background shell; bgp: a background call not yet confirmed running, not counted),
origin and the command as a JSON string, tab-separated. shells counts the fg and bg
lines, shells_bg the bg ones. A shell is stuck when it has run longer than
shell_stuck_after seconds AND its command matches shell_stuck_pattern (loop-prone
words: grep, while, for, ...).

Two more flags (since 2026-12-08): failure=<kind> is set when the parent's last turn
ended on an API error (the StopFailure hook): `context` when the context is full,
else the error (rate_limit, server_error, ...). compacting=<trigger> (manual or
auto) is set while a compaction runs. Empty or missing = not set. The row reports
both as written (failure, compacting).

The shown state, highest first (the hook's state_at follows the same order, without
the shell states):
  needs-you > context-full = errored (failure= set; context-full when it is
  `context`) > shell-stuck > compacting > working > subagents > shell (a shell
  runs, nothing else) > idle.
stuck_command is the first stuck command, whitespace collapsed and clipped to
STUCK_CHARS (commands=false leaves it "").

status maps state to a word the table view's `status` column type understands:
working -> running (spinner), subagents -> background (the dimmer spinner),
idle -> idle (a quiet dash), needs-you -> warn (the amber !), shell -> shell (a
calm >_), shell-stuck -> stuck (a red >_), context-full -> full (a filled gauge),
errored -> bad (the ✗ badge), compacting -> compacting (the gauge, squeezing).

A marker counts only while its process is alive and is the same process:
  1. /proc/<pid> exists;
  2. /proc/<pid>/comm is claude, claude.exe or node;
  3. the process started no later than the marker's started= (+TOLERANCE), so a
     pid reused after a crash (always started later) is not counted.

TOLERANCE is 60 s, not ~1 s: /proc/stat's btime is recomputed from the wall clock,
so an NTP step after a session starts can make a live process look like it started
seconds after its marker; started= is also truncated to the second. A pid reused
within 60 s of a crash is implausible.

Each row also carries the session's last message (last_text, last_at): the newest
"assistant" entry with text blocks in the tail of the marker's transcript= JSONL.
Only the last WINDOWS[0] bytes are read (then WINDOWS[1], then give up), and the
result is cached per transcript by (size, mtime), so an idle session costs a stat.

name is the session's display name: the latest custom title ("custom-title", from
/rename or a named start), else the latest automatic title ("ai-title", or the older
"summary"), else the first real user prompt (cut to NAME_CHARS), else the project.
Claude Code re-appends its title entries as the session goes on, so the latest is
normally near the end: the same tail pass that finds last_text picks it up. The head
(the first HEAD bytes) supplies the first prompt and any early titles. It is read
once per transcript and cached by path; it is read again only while it is not yet
settled (a short file with no prompt yet, re-read when the file grows) or when the
file is replaced or shrinks (inode change, smaller size). Titles between the head and
the tail window are not seen. updated is the newest top-level entry timestamp in the
tail (any entry type: messages, tool calls and results, turn records), as local
ISO-8601 with an offset. Not the mtime: Claude Code rewrites untimestamped metadata
(titles, mode, permissions) into idle transcripts, which moves the mtime. Falls back
to the mtime when the tail has no timestamps, and to since without a transcript.

via is "rc" for a Remote Control session, else "cli". `claude rc` (comm claude)
keeps one pre-spawned bridge child per session, `claude.exe --print --sdk-url ...`
(comm claude.exe), and that child fires the hooks, so its marker carries the child's
pid. Hooks before the session-live claude.exe fix walked past the child and filed the
marker under the `claude rc` host's pid instead. A marker is RC when its pid's
cmdline has --sdk-url, or is a `claude rc` / `claude remote-control` host. (The
transcript is no help: CLI transcripts carry session-owner entries too.) An RC
session with no prompt, no title and no assistant text yet is hidden: it is the idle
bridge waiting for someone to connect, and would show as an empty row. It appears
once it has any of those. CLI sessions are always shown.
"""

import asyncio
import datetime
import json
import os
import re
import socket
import time

KIND = "claude-sessions"
OPTIONS = {
    "dir": {
        "type": "string",
        "default": "~/.claude/live",
        "label": "Live markers dir",
        "level": "advanced",
    },
    "host": {
        "type": "string",
        "default": "",
        "label": "Host label (default: hostname)",
    },
    "last_message": {
        "type": "bool",
        "default": True,
        "label": "Read each session's last message from its transcript",
    },
    "last_chars": {
        "type": "number",
        "default": 1500,
        "min": 0,
        "step": 1,
        "label": "Max characters of the last message",
    },
    "shell_stuck_after": {
        "type": "number",
        "default": 300,
        "min": 0,
        "unit": "s",
        "label": "Seconds before a loop-prone shell command counts as stuck",
    },
    "shell_stuck_pattern": {
        "type": "string",
        # whole words only: not inside a longer word, a --flag (--read-only), or a
        # path or file name (watch.sh, ./grep.py, notes/for/x: `.` and `/` count as
        # part of the word, unlike \b)
        "default": r"(?<![\w./-])(grep|while|for|until|tail\s+-[a-zA-Z]*[fF]|watch"
        r"|sleep|read|find|yes)(?![\w./-])",
        "label": "Regex for loop-prone shell commands (Python re, searched)",
        "level": "advanced",
    },
    "commands": {
        "type": "bool",
        "default": True,
        "label": "Include the stuck shell command's text (stuck_command)",
    },
}
COMMS = ("claude", "claude.exe", "node")
TOLERANCE = 60.0
STATUS = {"working": "running", "subagents": "background", "idle": "idle"}
NEEDS = "needs-you"  # the shown state while needs= is non-empty
NEEDS_STATUS = "warn"
SHELL, STUCK = "shell", "shell-stuck"  # shown states computed from shell= lines
FULL, ERRORED, COMPACTING = "context-full", "errored", "compacting"  # from the flags
SHOWN_STATUS = {
    NEEDS: NEEDS_STATUS,
    STUCK: "stuck",
    SHELL: "shell",
    FULL: "full",
    ERRORED: "bad",
    COMPACTING: "compacting",
}
SHELL_KINDS = ("fg", "bg")  # bgp (pending) lines are not counted
STUCK_CHARS = 120
WINDOWS = (256 * 1024, 2 * 1024 * 1024)  # tail bytes to scan, tried in order
HEAD = 64 * 1024  # head bytes to scan for the first prompt and early titles
NAME_CHARS = 60
_CACHE = {}  # transcript path -> ((size, mtime_ns), tail result: see _scan)
_HEAD = {}  # transcript path -> (inode, size, settled, head result: see _scan_head)
# title entry type -> (field, tier); within a tier the latest entry wins
TITLES = {
    "custom-title": ("customTitle", "custom"),
    "ai-title": ("aiTitle", "auto"),
    "summary": ("summary", "auto"),
}
NOT_PROMPTS = ("<command-", "<local-command-")  # slash-command echo entries


def _read(path):
    try:
        with open(path, errors="replace") as f:  # a cut multibyte char in a marker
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


def parse_shells(text):
    """The marker's counted shell= lines: [{key, first, kind, origin, command}].
    Malformed lines are skipped; a command that is not a valid JSON string is kept
    as its raw text."""
    out = []
    for line in text.splitlines():
        if not line.startswith("shell="):
            continue
        parts = line[len("shell=") :].split("\t", 4)
        if len(parts) < 5 or not parts[0] or parts[2] not in SHELL_KINDS:
            continue
        try:
            first = int(parts[1])
        except ValueError:
            continue
        raw = parts[4]
        try:
            command = json.loads(raw)
            if not isinstance(command, str):
                command = raw
        except ValueError:
            command = raw[1:] if raw.startswith('"') else raw
        out.append(
            {
                "key": parts[0],
                "first": first,
                "kind": parts[2],
                "origin": parts[3],
                "command": command,
            }
        )
    return out


def stuck_regex(pattern):
    """Compile shell_stuck_pattern ("" or None: the default); ValueError if invalid."""
    if pattern is None or pattern == "":
        pattern = OPTIONS["shell_stuck_pattern"]["default"]
    try:
        return re.compile(pattern)
    except (re.error, TypeError) as e:
        raise ValueError(
            "claude-sessions: option 'shell_stuck_pattern' is not a valid regex (%s): %r"
            % (e, pattern)
        )


def _epoch(iso):
    # the hook writes `date -Iseconds` (+hh:mm); accept a trailing Z too, which
    # Python 3.8's fromisoformat rejects
    if isinstance(iso, str) and iso.endswith("Z"):
        iso = iso[:-1] + "+00:00"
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
    if text is None or btime is None or ")" not in text:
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


RC_HOSTS = ("rc", "remote-control")  # `claude <this> ...` is a Remote Control host


def is_remote_control(pid, proc):
    """True when /proc/<pid>/cmdline is a Remote Control session: a bridge child
    (--sdk-url in its argv), or a `claude rc` / `claude remote-control` host, judged
    by the argument right after the claude executable (argv may start with node)."""
    raw = _read(os.path.join(proc, str(pid), "cmdline")) or ""
    argv = [a for a in raw.split("\0") if a]
    if any(a == "--sdk-url" or a.startswith("--sdk-url=") for a in argv):
        return True
    for i, arg in enumerate(argv[:-1]):
        if os.path.basename(arg).startswith("claude"):
            return argv[i + 1] in RC_HOSTS
    return False


def _project(cwd, home):
    if not cwd or cwd == "?":
        return "?"
    if home and os.path.normpath(cwd) == os.path.normpath(home):
        return "~"
    return os.path.basename(os.path.normpath(cwd)) or cwd


def _tail(path, n):
    """The last n bytes of path, and whether they start mid-file; None if unreadable."""
    try:
        with open(path, "rb") as f:
            size = f.seek(0, os.SEEK_END)
            start = max(0, size - n)
            f.seek(start)
            return f.read(n), start > 0
    except OSError:
        return None


def _text_of(entry):
    """(text, timestamp) of an assistant entry with text blocks, else None."""
    if not isinstance(entry, dict) or entry.get("type") != "assistant":
        return None
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, list):
        return None
    texts = [
        b["text"]
        for b in content
        if isinstance(b, dict)
        and b.get("type") == "text"
        and isinstance(b.get("text"), str)
    ]
    if not texts:
        return None
    ts = entry.get("timestamp")
    return "\n\n".join(texts), ts if isinstance(ts, str) else None


def _title(entry):
    """(tier, title) of a title entry with a non-blank title, else None."""
    spec = TITLES.get(entry.get("type")) if isinstance(entry, dict) else None
    value = entry.get(spec[0]) if spec else None
    if not isinstance(value, str) or not value.strip():
        return None
    return spec[1], " ".join(value.split())


def _prompt(entry):
    """A real user prompt's text (whitespace collapsed), else None."""
    if not isinstance(entry, dict) or entry.get("type") != "user":
        return None
    if entry.get("isMeta"):
        return None
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):  # text blocks; tool_result entries have none
        content = " ".join(
            b["text"]
            for b in content
            if isinstance(b, dict)
            and b.get("type") == "text"
            and isinstance(b.get("text"), str)
        )
    if not isinstance(content, str):
        return None
    text = " ".join(content.split())
    if not text or text.startswith(NOT_PROMPTS):
        return None
    return text


def _parse(line):
    try:
        return json.loads(line.decode("utf-8", errors="replace"))
    except ValueError:
        return None


def _scan(data, partial):
    """{"text": (text, ts) or None, "custom": str or None, "auto": str or None,
    "at": str or None}: the newest assistant text, the latest title of each tier and
    the newest top-level entry timestamp (any entry type) in a tail window."""
    out = {"text": None, "custom": None, "auto": None, "at": None}
    lines = data.split(b"\n")
    if partial:
        lines = lines[1:]  # the window starts mid-line
    for line in reversed(lines):
        wants_text = out["text"] is None and b'"assistant"' in line
        wants_at = out["at"] is None and b'"timestamp"' in line
        if not (wants_text or wants_at or b'-title"' in line or b'"summary"' in line):
            continue
        entry = _parse(line)
        if wants_at and isinstance(entry, dict):
            ts = entry.get("timestamp")  # top-level only: snapshots nest their own
            if isinstance(ts, str) and _epoch(ts) is not None:
                out["at"] = ts
        if wants_text:
            out["text"] = _text_of(entry)
        found = _title(entry)
        if found and out[found[0]] is None:
            out[found[0]] = found[1]
        if None not in out.values():
            break
    return out


def _head(path, n):
    """The first n bytes of path, or None if unreadable."""
    try:
        with open(path, "rb") as f:
            return f.read(n)
    except OSError:
        return None


def _scan_head(data, n):
    """{"custom", "auto": latest title of each tier, "prompt": first prompt}."""
    out = {"custom": None, "auto": None, "prompt": None}
    lines = data.split(b"\n")
    if len(data) >= n:
        lines = lines[:-1]  # the window ends mid-line
    for line in lines:
        is_user = out["prompt"] is None and b'"user"' in line
        if not (is_user or b'-title"' in line or b'"summary"' in line):
            continue
        entry = _parse(line)
        if is_user:
            out["prompt"] = _prompt(entry)
        found = _title(entry)
        if found:
            out[found[0]] = found[1]
    return out


def _read_tail(path, st):
    key = (st.st_size, st.st_mtime_ns)
    hit = _CACHE.get(path)
    if hit and hit[0] == key:
        return hit[1]
    result = {"text": None, "custom": None, "auto": None, "at": None}
    for n in WINDOWS:
        got = _tail(path, n)
        if got is None:
            break
        result = _scan(*got)
        if result["text"] or not got[1]:  # found, or the window covered the file
            break
    _CACHE[path] = (key, result)
    return result


def _read_head(path, st):
    hit = _HEAD.get(path)
    if (
        hit
        and hit[0] == st.st_ino
        and st.st_size >= hit[1]  # smaller: rewritten
        and (hit[2] or st.st_size == hit[1])  # unsettled: re-read once it grows
    ):
        return hit[3]
    data = _head(path, HEAD) or b""
    result = _scan_head(data, HEAD)
    settled = result["prompt"] is not None or len(data) >= HEAD
    _HEAD[path] = (st.st_ino, st.st_size, settled, result)
    return result


def read_transcript(path):
    """(mtime, tail result, head result) of a transcript, or None if it is missing."""
    try:
        st = os.stat(path)
    except (OSError, TypeError, ValueError):
        return None
    return st.st_mtime, _read_tail(path, st), _read_head(path, st)


def _has_content(info):
    """True once a transcript has a prompt, a title or assistant text (from the
    cached head and tail results; nothing is re-read)."""
    if not info:
        return False
    _, tail, head = info
    return any(
        (tail["text"], tail["custom"], tail["auto"])
        + (head["prompt"], head["custom"], head["auto"])
    )


def _iso_local(epoch):
    utc = datetime.datetime.fromtimestamp(epoch, tz=datetime.timezone.utc)
    return utc.astimezone().isoformat(timespec="seconds")


def _clip(text, n):
    return text if len(text) <= n else text[:n] + "\u2026"


def collect(
    live_dir,
    proc="/proc",
    host="",
    hz=None,
    home=None,
    last_message=True,
    last_chars=1500,
    now=None,
    stuck_after=300,
    stuck_pattern=None,
    commands=True,
):
    hz = hz or os.sysconf("SC_CLK_TCK")
    now = time.time() if now is None else now
    rx = stuck_pattern if stuck_pattern is not None else stuck_regex(None)
    home = home if home is not None else os.path.expanduser("~")
    host = host or socket.gethostname()
    btime = _btime(proc)
    seen = set()
    items = []
    try:
        names = sorted(os.listdir(live_dir))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".live"):
            continue
        text = _read(os.path.join(live_dir, name)) or ""
        m = parse_marker(text)
        base = name[: -len(".live")]
        pid = m.get("claude_pid") or (base.rsplit(".", 1)[1] if "." in base else "")
        if not is_live(pid, m.get("started"), proc, hz, btime):
            continue
        via = "rc" if is_remote_control(pid, proc) else "cli"
        state = m.get("state")
        state = state if state in STATUS else "idle"  # legacy needs-you, missing
        shells = parse_shells(text)
        stuck = [
            s
            for s in shells
            if now - s["first"] > stuck_after and rx.search(s["command"])
        ]
        failure = m.get("failure") or ""
        compacting = m.get("compacting") or ""
        if any(o for o in (m.get("needs") or "").split(",")):
            state = NEEDS
        elif failure:
            state = FULL if failure == "context" else ERRORED
        elif stuck:
            state = STUCK
        elif compacting:
            state = COMPACTING
        elif shells and state == "idle":
            state = SHELL
        stuck_command = ""
        if stuck and commands:
            stuck_command = _clip(" ".join(stuck[0]["command"].split()), STUCK_CHARS)
        project = _project(m.get("cwd"), home)
        since = m.get("state_at") or m.get("started")
        text, at, name, updated = "", None, project, since
        transcript = m.get("transcript")
        info = read_transcript(transcript) if transcript else None
        if via == "rc" and not _has_content(info):
            continue  # an idle Remote Control bridge: nothing to show yet
        if info:
            seen.add(transcript)
            mtime, tail, head = info
            if last_message and tail["text"]:
                text, at = tail["text"]
            # the prompt is message text: last_message=false leaves it out too
            prompt = head["prompt"] if last_message else None
            name = (
                tail["custom"]
                or head["custom"]
                or tail["auto"]
                or head["auto"]
                or (_clip(prompt, NAME_CHARS) if prompt else None)
                or project
            )
            # the newest timestamped entry, not the mtime: Claude Code rewrites
            # untimestamped metadata into idle transcripts (2026-12-16)
            at_epoch = _epoch(tail.get("at"))
            updated = _iso_local(at_epoch if at_epoch is not None else mtime)
        items.append(
            {
                "id": base,
                "session": m.get("session_id", base.split(".")[0]),
                "name": name,
                "project": project,
                "cwd": m.get("cwd"),
                "state": state,
                "agents": len([a for a in (m.get("agents") or "").split(",") if a]),
                # for the table view's `status` column type
                "status": SHOWN_STATUS.get(state) or STATUS[state],
                "since": since,
                "updated": updated,
                "started": m.get("started"),
                "model": m.get("model"),
                "tmux": m.get("tmux"),
                "host": host,
                "via": via,
                "last_text": _clip(text, max(0, int(last_chars))),
                "last_at": at,
                "shells": len(shells),
                "shells_bg": sum(1 for s in shells if s["kind"] == "bg"),
                "shell_stuck": bool(stuck),
                "stuck_command": stuck_command,
                "failure": failure,
                "compacting": compacting,
            }
        )
    for cache in (_CACHE, _HEAD):
        for path in [p for p in cache if p not in seen]:
            del cache[path]
    items.sort(key=lambda r: _epoch(r["since"]) or 0, reverse=True)
    out = {"total": len(items)}
    for state in STATUS:
        out[state] = sum(1 for r in items if r["state"] == state)
    out["needs_you"] = sum(1 for r in items if r["state"] == NEEDS)
    out["shells"] = sum(1 for r in items if r["state"] == SHELL)
    out["stuck"] = sum(1 for r in items if r["state"] == STUCK)
    out["context_full"] = sum(1 for r in items if r["state"] == FULL)
    out["errored"] = sum(1 for r in items if r["state"] == ERRORED)
    out["compacting"] = sum(1 for r in items if r["state"] == COMPACTING)
    out.update(host=host, items=items)
    return out


def _flag(value, default):
    if value is None or value == "":
        return default
    if isinstance(value, str):
        return value.strip().lower() not in ("false", "0", "no", "off")
    return bool(value)


def _chars(value, default):
    try:
        return max(0, int(default if value in (None, "") else value))
    except (TypeError, ValueError):
        raise ValueError(
            "claude-sessions: option 'last_chars' must be a whole number, got %r"
            % (value,)
        )


def _seconds(value, default):
    try:
        return max(0.0, float(default if value in (None, "") else value))
    except (TypeError, ValueError):
        raise ValueError(
            "claude-sessions: option 'shell_stuck_after' must be a number of seconds,"
            " got %r" % (value,)
        )


async def fetch(options, ctx):
    live = os.path.expanduser(options.get("dir") or OPTIONS["dir"]["default"])
    host = options.get("host") or ""
    want = _flag(options.get("last_message"), OPTIONS["last_message"]["default"])
    chars = _chars(options.get("last_chars"), OPTIONS["last_chars"]["default"])
    after = _seconds(
        options.get("shell_stuck_after"), OPTIONS["shell_stuck_after"]["default"]
    )
    rx = stuck_regex(options.get("shell_stuck_pattern"))
    cmds = _flag(options.get("commands"), OPTIONS["commands"]["default"])
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        None,
        lambda: collect(
            live,
            "/proc",
            host,
            last_message=want,
            last_chars=chars,
            stuck_after=after,
            stuck_pattern=rx,
            commands=cmds,
        ),
    )
