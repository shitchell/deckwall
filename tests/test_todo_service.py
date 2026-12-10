"""TodoService: this node's todo providers, read and acted on locally."""

import asyncio
import os
import shutil
import tempfile
import time
import unittest

os.environ["TZ"] = "UTC"
time.tzset()

from app.nodes import NodeNotPaired, NodeUnreachable  # noqa: E402
from app.sources import SourceContext, SourceError  # noqa: E402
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


class FakeNodes:
    """``todo_read``/``todo_act``/``todo_providers`` as ``app.nodes.Nodes`` has
    them; ``self.down`` nodes raise ``NodeUnreachable``, ``self.fail`` maps a node
    to a ``SourceError`` to raise."""

    def __init__(self):
        self.lists = {}  # node -> {name: [wire items]}
        self.providers = {}  # node -> [describe entries]
        self.down = set()
        self.fail = {}
        self.calls = []

    def _check(self, node):
        if node in self.down:
            raise NodeUnreachable("node %s unreachable: refused" % node)
        if node in self.fail:
            raise self.fail[node]

    async def todo_read(self, node, names):
        self.calls.append(("read", node, list(names)))
        self._check(node)
        out = {}
        for n in names:
            if n in self.lists.get(node, {}):
                items = self.lists[node][n]
                state = {"state": "ok", "error": None}
                out[n] = dict(state, items=items, can_add=True, can_remove=True)
            else:
                out[n] = {
                    "state": "error",
                    "error": "no todo provider '%s'" % n,
                    "items": [],
                    "can_add": False,
                    "can_remove": False,
                }
        return out

    async def todo_act(self, node, name, op, args):
        self.calls.append(("act", node, name, op, args))
        self._check(node)
        return {"remote": True}

    async def todo_providers(self, node):
        self._check(node)
        return self.providers.get(node, [])


def wire(id, text, done=False, parent=None, done_at=None, node="libre"):
    return {
        "id": id,
        "text": text,
        "done": done,
        "parent": parent,
        "created": None,
        "done_at": done_at,
        "url": None,
        "provider": "%s:text" % node,
        "key": "%s:text/%s" % (node, id),
    }


class RemoteBase(Base):
    def setUp(self):
        super().setUp()
        self.nodes = FakeNodes()
        self.nodes.lists["libre"] = {
            "text": [
                wire("l1", "Remote one"),
                wire("l2", "Remote kid", parent="l1"),
                wire("ld", "Remote done", done=True, done_at=NOW - 10),
            ]
        }
        self.clock = [NOW]
        self.svc = TodoService(
            lambda: self.conf,
            None,
            self.ctx,
            nodes=self.nodes,
            clock=lambda: self.clock[0],
        )


class RemoteReadTest(RemoteBase):
    SRC = {
        "id": "t",
        "kind": "todo",
        "from": ["k88:more", "libre:text"],
        "addTo": "libre:text",
    }

    def read(self, src=None):
        return run(self.svc.read(src or self.SRC))

    def test_merge_order_across_nodes(self):
        v = self.read()
        self.assertEqual(
            [i["key"] for i in v["items"]],
            ["k88:more/two2", "libre:text/l1", "libre:text/l2", "libre:text/ld"],
        )
        self.assertEqual([i["depth"] for i in v["items"]], [0, 0, 1, 0])
        self.assertEqual(v["items"][1]["progress"], {"done": 0, "total": 1})
        self.assertFalse(any(i["offline"] for i in v["items"]))
        self.assertEqual(
            [(p["provider"], p["state"], p["at"]) for p in v["providers"]],
            [("k88:more", "ok", NOW), ("libre:text", "ok", NOW)],
        )
        self.assertEqual(
            (v["addTo"], v["addToState"], v["canAdd"]), ("libre:text", "ok", True)
        )
        self.assertEqual(self.nodes.calls, [("read", "libre", ["text"])])

    def test_one_read_per_node(self):
        self.nodes.lists["libre"]["more"] = [wire("m1", "More")]
        src = {"id": "t", "kind": "todo", "from": ["libre:text", "libre:more"]}
        v = self.read(src)
        self.assertEqual(self.nodes.calls, [("read", "libre", ["text", "more"])])
        self.assertEqual(len(v["items"]), 4)

    def test_offline_keeps_last_good_items_flagged(self):
        self.read()
        self.nodes.down.add("libre")
        self.clock[0] = NOW + 60
        v = self.read()
        remote = [i for i in v["items"] if i["provider"] == "libre:text"]
        self.assertEqual([i["id"] for i in remote], ["l1", "l2", "ld"])
        self.assertTrue(all(i["offline"] for i in remote))
        local = [i for i in v["items"] if i["provider"] == "k88:more"]
        self.assertFalse(local[0]["offline"])
        p = v["providers"][1]
        self.assertEqual((p["state"], p["at"], p["count"]), ("offline", NOW, 3))
        self.assertIn("unreachable", p["error"])
        self.assertEqual(v["addToState"], "offline")
        self.assertFalse(v["canAdd"])
        # Back online: fresh items, not offline.
        self.nodes.down.clear()
        v = self.read()
        self.assertFalse(any(i["offline"] for i in v["items"]))
        self.assertEqual(v["providers"][1]["at"], NOW + 60)

    def test_first_ever_failure_gives_an_empty_entry(self):
        self.nodes.down.add("libre")
        v = self.read()
        self.assertEqual([i["key"] for i in v["items"]], ["k88:more/two2"])
        p = v["providers"][1]
        self.assertEqual(
            (p["provider"], p["state"], p["at"], p["count"]),
            ("libre:text", "offline", None, 0),
        )
        self.assertIn("unreachable", p["error"])

    def test_errors_are_error_not_offline(self):
        self.nodes.fail["libre"] = SourceError(
            "node libre doesn't support todo (update it)"
        )
        v = self.read()
        p = v["providers"][1]
        self.assertEqual(p["state"], "error")
        self.assertEqual(p["error"], "node libre doesn't support todo (update it)")
        self.assertEqual(v["addToState"], "error")
        # A provider the node doesn't have: its own error.
        self.nodes.fail.clear()
        v = self.read({"id": "t", "kind": "todo", "from": ["libre:zz"]})
        self.assertEqual(v["providers"][0]["state"], "error")
        self.assertIn("no todo provider 'zz'", v["providers"][0]["error"])

    def test_invalid_remote_items_are_an_error(self):
        self.read()
        for bad in (
            [{"id": "BAD ID", "text": "x"}],
            [dict(wire("a1", "x"), text=5)],
            [dict(wire("a1", "x"), parent="../x")],
            [dict(wire("a1", "x"), done_at="soon")],
            ["not an item"],
            # not finite: would be re-sent as invalid JSON
            [dict(wire("a1", "x"), done_at=float("nan"))],
            [dict(wire("a1", "x"), created=float("inf"))],
            [dict(wire("a1", "x"), done_at=float("-inf"))],
            # duplicate ids, a missing parent, cycles
            [wire("a1", "x"), wire("a1", "y", parent="a1")],
            [wire("a1", "x"), wire("a2", "y", parent="zz")],
            [wire("a1", "x", parent="a2"), wire("a2", "y", parent="a1")],
            [wire("a1", "x", parent="a1")],
            # too deep (17 levels) or too many
            [wire("d0", "x")]
            + [wire("d%d" % k, "x", parent="d%d" % (k - 1)) for k in range(1, 17)],
            [wire("m%d" % k, "x") for k in range(2001)],
        ):
            self.nodes.lists["libre"]["text"] = bad
            v = self.read()
            p = v["providers"][1]
            self.assertEqual(p["state"], "error", bad)
            self.assertIn("invalid", p["error"])
            ids = [i["id"] for i in v["items"] if i["provider"] == "libre:text"]
            self.assertEqual(ids, ["l1", "l2", "ld"], bad)  # the last good ones

    def test_limits_are_inclusive(self):
        chain = [wire("d0", "x")] + [
            wire("d%d" % k, "x", parent="d%d" % (k - 1)) for k in range(1, 16)
        ]
        for ok in (chain, [wire("m%d" % k, "x") for k in range(2000)]):
            self.nodes.lists["libre"]["text"] = ok
            v = self.read()
            self.assertEqual(v["providers"][1]["state"], "ok")
            self.assertEqual(v["providers"][1]["count"], len(ok))
        self.assertEqual(max(i["depth"] for i in self.read()["items"]), 0)

    def test_a_bad_reply_never_becomes_the_last_good(self):
        self.nodes.lists["libre"]["text"] = [
            wire("a1", "x", parent="a2"),
            wire("a2", "y", parent="a1"),
        ]
        v = self.read()
        self.assertEqual(v["providers"][1]["state"], "error")
        self.assertIsNone(v["providers"][1]["at"])
        self.nodes.down.add("libre")
        v = self.read()
        self.assertEqual([i["provider"] for i in v["items"]], ["k88:more"])

    def test_urls_must_be_http(self):
        self.nodes.lists["libre"]["text"] = [
            dict(wire("a1", "x"), url="javascript:alert(1)"),
            dict(wire("a2", "y"), url="https://x.test/a"),
        ]
        v = self.read()
        urls = {i["id"]: i["url"] for i in v["items"]}
        self.assertIsNone(urls["a1"])
        self.assertEqual(urls["a2"], "https://x.test/a")

    def test_no_nodes_object(self):
        svc = TodoService(lambda: self.conf, None, self.ctx, clock=lambda: NOW)
        v = run(svc.read(self.SRC))
        self.assertEqual(v["providers"][1]["state"], "error")
        self.assertIn("libre", v["providers"][1]["error"])

    def test_remote_items_keep_the_ref_as_named(self):
        self.nodes.lists["libre"]["text"][0]["provider"] = "elsewhere:zz"
        v = self.read()
        self.assertEqual(v["items"][1]["key"], "libre:text/l1")


class RemoteActTest(RemoteBase):
    SRC = {
        "id": "t",
        "kind": "todo",
        "from": ["k88:more", "libre:text"],
        "addTo": "libre:text",
    }

    def act(self, name, args, src=None):
        return run(self.svc.act(src or self.SRC, name, args))

    def test_target(self):
        t = lambda name, args, src=None: self.svc.target(src or self.SRC, name, args)
        self.assertEqual(
            t("toggle", {"provider": "libre:text", "id": "l1"}), ("libre:text", False)
        )
        self.assertEqual(
            t("toggle", {"provider": "k88:more", "id": "two2"}), ("k88:more", True)
        )
        self.assertEqual(t("add", {"text": "x"}), ("libre:text", False))
        self.assertEqual(
            t("add", {"text": "x", "parent": "two2", "provider": "k88:more"}),
            ("k88:more", True),
        )
        with self.assertRaisesRegex(TodoError, "not in this list"):
            t("remove", {"provider": "work:text", "id": "a1"})
        with self.assertRaisesRegex(TodoError, "provider is required"):
            t("remove", {"id": "a1"})

    def test_routes_to_the_owning_node(self):
        self.assertEqual(
            self.act("toggle", {"provider": "libre:text", "id": "l1"}), {"remote": True}
        )
        self.act("add", {"text": "New"})  # no parent: addTo
        self.act("add", {"text": "Kid", "parent": "l1", "provider": "libre:text"})
        self.act("remove", {"provider": "libre:text", "id": "l2"})
        self.assertEqual(
            self.nodes.calls,
            [
                ("act", "libre", "text", "toggle", {"id": "l1"}),
                ("act", "libre", "text", "add", {"text": "New"}),
                ("act", "libre", "text", "add", {"text": "Kid", "parent": "l1"}),
                ("act", "libre", "text", "remove", {"id": "l2"}),
            ],
        )
        # A local one stays here.
        self.act("toggle", {"provider": "k88:more", "id": "two2"})
        self.assertIn("[x] Two", self.text_of("b.md"))
        self.assertEqual(len(self.nodes.calls), 4)

    def test_a_resolved_target_is_used_as_is(self):
        # The API resolves the target once (to decide the guard) and passes it in:
        # a node rename in between can't make act disagree.
        args = {"provider": "k88:more", "id": "two2"}
        target = self.svc.target(self.SRC, "toggle", args)
        self.conf["node"]["name"] = "renamed"  # k88:more would now look remote
        run(self.svc.act(self.SRC, "toggle", args, target=target))
        self.assertIn("[x] Two", self.text_of("b.md"))
        self.assertEqual(self.nodes.calls, [])
        run(
            self.svc.act(
                self.SRC,
                "toggle",
                {"provider": "libre:text", "id": "l1"},
                target=("libre:text", False),
            )
        )
        self.assertEqual(self.nodes.calls[-1][:4], ("act", "libre", "text", "toggle"))

    def test_remote_ids_are_checked_here(self):
        with self.assertRaises(TodoError):
            self.act("toggle", {"provider": "libre:text", "id": "../x"})
        with self.assertRaises(TodoError):
            self.act("add", {"text": "x", "parent": "BAD", "provider": "libre:text"})
        self.assertEqual(self.nodes.calls, [])

    def test_offline_target(self):
        self.nodes.down.add("libre")
        with self.assertRaisesRegex(TodoError, "^libre is offline$"):
            self.act("add", {"text": "New"})
        with self.assertRaisesRegex(TodoError, "^libre is offline$"):
            self.act("toggle", {"provider": "libre:text", "id": "l1"})

    def test_remote_errors_pass_through(self):
        self.nodes.fail["libre"] = SourceError(
            "libre: item not found (the list changed); refreshing"
        )
        with self.assertRaisesRegex(TodoError, "item not found"):
            self.act("toggle", {"provider": "libre:text", "id": "l1"})

    def test_add_to_naming_a_dropped_alias(self):
        # "k88:more" and "home:more" are one provider; from keeps the first.
        src = {
            "id": "t",
            "kind": "todo",
            "from": ["k88:more", "home:more"],
            "addTo": "home:more",
        }
        v = run(self.svc.read(src))
        self.assertEqual(v["addTo"], "k88:more")
        self.assertTrue(v["canAdd"])
        self.act("add", {"text": "Via alias"}, src=src)
        self.assertIn("Via alias", self.text_of("b.md"))
        self.act("toggle", {"provider": "home:more", "id": "two2"}, src=src)
        self.assertIn("[x] Two", self.text_of("b.md"))
        self.assertEqual(self.svc.target(src, "add", {"text": "x"}), ("k88:more", True))


class CheckSourceTest(RemoteBase):
    def check(self, obj):
        return run(self.svc.check_source(obj))

    def setUp(self):
        super().setUp()
        self.nodes.providers["libre"] = [
            {"name": "text", "kind": "text", "can_add": True},
            {"name": "jira", "kind": "jira-todo", "can_add": False},
        ]

    def test_ok(self):
        src = {
            "id": "t",
            "kind": "todo",
            "from": ["k88:more", "libre:text"],
            "addTo": "libre:text",
        }
        self.assertEqual(self.check(src), ([], []))
        self.assertEqual(self.check({"id": "t", "kind": "todo"}), ([], []))
        self.assertEqual(
            self.check({"id": "t", "kind": "todo", "addTo": "home:text"}), ([], [])
        )

    def test_add_to_that_cant_add(self):
        src = {"id": "t", "kind": "todo", "from": ["libre:jira"], "addTo": "libre:jira"}
        self.assertEqual(self.check(src), (["addTo: libre:jira can't add items"], []))
        src = {"id": "t", "kind": "todo", "addTo": "home:bad"}
        self.assertEqual(self.check(src), (["addTo: home:bad can't add items"], []))

    def test_unknown_providers(self):
        src = {"id": "t", "kind": "todo", "from": ["libre:zz", "k88:nope"]}
        errors, warnings = self.check(src)
        self.assertEqual(
            errors,
            [
                "from: libre has no todo provider 'zz'",
                "from: k88 has no todo provider 'nope'",
            ],
        )
        self.assertEqual(warnings, [])

    def test_offline_node_is_a_warning(self):
        self.nodes.down.add("libre")
        src = {"id": "t", "kind": "todo", "from": ["libre:text"], "addTo": "libre:text"}
        self.assertEqual(
            self.check(src), ([], ["addTo: node libre is offline; not checked"])
        )
        src = {"id": "t", "kind": "todo", "from": ["libre:text", "k88:more"]}
        self.assertEqual(
            self.check(src), ([], ["from: node libre is offline; not checked"])
        )

    def test_older_or_unpaired_node(self):
        self.nodes.fail["libre"] = SourceError(
            "node libre doesn't support todo (update it)"
        )
        src = {"id": "t", "kind": "todo", "from": ["libre:text"]}
        self.assertEqual(
            self.check(src),
            ([], ["from: node libre doesn't support todo (update it); not checked"]),
        )
        self.nodes.fail["libre"] = NodeNotPaired("unknown node 'libre' (not paired)")
        errors, _ = self.check(src)
        self.assertEqual(errors, ["from: node libre isn't paired"])

    def test_not_a_todo_source(self):
        self.assertEqual(self.check({"id": "x", "kind": "static"}), ([], []))


PROVIDER_PLUGIN = """
from app.sources import SourceError
from app.todo import Item, TodoProvider

class Jira(TodoProvider):
    KIND = "jira-todo"

    async def read(self):
        if self.config.get("fail"):
            raise SourceError("jira said no to " + self.ctx.secrets("tok"))
        return [Item("j1", "%s " + self.config.get("jql", ""), url="https://j.test/1")]

    async def set_done(self, id, done):
        self.config["mutated"] = True  # a copy: settings are untouched
        LOG.append((id, done))

LOG = []

PROVIDER = Jira
"""


class PluginProviderTest(Base):
    def setUp(self):
        super().setUp()
        import logging

        from app.plugins import PluginManager

        self.pdir = os.path.join(self.tmp, "plugins")
        os.mkdir(self.pdir)
        self.plugins = PluginManager(self.pdir, logging.getLogger("test.todo"))
        self.write_plugin("v1")
        self.conf["todo"]["providers"]["jira"] = {"kind": "jira-todo", "jql": "me"}
        self.svc = TodoService(
            lambda: self.conf, self.plugins, self.ctx, clock=lambda: NOW
        )

    def write_plugin(self, version):
        path = os.path.join(self.pdir, "jira.py")
        with open(path, "w") as f:
            f.write(PROVIDER_PLUGIN % version)
        st = os.stat(path)
        bump = getattr(self, "_bump", 0) + 10
        self._bump = bump
        os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + bump * 10**9))
        self.plugins.poll()

    def test_reads_a_plugin_provider_with_its_config(self):
        out = run(self.svc.read_local(["jira"]))["jira"]
        self.assertEqual(out["state"], "ok")
        self.assertEqual(out["items"][0]["text"], "v1 me")
        self.assertEqual(out["items"][0]["provider"], "k88:jira")
        self.assertFalse(out["can_add"])
        d = {x["name"]: x for x in self.svc.describe()}
        self.assertEqual(
            (d["jira"]["kind"], d["jira"]["can_add"]), ("jira-todo", False)
        )
        self.assertIsNone(d["jira"]["error"])

    def test_hot_reload_takes_effect_on_the_next_read(self):
        self.write_plugin("v2")
        out = run(self.svc.read_local(["jira"]))["jira"]
        self.assertEqual(out["items"][0]["text"], "v2 me")

    def test_errors_are_scrubbed(self):
        self.secrets["tok"] = "hunter22"
        self.conf["todo"]["providers"]["jira"]["fail"] = True
        out = run(self.svc.read_local(["jira"]))["jira"]
        self.assertEqual(out["state"], "error")
        self.assertNotIn("hunter22", out["error"])
        self.assertIn("jira said no", out["error"])

    def test_cant_be_add_to(self):
        src = {"id": "t", "kind": "todo", "from": ["k88:jira"], "addTo": "k88:jira"}
        errors, _ = run(self.svc.check_source(src))
        self.assertEqual(errors, ["addTo: k88:jira can't add items"])
        with self.assertRaisesRegex(TodoError, "jira-todo can't add items"):
            run(self.svc.act(src, "add", {"text": "x"}))

    def test_toggle(self):
        src = {"id": "t", "kind": "todo", "from": ["k88:jira"]}
        run(self.svc.act(src, "toggle", {"provider": "k88:jira", "id": "j1"}))
        import sys

        log = sys.modules[self.plugins.provider("jira-todo").__module__].LOG
        self.assertEqual(log, [("j1", True)])
        self.assertNotIn("mutated", self.conf["todo"]["providers"]["jira"])

    def test_unknown_kind_without_plugins(self):
        svc = TodoService(lambda: self.conf, None, self.ctx, clock=lambda: NOW)
        with self.assertRaisesRegex(
            TodoError, "unknown todo provider kind 'jira-todo'"
        ):
            svc.provider("jira")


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
