import asyncio
import base64
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app import units
from app.albums import Albums
from app.sources import SourceContext, SourceError, run_source, test_source


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, status, body, ctype):
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/json":
            self._send(200, json.dumps({"a": {"b": [1, 2, 3]}}), "application/json")
        elif self.path == "/text":
            self._send(200, "hello world", "text/plain")
        elif self.path == "/jsontext":
            self._send(200, '{"n": 5}', "text/plain")
        elif self.path == "/404":
            self._send(404, "not here " + "x" * 1000, "text/plain")
        elif self.path == "/slow":
            time.sleep(1.5)
            self._send(200, "late", "text/plain")
        elif self.path.startswith("/echo") and not self.path.startswith("/echo404"):
            hdrs = {k.lower(): v for k, v in self.headers.items()}
            self._send(
                200,
                json.dumps({"path": self.path, "headers": hdrs}),
                "application/json",
            )
        elif self.path.startswith("/echo404"):
            self._send(404, "denied for " + self.path, "text/plain")
        elif self.path == "/huge":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            chunk = b"z" * (1024 * 1024)
            try:
                for _ in range(11):
                    self.wfile.write(chunk)
            except OSError:
                pass
        elif self.path == "/bigpick":
            self._send(200, json.dumps({"a": ["y" * 100] * 2000}), "application/json")
        elif self.path == "/big":
            self._send(200, json.dumps(["y" * 100] * 2000), "application/json")
        else:
            self._send(500, "boom", "text/plain")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode("utf-8")
        self._send(
            200,
            json.dumps(
                {
                    "body": body,
                    "ctype": self.headers.get("Content-Type"),
                    "method": "POST",
                }
            ),
            "application/json",
        )


class StubServer:
    def __enter__(self):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.httpd.daemon_threads = True
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *a):
        self.httpd.shutdown()
        self.httpd.server_close()


SECRET = "supers3cret-value"


class FakeSecrets:
    def __init__(self, values):
        self.values = values

    def get(self, name):
        return self.values.get(name)


def make_ctx(tmp, secrets=None, **kw):
    secrets = secrets or {}
    return SourceContext(secrets=lambda n: secrets.get(n), data_dir=tmp, **kw)


class HttpSourceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = StubServer().__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.server.__exit__()

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)

    def src(self, path, **req):
        req.setdefault("url", self.server.url + path)
        return {"id": "s", "kind": "http", "request": req}

    def test_json(self):
        v = run(run_source(self.src("/json"), make_ctx(self.tmp)))
        self.assertEqual(v, {"a": {"b": [1, 2, 3]}})

    def test_json_with_pick(self):
        s = self.src("/json")
        s["pick"] = "$.a.b[-1]"
        self.assertEqual(run(run_source(s, make_ctx(self.tmp))), 3)

    def test_text(self):
        self.assertEqual(
            run(run_source(self.src("/text"), make_ctx(self.tmp))), "hello world"
        )

    def test_text_that_parses_as_json(self):
        self.assertEqual(
            run(run_source(self.src("/jsontext"), make_ctx(self.tmp))), {"n": 5}
        )

    def test_404_raises_with_truncated_body(self):
        with self.assertRaises(SourceError) as cm:
            run(run_source(self.src("/404"), make_ctx(self.tmp)))
        msg = str(cm.exception)
        self.assertIn("404", msg)
        self.assertIn("not here", msg)
        self.assertLess(len(msg), 400)

    def test_timeout(self):
        t0 = time.time()
        with self.assertRaises(SourceError):
            run(run_source(self.src("/slow", timeout=0.3), make_ctx(self.tmp)))
        self.assertLess(time.time() - t0, 1.4)

    def test_timeout_falls_back_to_source_timeout(self):
        s = self.src("/slow")
        s["timeout"] = "300ms"
        t0 = time.time()
        with self.assertRaises(SourceError) as cm:
            run(run_source(s, make_ctx(self.tmp)))
        self.assertLess(time.time() - t0, 1.4)
        self.assertIn("timed out", str(cm.exception))

    def test_header_secret_templating(self):
        s = self.src(
            "/echo?t={{ now | round:0 }}",
            headers={
                "Authorization": "Bearer {{secret:tok}}",
                "X-Basic": "Basic b64:{{secret:user}}:{{secret:tok}}",
                "X-Src": "{{ source.id }}",
            },
        )
        ctx = make_ctx(self.tmp, secrets={"tok": "s3cret", "user": "me"})
        v = run(run_source(s, ctx))
        self.assertEqual(v["headers"]["authorization"], "Bearer s3cret")
        self.assertEqual(v["headers"]["x-basic"], "Basic bWU6czNjcmV0")
        self.assertEqual(v["headers"]["x-src"], "s")
        self.assertRegex(v["path"], r"^/echo\?t=\d+$")

    def test_source_fields_follow_the_system_clock(self):
        self.addCleanup(units.set_system, None)
        s = self.src(
            "/echo", headers={"X-T": "{{ now | time }}", "X-S": "{{ settings.clock }}"}
        )
        v = run(run_source(s, make_ctx(self.tmp)))
        self.assertRegex(v["headers"]["x-t"], r"^\d\d:\d\d$")
        self.assertEqual(v["headers"]["x-s"], "24h")
        units.set_system({"clock": "12h"})
        v = run(run_source(s, make_ctx(self.tmp)))
        self.assertRegex(v["headers"]["x-t"], r"^\d{1,2}:\d\d [AP]M$")
        self.assertEqual(v["headers"]["x-s"], "12h")

    def test_post_json_body(self):
        s = self.src("/post", method="POST", body={"x": "{{ source.id }}"})
        v = run(run_source(s, make_ctx(self.tmp)))
        self.assertEqual(json.loads(v["body"]), {"x": "s"})
        self.assertIn("application/json", v["ctype"])

    def test_post_raw_body(self):
        s = self.src("/post", method="POST", body="raw text")
        v = run(run_source(s, make_ctx(self.tmp)))
        self.assertEqual(v["body"], "raw text")

    def test_connection_refused(self):
        s = {"id": "s", "kind": "http", "request": {"url": "http://127.0.0.1:1/x"}}
        with self.assertRaises(SourceError):
            run(run_source(s, make_ctx(self.tmp)))

    def test_response_too_large(self):
        with self.assertRaises(SourceError) as cm:
            run(run_source(self.src("/huge"), make_ctx(self.tmp)))
        self.assertIn("response too large", str(cm.exception))

    def assertNoSecret(self, text):
        for form in (SECRET, "c3VwZXJzM2NyZXQtdmFsdWU", "supers3cret"):
            self.assertNotIn(form, text)

    def test_invalid_url_with_secret_is_redacted(self):
        ctx = make_ctx(self.tmp, secrets={"k": SECRET})
        for url in (
            "bogus://host/{{secret:k}}",
            "http://127.0.0.1:port{{secret:k}}/",
            "http://127.0.0.1:1/?x={{secret:k}}",
        ):
            s = {"id": "s", "kind": "http", "request": {"url": url}}
            with self.assertRaises(SourceError) as cm:
                run(run_source(s, ctx))
            self.assertNoSecret(str(cm.exception))
            r = run(test_source(s, ctx))
            self.assertIsNotNone(r["error"])
            self.assertNoSecret(json.dumps(r))

    def test_url_errors_do_not_quote_the_url(self):
        for url in (
            "bogus://host/plainpath",
            "plainpath-without-scheme",
            "http://127.0.0.1:plainport/",
        ):
            s = {"id": "s", "kind": "http", "request": {"url": url}}
            with self.assertRaises(SourceError) as cm:
                run(run_source(s, make_ctx(self.tmp)))
            self.assertNotIn("plain", str(cm.exception))

    def test_4xx_body_echoing_secret_is_redacted(self):
        ctx = make_ctx(self.tmp, secrets={"k": SECRET})
        s = self.src("/echo404?{{secret:k}}")
        with self.assertRaises(SourceError) as cm:
            run(run_source(s, ctx))
        self.assertIn("404", str(cm.exception))
        self.assertIn("[secret]", str(cm.exception))
        self.assertNoSecret(str(cm.exception))

    def test_test_source_header_echo_is_redacted(self):
        ctx = make_ctx(self.tmp, secrets={"k": SECRET, "u": "someone"})
        s = self.src(
            "/echo?q={{secret:k}}",
            headers={
                "Authorization": "Bearer {{secret:k}}",
                "X-Basic": "Basic b64:{{secret:u}}:{{secret:k}}",
                "X-Basic2": "Basic b64:x{{secret:k}}",
                "X-Basic3": "Basic b64:xy{{secret:k}}",
            },
        )
        s["pick"] = "$.headers"
        r = run(test_source(s, ctx))
        self.assertIsNone(r["error"])
        self.assertNoSecret(json.dumps(r))
        self.assertEqual(r["picked"]["authorization"], "Bearer [secret]")
        for name, plain in (
            ("x-basic", "someone:" + SECRET),
            ("x-basic2", "x" + SECRET),
            ("x-basic3", "xy" + SECRET),
        ):
            enc = base64.b64encode(plain.encode()).decode()
            self.assertNotIn(enc.rstrip("="), json.dumps(r))
            self.assertIn("[secret]", r["picked"][name])
        # run_source itself returns the value as-is (only errors are scrubbed).
        v = run(run_source(s, ctx))
        self.assertEqual(v["authorization"], "Bearer " + SECRET)

    def test_ctx_http_json(self):
        ctx = make_ctx(self.tmp)
        v = run(ctx.http_json(self.server.url + "/echo", headers={"X-A": "1"}))
        self.assertEqual(v["headers"]["x-a"], "1")
        with self.assertRaises(SourceError):
            run(ctx.http_json(self.server.url + "/text"))

    def test_test_source_truncates_raw(self):
        s = self.src("/big")
        s["pick"] = "$[0]"
        r = run(test_source(s, make_ctx(self.tmp)))
        self.assertIsNone(r["error"])
        self.assertEqual(r["picked"], "y" * 100)
        self.assertIsInstance(r["raw"], str)
        self.assertEqual(len(r["raw"]), 64 * 1024)
        self.assertTrue(r["truncated"])
        self.assertIsInstance(r["ms"], (int, float))

    def test_test_source_truncates_picked(self):
        s = self.src("/bigpick")
        s["pick"] = "$.a"
        r = run(test_source(s, make_ctx(self.tmp)))
        self.assertIsInstance(r["picked"], str)
        self.assertEqual(len(r["picked"]), 64 * 1024)
        self.assertTrue(r["truncated"])

    def test_test_source_small_raw_untouched(self):
        r = run(test_source(self.src("/json"), make_ctx(self.tmp)))
        self.assertEqual(r["raw"], {"a": {"b": [1, 2, 3]}})
        self.assertEqual(r["picked"], r["raw"])
        self.assertFalse(r["truncated"])

    def test_test_source_reports_error(self):
        r = run(test_source(self.src("/404"), make_ctx(self.tmp)))
        self.assertIn("404", r["error"])
        self.assertIsNone(r["raw"])

    def test_test_source_pick_error_keeps_raw(self):
        s = self.src("/json")
        s["pick"] = "$[[["
        r = run(test_source(s, make_ctx(self.tmp)))
        self.assertIsNotNone(r["error"])
        self.assertEqual(r["raw"], {"a": {"b": [1, 2, 3]}})


class CommandSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.ctx = make_ctx(self.tmp)

    def cmd(self, cmd, **kw):
        return dict({"id": "c", "kind": "command", "cmd": cmd}, **kw)

    def test_shell_text(self):
        self.assertEqual(
            run(run_source(self.cmd("echo hi; echo there"), self.ctx)), "hi\nthere"
        )

    def test_exec_list_json(self):
        s = self.cmd([sys.executable, "-c", "print('[1, 2]')"], parse="json")
        self.assertEqual(run(run_source(s, self.ctx)), [1, 2])

    def test_lines(self):
        s = self.cmd("printf 'a\\nb\\nc\\n'", parse="lines")
        self.assertEqual(run(run_source(s, self.ctx)), ["a", "b", "c"])

    def test_nonzero_exit_raises_with_stderr(self):
        with self.assertRaises(SourceError) as cm:
            run(run_source(self.cmd("echo oops >&2; exit 3"), self.ctx))
        self.assertIn("oops", str(cm.exception))
        self.assertIn("3", str(cm.exception))

    def test_timeout_kills_process_group(self):
        t0 = time.time()
        with self.assertRaises(SourceError):
            run(run_source(self.cmd("sleep 5; echo done", timeout=0.3), self.ctx))
        self.assertLess(time.time() - t0, 3)

    def test_bad_json(self):
        with self.assertRaises(SourceError):
            run(run_source(self.cmd("echo nope", parse="json"), self.ctx))

    def test_cmd_secret_templating(self):
        ctx = make_ctx(self.tmp, secrets={"k": "v1"})
        self.assertEqual(run(run_source(self.cmd("echo {{secret:k}}"), ctx)), "v1")

    def test_stderr_echoing_secret_is_redacted(self):
        ctx = make_ctx(self.tmp, secrets={"k": SECRET})
        s = self.cmd("echo 'bad token {{secret:k}}' >&2; exit 1")
        with self.assertRaises(SourceError) as cm:
            run(run_source(s, ctx))
        self.assertIn("bad token [secret]", str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))
        r = run(test_source(s, ctx))
        self.assertNotIn(SECRET, json.dumps(r))

    def test_runs_in_data_dir(self):
        self.assertEqual(
            run(run_source(self.cmd("pwd"), self.ctx)), os.path.realpath(self.tmp)
        )


class FileSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.ctx = make_ctx(self.tmp)

    def write(self, rel, text):
        path = os.path.join(self.tmp, rel)
        with open(path, "w", newline="") as f:
            f.write(text)
        return path

    def test_text_relative(self):
        self.write("a.txt", "hello\n")
        s = {"id": "f", "kind": "file", "path": "a.txt"}
        self.assertEqual(run(run_source(s, self.ctx)), "hello\n")

    def test_json_absolute(self):
        p = self.write("a.json", '{"x": [1]}')
        s = {"id": "f", "kind": "file", "path": p, "format": "json", "pick": "$.x[0]"}
        self.assertEqual(run(run_source(s, self.ctx)), 1)

    def test_lines(self):
        self.write("a.txt", "one\ntwo\n")
        s = {"id": "f", "kind": "file", "path": "a.txt", "format": "lines"}
        self.assertEqual(run(run_source(s, self.ctx)), ["one", "two"])

    def test_md_checklist(self):
        self.write(
            "todo.md", "# Todo\n- [ ] milk\n\nnotes\n- [x] eggs\r\n  - [X] nested\n"
        )
        s = {"id": "f", "kind": "file", "path": "todo.md", "format": "md-checklist"}
        self.assertEqual(
            run(run_source(s, self.ctx)),
            [
                {"id": "1", "text": "milk", "done": False, "line": 1},
                {"id": "4", "text": "eggs", "done": True, "line": 4},
                {"id": "5", "text": "nested", "done": True, "line": 5},
            ],
        )

    def test_md_checklist_empty_text_and_bom(self):
        self.write("todo.md", "\ufeff- [ ] first\n- [ ]\n- [x] \n- [ ]x\n")
        s = {"id": "f", "kind": "file", "path": "todo.md", "format": "md-checklist"}
        self.assertEqual(
            run(run_source(s, self.ctx)),
            [
                {"id": "0", "text": "first", "done": False, "line": 0},
                {"id": "1", "text": "", "done": False, "line": 1},
                {"id": "2", "text": "", "done": True, "line": 2},
            ],
        )

    def test_json_with_bom(self):
        self.write("a.json", '\ufeff{"x": 1}')
        s = {"id": "f", "kind": "file", "path": "a.json", "format": "json"}
        self.assertEqual(run(run_source(s, self.ctx)), {"x": 1})

    def test_missing_file(self):
        s = {"id": "f", "kind": "file", "path": "nope.txt"}
        with self.assertRaises(SourceError):
            run(run_source(s, self.ctx))


class StaticAndPluginTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)

    def test_static_with_pick(self):
        s = {"id": "x", "kind": "static", "value": {"a": [1, 2]}, "pick": "$.a[1]"}
        self.assertEqual(run(run_source(s, make_ctx(self.tmp))), 2)

    def test_static_does_not_render_templates(self):
        s = {"id": "x", "kind": "static", "value": "{{ source.id }}"}
        self.assertEqual(run(run_source(s, make_ctx(self.tmp))), "{{ source.id }}")

    def test_unknown_kind(self):
        with self.assertRaises(SourceError):
            run(run_source({"id": "x", "kind": "nope"}, make_ctx(self.tmp)))

    def test_bad_pick(self):
        s = {"id": "x", "kind": "static", "value": 1, "pick": "$[[["}
        with self.assertRaises(SourceError):
            run(run_source(s, make_ctx(self.tmp)))

    def _plugins(self, module):
        class Plugins:
            def get(self, kind):
                return module if kind == "demo" else None

        return Plugins()

    def test_plugin(self):
        seen = {}

        class Mod:
            @staticmethod
            async def fetch(options, ctx):
                seen["ctx"] = ctx
                return {"opts": options}

        ctx = make_ctx(self.tmp, secrets={"k": "v"}, plugins=self._plugins(Mod))
        s = {
            "id": "p",
            "kind": "plugin",
            "plugin": "demo",
            "options": {"key": "{{secret:k}}"},
        }
        self.assertEqual(run(run_source(s, ctx)), {"opts": {"key": "v"}})
        # Plugins get a copy whose secrets go through the redactor.
        self.assertEqual(seen["ctx"].data_dir, self.tmp)
        self.assertEqual(seen["ctx"].secrets("k"), "v")

    def test_plugin_unknown_and_failing(self):
        class Mod:
            @staticmethod
            async def fetch(options, ctx):
                raise RuntimeError("kaput")

        ctx = make_ctx(self.tmp, plugins=self._plugins(Mod))
        with self.assertRaises(SourceError):
            run(run_source({"id": "p", "kind": "plugin", "plugin": "other"}, ctx))
        with self.assertRaises(SourceError) as cm:
            run(run_source({"id": "p", "kind": "plugin", "plugin": "demo"}, ctx))
        self.assertIn("kaput", str(cm.exception))

    def test_plugin_error_with_secret_is_redacted(self):
        class Mod:
            @staticmethod
            async def fetch(options, ctx):
                raise RuntimeError("auth failed for " + ctx.secrets("k"))

        ctx = make_ctx(self.tmp, secrets={"k": SECRET}, plugins=self._plugins(Mod))
        with self.assertRaises(SourceError) as cm:
            run(run_source({"id": "p", "kind": "plugin", "plugin": "demo"}, ctx))
        self.assertEqual(str(cm.exception), "RuntimeError: auth failed for [secret]")

    def test_context_secrets_default_from_store(self):
        class Store:
            secrets = FakeSecrets({"a": "b"})

        ctx = SourceContext(store=Store(), data_dir=self.tmp)
        self.assertEqual(ctx.secrets("a"), "b")
        self.assertIsNone(SourceContext(data_dir=self.tmp).secrets("a"))


class TodoSourceTest(unittest.TestCase):
    NOW = 1765400000.0

    def setUp(self):
        from app.todo.service import TodoService

        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.write(
            "a.md",
            "- [x] Done top <!-- id:dt01 d:2025-12-10T20:00 -->\n"
            "- [ ] Move house <!-- id:k3f9 c:2025-12-09T22:00 -->\n"
            "  - [x] Book van <!-- id:p01x d:2025-12-10T08:00 -->\n"
            "  - [ ] Pack <!-- id:pk01 -->\n",
        )
        self.write("b.md", "- [ ] Other <!-- id:ot01 -->\n")
        self.settings = {
            "node": {"name": "k88"},
            "todo": {
                "providers": {
                    "a": {"kind": "text", "path": "a.md"},
                    "b": {"kind": "text", "path": "b.md"},
                }
            },
        }
        self.ctx = SourceContext(data_dir=self.tmp)
        self.ctx.todo = TodoService(
            lambda: self.settings, None, self.ctx, clock=lambda: self.NOW
        )

    def write(self, name, text):
        with open(os.path.join(self.tmp, name), "w") as f:
            f.write(text)

    def test_value_shape(self):
        src = {"id": "t", "kind": "todo", "from": ["k88:a"], "addTo": "k88:a"}
        v = run(run_source(src, self.ctx))
        first = v["items"][0]
        self.assertEqual(
            first,
            {
                "key": "k88:a/k3f9",
                "id": "k3f9",
                "provider": "k88:a",
                "text": "Move house",
                "done": False,
                "parent": None,
                "depth": 0,
                "created": time.mktime((2025, 12, 9, 22, 0, 0, 0, 0, -1)),
                "done_at": None,
                "url": None,
                "progress": {"done": 1, "total": 2},
                "offline": False,
                "can_add": True,
                "can_remove": True,
            },
        )
        # Open first (children under their parent), then done newest first.
        self.assertEqual(
            [i["id"] for i in v["items"]], ["k3f9", "pk01", "p01x", "dt01"]
        )
        self.assertEqual([i["depth"] for i in v["items"]], [0, 1, 1, 0])
        self.assertIsNone(v["items"][1]["progress"])
        self.assertEqual(
            v["providers"],
            [
                {
                    "provider": "k88:a",
                    "state": "ok",
                    "error": None,
                    "at": self.NOW,
                    "count": 4,
                }
            ],
        )
        self.assertEqual(v["addTo"], "k88:a")
        self.assertTrue(v["canAdd"])
        self.assertEqual(v["addToState"], "ok")
        self.assertEqual((v["open"], v["done"], v["total"]), (2, 2, 4))
        self.assertFalse(v["multi"])

    def test_merge_in_from_order(self):
        src = {"id": "t", "kind": "todo", "from": ["home:b", "k88:a"]}
        v = run(run_source(src, self.ctx))
        self.assertEqual(
            [i["key"] for i in v["items"][:2]], ["home:b/ot01", "k88:a/k3f9"]
        )
        self.assertTrue(v["multi"])
        self.assertIsNone(v["addTo"])
        self.assertFalse(v["canAdd"])
        self.assertIsNone(v["addToState"])

    def test_refs_to_the_same_local_provider_collapse(self):
        src = {"id": "t", "kind": "todo", "from": ["k88:a", "home:a"]}
        v = run(run_source(src, self.ctx))
        self.assertEqual([p["provider"] for p in v["providers"]], ["k88:a"])
        self.assertEqual(len(v["items"]), 4)
        self.assertFalse(v["multi"])

    def test_without_from_lists_local_providers(self):
        v = run(run_source({"id": "t", "kind": "todo"}, self.ctx))
        self.assertEqual([p["provider"] for p in v["providers"]], ["k88:a", "k88:b"])
        self.assertEqual(v["addTo"], "k88:a")
        self.assertTrue(v["canAdd"])
        self.assertTrue(v["multi"])

    def test_failing_provider_keeps_the_others(self):
        self.settings["todo"]["providers"]["a"] = {"kind": "nope"}
        src = {"id": "t", "kind": "todo", "from": ["k88:a", "k88:b"], "addTo": "k88:a"}
        v = run(run_source(src, self.ctx))
        self.assertEqual([i["id"] for i in v["items"]], ["ot01"])
        self.assertEqual(v["providers"][0]["state"], "error")
        self.assertIn("unknown todo provider kind", v["providers"][0]["error"])
        self.assertEqual(v["addToState"], "error")
        self.assertFalse(v["canAdd"])

    def test_remote_provider_not_yet(self):
        src = {"id": "t", "kind": "todo", "from": ["libre:text", "k88:b"]}
        v = run(run_source(src, self.ctx))
        self.assertEqual(v["providers"][0]["state"], "error")
        self.assertIn("libre", v["providers"][0]["error"])
        self.assertEqual([i["id"] for i in v["items"]], ["ot01"])

    def test_no_service(self):
        with self.assertRaisesRegex(SourceError, "todo"):
            run(run_source({"id": "t", "kind": "todo"}, SourceContext()))


class AlbumSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        root = os.path.join(self.tmp, "albums")
        self.albums = Albums(
            root, os.path.join(self.tmp, "cache"), lambda: {}, lambda *a, **k: None
        )
        files = [
            ("family", "b.jpg", 300),
            ("family", "a b.jpg", 200),
            ("family", "sub/c#1.jpg", 100),
            ("trips", "z.png", 400),
            ("trips", "notes.txt", 50),
        ]
        for album, rel, mtime in files:
            p = os.path.join(root, album, *rel.split("/"))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(b"x")
            os.utime(p, (mtime, mtime))
        self.ctx = make_ctx(self.tmp, albums=self.albums)

    def src(self, **kw):
        return dict({"id": "al", "kind": "album", "albums": ["family", "trips"]}, **kw)

    def test_name_order_flat(self):
        v = run(run_source(self.src(), self.ctx))
        self.assertEqual([i["name"] for i in v], ["a b.jpg", "b.jpg", "z.png"])
        self.assertEqual(
            v[0],
            {
                "album": "family",
                "path": "a b.jpg",
                "name": "a b.jpg",
                "mtime": 200.0,
                "url": "/media/family/a%20b.jpg",
            },
        )

    def test_recursive_url_quoting(self):
        v = run(run_source(self.src(albums=["family"], recursive=True), self.ctx))
        urls = {i["path"]: i["url"] for i in v}
        self.assertEqual(urls["sub/c#1.jpg"], "/media/family/sub/c%231.jpg")

    def test_mtime_order(self):
        v = run(run_source(self.src(recursive=True, order="mtime"), self.ctx))
        self.assertEqual(
            [i["name"] for i in v], ["c#1.jpg", "a b.jpg", "b.jpg", "z.png"]
        )

    def test_random_order_same_set(self):
        v = run(run_source(self.src(recursive=True, order="random"), self.ctx))
        self.assertEqual(
            sorted(i["name"] for i in v), ["a b.jpg", "b.jpg", "c#1.jpg", "z.png"]
        )

    def test_filter(self):
        v = run(run_source(self.src(recursive=True, filter="*.png"), self.ctx))
        self.assertEqual([i["name"] for i in v], ["z.png"])
        v = run(run_source(self.src(recursive=True, filter="sub/*"), self.ctx))
        self.assertEqual([i["name"] for i in v], ["c#1.jpg"])

    def test_missing_album(self):
        with self.assertRaises(SourceError):
            run(run_source(self.src(albums=["nope"]), self.ctx))


if __name__ == "__main__":
    unittest.main()
