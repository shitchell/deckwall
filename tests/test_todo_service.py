"""TodoService: this node's todo providers, read and acted on locally."""

import asyncio
import os
import shutil
import tempfile
import time
import unittest

os.environ["TZ"] = "UTC"
time.tzset()

from app.sources import SourceContext  # noqa: E402
from app.todo import TodoError  # noqa: E402
from app.todo.service import TodoService  # noqa: E402

NOW = 1765400000.0


def run(coro):
    return asyncio.run(coro)


class Base(unittest.TestCase):
    """Two text providers (``text`` = a.md, ``more`` = b.md) and a bad kind."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        with open(os.path.join(self.tmp, "a.md"), "w") as f:
            f.write("- [ ] One <!-- id:one1 -->\n  - [ ] Sub <!-- id:sub1 -->\n")
        with open(os.path.join(self.tmp, "b.md"), "w") as f:
            f.write("- [ ] Two <!-- id:two2 -->\n")
        self.conf = {
            "node": {"name": "k88"},
            "todo": {
                "providers": {
                    "text": {"kind": "text", "path": "a.md"},
                    "bad": {"kind": "nope"},
                    "more": {"kind": "text", "path": "b.md"},
                },
                "archiveAfter": "2h",
            },
        }
        self.secrets = {}
        self.ctx = SourceContext(
            data_dir=self.tmp, secrets=lambda n: self.secrets.get(n)
        )
        self.svc = TodoService(lambda: self.conf, None, self.ctx, clock=lambda: NOW)

    def text_of(self, name):
        with open(os.path.join(self.tmp, name)) as f:
            return f.read()


class ServiceTest(Base):
    def test_configs_and_archive_after(self):
        self.assertEqual(list(self.svc.configs()), ["text", "bad", "more"])
        self.assertEqual(self.svc.archive_after(), 7200.0)

    def test_configs_tolerate_missing_or_bad(self):
        for conf in ({}, {"todo": None}, {"todo": {"providers": []}}):
            self.conf = conf
            self.assertEqual(self.svc.configs(), {})
            self.assertEqual(self.svc.archive_after(), 86400.0)
        self.conf = {"todo": {"providers": {"x": "str"}, "archiveAfter": "soon"}}
        self.assertEqual(self.svc.configs(), {"x": "str"})
        self.assertEqual(self.svc.archive_after(), 86400.0)

    def test_provider_unknown_name_and_kind(self):
        with self.assertRaisesRegex(TodoError, "no todo provider 'zz'"):
            self.svc.provider("zz")
        with self.assertRaisesRegex(TodoError, "unknown todo provider kind 'nope'"):
            self.svc.provider("bad")
        self.assertEqual(self.svc.provider("text").KIND, "text")
        self.assertIsNot(self.svc.provider("text"), self.svc.provider("text"))

    def test_describe(self):
        d = {x["name"]: x for x in self.svc.describe()}
        self.assertEqual(list(d), ["text", "bad", "more"])
        self.assertEqual(
            d["text"],
            {
                "name": "text",
                "kind": "text",
                "can_add": True,
                "can_remove": True,
                "can_archive": True,
                "error": None,
            },
        )
        self.assertEqual(d["bad"]["kind"], "nope")
        self.assertFalse(d["bad"]["can_add"])
        self.assertIn("unknown todo provider kind", d["bad"]["error"])

    def test_read_local_error_is_per_provider(self):
        out = run(self.svc.read_local())
        self.assertEqual(list(out), ["text", "bad", "more"])
        self.assertEqual(out["bad"]["state"], "error")
        self.assertEqual(out["bad"]["items"], [])
        self.assertFalse(out["bad"]["can_add"])
        self.assertEqual((out["text"]["can_add"], out["text"]["can_remove"]), (1, 1))
        self.assertEqual(out["text"]["state"], "ok")
        self.assertIsNone(out["text"]["error"])
        items = out["text"]["items"]
        self.assertEqual([i["id"] for i in items], ["one1", "sub1"])
        self.assertEqual(items[0]["provider"], "k88:text")
        self.assertEqual(items[1]["key"], "k88:text/sub1")
        self.assertEqual(out["more"]["items"][0]["provider"], "k88:more")

    def test_read_local_names_and_home_default(self):
        self.conf.pop("node")
        out = run(self.svc.read_local(["more", "zz"]))
        self.assertEqual(list(out), ["more", "zz"])
        self.assertEqual(out["more"]["items"][0]["provider"], "home:more")
        self.assertEqual(out["zz"]["error"], "no todo provider 'zz'")

    def broken(self, exc):
        """Make every provider raise ``exc(<message with a secret>)``."""
        self.secrets["tok"] = "hunter22"
        svc = self.svc

        def provider(name, ctx=None):
            ctx = ctx or svc.ctx

            def boom(*a, **kw):
                raise exc("/home/x/todo.md leaked %s" % ctx.secrets("tok"))

            class P:
                async def items(self, now=None, archive_after=0):
                    boom()

                async def toggle(self, *a, **kw):
                    boom()

            return P()

        svc._make = provider

    def test_read_local_unexpected_error_is_generic_and_logged(self):
        self.broken(OSError)
        with self.assertLogs("app.todo", "ERROR") as logs:
            out = run(self.svc.read_local(["text"]))
        self.assertEqual(out["text"]["state"], "error")
        self.assertEqual(out["text"]["error"], "todo provider failed (see log)")
        log = "\n".join(logs.output)
        self.assertIn("/home/x/todo.md", log)
        self.assertNotIn("hunter22", log)

    def test_act_local_unexpected_error_is_generic_and_logged(self):
        self.broken(KeyError)
        with self.assertLogs("app.todo", "ERROR") as logs:
            with self.assertRaises(TodoError) as cm:
                run(self.svc.act_local("text", "toggle", {"id": "one1"}))
        self.assertEqual(str(cm.exception), "todo provider failed (see log)")
        self.assertNotIn("hunter22", "\n".join(logs.output))

    def test_describe_unexpected_error_is_generic(self):
        def make(name, ctx=None):
            raise OSError("/home/x/todo.md")

        self.svc._make = make
        with self.assertLogs("app.todo", "ERROR"):
            d = self.svc.describe()
        self.assertEqual(d[0]["error"], "todo provider failed (see log)")

    def test_source_errors_keep_their_message_scrubbed(self):
        from app.sources import SourceError

        self.broken(SourceError)
        out = run(self.svc.read_local(["text"]))
        self.assertIn("leaked [secret]", out["text"]["error"])
        with self.assertRaisesRegex(TodoError, r"leaked \[secret\]"):
            run(self.svc.act_local("text", "toggle", {"id": "one1"}))

    def test_read_local_archives_with_settings_and_clock(self):
        with open(os.path.join(self.tmp, "b.md"), "w") as f:
            f.write("- [x] Old <!-- id:old1 d:2025-01-01T00:00 -->\n- [ ] Keep\n")
        out = run(self.svc.read_local(["more"]))
        self.assertEqual([i["text"] for i in out["more"]["items"]], ["Keep"])
        self.assertIn("Old", self.text_of("b.done.md"))

    def test_act_local_toggle(self):
        res = run(self.svc.act_local("text", "toggle", {"id": "one1"}))
        self.assertEqual(
            sorted(map(tuple, (c.values() for c in res["changes"]))),
            [("one1", True), ("sub1", True)],
        )
        self.assertEqual(self.text_of("a.md").count("[x]"), 2)
        self.assertIn("d:2025-12-10T", self.text_of("a.md"))
        run(self.svc.act_local("text", "toggle", {"id": "sub1", "done": False}))
        self.assertEqual(self.text_of("a.md").count("[x]"), 0)

    def test_concurrent_last_child_toggles_check_the_parent(self):
        with open(os.path.join(self.tmp, "a.md"), "w") as f:
            f.write(
                "- [ ] P <!-- id:p1 -->\n  - [ ] A <!-- id:a1 -->\n"
                "  - [ ] B <!-- id:b1 -->\n"
            )

        async def both():
            await asyncio.gather(
                self.svc.act_local("text", "toggle", {"id": "a1"}),
                self.svc.act_local("text", "toggle", {"id": "b1"}),
            )

        for _ in range(2):  # a second loop: the lock must not be bound to the first
            run(both())
            self.assertEqual(self.text_of("a.md").count("[x]"), 3, self.text_of("a.md"))
            run(self.svc.act_local("text", "toggle", {"id": "a1"}))  # reopens P
            run(self.svc.act_local("text", "toggle", {"id": "b1", "done": False}))

    def test_act_local_add_and_remove(self):
        res = run(self.svc.act_local("text", "add", {"text": "New", "parent": "one1"}))
        new = res["id"]
        self.assertIn("  - [ ] New <!-- id:%s" % new, self.text_of("a.md"))
        run(self.svc.act_local("text", "add", {"text": "Top"}))
        self.assertIn("- [ ] Top", self.text_of("a.md"))
        self.assertEqual(
            run(self.svc.act_local("text", "remove", {"id": "one1"})), {"id": "one1"}
        )
        self.assertNotIn("One", self.text_of("a.md"))
        self.assertNotIn("New", self.text_of("a.md"))

    def test_act_local_errors(self):
        with self.assertRaisesRegex(TodoError, "no todo provider 'zz'"):
            run(self.svc.act_local("zz", "toggle", {"id": "one1"}))
        with self.assertRaisesRegex(TodoError, "unknown todo operation"):
            run(self.svc.act_local("text", "explode", {}))
        with self.assertRaisesRegex(TodoError, "bad item id"):
            run(self.svc.act_local("text", "toggle", {"id": "../x"}))
        with self.assertRaisesRegex(TodoError, "args must be an object"):
            run(self.svc.act_local("text", "toggle", None))
        with self.assertRaisesRegex(TodoError, "text is required"):
            run(self.svc.act_local("text", "add", {}))


class ActTest(Base):
    """``act(src, name, args)``: the implicit actions of a todo source."""

    SRC = {"id": "t", "kind": "todo", "from": ["k88:text", "home:more"]}

    def act(self, name, args, src=None):
        return run(self.svc.act(src or dict(self.SRC, addTo="home:more"), name, args))

    def test_toggle_routes_by_provider(self):
        self.act("toggle", {"provider": "k88:text", "id": "sub1"})
        self.assertIn("[x] Sub", self.text_of("a.md"))
        self.act("toggle", {"provider": "home:more", "id": "two2", "done": True})
        self.assertIn("[x] Two", self.text_of("b.md"))

    def test_add_goes_to_add_to_or_the_parents_provider(self):
        self.act("add", {"text": "Top", "provider": "k88:text"})
        self.assertIn("Top", self.text_of("b.md"))  # no parent: addTo
        self.act("add", {"text": "Kid", "parent": "one1", "provider": "k88:text"})
        self.assertIn("  - [ ] Kid", self.text_of("a.md"))
        with self.assertRaisesRegex(TodoError, "provider is required"):
            self.act("add", {"text": "Kid", "parent": "one1"})

    def test_add_without_add_to(self):
        with self.assertRaisesRegex(TodoError, "no provider to add to"):
            self.act("add", {"text": "x"}, src=self.SRC)
        # Without from: this node's first provider that can add.
        run(self.svc.act({"id": "t", "kind": "todo"}, "add", {"text": "Local"}))
        self.assertIn("Local", self.text_of("a.md"))

    def test_add_to_without_from_names_this_node_any_way(self):
        src = {"id": "t", "kind": "todo", "addTo": "home:more"}
        run(self.svc.act(src, "add", {"text": "Via home"}))
        self.assertIn("Via home", self.text_of("b.md"))
        v = run(self.svc.read(src))
        self.assertEqual(v["addTo"], "k88:more")
        self.assertTrue(v["canAdd"])

    def test_remove(self):
        self.act("remove", {"provider": "k88:text", "id": "one1"})
        self.assertNotIn("One", self.text_of("a.md"))

    def test_provider_must_be_listed(self):
        with self.assertRaisesRegex(TodoError, "not in this list"):
            self.act("toggle", {"provider": "k88:bad2", "id": "one1"})
        with self.assertRaisesRegex(TodoError, "provider is required"):
            self.act("remove", {"id": "one1"})

    def test_remote_not_yet_and_unknown_action(self):
        src = {"id": "t", "kind": "todo", "from": ["libre:text"]}
        with self.assertRaisesRegex(TodoError, "libre"):
            self.act("toggle", {"provider": "libre:text", "id": "one1"}, src=src)
        with self.assertRaisesRegex(TodoError, "unknown todo action"):
            self.act("explode", {})


class WiringTest(unittest.TestCase):
    def test_source_context_todo(self):
        self.assertIsNone(SourceContext().todo)
        self.assertEqual(SourceContext(todo="svc").todo, "svc")

    def test_app_owns_the_service(self):
        from tests.server_helper import TestServer

        srv = TestServer(
            settings={"todo": {"providers": {"t": {"kind": "text", "path": "t.md"}}}},
            files={"t.md": "- [ ] Hi\n"},
        )
        self.addCleanup(srv.close)
        svc = srv.app.todo
        self.assertIsInstance(svc, TodoService)
        self.assertIs(srv.app.source_ctx.todo, svc)
        self.assertIs(svc.nodes, srv.app.nodes)
        self.assertIs(svc.plugins, srv.app.plugins)
        out = srv.call(svc.read_local())
        self.assertEqual(out["t"]["items"][0]["text"], "Hi")


if __name__ == "__main__":
    unittest.main()
