import asyncio
import json
import logging
import os
import shutil
import tempfile
import textwrap
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app.plugins import PluginManager
from app.sources import SourceContext, SourceError, run_source
from app.sources.actions import invoke

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HN_PLUGIN = os.path.join(REPO, "examples", "demo", "plugins", "hackernews.py")


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def plugin_src(kind, value, extra=""):
    return (
        textwrap.dedent(
            """
        KIND = %r
        OPTIONS = {"n": {"type": "number", "default": 1}}

        async def fetch(options, ctx):
            return {"value": %r, "n": options.get("n")}
        %s
        """
        )
        % (kind, value, extra)
    )


class PluginTestBase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.log = logging.getLogger("test.plugins")
        self.log.addHandler(logging.NullHandler())
        self.log.propagate = False
        self.pm = PluginManager(self.dir, self.log)
        self._bump = 0

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def write(self, name, text):
        path = os.path.join(self.dir, name)
        with open(path, "w") as f:
            f.write(text)
        # Force a distinct mtime so a same-size rewrite within one clock tick
        # is still detected.
        self._bump += 10
        st = os.stat(path)
        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + self._bump * 10**9))
        return path

    def fetch(self, kind, options=None):
        return run(self.pm.get(kind).fetch(options or {}, None))

    def entry(self, name):
        for e in self.pm.list():
            if os.path.basename(e["file"]) == name:
                return e
        return None


class LoadTest(PluginTestBase):
    def test_load_and_call(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        self.assertEqual(self.fetch("alpha", {"n": 3}), {"value": "one", "n": 3})

    def test_unknown_kind_is_none(self):
        self.pm.load_all()
        self.assertIsNone(self.pm.get("nope"))

    def test_missing_dir_is_empty(self):
        pm = PluginManager(os.path.join(self.dir, "absent"), self.log)
        pm.load_all()
        pm.poll()
        self.assertEqual(pm.list(), [])

    def test_ignores_non_py_and_private_files(self):
        self.write("notes.txt", "hello")
        self.write("_helper.py", plugin_src("helper", "x"))
        self.pm.load_all()
        self.assertEqual(self.pm.list(), [])

    def test_list_shape(self):
        extra = textwrap.dedent(
            """
            async def star(options, args, ctx):
                return "starred"

            ACTIONS = {"star": star}
            """
        )
        path = self.write("alpha.py", plugin_src("alpha", "one", extra))
        self.pm.load_all()
        self.assertEqual(
            self.pm.list(),
            [
                {
                    "kind": "alpha",
                    "options": {"n": {"type": "number", "default": 1}},
                    "actions": ["star"],
                    "file": path,
                    "error": None,
                    "provider": None,
                }
            ],
        )

    def test_missing_kind_or_fetch_is_an_error(self):
        self.write("bad.py", "OPTIONS = {}\n")
        self.pm.load_all()
        e = self.entry("bad.py")
        self.assertIsNone(e["kind"])
        self.assertIn("KIND", e["error"])

    def test_duplicate_kind_reports_error_on_second_file(self):
        self.write("a.py", plugin_src("same", "a"))
        self.write("b.py", plugin_src("same", "b"))
        self.pm.load_all()
        self.assertEqual(self.fetch("same")["value"], "a")
        self.assertIsNone(self.entry("a.py")["error"])
        self.assertIn("same", self.entry("b.py")["error"])

    def test_runtime_error_at_import_is_reported(self):
        self.write("boom.py", "raise RuntimeError('kaboom')\n")
        self.pm.load_all()
        self.assertIn("kaboom", self.entry("boom.py")["error"])


class ReloadTest(PluginTestBase):
    def test_edit_reloads(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        self.write("alpha.py", plugin_src("alpha", "two"))
        self.pm.poll()
        self.assertEqual(self.fetch("alpha")["value"], "two")

    def test_unchanged_file_is_not_reimported(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        first = self.pm.get("alpha")
        self.pm.poll()
        self.assertIs(self.pm.get("alpha"), first)

    def test_reload_uses_fresh_module_name(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        first = self.pm.get("alpha")
        self.write("alpha.py", plugin_src("alpha", "two"))
        self.pm.poll()
        self.assertNotEqual(first.__name__, self.pm.get("alpha").__name__)

    def test_syntax_error_keeps_old_and_reports(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        self.write("alpha.py", "KIND = 'alpha'\ndef fetch(:\n")
        self.pm.poll()
        self.assertEqual(self.fetch("alpha")["value"], "one")
        e = self.entry("alpha.py")
        self.assertEqual(e["kind"], "alpha")
        self.assertIn("SyntaxError", e["error"])
        # fixing it clears the error
        self.write("alpha.py", plugin_src("alpha", "three"))
        self.pm.poll()
        self.assertEqual(self.fetch("alpha")["value"], "three")
        self.assertIsNone(self.entry("alpha.py")["error"])

    def test_delete_removes(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        os.remove(os.path.join(self.dir, "alpha.py"))
        self.pm.poll()
        self.assertIsNone(self.pm.get("alpha"))
        self.assertEqual(self.pm.list(), [])

    def test_new_file_appears_on_poll(self):
        self.pm.load_all()
        self.write("beta.py", plugin_src("beta", "b"))
        self.pm.poll()
        self.assertEqual(self.fetch("beta")["value"], "b")

    def test_kind_rename_drops_old_kind(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        self.write("alpha.py", plugin_src("gamma", "g"))
        self.pm.poll()
        self.assertIsNone(self.pm.get("alpha"))
        self.assertEqual(self.fetch("gamma")["value"], "g")

    def test_deleting_owner_frees_duplicate_kind(self):
        self.write("a.py", plugin_src("same", "a"))
        self.write("b.py", plugin_src("same", "b"))
        self.pm.load_all()
        os.remove(os.path.join(self.dir, "a.py"))
        self.pm.poll()
        self.assertEqual(self.fetch("same")["value"], "b")
        self.assertIsNone(self.entry("b.py")["error"])


class ReviewFixTest(PluginTestBase):
    def write_raw(self, name, text):
        path = os.path.join(self.dir, name)
        with open(path, "w") as f:
            f.write(text)
        return path

    def test_same_second_same_size_edit_runs_new_code(self):
        src = "KIND = 'a'\nasync def fetch(o, c):\n    return %r\n"
        path = self.write_raw("a.py", src % "one")
        self.pm.load_all()
        st = os.stat(path)
        self.write_raw("a.py", src % "two")
        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 1000))
        self.assertTrue(self.pm.poll())
        self.assertEqual(self.fetch("a"), "two")
        self.assertFalse(os.path.exists(os.path.join(self.dir, "__pycache__")))

    def test_system_exit_at_import_is_recorded_and_poll_continues(self):
        self.pm.load_all()
        self.write("c.py", "raise SystemExit\n")
        self.write("d.py", plugin_src("d", "dee"))
        self.pm.poll()  # must not raise
        self.assertIn("SystemExit", self.entry("c.py")["error"])
        self.assertEqual(self.fetch("d")["value"], "dee")
        self.assertFalse(self.pm.poll())  # nothing left stamped-but-unknown

    def test_keyboard_interrupt_propagates(self):
        self.write("k.py", "raise KeyboardInterrupt\n")
        with self.assertRaises(KeyboardInterrupt):
            self.pm.load_all()

    def test_error_line_is_from_plugin_file(self):
        self.write("e.py", "import json\n\njson.loads('{bad')\n")
        self.pm.load_all()
        err = self.entry("e.py")["error"]
        self.assertTrue(err.startswith("JSONDecodeError"), err)
        self.assertTrue(err.endswith("(line 3)"), err)

    def test_validation_error_has_no_line(self):
        self.write("b.py", "OPTIONS = {}\n")
        self.pm.load_all()
        self.assertEqual(
            self.entry("b.py")["error"], "plugin must define KIND (a non-empty str)"
        )

    def test_sync_fetch_rejected(self):
        self.write("s.py", "KIND = 's'\ndef fetch(o, c):\n    return 1\n")
        self.pm.load_all()
        self.assertIsNone(self.pm.get("s"))
        self.assertIn("async def fetch", self.entry("s.py")["error"])

    def test_non_callable_action_rejected(self):
        extra = "ACTIONS = {'star': 5}\n"
        self.write("x.py", plugin_src("x", "v", extra))
        self.pm.load_all()
        self.assertIsNone(self.pm.get("x"))
        self.assertIn("ACTIONS['star'] is not callable", self.entry("x.py")["error"])

    def test_list_returns_copies_of_options(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        self.pm.list()[0]["options"]["n"]["default"] = 99
        self.pm.list()[0]["options"]["extra"] = 1
        self.assertEqual(
            self.pm.list()[0]["options"], {"n": {"type": "number", "default": 1}}
        )

    def test_list_normalises_option_type_aliases(self):
        extra = (
            "OPTIONS = {'a': {'type': 'boolean', 'default': True},\n"
            "           'b': {'type': 'integer'}, 'c': {'type': 'str'},\n"
            "           'd': {'type': 'select', 'options': ['x', 'y']},\n"
            "           'e': 'not a dict', 'f': {'label': 'no type'}}\n"
        )
        self.write("alpha.py", plugin_src("alpha", "one") + extra)
        self.pm.load_all()
        self.assertEqual(
            self.pm.list()[0]["options"],
            {
                "a": {"type": "bool", "default": True},
                "b": {"type": "number"},
                "c": {"type": "string"},
                "d": {
                    "type": "select",
                    "options": [
                        {"value": "x", "label": "x"},
                        {"value": "y", "label": "y"},
                    ],
                },
                "e": "not a dict",
                "f": {"label": "no type"},
            },
        )

    def test_normalize_options_is_a_pure_copy(self):
        from app.plugins import normalize_options

        opts = {"a": {"type": "boolean"}}
        self.assertEqual(normalize_options(opts), {"a": {"type": "bool"}})
        self.assertEqual(opts, {"a": {"type": "boolean"}})
        self.assertEqual(normalize_options(None), {})

    def test_get_and_list_safe_while_poll_runs_in_thread(self):
        self.write("alpha.py", plugin_src("alpha", "one"))
        self.pm.load_all()
        gate = threading.Event()
        release = threading.Event()
        self.write(
            "slow.py",
            plugin_src("slow", "s")
            + "\nimport builtins\nbuiltins._plugin_test_gate.set()\n"
            "builtins._plugin_test_release.wait(5)\n",
        )
        import builtins

        builtins._plugin_test_gate = gate
        builtins._plugin_test_release = release
        try:
            t = threading.Thread(target=self.pm.poll)
            t.start()
            self.assertTrue(gate.wait(5))
            # mid-poll: the old snapshot is served, consistently
            self.assertEqual(self.fetch("alpha")["value"], "one")
            self.assertIsNone(self.pm.get("slow"))
            self.assertEqual([e["kind"] for e in self.pm.list()], ["alpha"])
            release.set()
            t.join(5)
        finally:
            release.set()
            del builtins._plugin_test_gate, builtins._plugin_test_release
        self.assertEqual(self.fetch("slow")["value"], "s")


def provider_src(kind, text="Remote item", extra=""):
    return (
        textwrap.dedent(
            """
        from app.todo import Item, TodoProvider

        class P(TodoProvider):
            KIND = %r

            async def read(self):
                return [Item("a1", %r)]

            async def set_done(self, id, done):
                pass
        %s
        PROVIDER = P
        """
        )
        % (kind, text, extra)
    )


class ProviderPluginTest(PluginTestBase):
    """``PROVIDER = …`` plugins (plan 2026-12-09-todo, Task 10)."""

    def test_provider_only_plugin_loads(self):
        path = self.write("jira.py", provider_src("jira-todo"))
        self.pm.load_all()
        cls = self.pm.provider("jira-todo")
        self.assertEqual(cls.KIND, "jira-todo")
        self.assertFalse(cls.can_add)
        self.assertIsNone(self.pm.get("jira-todo"))  # not a source kind
        self.assertIsNone(self.pm.provider("nope"))
        self.assertEqual(
            self.pm.list(),
            [
                {
                    "kind": None,
                    "options": {},
                    "actions": [],
                    "file": path,
                    "error": None,
                    "provider": "jira-todo",
                }
            ],
        )

    def test_source_and_provider_in_one_file(self):
        self.write("both.py", plugin_src("src", "v") + provider_src("prov"))
        self.pm.load_all()
        self.assertEqual(self.fetch("src")["value"], "v")
        self.assertEqual(self.pm.provider("prov").KIND, "prov")
        e = self.entry("both.py")
        self.assertEqual((e["kind"], e["provider"], e["error"]), ("src", "prov", None))

    def test_bad_providers(self):
        cases = {
            "obj.py": ("PROVIDER = object\n", "subclass of app.todo.TodoProvider"),
            "inst.py": (
                "from app.todo import TodoProvider\nPROVIDER = TodoProvider('x', {}, None)\n",
                "subclass of app.todo.TodoProvider",
            ),
            "nokind.py": (
                "from app.todo import TodoProvider\nclass P(TodoProvider):\n    pass\nPROVIDER = P\n",
                "PROVIDER.KIND",
            ),
            "text.py": (provider_src("text"), "reserved"),
        }
        for name, (src, _msg) in cases.items():
            self.write(name, src)
        self.pm.load_all()
        for name, (_src, msg) in cases.items():
            e = self.entry(name)
            self.assertIn(msg, e["error"] or "", name)
            self.assertIsNone(e["provider"], name)
        self.assertIsNone(self.pm.provider("text"))

    def test_module_kind_without_fetch_still_needs_fetch(self):
        self.write("half.py", "KIND = 'half'\n")
        self.pm.load_all()
        self.assertIn("async def fetch", self.entry("half.py")["error"])

    def test_duplicate_provider_kind(self):
        self.write("a.py", provider_src("dup", "from a"))
        self.write("b.py", provider_src("dup", "from b"))
        self.pm.load_all()
        self.assertIsNone(self.entry("a.py")["error"])
        self.assertEqual(
            self.entry("b.py")["error"],
            "duplicate provider KIND 'dup' (already provided by a.py)",
        )
        items = run(self.pm.provider("dup")("x", {}, None).read())
        self.assertEqual(items[0].text, "from a")

    def test_reload_swaps_the_provider_and_a_failed_one_keeps_it(self):
        self.write("p.py", provider_src("p", "v1"))
        self.pm.load_all()
        old = self.pm.provider("p")
        self.write("p.py", provider_src("p", "v2"))
        self.pm.poll()
        new = self.pm.provider("p")
        self.assertIsNot(old, new)
        self.assertEqual(run(new("x", {}, None).read())[0].text, "v2")
        self.write("p.py", "PROVIDER = (\n")
        self.pm.poll()
        self.assertIs(self.pm.provider("p"), new)
        self.assertIn("SyntaxError", self.entry("p.py")["error"])


class SourceIntegrationTest(PluginTestBase):
    def test_plugin_source_and_action_through_manager(self):
        extra = textwrap.dedent(
            """
            async def star(options, args, ctx):
                return {"starred": args.get("id"), "n": options.get("n")}

            ACTIONS = {"star": star}
            """
        )
        self.write("alpha.py", plugin_src("alpha", "one", extra))
        self.pm.load_all()
        ctx = SourceContext(plugins=self.pm, data_dir=self.dir)
        src = {
            "id": "s",
            "kind": "plugin",
            "plugin": "alpha",
            "options": {"n": 2},
            "actions": {"fav": {"plugin": "star"}},
        }
        self.assertEqual(run(run_source(src, ctx)), {"value": "one", "n": 2})
        self.assertEqual(
            run(invoke(src, "fav", {"id": 7}, ctx)), {"starred": 7, "n": 2}
        )


class _HNHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path == "/v0/topstories.json":
            body = [42, 7, 9]
        elif self.path == "/bad1/topstories.json":
            body = {"not": "a list"}
        elif self.path == "/bad2/topstories.json":
            body = [5]
        elif self.path == "/bad2/item/5.json":
            body = None
        elif self.path == "/v0/item/42.json":
            body = {
                "id": 42,
                "title": "Top story",
                "url": "https://example.com/a",
                "score": 321,
                "by": "pg",
                "descendants": 12,
            }
        else:
            self.send_response(404)
            self.end_headers()
            return
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class HackerNewsExampleTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _HNHandler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d/v0" % self.server.server_address[1]
        self.dir = tempfile.mkdtemp()
        shutil.copy(HN_PLUGIN, self.dir)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_fetches_top_story_via_ctx_http_json(self):
        pm = PluginManager(self.dir, logging.getLogger("test.plugins"))
        pm.load_all()
        self.assertEqual([e["error"] for e in pm.list()], [None])
        ctx = SourceContext(plugins=pm, data_dir=self.dir)
        src = {"id": "hn", "kind": "plugin", "plugin": "hackernews"}
        src["options"] = {"base": self.base}
        self.assertEqual(
            run(run_source(src, ctx)),
            {
                "id": 42,
                "title": "Top story",
                "url": "https://example.com/a",
                "score": 321,
                "by": "pg",
                "comments": 12,
                "link": "https://news.ycombinator.com/item?id=42",
            },
        )

    def test_rejects_malformed_responses(self):
        pm = PluginManager(self.dir, logging.getLogger("test.plugins"))
        pm.load_all()
        ctx = SourceContext(plugins=pm, data_dir=self.dir)
        root = self.base[: -len("/v0")]
        for path, msg in (
            ("/bad1", "topstories: expected a list, got dict"),
            ("/bad2", "item 5: expected an object, got NoneType"),
        ):
            src = {"id": "hn", "kind": "plugin", "plugin": "hackernews"}
            src["options"] = {"base": root + path}
            with self.assertRaises(SourceError) as cm:
                run(run_source(src, ctx))
            self.assertIn(msg, str(cm.exception))


class ExamplePluginOptionsTest(unittest.TestCase):
    """The example plugins' OPTIONS use the registry vocabulary the source form knows
    (docs/config.md "Plugins")."""

    TYPES = ("bool", "number", "string", "select", "list", "json", "duration")

    def test_example_options_use_the_registry_vocabulary(self):
        import glob

        from app.plugins import _import

        files = sorted(
            glob.glob(os.path.join(REPO, "examples", "*", "plugins", "*.py"))
        )
        self.assertGreater(len(files), 3)
        for path in files:
            module = _import(path)
            for name, spec in module.OPTIONS.items():
                where = "%s %s" % (os.path.basename(path), name)
                self.assertIsInstance(spec, dict, where)
                self.assertIn(spec.get("type"), self.TYPES, where)
                self.assertIsInstance(spec.get("label"), str, where)
                self.assertIn(spec.get("level", "basic"), ("basic", "advanced"), where)
                self.assertTrue("default" in spec or "placeholder" in spec, where)
                if spec["type"] == "select":
                    values = [o["value"] for o in spec["options"]]
                    self.assertIn(spec["default"], values, where)
                if spec["type"] == "number" and "default" in spec and "max" in spec:
                    self.assertTrue(
                        spec["min"] <= spec["default"] <= spec["max"], where
                    )


if __name__ == "__main__":
    unittest.main()
