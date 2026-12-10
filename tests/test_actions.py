import asyncio
import json
import os
import shutil
import tempfile
import unittest

from app.sources import SourceContext, SourceError
from app.sources.actions import invoke
from tests.test_sources import StubServer


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


TODO = (
    "# Groceries\r\n"
    "- [ ] milk\r\n"
    "\r\n"
    "some notes  with  spaces \r\n"
    "- [x] eggs\r\n"
    "  * [ ] nested bread\r\n"
    "trailing line without newline"
)


class ActionTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.events = []
        self.secrets = {}
        self.plugins = None
        self.ctx = SourceContext(
            secrets=lambda n: self.secrets.get(n),
            emit=lambda type, **data: self.events.append(dict(data, type=type)),
            data_dir=self.tmp,
            plugins=self,
        )

    def get(self, kind):
        return self.plugins if kind == "demo" else None


class ChecklistTest(ActionTestBase):
    def setUp(self):
        super().setUp()
        self.path = os.path.join(self.tmp, "todo.md")
        self.write(TODO)
        self.src = {
            "id": "todo",
            "kind": "file",
            "path": "todo.md",
            "format": "md-checklist",
            "actions": {
                "toggle": {"builtin": "checklist.toggle"},
                "add": {"builtin": "checklist.add"},
                "remove": {"builtin": "checklist.remove"},
            },
        }

    def write(self, text):
        with open(self.path, "wb") as f:
            f.write(text.encode("utf-8"))

    def read(self):
        with open(self.path, "rb") as f:
            return f.read().decode("utf-8")

    def lines(self):
        return self.read().split("\n")

    def test_toggle_by_id_preserves_other_lines(self):
        before = TODO.split("\n")
        result = run(invoke(self.src, "toggle", {"id": "1"}, self.ctx))
        after = self.lines()
        self.assertEqual(after[1], "- [x] milk\r")
        self.assertEqual(after[:1] + after[2:], before[:1] + before[2:])
        self.assertEqual(
            result[0], {"id": "1", "text": "milk", "done": True, "line": 1}
        )

    def test_toggle_by_text_unchecks(self):
        run(invoke(self.src, "toggle", {"text": "eggs"}, self.ctx))
        self.assertEqual(self.read(), TODO.replace("- [x] eggs", "- [ ] eggs"))
        run(invoke(self.src, "toggle", {"text": "nested bread"}, self.ctx))
        self.assertIn("  * [x] nested bread\r\n", self.read())

    def test_remove_preserves_other_lines(self):
        run(invoke(self.src, "remove", {"id": "4"}, self.ctx))
        self.assertEqual(self.read(), TODO.replace("- [x] eggs\r\n", ""))

    def test_add_after_last_item_with_file_newline_style(self):
        result = run(invoke(self.src, "add", {"text": "jam"}, self.ctx))
        self.assertEqual(
            self.read(),
            TODO.replace(
                "  * [ ] nested bread\r\n", "  * [ ] nested bread\r\n- [ ] jam\r\n"
            ),
        )
        self.assertEqual(result[-1]["text"], "jam")
        self.assertFalse(result[-1]["done"])

    def test_add_to_file_without_items_or_trailing_newline(self):
        self.write("# Empty\nno newline")
        run(invoke(self.src, "add", {"text": "first"}, self.ctx))
        self.assertEqual(self.read(), "# Empty\nno newline\n- [ ] first\n")

    def test_add_to_missing_file_creates_it(self):
        os.remove(self.path)
        run(invoke(self.src, "add", {"text": "first"}, self.ctx))
        self.assertEqual(self.read(), "- [ ] first\n")

    def test_preserves_file_mode(self):
        os.chmod(self.path, 0o640)
        run(invoke(self.src, "toggle", {"id": "1"}, self.ctx))
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o640)

    def test_unknown_item_fails_and_emits(self):
        with self.assertRaises(SourceError):
            run(invoke(self.src, "toggle", {"id": "2"}, self.ctx))
        self.assertEqual(self.read(), TODO)
        self.assertEqual(self.events[-1]["type"], "action.failed")
        self.assertEqual(self.events[-1]["source"], "todo")
        self.assertEqual(self.events[-1]["action"], "toggle")
        self.assertIn("error", self.events[-1])

    def test_done_event(self):
        run(invoke(self.src, "toggle", {"id": "1"}, self.ctx, item={"id": "1"}))
        ev = self.events[-1]
        self.assertEqual(ev["type"], "action.done")
        self.assertEqual(ev["args"], {"id": "1"})
        self.assertEqual(ev["item"], {"id": "1"})
        self.assertIsInstance(ev["result"], list)

    def test_id_and_text_must_both_match(self):
        run(invoke(self.src, "toggle", {"id": "4", "text": " eggs "}, self.ctx))
        self.assertIn("- [ ] eggs\r\n", self.read())

    def test_stale_id_is_rejected(self):
        # The client saw "eggs" at line 4; someone removed "milk" meanwhile, so
        # line 4 is now "nested bread". The toggle must not hit it.
        run(invoke(self.src, "remove", {"id": "1"}, self.ctx))
        before = self.read()
        with self.assertRaises(SourceError) as cm:
            run(invoke(self.src, "toggle", {"id": "4", "text": "eggs"}, self.ctx))
        self.assertEqual(str(cm.exception), "checklist changed, refresh")
        self.assertEqual(self.read(), before)
        with self.assertRaises(SourceError):
            run(invoke(self.src, "remove", {"id": "4", "text": "eggs"}, self.ctx))
        self.assertEqual(self.read(), before)

    def test_text_match_is_stripped(self):
        run(invoke(self.src, "remove", {"text": "  milk "}, self.ctx))
        self.assertNotIn("milk", self.read())

    def test_symlink_is_kept(self):
        real = os.path.join(self.tmp, "real.md")
        os.rename(self.path, real)
        os.symlink("real.md", self.path)
        run(invoke(self.src, "toggle", {"id": "1"}, self.ctx))
        self.assertTrue(os.path.islink(self.path))
        self.assertIn("- [x] milk", self.read())

    def test_bom_is_kept(self):
        self.write("\ufeff- [ ] a\n- [ ]\n")
        result = run(invoke(self.src, "toggle", {"id": "1"}, self.ctx))
        self.assertEqual(self.read(), "\ufeff- [ ] a\n- [x]\n")
        self.assertEqual(result[1], {"id": "1", "text": "", "done": True, "line": 1})
        run(invoke(self.src, "add", {"text": "b"}, self.ctx))
        self.assertEqual(self.read(), "\ufeff- [ ] a\n- [x]\n- [ ] b\n")

    def test_concurrent_adds_all_land(self):
        async def many():
            await asyncio.gather(
                *[
                    invoke(self.src, "add", {"text": "t%d" % i}, self.ctx)
                    for i in range(20)
                ]
            )

        run(many())
        text = self.read()
        for i in range(20):
            self.assertIn("- [ ] t%d\r\n" % i, text)

    def test_builtin_requires_md_checklist(self):
        self.src["format"] = "text"
        with self.assertRaises(SourceError):
            run(invoke(self.src, "toggle", {"id": "1"}, self.ctx))

    def test_unknown_action(self):
        with self.assertRaises(SourceError):
            run(invoke(self.src, "nope", {}, self.ctx))
        self.assertEqual(self.events[-1]["type"], "action.failed")


class HttpActionTest(ActionTestBase):
    @classmethod
    def setUpClass(cls):
        cls.server = StubServer().__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.server.__exit__()

    def test_http_template_with_args_and_secrets(self):
        self.secrets["tok"] = "abc"
        src = {
            "id": "jira",
            "kind": "static",
            "value": 1,
            "actions": {
                "comment": {
                    "method": "POST",
                    "url": self.server.url + "/post",
                    "headers": {"Authorization": "Bearer {{secret:tok}}"},
                    "body": {
                        "text": "{{ args.text }}",
                        "n": "{{ args.n }}",
                        "src": "{{ source.id }}",
                    },
                }
            },
        }
        result = run(invoke(src, "comment", {"text": "hi", "n": 3}, self.ctx))
        self.assertEqual(
            json.loads(result["body"]), {"text": "hi", "n": 3, "src": "jira"}
        )
        self.assertEqual(self.events[-1]["type"], "action.done")
        self.assertNotIn("abc", json.dumps(self.events))

    def test_http_failure_echoing_secret_is_redacted(self):
        self.secrets["tok"] = "very-secret-token"
        src = {
            "id": "x",
            "kind": "static",
            "value": 1,
            "actions": {"bad": {"url": self.server.url + "/echo404?t={{secret:tok}}"}},
        }
        with self.assertRaises(SourceError) as cm:
            run(invoke(src, "bad", {}, self.ctx))
        self.assertNotIn("very-secret-token", str(cm.exception))
        self.assertNotIn("very-secret-token", json.dumps(self.events))
        self.assertIn("[secret]", self.events[-1]["error"])

    def test_http_failure(self):
        src = {
            "id": "x",
            "kind": "static",
            "value": 1,
            "actions": {"bad": {"url": self.server.url + "/404"}},
        }
        with self.assertRaises(SourceError):
            run(invoke(src, "bad", {}, self.ctx))
        self.assertEqual(self.events[-1]["type"], "action.failed")
        self.assertIn("404", self.events[-1]["error"])


class PluginActionTest(ActionTestBase):
    def test_plugin_action(self):
        calls = []

        async def star(options, args, ctx):
            calls.append((options, args, ctx))
            return {"starred": args["id"]}

        class Mod:
            ACTIONS = {"star": star}

        self.plugins = Mod
        self.secrets["k"] = "v"
        src = {
            "id": "p",
            "kind": "plugin",
            "plugin": "demo",
            "options": {"key": "{{secret:k}}"},
            "actions": {"fav": {"plugin": "star"}},
        }
        self.assertEqual(run(invoke(src, "fav", {"id": 7}, self.ctx)), {"starred": 7})
        self.assertEqual(calls[0][0], {"key": "v"})
        self.assertEqual(calls[0][2].data_dir, self.tmp)

    def test_plugin_action_missing(self):
        class Mod:
            ACTIONS = {}

        self.plugins = Mod
        src = {
            "id": "p",
            "kind": "plugin",
            "plugin": "demo",
            "actions": {"fav": {"plugin": "star"}},
        }
        with self.assertRaises(SourceError):
            run(invoke(src, "fav", {}, self.ctx))


if __name__ == "__main__":
    unittest.main()


class TodoActionsTest(unittest.TestCase):
    def test_source_actions(self):
        from app.sources.actions import TODO_ACTIONS, source_actions

        self.assertEqual(TODO_ACTIONS, ("toggle", "add", "remove"))
        self.assertEqual(sorted(source_actions({"kind": "todo"})), sorted(TODO_ACTIONS))
        spec = {"go": {"url": "http://x"}}
        self.assertEqual(source_actions({"kind": "http", "actions": spec}), spec)
        self.assertEqual(source_actions({"kind": "http"}), {})
        self.assertEqual(source_actions({"kind": "http", "actions": []}), {})

    def test_invoke_routes_to_the_todo_service(self):
        calls = []

        class Svc:
            async def act(self, src, name, args, target=None):
                calls.append((src["id"], name, args))
                return {"ok": 1}

        events = []
        ctx = SourceContext(emit=lambda t, **d: events.append((t, d)), todo=Svc())
        src = {"id": "t", "kind": "todo"}
        out = asyncio.run(invoke(src, "add", {"text": "x"}, ctx))
        self.assertEqual(out, {"ok": 1})
        self.assertEqual(calls, [("t", "add", {"text": "x"})])
        self.assertEqual(events[0][0], "action.done")
