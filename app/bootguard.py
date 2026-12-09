"""Crash-loop rollback after a self-update. Runs first, before the rest of the app.

``app/__main__.py`` calls ``at_start()`` before it imports anything else when the
command is ``serve``. It is stdlib only and reads nothing from the app but
``app.VERSION`` (``app/__init__.py``, one line), so a broken new version still gets
this far.

Files beside the code dir ``ROOT`` (e.g. ``~/deckwall-app``), written by
``app.updater``:

- ``ROOT.prev/``: the code that ran before the last self-update (exactly one copy).
- ``ROOT.trial.json``: ``{"version", "from", "starts", "applied_at"}``. Written with
  ``starts: 0`` when an update is swapped in; it exists while the new version is on
  trial. The server deletes it once it has served for ``HEALTHY_AFTER`` seconds.
- ``ROOT.rollback.json``: the last rollback, ``{"version", "to", "at", "reason"}``.

Each ``serve`` start with a trial file for the running version counts one start. A
second start while the trial file still exists means the new version exited (crashed,
or was restarted) before it became healthy: the guard moves ``ROOT`` aside, moves
``ROOT.prev`` back into place, records why, and re-executes the same command, which
now runs the previous code. A trial file for another version is stale (a deploy
replaced the code) and is dropped. A clean stop by a signal (``on_clean_stop``) resets
the count, so stopping the server during the trial is not a crash.
"""

import json
import os
import shutil
import sys
import time

HEALTHY_AFTER = 120.0  # seconds a new version must serve to count as healthy
MAX_TRIAL_STARTS = 1  # starts allowed while on trial; the next one rolls back

TRIAL = ".trial.json"
ROLLBACK = ".rollback.json"
PREV = ".prev"
FAILED = ".failed"


def app_root():
    """The code dir this module runs from (the dir holding ``app/`` and ``bin/``)."""
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_json(path):
    """The JSON object at ``path``, or None when missing or unreadable."""
    try:
        with open(path, encoding="utf-8") as f:
            obj = json.load(f)
    except (OSError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def write_json(path, obj):
    tmp = "%s.tmp.%d" % (path, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, sort_keys=True)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def remove(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def check(root, version, now=None):
    """Count this start against a trial; roll back on a crash loop.

    Returns ``None`` (no trial), ``"stale"`` (a trial for another version, dropped),
    ``"counted"``, ``"rolled-back"`` (``root`` now holds the previous code) or
    ``"no-prev"`` (a crash loop, but nothing to roll back to; the trial is dropped)."""
    now = time.time() if now is None else now
    trial_path = root + TRIAL
    trial = read_json(trial_path)
    if trial is None:
        if os.path.exists(trial_path):
            remove(trial_path)  # unreadable: drop it rather than loop on it
        return None
    if trial.get("version") != version:
        remove(trial_path)
        return "stale"
    starts = trial.get("starts")
    starts = (starts if isinstance(starts, int) else 0) + 1
    if starts <= MAX_TRIAL_STARTS:
        trial["starts"] = starts
        trial["last_start"] = now
        write_json(trial_path, trial)
        return "counted"
    prev = root + PREV
    record = {
        "version": version,
        "to": trial.get("from"),
        "at": now,
    }
    if not os.path.isfile(os.path.join(prev, "bin", "deckwall")):
        record["reason"] = (
            "%s restarted before it became healthy, but there is no previous copy "
            "to roll back to" % version
        )
        write_json(root + ROLLBACK, dict(record, rolled_back=False))
        remove(trial_path)
        return "no-prev"
    # Order for recovery: a crash between the two renames leaves no ROOT and the
    # complete previous copy in ROOT.prev (`[ -d APP ] || mv APP.prev APP`).
    failed = root + FAILED
    shutil.rmtree(failed, ignore_errors=True)
    if os.path.lexists(failed):
        stuck = failed
        failed = "%s.%d.%d" % (failed, os.getpid(), int(now))
        sys.stderr.write(
            "update guard: WARNING: cannot remove %s; using %s instead. "
            "Remove it by hand.\n" % (stuck, failed)
        )
    os.rename(root, failed)
    try:
        os.rename(prev, root)
    except OSError:
        os.rename(failed, root)  # put the new code back rather than leave nothing
        raise
    shutil.rmtree(failed, ignore_errors=True)
    if os.path.lexists(failed):
        sys.stderr.write(
            "update guard: WARNING: cannot remove the broken copy %s; remove it by "
            "hand\n" % failed
        )
    record["reason"] = (
        "%s exited within %d s of starting after the update (crash loop); "
        "rolled back to %s"
        % (version, HEALTHY_AFTER, trial.get("from") or "the previous copy")
    )
    write_json(root + ROLLBACK, dict(record, rolled_back=True))
    remove(trial_path)
    return "rolled-back"


def on_clean_stop(root, version):
    """A signal-stopped server during its trial: don't count that run as a crash."""
    trial_path = root + TRIAL
    trial = read_json(trial_path)
    if trial is not None and trial.get("version") == version and trial.get("starts"):
        trial["starts"] = 0
        write_json(trial_path, trial)


def restart(root):
    """Re-run this command on the code now in ``root`` (same pid, so systemd and the
    boot supervisor see nothing). A cwd inside the old dir is moved to ``root``."""
    try:
        cwd = os.getcwd()
    except OSError:
        cwd = None
    if cwd is None or not os.path.exists(cwd) or cwd.startswith(root + FAILED):
        os.chdir(root)
    os.execv(sys.executable, [sys.executable, "-m", "app"] + sys.argv[1:])


def at_start():
    """Entry point for ``app/__main__.py``. Never raises: a broken guard must not
    stop the server from starting."""
    try:
        from app import VERSION

        root = app_root()
        result = check(root, VERSION)
    except Exception as e:  # pragma: no cover - last-resort safety
        sys.stderr.write("update guard: %s\n" % (e,))
        return None
    if result == "rolled-back":
        sys.stderr.write("update guard: crash loop after an update; rolled back\n")
        sys.stderr.flush()
        try:
            restart(root)
        except OSError:
            sys.exit(75)  # let the supervisor start the restored code
    elif result == "no-prev":
        sys.stderr.write(
            "update guard: crash loop after an update; no copy to restore\n"
        )
    return result
