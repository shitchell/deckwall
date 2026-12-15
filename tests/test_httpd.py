"""Tests for app.httpd: the asyncio HTTP/1.1 transport.

The server runs on its own event loop in a background thread; tests talk to it with
blocking ``http.client`` connections (or raw sockets where the wire format matters).
"""

import asyncio
import email.utils
import hashlib
import http.client
import json
import logging
import os
import random
import shutil
import socket
import tempfile
import threading
import time
import unittest

from app import httpd
from app.httpd import SSE, HTTPError, Response, Router, Server, content_disposition

MAX_BODY = 64 * 1024


class LoopThread:
    """An asyncio loop running in a daemon thread."""

    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.thread.start()

    def run(self, coro, timeout=10):
        return asyncio.run_coroutine_threadsafe(coro, self.loop).result(timeout)

    def stop(self):
        self.loop.call_soon_threadsafe(self.loop.stop)
        self.thread.join(5)
        self.loop.close()


def build_router(static_dir, state):
    r = Router()

    async def item(req):
        return Response.json({"id": req.params["id"], "q": req.query})

    async def rest(req):
        return Response.json({"album": req.params["album"], "path": req.params["path"]})

    async def echo(req):
        return Response.json({"got": req.json(), "method": req.method})

    async def upload(req):
        form = req.form()
        return Response.json(
            {
                "fields": form["fields"],
                "files": [
                    {
                        "field": f["field"],
                        "filename": f["filename"],
                        "content_type": f["content_type"],
                        "size": len(f["data"]),
                        "head": f["data"][:8].decode("latin-1"),
                        "tail": f["data"][-4:].decode("latin-1"),
                    }
                    for f in form["files"]
                ],
            }
        )

    async def size(req):
        return Response.json({"size": len(req.body)})

    async def boom(req):
        raise RuntimeError("kaboom")

    async def teapot(req):
        raise HTTPError(418, "short and stout", details={"spout": True})

    async def whoami(req):
        return Response.json(
            {
                "client": list(req.client),
                "local": list(req.local[:2]),
                "cookies": req.cookies,
            }
        )

    async def setcookies(req):
        resp = Response.text("ok")
        resp.set_cookie("session", "abc", max_age=60)
        resp.set_cookie("other", "x y")
        return resp

    async def chunks(req):
        async def gen():
            for part in (b"alpha-", b"beta-", b"gamma"):
                await asyncio.sleep(0.01)
                yield part

        return Response.stream(gen(), "application/zip", headers={"X-Kind": "zip"})

    async def events(req):
        async def gen():
            yield ("tick", 1, {"n": 1})
            yield ("tick", 2, "two\nlines")
            yield ("done", 3, {"n": 3})

        return SSE(gen())

    async def slow_events(req):
        async def gen():
            try:
                await asyncio.sleep(0.3)
                yield ("late", 9, {"ok": True})
                await asyncio.sleep(3600)
            finally:
                state["slow_closed"].set()

        return SSE(gen(), ping=0.05)

    async def private(req):
        return Response.json({"secret": "visible"})

    r.add("GET", "/items/{id}", item)
    r.add("GET", "/albums/{album}/photos/{path...}", rest)
    r.add("POST", "/echo", echo)
    r.add("PUT", "/echo", echo)
    r.add("POST", "/upload", upload)
    r.add("POST", "/size", size)
    r.add("GET", "/boom", boom)
    r.add("GET", "/teapot", teapot)
    r.add("GET", "/whoami", whoami)
    r.add("GET", "/setcookies", setcookies)
    r.add("GET", "/chunks", chunks)
    r.add("GET", "/events", events)
    r.add("GET", "/slow-events", slow_events)
    r.add("GET", "/private", private)
    r.add("GET", "/private-async", private)

    def sync_guard(req):
        if req.path == "/private" and req.headers.get("authorization") != "Bearer ok":
            return Response.json({"error": "auth required"}, status=401)
        return None

    async def async_guard(req):
        if req.path == "/private-async" and "session" not in req.cookies:
            return Response.json({"error": "auth required"}, status=401)
        return None

    r.before(sync_guard)
    r.before(async_guard)
    r.mount_static("/ui/", static_dir)
    return r


class HttpdTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.static = os.path.join(cls.tmp, "ui")
        os.makedirs(os.path.join(cls.static, "js"))
        with open(os.path.join(cls.static, "index.html"), "w") as f:
            f.write("<h1>home</h1>")
        with open(os.path.join(cls.static, "js", "app.mjs"), "w") as f:
            f.write("export const x = 1;")
        with open(os.path.join(cls.static, "js", "store.js"), "w") as f:
            f.write("export const y = 2;")
        with open(os.path.join(cls.static, "style.css"), "w") as f:
            f.write("body{}")
        with open(os.path.join(cls.tmp, "secret.txt"), "w") as f:
            f.write("TOP SECRET")
        os.symlink(
            os.path.join(cls.tmp, "secret.txt"), os.path.join(cls.static, "link.txt")
        )
        # A fixed mtime in the past so If-Modified-Since comparisons are deterministic.
        cls.mtime = 1_700_000_000
        os.utime(os.path.join(cls.static, "style.css"), (cls.mtime, cls.mtime))

        cls.lt = LoopThread()
        cls.state = {}

        async def setup():
            cls.state["slow_closed"] = asyncio.Event()
            server = Server(build_router(cls.static, cls.state), max_body=MAX_BODY)
            await server.start("127.0.0.1", 0)
            return server

        cls.server = cls.lt.run(setup())
        cls.port = cls.server.port

    @classmethod
    def tearDownClass(cls):
        cls.lt.run(cls.server.close())
        cls.lt.stop()
        shutil.rmtree(cls.tmp)

    # helpers ---------------------------------------------------------------

    def conn(self):
        return http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)

    def request(self, method, path, body=None, headers=None):
        c = self.conn()
        try:
            c.request(method, path, body=body, headers=headers or {})
            r = c.getresponse()
            data = r.read()
            return r, data
        finally:
            c.close()

    def get_json(self, method, path, body=None, headers=None):
        r, data = self.request(method, path, body, headers)
        return r.status, json.loads(data.decode("utf-8")), r

    def raw(self, payload, until=None, timeout=5):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=timeout)
        try:
            s.sendall(payload)
            buf = b""
            deadline = time.time() + timeout
            while time.time() < deadline:
                if until is not None and until in buf:
                    break
                try:
                    chunk = s.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                buf += chunk
            return buf
        finally:
            s.close()

    # routing ---------------------------------------------------------------

    def test_request_knows_the_local_address_it_arrived_on(self):
        # (the node-prove route binds its answer to the address it was reached at)
        status, body, _ = self.get_json("GET", "/whoami")
        self.assertEqual(status, 200)
        self.assertEqual(body["local"], ["127.0.0.1", self.port])

    def test_route_param_and_query(self):
        status, body, _ = self.get_json("GET", "/items/42?a=1&a=2&b=x%20y")
        self.assertEqual(status, 200)
        self.assertEqual(body, {"id": "42", "q": {"a": "1", "b": "x y"}})

    def test_route_param_is_url_decoded(self):
        status, body, _ = self.get_json("GET", "/items/a%20b%2Fc")
        self.assertEqual(status, 200)
        self.assertEqual(body["id"], "a b/c")

    def test_rest_param(self):
        status, body, _ = self.get_json(
            "GET", "/albums/Trip%202026/photos/day%201/img.jpg"
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, {"album": "Trip 2026", "path": "day 1/img.jpg"})

    def test_rest_param_requires_a_segment(self):
        r, _ = self.request("GET", "/albums/x/photos/")
        self.assertEqual(r.status, 404)

    def test_unknown_path_is_404_json(self):
        status, body, r = self.get_json("GET", "/nope")
        self.assertEqual(status, 404)
        self.assertIn("error", body)
        self.assertTrue(r.getheader("Content-Type").startswith("application/json"))

    def test_wrong_method_is_405_with_allow(self):
        status, body, r = self.get_json("DELETE", "/echo")
        self.assertEqual(status, 405)
        self.assertIn("error", body)
        self.assertEqual(sorted(r.getheader("Allow").split(", ")), ["POST", "PUT"])

    def test_head_uses_get_handler_without_body(self):
        r, data = self.request("HEAD", "/items/7")
        self.assertEqual(r.status, 200)
        self.assertEqual(data, b"")
        self.assertGreater(int(r.getheader("Content-Length")), 0)

    # JSON ------------------------------------------------------------------

    def test_json_body(self):
        status, body, _ = self.get_json(
            "POST",
            "/echo",
            json.dumps({"a": [1, "é"]}),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, {"got": {"a": [1, "é"]}, "method": "POST"})

    def test_bad_json_is_400(self):
        status, body, _ = self.get_json(
            "POST", "/echo", "{nope", {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_empty_json_body_is_400(self):
        status, body, _ = self.get_json("POST", "/echo", b"")
        self.assertEqual(status, 400)

    def test_http_error_with_details(self):
        status, body, _ = self.get_json("GET", "/teapot")
        self.assertEqual(status, 418)
        self.assertEqual(body, {"error": "short and stout", "details": {"spout": True}})

    # multipart -------------------------------------------------------------

    def test_multipart_two_files_and_a_field(self):
        boundary = "----TestBoundary7MA4YWxk"
        png = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) + b"\r\n--not-a-boundary\r\nEND!"
        txt = "héllo\r\nworld".encode("utf-8") + b"TAIL"
        parts = [
            (
                'Content-Disposition: form-data; name="caption"\r\n\r\n',
                "A café".encode("utf-8"),
            ),
            (
                'Content-Disposition: form-data; name="file"; filename="a.png"\r\n'
                "Content-Type: image/png\r\n\r\n",
                png,
            ),
            (
                'Content-Disposition: form-data; name="file"; filename="b \\"q\\".txt"\r\n'
                "Content-Type: text/plain\r\n\r\n",
                txt,
            ),
        ]
        body = b""
        for head, data in parts:
            body += (
                b"--"
                + boundary.encode()
                + b"\r\n"
                + head.encode("utf-8")
                + data
                + b"\r\n"
            )
        body += b"--" + boundary.encode() + b"--\r\n"
        status, out, _ = self.get_json(
            "POST",
            "/upload",
            body,
            {"Content-Type": 'multipart/form-data; boundary="%s"' % boundary},
        )
        self.assertEqual(status, 200, out)
        self.assertEqual(out["fields"], {"caption": "A café"})
        self.assertEqual(len(out["files"]), 2)
        a, b = out["files"]
        self.assertEqual(
            (a["field"], a["filename"], a["content_type"], a["size"]),
            ("file", "a.png", "image/png", len(png)),
        )
        self.assertEqual(a["head"], "\x89PNG\r\n\x1a\n")
        self.assertEqual(a["tail"], "END!")
        self.assertEqual(
            (b["field"], b["filename"], b["content_type"], b["size"]),
            ("file", 'b "q".txt', "text/plain", len(txt)),
        )
        self.assertEqual(b["tail"], "TAIL")

    def test_multipart_without_boundary_is_400(self):
        status, body, _ = self.get_json(
            "POST", "/upload", b"x", {"Content-Type": "multipart/form-data"}
        )
        self.assertEqual(status, 400)

    def test_form_on_non_multipart_is_400(self):
        status, body, _ = self.get_json(
            "POST", "/upload", b"{}", {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)

    # body size -------------------------------------------------------------

    def test_body_at_limit_is_accepted(self):
        status, body, _ = self.get_json("POST", "/size", b"x" * MAX_BODY)
        self.assertEqual(status, 200)
        self.assertEqual(body["size"], MAX_BODY)

    def test_big_body_is_413(self):
        r, data = self.request("POST", "/size", b"x" * (MAX_BODY * 3))
        self.assertEqual(r.status, 413)
        self.assertIn("error", json.loads(data.decode()))

    def test_big_body_with_expect_continue_is_413_before_body(self):
        head = (
            "POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n"
            "Expect: 100-continue\r\n\r\n" % (MAX_BODY * 100)
        ).encode()
        out = self.raw(head, until=b"}")
        self.assertTrue(out.startswith(b"HTTP/1.1 413 "), out[:80])
        self.assertNotIn(b"100 Continue", out)

    def test_expect_continue_small_body(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(
                b"POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\n"
                b"Expect: 100-continue\r\nConnection: close\r\n\r\n"
            )
            first = s.recv(1024)
            self.assertTrue(first.startswith(b"HTTP/1.1 100 Continue\r\n\r\n"), first)
            s.sendall(b"abc")
            buf = first
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
        finally:
            s.close()
        self.assertIn(b"HTTP/1.1 200 OK", buf)
        self.assertIn(b'{"size": 3}', buf)

    def test_chunked_request_body_is_rejected(self):
        out = self.raw(
            b"POST /size HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n"
            b"3\r\nabc\r\n0\r\n\r\n",
            until=b"}",
        )
        self.assertTrue(out.startswith(b"HTTP/1.1 411 "), out[:80])

    def test_malformed_request_line_is_400(self):
        out = self.raw(b"GARBAGE\r\n\r\n", until=b"}")
        self.assertTrue(out.startswith(b"HTTP/1.1 400 "), out[:80])

    def test_bad_content_length_is_400(self):
        out = self.raw(
            b"POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: nope\r\n\r\n",
            until=b"}",
        )
        self.assertTrue(out.startswith(b"HTTP/1.1 400 "), out[:80])

    # static ----------------------------------------------------------------

    def test_static_file_and_mime(self):
        r, data = self.request("GET", "/ui/js/app.mjs")
        self.assertEqual(r.status, 200)
        self.assertEqual(data, b"export const x = 1;")
        self.assertTrue(r.getheader("Content-Type").startswith("text/javascript"))
        r, data = self.request("GET", "/ui/js/store.js")
        self.assertTrue(r.getheader("Content-Type").startswith("text/javascript"))
        r, data = self.request("GET", "/ui/style.css")
        self.assertTrue(r.getheader("Content-Type").startswith("text/css"))

    def test_static_mount_without_slash_redirects(self):
        r, data = self.request("GET", "/ui")
        self.assertEqual(r.status, 301)
        self.assertEqual(r.getheader("Location"), "/ui/")
        self.assertEqual(data, b"")
        r, _ = self.request("GET", "/ui?x=1")
        self.assertEqual(r.getheader("Location"), "/ui/?x=1")
        r, _ = self.request("GET", "/ui/js")
        self.assertEqual(r.status, 301)
        self.assertEqual(r.getheader("Location"), "/ui/js/")

    def test_static_trailing_slash_variants(self):
        r, data = self.request("GET", "/ui//")
        self.assertEqual((r.status, data), (200, b"<h1>home</h1>"))
        r, _ = self.request("GET", "/ui/style.css/")
        self.assertEqual(r.status, 404)
        r, data = self.request("GET", "//ui//style.css")
        self.assertEqual((r.status, data), (200, b"body{}"))

    def test_static_directory_serves_index(self):
        r, data = self.request("GET", "/ui/")
        self.assertEqual(r.status, 200)
        self.assertEqual(data, b"<h1>home</h1>")
        self.assertTrue(r.getheader("Content-Type").startswith("text/html"))

    def test_static_missing_is_404(self):
        r, _ = self.request("GET", "/ui/nope.js")
        self.assertEqual(r.status, 404)

    def test_static_traversal_blocked(self):
        for path in (
            "/ui/../secret.txt",
            "/ui/js/../../secret.txt",
            "/ui/%2e%2e/secret.txt",
            "/ui/..%2fsecret.txt",
            "/ui/%2e%2e%2fsecret.txt",
            "/ui/js/..%5c..%5csecret.txt",
            "/ui//etc/passwd",
            "/ui/link.txt",
        ):
            r, data = self.request("GET", path)
            self.assertIn(r.status, (403, 404), path)
            self.assertNotIn(b"TOP SECRET", data, path)
            self.assertNotIn(b"root:", data, path)

    def test_static_rejects_post(self):
        r, _ = self.request("POST", "/ui/index.html", b"")
        self.assertEqual(r.status, 405)

    def test_if_modified_since_304(self):
        r, data = self.request("GET", "/ui/style.css")
        self.assertEqual(r.status, 200)
        lm = r.getheader("Last-Modified")
        self.assertEqual(lm, email.utils.formatdate(self.mtime, usegmt=True))

        r, data = self.request(
            "GET", "/ui/style.css", headers={"If-Modified-Since": lm}
        )
        self.assertEqual(r.status, 304)
        self.assertEqual(data, b"")

        newer = email.utils.formatdate(self.mtime + 100, usegmt=True)
        r, data = self.request(
            "GET", "/ui/style.css", headers={"If-Modified-Since": newer}
        )
        self.assertEqual(r.status, 304)

        older = email.utils.formatdate(self.mtime - 100, usegmt=True)
        r, data = self.request(
            "GET", "/ui/style.css", headers={"If-Modified-Since": older}
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(data, b"body{}")

        r, data = self.request(
            "GET", "/ui/style.css", headers={"If-Modified-Since": "garbage"}
        )
        self.assertEqual(r.status, 200)

    def test_response_file_missing_is_404(self):
        resp = Response.file(os.path.join(self.tmp, "does-not-exist"))
        self.assertEqual(resp.status, 404)

    # SSE -------------------------------------------------------------------

    def test_sse_three_events_raw_socket(self):
        out = self.raw(b"GET /events HTTP/1.1\r\nHost: x\r\n\r\n", until=b"event: done")
        # read a little more so the trailing blank line of the last event arrives
        head, _, body = out.partition(b"\r\n\r\n")
        self.assertTrue(head.startswith(b"HTTP/1.1 200 OK"), head)
        self.assertIn(b"content-type: text/event-stream", head.lower())
        self.assertIn(b"cache-control: no-cache", head.lower())
        text = body.decode("utf-8")
        self.assertIn('id: 1\nevent: tick\ndata: {"n": 1}\n\n', text)
        self.assertIn("id: 2\nevent: tick\ndata: two\ndata: lines\n\n", text)
        self.assertIn('id: 3\nevent: done\ndata: {"n": 3}', text)

    def test_sse_ping_and_disconnect_closes_iterator(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(b"GET /slow-events HTTP/1.1\r\nHost: x\r\n\r\n")
            buf = b""
            deadline = time.time() + 5
            while b"event: late" not in buf and time.time() < deadline:
                buf += s.recv(65536)
        finally:
            s.close()
        text = buf.decode()
        # the first event arrives after 0.3 s, pings come every 0.05 s before it
        self.assertIn(": ping\n\n", text.split("event: late")[0])
        self.assertIn('id: 9\nevent: late\ndata: {"ok": true}', text)

        async def wait_closed():
            await asyncio.wait_for(self.state["slow_closed"].wait(), 5)

        self.lt.run(wait_closed())

    def test_sse_event_formatting(self):
        self.assertEqual(
            httpd.format_sse("x.y", 5, {"a": 1}),
            b'id: 5\nevent: x.y\ndata: {"a": 1}\n\n',
        )
        self.assertEqual(httpd.format_sse(None, None, "hi"), b"data: hi\n\n")
        self.assertEqual(
            httpd.format_sse("e", None, "a\r\nb"), b"event: e\ndata: a\ndata: b\n\n"
        )

    # chunked ---------------------------------------------------------------

    def test_chunked_stream_response(self):
        r, data = self.request("GET", "/chunks")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader("Transfer-Encoding"), "chunked")
        self.assertIsNone(r.getheader("Content-Length"))
        self.assertEqual(r.getheader("Content-Type"), "application/zip")
        self.assertEqual(r.getheader("X-Kind"), "zip")
        self.assertEqual(data, b"alpha-beta-gamma")

    def test_chunked_wire_format(self):
        out = self.raw(
            b"GET /chunks HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
            until=b"0\r\n\r\n",
        )
        _, _, body = out.partition(b"\r\n\r\n")
        self.assertEqual(body, b"6\r\nalpha-\r\n5\r\nbeta-\r\n5\r\ngamma\r\n0\r\n\r\n")

    # keep-alive ------------------------------------------------------------

    def test_keep_alive_two_requests_one_connection(self):
        c = self.conn()
        try:
            c.request("GET", "/whoami")
            r1 = c.getresponse()
            b1 = json.loads(r1.read().decode())
            c.request("POST", "/echo", body=json.dumps([1]))
            r2 = c.getresponse()
            b2 = json.loads(r2.read().decode())
            c.request("GET", "/whoami")
            r3 = c.getresponse()
            b3 = json.loads(r3.read().decode())
        finally:
            c.close()
        self.assertEqual(r1.status, 200)
        self.assertEqual(b2["got"], [1])
        # the same client port proves the same TCP connection was reused
        self.assertEqual(b1["client"], b3["client"])

    def test_keep_alive_after_chunked_and_error(self):
        c = self.conn()
        try:
            for path in ("/chunks", "/nope", "/boom", "/whoami"):
                with (
                    self.assertLogs("app.httpd", logging.ERROR)
                    if path == "/boom"
                    else _null()
                ):
                    c.request("GET", path)
                    r = c.getresponse()
                    r.read()
            self.assertEqual(r.status, 200)
        finally:
            c.close()

    def test_connection_close_honored(self):
        out = self.raw(b"GET /items/1 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        self.assertIn(b"connection: close", out.lower())
        self.assertTrue(out.endswith(b"}"))  # server closed after the body

    def test_http10_closes_by_default(self):
        out = self.raw(b"GET /items/1 HTTP/1.0\r\n\r\n")
        self.assertTrue(out.startswith(b"HTTP/1.1 200 OK"), out[:40])
        self.assertTrue(out.endswith(b"}"))

    # errors, hooks, cookies --------------------------------------------------

    def test_exception_is_500_json_and_logged(self):
        with self.assertLogs("app.httpd", logging.ERROR) as logs:
            status, body, _ = self.get_json("GET", "/boom")
        self.assertEqual(status, 500)
        self.assertEqual(body["error"], "internal server error")
        self.assertNotIn("kaboom", json.dumps(body))
        self.assertTrue(any("kaboom" in line for line in logs.output))

    def test_before_hook_sync(self):
        status, body, _ = self.get_json("GET", "/private")
        self.assertEqual(status, 401)
        status, body, _ = self.get_json(
            "GET", "/private", headers={"Authorization": "Bearer ok"}
        )
        self.assertEqual(status, 200)

    def test_before_hook_async(self):
        status, _, _ = self.get_json("GET", "/private-async")
        self.assertEqual(status, 401)
        status, _, _ = self.get_json(
            "GET", "/private-async", headers={"Cookie": "session=1"}
        )
        self.assertEqual(status, 200)

    def test_cookies_parsed(self):
        status, body, _ = self.get_json(
            "GET",
            "/whoami",
            headers={"Cookie": 'session=abc; theme="dark"; junk; x=1=2'},
        )
        self.assertEqual(
            body["cookies"], {"session": "abc", "theme": "dark", "x": "1=2"}
        )

    def test_set_cookie_multiple(self):
        r, _ = self.request("GET", "/setcookies")
        cookies = [v for k, v in r.getheaders() if k.lower() == "set-cookie"]
        self.assertEqual(len(cookies), 2)
        self.assertIn("session=abc", cookies[0])
        self.assertIn("Max-Age=60", cookies[0])
        self.assertIn("HttpOnly", cookies[0])
        self.assertIn("Path=/", cookies[0])
        self.assertIn("SameSite=Lax", cookies[0])
        self.assertIn('other="x y"', cookies[1])

    def test_headers_lowercased(self):
        r = Router()
        seen = {}

        async def h(req):
            seen.update(req.headers)
            return Response.text("ok")

        r.add("GET", "/h", h)
        req = httpd.Request("GET", "/h", {}, {"x-custom": "1"}, b"", ("1.2.3.4", 5))
        loop = asyncio.new_event_loop()
        try:
            resp = loop.run_until_complete(r.dispatch(req))
        finally:
            loop.close()
        self.assertEqual(resp.status, 200)
        self.assertEqual(seen, {"x-custom": "1"})


def _drain(sock, timeout=5):
    """Read until EOF; returns (bytes, seconds until EOF)."""
    t0 = time.time()
    sock.settimeout(timeout)
    buf = b""
    try:
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buf += chunk
    except socket.timeout:
        pass
    return buf, time.time() - t0


class HardeningTest(unittest.TestCase):
    """Path canonicalisation, header validation, timeouts, large and hostile uploads."""

    @classmethod
    def setUpClass(cls):
        cls.lt = LoopThread()
        cls.seen = []
        r = Router()

        async def secret(req):
            return Response.json({"secret": "visible"})

        async def bad_header(req):
            kind = req.query.get("kind")
            resp = Response.text("x")
            if kind == "crlf":
                resp.set_header(
                    "Content-Disposition",
                    'attachment; filename="%s"' % req.query.get("n", ""),
                )
            elif kind == "cookie":
                resp.set_cookie("session", req.query.get("n", ""))
            elif kind == "appended":
                resp.headers.append(("X-Raw", req.query.get("n", "")))
            elif kind == "disposition":
                resp.set_header(
                    "Content-Disposition", content_disposition(req.query["n"])
                )
            return resp

        async def upload(req):
            form = req.form()
            return Response.json(
                {
                    "files": [
                        {
                            "filename": f["filename"],
                            "safe_filename": f["safe_filename"],
                            "size": len(f["data"]),
                            "sha": hashlib.sha256(f["data"]).hexdigest(),
                        }
                        for f in form["files"]
                    ]
                }
            )

        async def size(req):
            return Response.json({"size": len(req.body)})

        r.add("GET", "/api/secrets", secret)
        r.add("GET", "/bad-header", bad_header)
        r.add("POST", "/upload", upload)
        r.add("POST", "/size", size)

        def guard(req):
            cls.seen.append(req.path)
            if req.path == "/api/secrets" and req.headers.get("authorization") != "ok":
                return Response.json({"error": "auth required"}, status=401)
            return None

        r.before(guard)

        async def start():
            s = Server(
                r, max_body=16 * 1024 * 1024, header_timeout=0.4, body_timeout=0.4
            )
            await s.start("127.0.0.1", 0)
            return s

        cls.server = cls.lt.run(start())
        cls.port = cls.server.port

    @classmethod
    def tearDownClass(cls):
        cls.lt.run(cls.server.close())
        cls.lt.stop()

    def request(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            c.request(method, path, body=body, headers=headers or {})
            r = c.getresponse()
            return r, r.read()
        finally:
            c.close()

    def raw_request(self, line):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(line)
            return _drain(s)[0]
        finally:
            s.close()

    # C1: hooks and routing see the same canonical path --------------------

    def test_hook_guards_slash_variants(self):
        for path in (
            "/api/secrets",
            "/api/secrets/",
            "//api/secrets",
            "/api//secrets",
            "///api/secrets//",
        ):
            out = self.raw_request(
                (
                    "GET %s HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n" % path
                ).encode()
            )
            self.assertTrue(out.startswith(b"HTTP/1.1 401 "), (path, out[:60]))
            self.assertNotIn(b"visible", out, path)
        self.assertEqual(set(self.seen[-5:]), {"/api/secrets"})
        r, data = self.request("GET", "/api/secrets/", headers={"Authorization": "ok"})
        self.assertEqual(r.status, 200)

    def test_percent_encoded_literal_does_not_bypass_hook(self):
        r, data = self.request("GET", "/api/%73ecrets")
        self.assertIn(r.status, (401, 404))
        self.assertNotIn(b"visible", data)

    def test_canonical_path(self):
        self.assertEqual(httpd.canonical_path("/"), ("/", False))
        self.assertEqual(httpd.canonical_path("//"), ("/", False))
        self.assertEqual(httpd.canonical_path("/a//b/"), ("/a/b", True))
        self.assertEqual(httpd.canonical_path("/a"), ("/a", False))

    # C2: header validation -------------------------------------------------

    def test_crlf_in_header_is_500_not_injection(self):
        for kind in ("crlf", "cookie", "appended"):
            with self.assertLogs("app.httpd", logging.ERROR):
                r, data = self.request(
                    "GET", "/bad-header?kind=%s&n=a%%0d%%0aSet-Cookie:%%20evil=1" % kind
                )
            self.assertEqual(r.status, 500, kind)
            self.assertIsNone(r.getheader("Set-Cookie"), kind)
            self.assertNotIn(b"evil", data, kind)

    def test_non_latin1_header_is_500_with_a_response(self):
        with self.assertLogs("app.httpd", logging.ERROR):
            r, data = self.request("GET", "/bad-header?kind=crlf&n=%E6%97%A5")
        self.assertEqual(r.status, 500)
        self.assertEqual(json.loads(data.decode())["error"], "internal server error")

    def test_header_checks_at_construction(self):
        with self.assertRaises(ValueError):
            Response(200, b"", {"X-A": "a\nb"})
        with self.assertRaises(ValueError):
            Response(200, b"", {"X-A\r": "a"})
        with self.assertRaises(ValueError):
            Response.text("x").set_header("X-A", "nul\0")
        with self.assertRaises(ValueError):
            Response.text("x").set_header("X-A", "日")
        with self.assertRaises(ValueError):
            Response.text("x").set_cookie("s", "a\r\nb")
        Response.text("x").set_header("X-A", "caf\xe9")  # Latin-1 is fine

    def test_content_disposition(self):
        self.assertEqual(
            content_disposition("photos.zip"),
            "attachment; filename=\"photos.zip\"; filename*=UTF-8''photos.zip",
        )
        self.assertEqual(
            content_disposition('日本 "a"\\.zip', inline=True),
            'inline; filename="__ _a__.zip"; '
            "filename*=UTF-8''%E6%97%A5%E6%9C%AC%20%22a%22%5C.zip",
        )
        self.assertEqual(
            content_disposition("a\r\nb"),
            "attachment; filename=\"a__b\"; filename*=UTF-8''a%0D%0Ab",
        )
        r, _ = self.request("GET", "/bad-header?kind=disposition&n=%E6%97%A5%0d%0a.zip")
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.getheader("Content-Disposition"),
            "attachment; filename=\"___.zip\"; filename*=UTF-8''%E6%97%A5%0D%0A.zip",
        )

    # I1 / I3 / minor 2: multipart --------------------------------------------

    def _multipart(self, parts, boundary="XyZBoundary0123"):
        body = b""
        for disp, data in parts:
            body += (
                b"--" + boundary.encode() + b"\r\n"
                b"Content-Disposition: form-data; " + disp.encode("utf-8") + b"\r\n"
                b"Content-Type: application/octet-stream\r\n\r\n" + data + b"\r\n"
            )
        body += b"--" + boundary.encode() + b"--\r\n"
        return self.request(
            "POST",
            "/upload",
            body,
            {"Content-Type": "multipart/form-data; boundary=" + boundary},
        )

    def test_multi_megabyte_part_intact(self):
        rnd = random.Random(7)
        big = bytes(rnd.getrandbits(8) for _ in range(256 * 1024)) * 20  # 5 MiB
        big = big[:100] + b"\r\n--XyZBoundary012\r\n" + big[100:]  # near-boundary bytes
        small = b"tiny"
        r, data = self._multipart(
            [
                ('name="file"; filename="big.bin"', big),
                ('name="file"; filename="s"', small),
            ]
        )
        self.assertEqual(r.status, 200, data[:200])
        files = json.loads(data.decode())["files"]
        self.assertEqual(files[0]["size"], len(big))
        self.assertEqual(files[0]["sha"], hashlib.sha256(big).hexdigest())
        self.assertEqual(files[1]["sha"], hashlib.sha256(small).hexdigest())

    def test_safe_filename_field(self):
        r, data = self._multipart(
            [
                ('name="file"; filename="../../a.jpg"', b"1"),
                ('name="file"; filename="..\\\\..\\\\x\x01y.png"', b"2"),
                ('name="file"; filename=""', b"3"),
                ('name="file"; filename=".."', b"4"),
            ]
        )
        self.assertEqual(r.status, 200, data)
        files = json.loads(data.decode())["files"]
        self.assertEqual(files[0]["filename"], "../../a.jpg")  # raw kept
        self.assertEqual(
            [f["safe_filename"] for f in files], ["a.jpg", "xy.png", "upload", "upload"]
        )

    def test_safe_filename_unit(self):
        self.assertEqual(httpd.safe_filename("/etc/passwd"), "passwd")
        self.assertEqual(httpd.safe_filename("a\0b\x7f.txt"), "ab.txt")
        self.assertEqual(httpd.safe_filename("dir/"), "upload")
        self.assertEqual(httpd.safe_filename(None), "upload")
        self.assertEqual(httpd.safe_filename("caf\xe9 1.jpg"), "caf\xe9 1.jpg")

    def test_bad_filename_star_encoding_is_400(self):
        r, data = self._multipart([("name=\"file\"; filename*=bogus''x", b"hi")])
        self.assertEqual(r.status, 400)
        r, data = self._multipart(
            [("name=\"file\"; filename*=UTF-8''caf%C3%A9.txt", b"hi")]
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(
            json.loads(data.decode())["files"][0]["filename"], "caf\xe9.txt"
        )

    # minor 3: Content-Length must be digits --------------------------------

    def test_content_length_digits_only(self):
        for cl in ("+5", "1_0", "-1", "0x5", "5, 5", "\xb2"):
            out = self.raw_request(
                (
                    "POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: %s\r\n\r\n12345"
                    % cl
                ).encode("latin-1")
            )
            self.assertTrue(out.startswith(b"HTTP/1.1 400 "), (cl, out[:60]))

    # I2: timeouts ------------------------------------------------------------

    def _dribble(self, first, piece, count, interval=0.1):
        """Send ``first`` then ``piece`` every ``interval``; return seconds until the server closes."""
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(first)
            t0 = time.time()
            for _ in range(count):
                time.sleep(interval)
                try:
                    s.sendall(piece)
                except OSError:
                    break
                s.setblocking(False)
                try:
                    if s.recv(1) == b"":
                        break
                except BlockingIOError:
                    pass
                except OSError:
                    break
                finally:
                    s.setblocking(True)
            s.settimeout(5)
            out, _ = _drain(s)
            return time.time() - t0, out
        finally:
            s.close()

    def test_slow_header_dribble_hits_total_deadline(self):
        # each line arrives well inside 0.4 s, but the whole head never completes
        elapsed, out = self._dribble(b"GET /size HTTP/1.1\r\n", b"X-Slow: 1\r\n", 30)
        self.assertLess(elapsed, 1.5)
        self.assertEqual(out, b"")

    def test_stray_crlf_dribble_hits_deadline(self):
        elapsed, out = self._dribble(b"\r\n", b"\r\n", 30)
        self.assertLess(elapsed, 1.5)

    def test_body_stall_closes_connection(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(
                b"POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\nabc"
            )
            out, elapsed = _drain(s)
        finally:
            s.close()
        self.assertEqual(out, b"")
        self.assertLess(elapsed, 1.5)

    def test_slow_but_progressing_body_is_accepted(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(
                b"POST /size HTTP/1.1\r\nHost: x\r\nContent-Length: 8\r\n"
                b"Connection: close\r\n\r\n"
            )
            for b in b"abcdefgh":  # 8 x 0.15 s = 1.2 s total, each gap < 0.4 s
                time.sleep(0.15)
                s.sendall(bytes([b]))
            out, _ = _drain(s)
        finally:
            s.close()
        self.assertTrue(out.startswith(b"HTTP/1.1 200 OK"), out[:60])
        self.assertIn(b'{"size": 8}', out)


class ServerLifecycleTest(unittest.TestCase):
    def test_close_ends_open_sse_streams(self):
        lt = LoopThread()
        try:
            r = Router()

            async def forever(req):
                async def gen():
                    await asyncio.sleep(3600)
                    yield ("never", None, "")

                return SSE(gen())

            r.add("GET", "/forever", forever)

            async def start():
                s = Server(r)
                await s.start("127.0.0.1", 0)
                return s

            server = lt.run(start())
            s = socket.create_connection(("127.0.0.1", server.port), timeout=5)
            s.sendall(b"GET /forever HTTP/1.1\r\nHost: x\r\n\r\n")
            self.assertIn(b"200 OK", s.recv(4096))
            t0 = time.time()
            lt.run(server.close())
            self.assertLess(time.time() - t0, 3)
            s.settimeout(5)
            rest = s.recv(4096)
            self.assertEqual(rest, b"")  # connection closed by the server
            s.close()
        finally:
            lt.stop()


class ConnectionCapTest(unittest.TestCase):
    def setUp(self):
        self.lt = LoopThread()
        self.addCleanup(self.lt.stop)
        r = Router()

        async def ok(req):
            return Response.json({"ok": True})

        r.add("GET", "/ok", ok)

        async def start():
            s = Server(r, max_connections=2)
            await s.start("127.0.0.1", 0)
            return s

        self.server = self.lt.run(start())
        self.addCleanup(lambda: self.lt.run(self.server.close()))

    def held(self):
        """A keep-alive connection that has been served once (so it is counted)."""
        c = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=5)
        c.request("GET", "/ok")
        r = c.getresponse()
        self.assertEqual(r.status, 200)
        r.read()
        self.addCleanup(c.close)
        return c

    def test_default_cap(self):
        self.assertEqual(Server(Router()).max_connections, 64)

    def test_over_cap_gets_503_json_and_close(self):
        a = self.held()
        self.held()
        c = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=5)
        self.addCleanup(c.close)
        c.request("GET", "/ok")
        r = c.getresponse()
        self.assertEqual(r.status, 503)
        self.assertEqual(r.getheader("Connection"), "close")
        self.assertEqual(r.getheader("Retry-After"), "5")
        self.assertIn("error", json.loads(r.read()))
        # Freeing a slot lets the next connection in.
        a.close()
        deadline = time.time() + 5
        while True:
            c2 = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=5)
            c2.request("GET", "/ok")
            r2 = c2.getresponse()
            r2.read()
            c2.close()
            if r2.status == 200 or time.time() > deadline:
                break
            time.sleep(0.05)
        self.assertEqual(r2.status, 200)


class _null:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


if __name__ == "__main__":
    unittest.main()
