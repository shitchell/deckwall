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
"""

import asyncio
import datetime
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
}
COMMS = ("claude", "node")
TOLERANCE = 60.0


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
                # for the table view's `status` column type: ! / spinner
                "status": "warn" if state == "needs-you" else "running",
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
    live = os.path.expanduser(options.get("dir") or OPTIONS["dir"]["default"])
    host = options.get("host") or ""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, lambda: collect(live, "/proc", host))
