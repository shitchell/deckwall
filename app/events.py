"""In-process event bus (plan §1.5).

Events are dicts ``{"id": int, "type": str, "at": float, ...data}``. IDs increase
monotonically and, when a ``seq_path`` is given, keep increasing across restarts
so that ``since=<id>`` survives one. ``emit`` is safe from any thread.

Event dicts are shared between the buffer and every subscriber: treat them as
read-only. ``emit`` copies its keyword arguments (shallow), so nested values are
shared too; callers should pass snapshots, not objects they will mutate later.
"""

import asyncio
import collections
import logging
import os
import threading
import time

log = logging.getLogger(__name__)

MAX_QUEUE = 1000  # live events a subscriber may have pending before it is dropped
SEQ_BLOCK = 1000  # IDs reserved per write of the sequence file
SEQ_LOG_INTERVAL = 60.0  # seconds between repeated "cannot persist" warnings

_RESERVED = ("id", "type", "at")


def _matches(when, event):
    if when is None or when == "":
        return True
    from app.expr import matches  # imported lazily: app.expr is Task 2's module

    return matches(when, event)


class Subscription:
    """Async iterator over a bus: buffered replay first, then live events.

    Callers must ``close()`` it (or use ``async with bus.subscribe(...) as sub``);
    an unclosed subscription keeps receiving events until it is dropped as slow.
    Only one ``__anext__`` may be pending at a time.
    """

    def __init__(self, bus, when, replay):
        self._bus = bus
        self._when = when
        self._lock = threading.Lock()
        self._queue = collections.deque(replay)
        self._replay_left = len(replay)  # replay items still at the front of _queue
        self._closed = False  # no more events will be queued
        self._ended = False  # iteration stops immediately (close())
        self._waiter = None
        self._reading = False

    def __aiter__(self):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        self.close()

    async def __anext__(self):
        if self._reading:
            raise RuntimeError("concurrent reads on one subscription")
        self._reading = True
        try:
            return await self._next()
        finally:
            self._reading = False

    async def _next(self):
        while True:
            with self._lock:
                if self._ended:
                    raise StopAsyncIteration
                if self._queue:
                    if self._replay_left:
                        self._replay_left -= 1
                    return self._queue.popleft()
                if self._closed:
                    raise StopAsyncIteration
                loop = asyncio.get_running_loop()
                if self._bus._loop is not None and loop is not self._bus._loop:
                    raise RuntimeError("subscription iterated on a foreign event loop")
                self._waiter = loop.create_future()
                waiter = self._waiter
            try:
                await waiter
            finally:
                with self._lock:
                    if self._waiter is waiter:
                        self._waiter = None

    def close(self):
        """End the subscription now; pending events are discarded."""
        self._bus._unsubscribe(self)
        with self._lock:
            self._ended = True
            self._queue.clear()
            self._wake()

    # Called by the bus with the bus lock held, from any thread.
    def _deliver(self, event):
        if not _matches(self._when, event):
            return True
        with self._lock:
            if self._closed:
                return False
            self._queue.append(event)
            if len(self._queue) - self._replay_left > MAX_QUEUE:
                self._queue.pop()  # the overflowing event is not delivered
                self._queue.append(
                    {
                        "type": "subscriber.dropped",
                        "at": time.time(),
                        "last_id": self._queue[-1]["id"],  # resume with since=
                    }
                )
                self._closed = True
                self._wake()
                return False
            self._wake()
            return not self._closed

    def _wake(self):
        # Caller holds self._lock.
        waiter = self._waiter
        if waiter is None or waiter.done():
            return
        loop = waiter.get_loop()
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            waiter.set_result(None)
        else:
            try:
                loop.call_soon_threadsafe(_set_pending, waiter)
            except RuntimeError:  # loop closed: nobody is listening any more
                self._closed = True


def _set_pending(fut):
    if not fut.done():
        fut.set_result(None)


class Bus:
    def __init__(self, buffer=2000, seq_path=None, loop=None):
        """``loop``, if given, is the only loop subscriptions may be iterated on;
        otherwise each subscription serves whichever loop iterates it."""
        self._buffer = collections.deque(maxlen=buffer)
        self._subs = []
        self._lock = threading.Lock()
        self._loop = loop
        self._seq_path = seq_path
        self._next = 1
        self._reserved = 0
        self._seq_warned_at = None
        if seq_path:
            self._next = self._read_seq()
            self._reserved = self._next - 1

    def emit(self, type, **data):
        if not isinstance(type, str) or not type:
            raise ValueError("event type must be a non-empty string")
        clash = [k for k in data if k in _RESERVED]
        if clash:
            raise ValueError("reserved event keys: %s" % ", ".join(clash))
        with self._lock:
            event = {"id": self._take_id(), "type": type, "at": time.time()}
            event.update(data)  # **data is already a fresh (shallow) dict
            self._buffer.append(event)
            dropped = [s for s in self._subs if not s._deliver(event)]
            for sub in dropped:
                self._subs.remove(sub)
        return event

    def recent(self, since=None, when=None, limit=500):
        """Matching buffered events with ``id > since``, oldest first, at most the
        newest ``limit`` of them (``None`` = no limit, ``<= 0`` = none)."""
        if limit is not None and limit <= 0:
            return []
        with self._lock:
            events = list(self._buffer)
        out = [
            e
            for e in events
            if (since is None or e["id"] > since) and _matches(when, e)
        ]
        return out if limit is None else out[-limit:]

    def subscribe(self, when=None, since=None):
        with self._lock:
            replay = []
            if since is not None:
                replay = [
                    e for e in self._buffer if e["id"] > since and _matches(when, e)
                ]
            sub = Subscription(self, when, replay)
            self._subs.append(sub)
        return sub

    def _unsubscribe(self, sub):
        with self._lock:
            if sub in self._subs:
                self._subs.remove(sub)

    @property
    def seq_persisted(self):
        """True when every ID issued so far is covered by the sequence file, so a
        restart cannot reuse one. False without ``seq_path`` or after a failed write."""
        with self._lock:
            return bool(self._seq_path) and self._next - 1 <= self._reserved

    # --- sequence -------------------------------------------------------

    def _take_id(self):
        # Caller holds self._lock. While the file cannot be written, every emit
        # retries; IDs keep increasing in-process regardless.
        eid = self._next
        self._next += 1
        if self._seq_path and eid > self._reserved:
            if self._write_seq(eid + SEQ_BLOCK):
                self._reserved = eid + SEQ_BLOCK - 1
        return eid

    def _read_seq(self):
        try:
            with open(self._seq_path) as f:
                value = int(f.read().strip())
            if value < 1:
                raise ValueError(value)
            return value
        except FileNotFoundError:
            return 1
        except (OSError, ValueError) as e:
            # Start from the clock so IDs never go backwards past old ones.
            start = max(1, int(time.time() * 1000))
            log.warning(
                "ignoring unreadable event sequence file %s (%s); starting at %d",
                self._seq_path,
                e,
                start,
            )
            return start

    def _write_seq(self, next_id):
        """Durably persist the first ID a later process may use. Returns success."""
        directory = os.path.dirname(self._seq_path) or "."
        try:
            os.makedirs(directory, exist_ok=True)
            tmp = self._seq_path + ".tmp"
            with open(tmp, "w") as f:
                f.write("%d\n" % next_id)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self._seq_path)
            dfd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        except OSError as e:
            now = time.monotonic()
            if (
                self._seq_warned_at is None
                or now - self._seq_warned_at >= SEQ_LOG_INTERVAL
            ):
                self._seq_warned_at = now
                log.warning(
                    "cannot persist event sequence to %s: %s", self._seq_path, e
                )
            return False
        return True
