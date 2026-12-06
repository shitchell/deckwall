"""claude-sessions: count and list the live Claude Code sessions on this machine.

Reads the live markers that ~/.claude/hooks/session-live.sh writes
(~/.claude/live/<session>.<pid>.live: key=value lines, plus state=working|needs-you
and state_at= from its `state` subcommand). Read-only: never deletes markers (the
crashed ones are what session recovery uses).

A marker counts only while its process is alive and is the same process:
  1. /proc/<pid> exists;
  2. /proc/<pid>/comm is claude or node;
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
"""

import asyncio
import datetime
import json
import os
import socket

KIND = "claude-sessions"
OPTIONS = {
    "dir": {"type": "string", "default": "~/.claude/live", "label": "Live markers dir"},
    "host": {
        "type": "string",
        "default": "",
        "label": "Host label (default: hostname)",
    },
    "last_message": {
        "type": "boolean",
        "default": True,
        "label": "Read each session's last message from its transcript",
    },
    "last_chars": {
        "type": "number",
        "default": 1500,
        "label": "Max characters of the last message",
    },
}
COMMS = ("claude", "node")
TOLERANCE = 60.0
WINDOWS = (256 * 1024, 2 * 1024 * 1024)  # tail bytes to scan, tried in order
_CACHE = {}  # transcript path -> ((size, mtime_ns), (text, timestamp))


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


def _scan(data, partial):
    lines = data.split(b"\n")
    if partial:
        lines = lines[1:]  # the window starts mid-line
    for line in reversed(lines):
        if b'"assistant"' not in line:
            continue
        try:
            found = _text_of(json.loads(line.decode("utf-8", errors="replace")))
        except ValueError:
            continue
        if found:
            return found
    return None


def read_last(path):
    """(text, timestamp) of the transcript's newest assistant text, or ("", None)."""
    try:
        st = os.stat(path)
    except (OSError, TypeError, ValueError):
        return "", None
    key = (st.st_size, st.st_mtime_ns)
    hit = _CACHE.get(path)
    if hit and hit[0] == key:
        return hit[1]
    found = None
    for n in WINDOWS:
        got = _tail(path, n)
        if got is None:
            break
        found = _scan(*got)
        if found or not got[1]:  # found, or the window already covered the file
            break
    result = found or ("", None)
    _CACHE[path] = (key, result)
    return result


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
):
    hz = hz or os.sysconf("SC_CLK_TCK")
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
        m = parse_marker(_read(os.path.join(live_dir, name)) or "")
        base = name[: -len(".live")]
        pid = m.get("claude_pid") or (base.rsplit(".", 1)[1] if "." in base else "")
        if not is_live(pid, m.get("started"), proc, hz, btime):
            continue
        state = "needs-you" if m.get("state") == "needs-you" else "working"
        text, at = "", None
        transcript = m.get("transcript")
        if last_message and transcript:
            seen.add(transcript)
            text, at = read_last(transcript)
        items.append(
            {
                "id": base,
                "session": m.get("session_id", base.split(".")[0]),
                "project": _project(m.get("cwd"), home),
                "cwd": m.get("cwd"),
                "state": state,
                # for the table view's `status` column type: ! / spinner
                "status": "warn" if state == "needs-you" else "running",
                "since": m.get("state_at") or m.get("started"),
                "started": m.get("started"),
                "model": m.get("model"),
                "tmux": m.get("tmux"),
                "host": host,
                "last_text": _clip(text, max(0, int(last_chars))),
                "last_at": at,
            }
        )
    for path in [p for p in _CACHE if p not in seen]:
        del _CACHE[path]
    items.sort(key=lambda r: (r["state"] != "needs-you", _epoch(r["since"]) or 0))
    needs = sum(1 for r in items if r["state"] == "needs-you")
    return {
        "total": len(items),
        "working": len(items) - needs,
        "needs_you": needs,
        "host": host,
        "items": items,
    }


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


async def fetch(options, ctx):
    live = os.path.expanduser(options.get("dir") or OPTIONS["dir"]["default"])
    host = options.get("host") or ""
    want = _flag(options.get("last_message"), OPTIONS["last_message"]["default"])
    chars = _chars(options.get("last_chars"), OPTIONS["last_chars"]["default"])
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        None,
        lambda: collect(live, "/proc", host, last_message=want, last_chars=chars),
    )
