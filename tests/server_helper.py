"""Boot a real server (``app.server``) on a temp data dir and an ephemeral port.

Shared by ``tests/test_api.py`` and the CLI tests::

    srv = TestServer(settings={...})   # starts immediately
    status, headers, body = srv.request("GET", "/api/health")
    events = srv.sse("/api/live", count=2)
    srv.close()
"""

import asyncio
import http.client
import json
import os
import shutil
import tempfile
import threading
import time
import uuid

from app import server

QUIET_SETTINGS = {"discovery": {"enabled": False}}


class TestServer:
    __test__ = False  # not a unittest case

    def __init__(self, settings=None, role=None, data_dir=None, files=None):
        """``settings`` are written to the data dir before boot (discovery is off
        unless they say otherwise); ``files`` maps data-dir-relative paths to text."""
        self.own_dir = data_dir is None
        self.data_dir = data_dir or tempfile.mkdtemp(prefix="srv-")
        cfg = os.path.join(self.data_dir, "config")
        os.makedirs(cfg, exist_ok=True)
        merged = dict(QUIET_SETTINGS)
        merged.update(settings or {})
        with open(os.path.join(cfg, "settings.json"), "w") as f:
            json.dump(merged, f)
        for rel, text in (files or {}).items():
            path = os.path.join(self.data_dir, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write(text)
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.thread.start()
        self.app = self.call(self._build(role))
        self.port = self.call(self.app.start("127.0.0.1"))
        self.url = "http://127.0.0.1:%d" % self.port
        self.cookies = {}

    async def _build(self, role):
        return server.build(self.data_dir, port=0, role=role)

    def call(self, coro, timeout=15):
        """Run a coroutine on the server loop and return its result."""
        return asyncio.run_coroutine_threadsafe(coro, self.loop).result(timeout)

    def on_loop(self, fn, *args):
        async def wrapper():
            return fn(*args)

        return self.call(wrapper())

    def close(self):
        try:
            self.call(self.app.stop())
        finally:
            self.loop.call_soon_threadsafe(self.loop.stop)
            self.thread.join(5)
            self.loop.close()
            if self.own_dir:
                shutil.rmtree(self.data_dir, ignore_errors=True)

    # --- HTTP -----------------------------------------------------------

    def request(self, method, path, body=None, headers=None, raw=None, cookies=True):
        """``(status, headers_dict, parsed_body)``. ``body`` is JSON-encoded; ``raw``
        is sent as-is. Session cookies from responses are remembered."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        hdrs = dict(headers or {})
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            hdrs.setdefault("Content-Type", "application/json")
        if cookies and self.cookies:
            hdrs.setdefault(
                "Cookie", "; ".join("%s=%s" % kv for kv in self.cookies.items())
            )
        conn.request(method, path, body=data, headers=hdrs)
        resp = conn.getresponse()
        payload = resp.read()
        conn.close()
        for k, v in resp.getheaders():
            if k.lower() == "set-cookie":
                name, _, rest = v.partition("=")
                value = rest.split(";", 1)[0]
                if "Max-Age=0" in v:
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = value
        ctype = resp.getheader("Content-Type") or ""
        if ctype.startswith("application/json"):
            payload = json.loads(payload.decode()) if payload else None
        return resp.status, {k.lower(): v for k, v in resp.getheaders()}, payload

    def multipart(self, path, files, field="file"):
        """POST ``files`` ([(filename, bytes)]) as multipart/form-data."""
        boundary = uuid.uuid4().hex
        parts = []
        for name, data in files:
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="%s"; '
                    'filename="%s"\r\nContent-Type: application/octet-stream\r\n\r\n'
                    % (boundary, field, name)
                ).encode()
                + data
                + b"\r\n"
            )
        raw = b"".join(parts) + ("--%s--\r\n" % boundary).encode()
        return self.request(
            "POST",
            path,
            raw=raw,
            headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
        )

    def sse(self, path, count, timeout=10, headers=None, skip_pings=True, after=None):
        """Read ``count`` SSE events from ``path``: ``[{"event", "id", "data"}]``.
        ``after(events_so_far)`` is called once after the first event (to trigger
        more events while the stream is open)."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        conn.request("GET", path, headers=headers or {})
        resp = conn.getresponse()
        if resp.status != 200:
            body = resp.read()
            conn.close()
            raise AssertionError("SSE %s -> %d %s" % (path, resp.status, body))
        events, cur = [], {}
        deadline = time.monotonic() + timeout
        called = False
        try:
            while len(events) < count and time.monotonic() < deadline:
                line = resp.fp.readline().decode().rstrip("\n")
                if line == "":
                    if cur:
                        if not (skip_pings and cur.get("event") == "ping"):
                            if "data" in cur:
                                cur["data"] = json.loads(cur["data"])
                            events.append(cur)
                            if after is not None and not called:
                                called = True
                                after(events)
                        cur = {}
                    continue
                if line.startswith(":"):
                    continue
                key, _, value = line.partition(": ")
                if key == "data" and "data" in cur:
                    cur["data"] += "\n" + value
                else:
                    cur[key] = value
        finally:
            conn.close()
        return events
