"""Source scheduler: one polling task per in-use source (plan §3 Task 10).

Each run's result is cached as ``{value, at, checked, state, error, ms}``.
``value``/``at`` are the last *successful* value and its time (stale data survives
errors); ``checked``/``state``/``error``/``ms`` describe the newest run.

``merge`` sources (design 2026-12-06 §B) never call the runner and never poll:
they combine their inputs' cache entries when their task starts, when an input's
announced value changes, and on ``refresh``.
"""

import asyncio
import hashlib
import json
import logging
import threading
import time

from app import rules
from app.config import DEFAULT_SETTINGS, parse_duration
from app.sources import SourceError, _apply_pick
from app.sources.merge import combine

log = logging.getLogger(__name__)

DEFAULT_EVERY = "60s"
PAUSE_AFTER = 30.0  # seconds an unused source keeps polling (absorbs dashboard flips)
MAX_BACKOFF = 600.0  # cap for the doubled wait after consecutive errors
RECHECK = 60.0  # longest wait before re-resolving the interval (time-based rules)
MIN_INTERVAL = 1.0  # intervals are clamped to at least this
MIN_TIMEOUT = 0.1  # timeouts are clamped to at least this
STOP_GRACE = 2.0  # seconds stop() waits for cancelled tasks
# Bytes of JSON a source.changed event may carry inline. The Bus keeps ~2000 events,
# so this bounds the buffer at a few MB; clients read full values from the snapshot.
MAX_EVENT_VALUE = 2048
_MAX_DOUBLINGS = 30  # keeps 2**n finite; far past any cap


def _to_json(value):
    try:
        return json.dumps(value, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return repr(value)


_NOT_READY = object()  # a merge run that found an input without a cache entry


def _is_merge(src):
    return isinstance(src, dict) and src.get("kind") == "merge"


def _inputs(src):
    """A merge source's input ids (validated shapes; tolerate bad ones)."""
    out = []
    for inp in src.get("inputs") or []:
        if isinstance(inp, dict) and isinstance(inp.get("source"), str):
            out.append(inp["source"])
    return out


def _without_group_at(value):
    """A merge value for fingerprinting: ``groups[i].at`` changes on every input
    run even when nothing else does. Copies; never mutates the cached value."""
    if not isinstance(value, dict) or not isinstance(value.get("groups"), list):
        return value
    groups = [
        {k: v for k, v in g.items() if k != "at"} if isinstance(g, dict) else g
        for g in value["groups"]
    ]
    return dict(value, groups=groups)


def _error_text(exc, timeout):
    if isinstance(exc, asyncio.TimeoutError):
        return "timed out after %gs" % timeout
    return str(exc) or type(exc).__name__


def _reap(fut):
    """Done-callback for an abandoned runner future: retrieve and log its outcome."""
    if fut.cancelled():
        return
    exc = fut.exception()
    if exc is not None:
        log.info("abandoned source run finished with %s", _error_text(exc, 0))


def is_local_node(node, settings):
    """True when a source's ``node`` means this node: unset, ``"home"`` or our own
    ``settings.node.name``. Anything else names a paired satellite."""
    local = (settings.get("node") or {}).get("name")
    return node in (None, "", "home") or (local is not None and node == local)


class Scheduler:
    def __init__(
        self,
        store,
        runner,
        bus,
        ctx_provider,
        remote_runner=None,
        pause_after=PAUSE_AFTER,
        max_backoff=MAX_BACKOFF,
        recheck=RECHECK,
        min_interval=MIN_INTERVAL,
        settings_getter=None,
    ):
        self._store = store
        # A cached reader (App.settings) avoids re-parsing settings.json every run.
        self._settings = settings_getter or store.settings
        self._runner = runner
        self._bus = bus
        self._ctx_provider = ctx_provider
        self._remote_runner = remote_runner
        self._pause_after = pause_after
        self._max_backoff = max_backoff
        self._recheck = recheck
        self._min_interval = min_interval
        self._loop = None
        self._thread = None
        self._stopped = False
        self._in_use = set()
        self._tasks = {}  # id -> polling loop task
        self._wakes = {}  # id -> asyncio.Event that wakes that polling task
        self._running = {}  # id -> in-flight run task
        self._pausing = {}  # id -> TimerHandle that pauses an unused source
        self._last_start = {}  # id -> monotonic start time of the newest run
        # merge id -> frozenset of input ids, for merges with a polling task; kept
        # by _poll so announces never read the store (slow flash, event loop)
        self._merge_inputs = {}
        self._fails = {}  # id -> consecutive failed runs
        self._cache = {}
        self._fp = {}  # id -> (sha1 of value JSON, state) last announced
        # merge ids whose next run publishes even with inputs still missing (refresh)
        self._force = set()
        store.on_change(self._on_config_change)

    # --- public API -----------------------------------------------------

    def start(self):
        """Begin polling. Must be called from the event loop that will run tasks."""
        self._loop = asyncio.get_running_loop()
        self._thread = threading.get_ident()
        self._stopped = False
        for id in sorted(self._in_use):
            self._ensure_task(id)

    async def stop(self):
        self._stopped = True
        for h in self._pausing.values():
            h.cancel()
        self._pausing.clear()
        tasks = list(self._tasks.values()) + list(self._running.values())
        self._tasks.clear()
        self._wakes.clear()
        self._running.clear()
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.wait(tasks, timeout=STOP_GRACE)
        self._loop = None

    def set_in_use(self, ids):
        """Replace the set of sources some client is showing. Thread-safe."""
        self._call(self._set_in_use, set(ids))

    def context_changed(self):
        """Re-resolve every polling task's interval now (e.g. the screen turned on).
        Thread-safe."""
        self._call(self._wake_all)

    async def refresh(self, id):
        """Run a source now (in use or not) and return its cache entry.

        Joins the in-flight run instead of starting a second one, and counts as a
        run for the next interval. A merge refreshes its inputs first (each once,
        cycles cut); an input still missing then is waited for if it is running,
        else shown as a ``pending`` group. Raises ``KeyError`` for an unknown source and
        ``RuntimeError`` once stopped. Call on the scheduler's loop thread."""
        return await self._refresh(id, set())

    async def _refresh(self, id, seen):
        seen.add(id)
        src = self._get_source(id)
        if _is_merge(src):
            todo = [i for i in _inputs(src) if i not in seen]
            seen.update(todo)
            await asyncio.gather(
                *(self._refresh(i, seen) for i in todo), return_exceptions=True
            )
        while True:
            if self._stopped:
                raise RuntimeError("scheduler stopped")
            if self._get_source(id) is None:
                raise KeyError("source %r not found" % id)
            task = self._trigger(id)
            await asyncio.wait({task})
            if task.cancelled():  # abandoned by a config change
                continue
            if task.result() is _NOT_READY:
                # A merge with an input still missing (e.g. a shared input another
                # branch of this refresh is running): wait for those runs, or, when
                # none is running, publish it with the missing groups pending.
                running = [self._running[i] for i in _inputs(src) if i in self._running]
                if running:
                    await asyncio.wait(running)
                else:
                    self._force.add(id)
                continue
            return dict(self._cache[id])

    def snapshot(self):
        """``{id: {value, at, checked, state, error, ms}}``. Loop thread only."""
        return {id: dict(entry) for id, entry in self._cache.items()}

    # --- bookkeeping ----------------------------------------------------

    def _call(self, fn, *args):
        """Run ``fn`` on the scheduler loop (directly when already on it)."""
        loop = self._loop
        if loop is None or threading.get_ident() == self._thread:
            fn(*args)
        else:
            loop.call_soon_threadsafe(fn, *args)

    def _wake(self, id):
        ev = self._wakes.get(id)
        if ev is not None:
            ev.set()

    def _wake_all(self):
        for id in list(self._wakes):
            self._wake(id)

    def _set_in_use(self, ids):
        self._in_use = ids
        if self._loop is None or self._stopped:
            return
        for id in sorted(ids):
            handle = self._pausing.pop(id, None)
            if handle:
                handle.cancel()
            self._ensure_task(id)
        for id in list(self._tasks):
            if id not in ids and id not in self._pausing:
                self._pausing[id] = self._loop.call_later(
                    self._pause_after, self._pause, id
                )

    def _pause(self, id):
        self._pausing.pop(id, None)
        if id not in self._in_use:
            self._cancel_task(id)

    def _ensure_task(self, id):
        if self._stopped or self._loop is None:
            return
        if id in self._tasks or self._get_source(id) is None:
            return
        self._wakes[id] = asyncio.Event()
        self._tasks[id] = self._loop.create_task(self._poll(id))

    def _cancel_task(self, id):
        task = self._tasks.pop(id, None)
        self._wakes.pop(id, None)
        self._merge_inputs.pop(id, None)
        if task:
            task.cancel()

    def _cancel_run(self, id):
        run = self._running.pop(id, None)
        if run:
            run.cancel()

    # --- config changes -------------------------------------------------

    def _on_config_change(self, kind, id, op):
        if kind in ("sources", "settings"):
            self._call(self._apply_change, kind, id, op)

    def _apply_change(self, kind, id, op):
        if self._loop is None or self._stopped:
            return
        if kind == "settings":
            self._wake_all()  # re-resolve intervals; keeps backoff state
            return
        if self._get_source(id) is None:  # deleted / undone away
            self._cancel_task(id)
            self._cancel_run(id)
            h = self._pausing.pop(id, None)
            if h:
                h.cancel()
            for d in (self._cache, self._fp, self._last_start, self._fails):
                d.pop(id, None)
            self._force.discard(id)
            self._wake_merges(id)  # it reruns: unknown input
            return
        if id in self._tasks:
            # Abandon the run using the old config and fetch with the new one now.
            self._cancel_run(id)
            self._last_start.pop(id, None)
            self._wake(id)
        elif id in self._in_use:
            self._ensure_task(id)

    # --- running --------------------------------------------------------

    def _get_source(self, id):
        try:
            return self._store.get("sources", id)
        except ValueError:  # invalid id or unreadable file
            return None

    def _ctx(self):
        ctx = self._ctx_provider() if self._ctx_provider else None
        return ctx if isinstance(ctx, dict) else {}

    def _interval(self, src, settings):
        ctx = self._ctx()
        sid = src.get("id")
        every = rules.resolve_value(settings.get("sourceEvery"), ctx)
        seconds = None
        if every is not None:
            try:
                seconds = parse_duration(every)
            except ValueError:
                log.warning("invalid sourceEvery %r, using source %s's own", every, sid)
        if seconds is None:
            every = rules.resolve_value(src.get("every"), ctx, DEFAULT_EVERY)
            try:
                seconds = parse_duration(every)
            except ValueError:
                log.warning("source %s: invalid every %r, using 60s", sid, every)
                seconds = parse_duration(DEFAULT_EVERY)
        return max(seconds, self._min_interval)

    def _timeout(self, src, settings):
        fallback = DEFAULT_SETTINGS["sourceTimeout"]
        value = src.get("timeout", settings.get("sourceTimeout", fallback))
        try:
            seconds = parse_duration(value)
        except ValueError:
            log.warning("source %s: invalid timeout %r", src.get("id"), value)
            seconds = parse_duration(fallback)
        return max(seconds, MIN_TIMEOUT)

    def _is_local(self, node, settings):
        return is_local_node(node, settings)

    def _delay(self, id, interval):
        fails = min(self._fails.get(id, 0), _MAX_DOUBLINGS)
        if not fails:
            return interval
        return min(interval * 2**fails, max(self._max_backoff, interval))

    async def _poll(self, id):
        wake = self._wakes[id]
        ran = False  # a fresh task always runs a merge once (inputs may have changed)
        try:
            while True:
                try:
                    wake.clear()  # before re-evaluating, so no wake is lost
                    src = self._get_source(id)
                    if src is None:
                        return
                    if _is_merge(src):
                        # No polling: run once, then only when woken with
                        # _last_start cleared (an input changed, a config edit).
                        self._merge_inputs[id] = frozenset(_inputs(src))
                        if not ran or self._last_start.get(id) is None:
                            ran = True
                            await asyncio.wait({self._trigger(id)})
                        else:
                            await wake.wait()
                        continue
                    self._merge_inputs.pop(id, None)
                    delay = self._delay(id, self._interval(src, self._settings()))
                    last = self._last_start.get(id)
                    wait = 0.0 if last is None else last + delay - time.monotonic()
                    if wait <= 0:
                        await asyncio.wait({self._trigger(id)})
                        continue
                    try:
                        await asyncio.wait_for(wake.wait(), min(wait, self._recheck))
                    except asyncio.TimeoutError:
                        pass
                except asyncio.CancelledError:
                    raise
                except Exception:
                    log.exception("source %s: polling iteration failed", id)
                    await asyncio.sleep(self._min_interval)
        finally:
            if self._tasks.get(id) is asyncio.current_task():
                del self._tasks[id]
                self._wakes.pop(id, None)
                self._merge_inputs.pop(id, None)

    def _trigger(self, id):
        """The in-flight run for ``id``, or a newly started one."""
        if self._stopped:
            raise RuntimeError("scheduler stopped")
        task = self._running.get(id)
        if task is None or task.done():
            task = asyncio.get_event_loop().create_task(self._run(id))
            self._running[id] = task
        return task

    async def _run(self, id):
        t0 = time.monotonic()
        self._last_start[id] = t0
        timeout = MIN_TIMEOUT
        fut = None
        merge = False
        try:
            src = self._get_source(id)
            if src is None:
                return
            merge = _is_merge(src)
            if merge:
                force = id in self._force
                self._force.discard(id)
                value = self._run_merge(id, src, force)
                if value is _NOT_READY:
                    return _NOT_READY
                self._record_ok(id, value, t0, merge=True)
                return None
            settings = self._settings()
            timeout = self._timeout(src, settings)
            node = src.get("node")
            if self._is_local(node, settings):
                aw = self._runner(src)
            elif self._remote_runner is not None:
                # A plugin source's options travel with it (e.g. an edited JQL).
                opts = src.get("options") if src.get("kind") == "plugin" else None
                aw = (
                    self._remote_runner(node, id, opts)
                    if opts
                    else self._remote_runner(node, id)
                )
            else:
                raise RuntimeError("no remote runner for node %r" % node)
            fut = asyncio.ensure_future(aw)
            done, _ = await asyncio.wait({fut}, timeout=timeout)
            if not done:
                raise asyncio.TimeoutError()
            value = fut.result()
        except asyncio.CancelledError:
            self._abandon(fut)
            raise
        except Exception as e:
            self._abandon(fut)
            self._record_error(id, _error_text(e, timeout), t0, merge=merge)
        else:
            self._record_ok(id, value, t0)
        finally:
            if self._running.get(id) is asyncio.current_task():
                del self._running[id]

    def _run_merge(self, id, src, force=False):
        """Combine the inputs' cache entries (raises ``SourceError``).

        ``_NOT_READY`` while any input has no cache entry yet (unless ``force``):
        nothing is published then. A merge task runs as soon as it starts, before
        its inputs' first runs; publishing ``{items: [], pending: N}`` there made
        every row look new to update cues after each restart. Each input's first
        run, ok or failed, creates its entry, and that announce wakes the merge
        again. An input that never runs (not in use: the server always adds a
        merge's inputs to the in-use set) leaves the merge unpublished."""
        for i in _inputs(src):
            if self._get_source(i) is None:
                raise SourceError("unknown input source: %s" % i)
        cycle = self._find_cycle(id)
        if cycle:
            raise SourceError("merge cycle: %s" % " -> ".join(cycle))
        entries = {i: self._cache.get(i) for i in _inputs(src)}
        if not force and any(e is None for e in entries.values()):
            return _NOT_READY
        return _apply_pick(src, combine(src, entries))

    def _find_cycle(self, start):
        """A cycle through merge ``start`` as a path (``[start, b, start]``), or
        None. A merge that only reaches some other cycle is not on one: it runs,
        and the cyclic input shows as a failed group."""
        seen = set()

        def walk(id, path):
            src = self._get_source(id)
            if not _is_merge(src):
                return None
            for i in _inputs(src):
                if i == start:
                    return path + [i]
                if i not in seen:
                    seen.add(i)
                    found = walk(i, path + [i])
                    if found:
                        return found
            return None

        return walk(start, [start])

    def _wake_merges(self, id):
        """Re-run each running merge task that lists ``id`` as an input. Merges
        without a task (not in use) stay idle; the wake event coalesces."""
        for mid, inputs in list(self._merge_inputs.items()):
            if id in inputs and mid in self._tasks:
                self._last_start.pop(mid, None)
                self._wake(mid)

    @staticmethod
    def _abandon(fut):
        """Cancel a runner future without awaiting it (it may ignore cancellation)."""
        if fut is not None and not fut.done():
            fut.cancel()
            fut.add_done_callback(_reap)

    def _record_ok(self, id, value, t0, merge=False):
        now = time.time()
        self._fails[id] = 0
        self._cache[id] = {
            "value": value,
            "at": now,
            "checked": now,
            "state": "ok",
            "error": None,
            "ms": round((time.monotonic() - t0) * 1000, 1),
        }
        self._announce(id, merge)

    def _record_error(self, id, error, t0, merge=False):
        prev = self._cache.get(id) or {"value": None, "at": None}
        self._fails[id] = self._fails.get(id, 0) + 1
        self._cache[id] = {
            "value": prev["value"],
            "at": prev["at"],
            "checked": time.time(),
            "state": "error",
            "error": error,
            "ms": round((time.monotonic() - t0) * 1000, 1),
        }
        log.warning("source %s failed: %s", id, error)
        self._bus.emit("source.error", source=id, error=error)
        self._announce(id, merge)

    def _announce(self, id, merge=False):
        entry = self._cache[id]
        raw = _to_json(entry["value"]).encode("utf-8")
        hashed = raw
        if merge:
            hashed = _to_json(_without_group_at(entry["value"])).encode("utf-8")
        fp = (hashlib.sha1(hashed).hexdigest(), entry["state"], entry["error"])
        if self._fp.get(id) == fp:
            return
        self._fp[id] = fp
        size = len(raw)
        data = {"source": id, "state": entry["state"]}
        if size <= MAX_EVENT_VALUE:
            data["value"] = entry["value"]
        else:
            data.update(value_omitted=True, size=size)
        self._bus.emit("source.changed", **data)
        self._wake_merges(id)
