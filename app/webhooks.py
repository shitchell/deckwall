"""Webhooks: forward matching bus events to HTTP endpoints (config kind ``webhooks``).

A webhook is ``{id, url, when?, method="POST", headers?, body?, enabled=true}``. Each
enabled webhook subscribes to the bus with its ``when``; for every matching event,
``url``, ``headers`` and ``body`` (default ``{"event": event}``) are rendered with
``render_obj(..., {"event": event}, secrets=...)`` and sent from the executor. A dict or
list body is sent as JSON; a string body is sent as ``text/plain`` (ntfy-style).

Deliveries run on a small dedicated thread pool and are sequential per webhook.
Failures are logged (secrets scrubbed) and never retried in v0; after consecutive
failures the webhook pauses (1 s, 2 s, 4 s... capped at 10 min). If a slow webhook is
dropped by the bus, it resubscribes from *now* (skipping the backlog). Config changes
restart the affected webhook. Templates cannot read reserved (``_``) secrets.
"""

import asyncio
import concurrent.futures
import json
import logging
import urllib.error
import urllib.request

from app import expr, units
from app.sources import Redactor, public_secrets
from app.template import render_obj

log = logging.getLogger(__name__)

TIMEOUT = 10.0
WORKERS = 4  # delivery threads (shared by all webhooks)
MAX_BACKOFF = 600.0  # cap for the pause after consecutive failures


class Webhooks:
    def __init__(self, store, bus, timeout=TIMEOUT, backoff_base=1.0):
        self.store = store
        self.bus = bus
        self.timeout = timeout
        self.backoff_base = backoff_base
        # Deliveries block on the network: keep them off the shared default pool.
        self._pool = concurrent.futures.ThreadPoolExecutor(
            WORKERS, thread_name_prefix="webhooks"
        )
        self._tasks = {}  # id -> task
        self._started = False
        self.delivered = 0  # counters (tests, diagnostics)
        self.failed = 0

    async def start(self):
        loop = asyncio.get_running_loop()
        hooks = await loop.run_in_executor(None, lambda: self.store.all()["webhooks"])
        self._started = True
        for id, hook in sorted(hooks.items()):
            self._start_hook(id, hook)

    async def stop(self):
        self._started = False
        tasks = list(self._tasks.values())
        self._tasks.clear()
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._pool.shutdown(wait=False)

    async def reload(self, id):
        """Re-read webhook ``id`` and restart (or stop) its subscription. Loop thread."""
        task = self._tasks.pop(id, None)
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if not self._started:
            return
        loop = asyncio.get_running_loop()
        try:
            hook = await loop.run_in_executor(None, self.store.get, "webhooks", id)
        except (ValueError, KeyError):
            hook = None
        if hook is not None and self._started:
            self._start_hook(id, hook)

    def _start_hook(self, id, hook):
        if not isinstance(hook, dict) or hook.get("enabled", True) is False:
            return
        when = hook.get("when")
        if when:
            try:
                expr.parse(when)
            except expr.ExprError as e:
                log.error("webhook %s disabled: bad when %r: %s", id, when, e)
                return
        # Subscribe now, not when the task first runs, so no event emitted after
        # start()/reload() returns is missed.
        sub = self.bus.subscribe(when=when or None)
        self._tasks[id] = asyncio.get_running_loop().create_task(
            self._run(id, hook, sub)
        )

    def backoff(self, failures):
        """Seconds to pause after ``failures`` consecutive failed deliveries."""
        if failures <= 0:
            return 0.0
        return min(self.backoff_base * 2 ** min(failures - 1, 30), MAX_BACKOFF)

    async def _run(self, id, hook, sub):
        loop = asyncio.get_running_loop()
        failures = 0
        while True:
            if sub is None:
                # After a drop, skip ahead: replaying the backlog would only keep a
                # slow endpoint behind.
                sub = self.bus.subscribe(when=hook.get("when") or None)
            try:
                async for event in sub:
                    if event.get("id") is None:  # subscriber.dropped marker
                        log.warning("webhook %s fell behind; skipping ahead", id)
                        break
                    ok = await loop.run_in_executor(
                        self._pool, self.deliver, id, hook, event
                    )
                    failures = 0 if ok else failures + 1
                    if failures:
                        await asyncio.sleep(self.backoff(failures))
                else:
                    return
            finally:
                sub.close()
                sub = None

    def deliver(self, id, hook, event):
        """Render and send one delivery (blocking). Returns True on a 2xx/3xx."""
        red = Redactor(public_secrets(self.store.secrets.get))
        try:
            ctx = {"event": event, "settings": units.system()}
            url = render_obj(hook.get("url"), ctx, secrets=red)
            headers = render_obj(hook.get("headers") or {}, ctx, secrets=red)
            body = hook.get("body")
            body = render_obj(body if body is not None else {"event": event}, ctx, red)
            if isinstance(body, str):
                data = body.encode("utf-8")
                ctype = "text/plain; charset=utf-8"
            else:
                data = json.dumps(body, default=str).encode("utf-8")
                ctype = "application/json"
            headers = {str(k): str(v) for k, v in headers.items()}
            if not any(k.lower() == "content-type" for k in headers):
                headers["Content-Type"] = ctype
            req = urllib.request.Request(
                url,
                data=data,
                headers=headers,
                method=(hook.get("method") or "POST").upper(),
            )
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                resp.read(65536)
        except urllib.error.HTTPError as e:
            self.failed += 1
            log.warning("webhook %s: HTTP %d", id, e.code)
            return False
        except Exception as e:
            self.failed += 1
            log.warning("webhook %s failed: %s", id, red.scrub(str(e)))
            return False
        self.delivered += 1
        return True
