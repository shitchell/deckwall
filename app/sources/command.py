"""``command`` sources: run ``cmd`` (str: shell, list: exec) in the data dir."""

import asyncio
import json
import os
import signal
import subprocess

from app.sources import SourceError, timeout_of

STDERR_CHARS = 300


def _kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        proc.kill()


def _blocking(cmd, cwd, timeout):
    try:
        proc = subprocess.Popen(
            cmd,
            shell=isinstance(cmd, str),
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
    except OSError as e:
        raise SourceError("cannot run command: %s" % e)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        # Kill the whole group so shell grandchildren cannot hold the pipes open.
        _kill_group(proc)
        proc.communicate()
        raise SourceError("command timed out after %gs" % timeout)
    out = out.decode("utf-8", errors="replace")
    if proc.returncode != 0:
        err = err.decode("utf-8", errors="replace").strip()[:STDERR_CHARS]
        raise SourceError("exit %d: %s" % (proc.returncode, err))
    return out


def parse_text(text, fmt):
    """Shared by ``command`` (``parse``) and ``file`` (``format``)."""
    if fmt == "json":
        try:
            return json.loads(text)
        except ValueError as e:
            raise SourceError("invalid JSON: %s" % e)
    if fmt == "lines":
        return text.splitlines()
    if fmt == "text":
        return text
    raise SourceError("unknown format: %r" % (fmt,))


async def fetch(src, ctx):
    cmd = src.get("cmd")
    if not cmd or not isinstance(cmd, (str, list)):
        raise SourceError("cmd must be a string or a list")
    if isinstance(cmd, list):
        cmd = [str(c) for c in cmd]
    timeout = timeout_of(src)
    loop = asyncio.get_running_loop()
    out = await loop.run_in_executor(None, _blocking, cmd, ctx.data_dir, timeout)
    fmt = src.get("parse") or "text"
    if fmt == "text":
        return out[:-1] if out.endswith("\n") else out
    return parse_text(out, fmt)
