"""Todo core: the item model, the shared rules and the provider template methods."""

import asyncio
import unittest

from app.sources import SourceError
from app.todo import (
    TEXT_MAX,
    Item,
    TodoError,
    TodoProvider,
    cascade,
    check_item_id,
    clean_text,
    depth_of,
    finished_trees,
    order,
    progress,
)


def I(id, **kw):  # noqa: E743
    kw.setdefault("text", id)
    return Item(id, **kw)


def tree():  # file order
    return [
        I("a"),
        I("a1", parent="a"),
        I("a2", parent="a"),
        I("b"),
        I("b1", parent="b", done=True, done_at=50),
    ]


def ids(items):
    return [i.id for i in items]


class FakeProvider(TodoProvider):
    KIND = "fake"

    def __init__(self, items, **flags):
        super().__init__("fake", {}, None)
        self.store = items
        self.calls = []
        for k, v in flags.items():
            setattr(self, k, v)

    async def read(self):
        return [_copy(i) for i in self.store]

    async def set_done(self, id, done):
        self.calls.append(("set_done", id, done))

    async def set_done_many(self, changes, now=None):
        self.calls.append(("set_done_many", list(changes), now))

    async def add(self, text, parent=None):
        self.calls.append(("add", text, parent))
        return "new1"

    async def remove(self, id):
        self.calls.append(("remove", id))

    async def archive(self, trees, stamps):
        self.calls.append(("archive", trees, stamps))
        gone = {i for t in trees for i in t}
        self.store = [i for i in self.store if i.id not in gone]


def _copy(i):
    return Item(
        i.id,
        text=i.text,
        done=i.done,
        parent=i.parent,
        created=i.created,
        done_at=i.done_at,
        url=i.url,
        provider=i.provider,
    )


def _async(fn):
    async def wrapper(*args):
        return fn(*args)

    return wrapper


def run(coro):
    return asyncio.run(coro)


class ItemTest(unittest.TestCase):
    def test_to_wire(self):
        w = Item("k3f9", text="Move", provider="libre:text", created=10).to_wire()
        self.assertEqual(
            w,
            {
                "id": "k3f9",
                "text": "Move",
                "done": False,
                "parent": None,
                "created": 10,
                "done_at": None,
                "url": None,
                "provider": "libre:text",
                "key": "libre:text/k3f9",
            },
        )

    def test_error_is_a_source_error(self):
        self.assertTrue(issubclass(TodoError, SourceError))


class CascadeTest(unittest.TestCase):
    def test_check_parent_checks_children(self):
        self.assertEqual(
            sorted(cascade(tree(), "a", True)),
            [("a", True), ("a1", True), ("a2", True)],
        )

    def test_check_parent_checks_grandchildren(self):
        items = [I("r"), I("m", parent="r"), I("l", parent="m")]
        self.assertEqual(
            sorted(cascade(items, "r", True)), [("l", True), ("m", True), ("r", True)]
        )

    def test_last_open_child_checks_parent(self):
        items = tree()
        items[1].done = True
        self.assertIn(("a", True), cascade(items, "a2", True))

    def test_last_open_child_checks_ancestors_recursively(self):
        items = [I("r"), I("m", parent="r"), I("l", parent="m"), I("x", parent="r")]
        items[3].done = True
        self.assertEqual(
            sorted(cascade(items, "l", True)), [("l", True), ("m", True), ("r", True)]
        )

    def test_not_last_child_leaves_parent(self):
        self.assertEqual(cascade(tree(), "a1", True), [("a1", True)])

    def test_uncheck_child_unchecks_ancestors(self):
        items = [
            I("r", done=True),
            I("m", parent="r", done=True),
            I("l", parent="m", done=True),
        ]
        self.assertEqual(
            sorted(cascade(items, "l", False)),
            [("l", False), ("m", False), ("r", False)],
        )

    def test_uncheck_parent_leaves_children(self):
        items = [I("r", done=True), I("c", parent="r", done=True)]
        self.assertEqual(cascade(items, "r", False), [("r", False)])

    def test_unknown_id(self):
        with self.assertRaises(TodoError):
            cascade(tree(), "zz", True)


class ProgressTest(unittest.TestCase):
    def test_direct_children_only_and_leaves_absent(self):
        items = tree() + [I("a11", parent="a1", done=True)]
        self.assertEqual(
            progress(items),
            {
                "a": {"done": 0, "total": 2},
                "a1": {"done": 1, "total": 1},
                "b": {"done": 1, "total": 1},
            },
        )

    def test_plan_example(self):
        self.assertEqual(
            progress(tree()),
            {"a": {"done": 0, "total": 2}, "b": {"done": 1, "total": 1}},
        )


class OrderTest(unittest.TestCase):
    def test_open_first_in_file_order_then_done_newest_first(self):
        items = [
            I("d1", done=True, done_at=10),
            I("o1"),
            I("dn", done=True),
            I("d2", done=True, done_at=30),
            I("o2"),
        ]
        self.assertEqual(ids(order(items)), ["o1", "o2", "d2", "d1", "dn"])

    def test_missing_done_at_last_in_file_order(self):
        items = [I("x", done=True), I("y", done=True), I("z", done=True, done_at=1)]
        self.assertEqual(ids(order(items)), ["z", "x", "y"])

    def test_children_follow_parent_and_are_ordered(self):
        items = [
            I("p"),
            I("c1", parent="p", done=True, done_at=5),
            I("c2", parent="p"),
            I("q", done=True, done_at=9),
            I("q1", parent="q", done=True, done_at=9),
        ]
        self.assertEqual(ids(order(items)), ["p", "c2", "c1", "q", "q1"])

    def test_same_id_in_two_providers_does_not_mix(self):
        items = [
            I("p", provider="k88:text"),
            I("c", parent="p", provider="k88:text"),
            I("p", provider="libre:text"),
            I("c", parent="p", provider="libre:text", done=True, done_at=3),
            I("d", parent="p", provider="libre:text"),
        ]
        got = [(i.provider, i.id) for i in order(items)]
        self.assertEqual(
            got,
            [
                ("k88:text", "p"),
                ("k88:text", "c"),
                ("libre:text", "p"),
                ("libre:text", "d"),
                ("libre:text", "c"),
            ],
        )

    def test_progress_and_depth_keyed_per_provider(self):
        items = [
            I("p", provider="k88:text"),
            I("c", parent="p", provider="k88:text", done=True),
            I("p", provider="libre:text"),
            I("c", parent="p", provider="libre:text"),
            I("g", parent="c", provider="libre:text"),
        ]
        self.assertEqual(
            progress(items),
            {
                "k88:text/p": {"done": 1, "total": 1},
                "libre:text/p": {"done": 0, "total": 1},
                "libre:text/c": {"done": 0, "total": 1},
            },
        )
        self.assertEqual(
            depth_of(items),
            {
                "k88:text/p": 0,
                "k88:text/c": 1,
                "libre:text/p": 0,
                "libre:text/c": 1,
                "libre:text/g": 2,
            },
        )

    def test_orphan_is_a_root(self):
        self.assertEqual(ids(order([I("x", parent="gone")])), ["x"])

    def test_depth_of(self):
        items = tree() + [I("a11", parent="a1")]
        self.assertEqual(
            depth_of(items), {"a": 0, "a1": 1, "a2": 1, "b": 0, "b1": 1, "a11": 2}
        )


class FinishedTreesTest(unittest.TestCase):
    def test_one_open_child_is_not_finished(self):
        items = [I("r", done=True, done_at=1), I("c", parent="r")]
        self.assertEqual(finished_trees(items, 10, 1000), [])

    def test_age_is_newest_done_at(self):
        items = [
            I("r", done=True, done_at=1),
            I("c", parent="r", done=True, done_at=995),
            I("s", done=True, done_at=2),
        ]
        self.assertEqual(finished_trees(items, 10, 1000), [["s"]])
        self.assertEqual(finished_trees(items, 10, 1005), [["r", "c"], ["s"]])

    def test_missing_done_at_is_not_finished(self):
        self.assertEqual(finished_trees([I("r", done=True)], 10, 1000), [])


class DefensiveWalkTest(unittest.TestCase):
    """The rules never recurse: a cycle or a very deep chain (only a bad remote
    reply or a bug could make one) can't raise RecursionError or loop forever."""

    def cyclic(self):
        return [I("x"), I("a", parent="b"), I("b", parent="a"), I("s", parent="s")]

    def test_cycles_terminate_and_keep_every_item_once(self):
        items = self.cyclic()
        self.assertEqual(sorted(ids(order(items))), ["a", "b", "s", "x"])
        self.assertEqual(set(depth_of(items)), {"a", "b", "s", "x"})
        progress(items)
        finished_trees(items, 0, 100)
        self.assertEqual(cascade(items, "a", True)[0], ("a", True))
        cascade(items, "a", False)
        cascade(items, "s", True)

    def test_very_deep_chain(self):
        n = 5000
        items = [I("n0")] + [I("n%d" % k, parent="n%d" % (k - 1)) for k in range(1, n)]
        self.assertEqual(ids(order(items)), ["n%d" % k for k in range(n)])
        self.assertEqual(depth_of(items)["n%d" % (n - 1)], n - 1)
        self.assertEqual(len(cascade(items, "n0", True)), n)
        self.assertEqual(len(cascade(items, "n%d" % (n - 1), False)), 1)
        for i in items:
            i.done, i.done_at = True, 1
        self.assertEqual(len(finished_trees(items, 0, 100)[0]), n)


class CleanTextTest(unittest.TestCase):
    def test_newlines_dropped(self):
        self.assertEqual(clean_text("a\nb"), "ab")
        self.assertEqual(clean_text("a\r\nb"), "ab")

    def test_comment_markers_dropped(self):
        self.assertEqual(clean_text("x <!-- id:zz -->"), "x  id:zz")
        self.assertEqual(clean_text("<!<!---->-- y"), "y")

    def test_capped(self):
        self.assertEqual(len(clean_text("a" * 600)), TEXT_MAX)

    def test_empty_rejected(self):
        with self.assertRaises(TodoError):
            clean_text("  ")
        with self.assertRaises(TodoError):
            clean_text(None)


class CheckIdTest(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(check_item_id("k3f9"), "k3f9")
        self.assertEqual(check_item_id("tab12-2"), "tab12-2")

    def test_rejected(self):
        for bad in ("../x", "", "-a", "A", "a" * 33, None, 5):
            with self.assertRaises(TodoError, msg=repr(bad)):
                check_item_id(bad)


class TemplateTest(unittest.TestCase):
    def test_toggle_sends_one_cascade(self):
        p = FakeProvider(tree())
        run(p.toggle("a", now=100))
        self.assertEqual(len(p.calls), 1)
        name, changes, now = p.calls[0]
        self.assertEqual(name, "set_done_many")
        self.assertEqual(sorted(changes), [("a", True), ("a1", True), ("a2", True)])
        self.assertEqual(now, 100)

    def test_toggle_flips_when_done_is_none(self):
        p = FakeProvider(tree())
        run(p.toggle("b1"))
        self.assertEqual(p.calls[0][1], [("b1", False)])

    def test_toggle_explicit_done(self):
        p = FakeProvider(tree())
        run(p.toggle("b1", done=True))
        self.assertEqual(p.calls[0][1], [("b1", True), ("b", True)])

    def test_toggle_unknown_id(self):
        p = FakeProvider(tree())
        with self.assertRaisesRegex(TodoError, "item not found"):
            run(p.toggle("zz"))

    def test_toggle_bad_id(self):
        with self.assertRaises(TodoError):
            run(FakeProvider(tree()).toggle("../x"))

    def test_default_set_done_many_calls_set_done(self):
        class P(TodoProvider):
            KIND = "p"

            def __init__(self):
                super().__init__("p", {}, None)
                self.calls = []

            async def read(self):
                return tree()

            async def set_done(self, id, done):
                self.calls.append((id, done))

        p = P()
        run(p.toggle("a"))
        self.assertEqual(sorted(p.calls), [("a", True), ("a1", True), ("a2", True)])

    def test_add_without_can_add(self):
        p = FakeProvider(tree())
        with self.assertRaisesRegex(TodoError, "^fake can't add items$"):
            run(p.add_item("x"))
        self.assertEqual(p.calls, [])

    def test_add_cleans_text_and_checks_parent(self):
        p = FakeProvider(tree(), can_add=True)
        self.assertEqual(run(p.add_item(" x\n ", parent="a")), "new1")
        self.assertEqual(p.calls, [("add", "x", "a")])
        with self.assertRaisesRegex(TodoError, "item not found"):
            run(p.add_item("y", parent="zz"))
        with self.assertRaises(TodoError):
            run(p.add_item("y", parent="../x"))
        with self.assertRaises(TodoError):
            run(p.add_item("   "))

    def test_remove(self):
        p = FakeProvider(tree())
        with self.assertRaisesRegex(TodoError, "^fake can't remove items$"):
            run(p.remove_item("a"))
        p = FakeProvider(tree(), can_remove=True)
        run(p.remove_item("a"))
        self.assertEqual(p.calls, [("remove", "a")])
        with self.assertRaisesRegex(TodoError, "item not found"):
            run(p.remove_item("zz"))

    def _aged(self):
        return [
            I("old", done=True, done_at=0),
            I("old1", parent="old", done=True, done_at=10),
            I("new", done=True, done_at=95000),
            I("bare", done=True),
            I("open"),
        ]

    def test_items_archives_old_trees_and_stamps(self):
        p = FakeProvider(self._aged(), can_archive=True)
        got = run(p.items(now=100000, archive_after=86400))
        self.assertEqual(p.calls, [("archive", [["old", "old1"]], {"bare": 100000})])
        self.assertEqual(ids(got), ["new", "bare", "open"])
        self.assertEqual([i.done_at for i in got], [95000, 100000, None])

    def test_items_without_archive_drops_old_trees(self):
        p = FakeProvider(self._aged())
        got = run(p.items(now=100000, archive_after=86400))
        self.assertEqual(p.calls, [])
        self.assertEqual(ids(got), ["new", "bare", "open"])

    def test_items_hides_only_what_archive_archived(self):
        p = FakeProvider(self._aged(), can_archive=True)
        p.archive = _async(lambda trees, stamps: ["old1"])
        got = run(p.items(now=100000, archive_after=86400))
        self.assertEqual(ids(got), ["old", "new", "bare", "open"])

    def test_items_survives_a_failing_archive(self):
        def boom(trees, stamps):
            raise PermissionError(13, "Permission denied", "/secret/path/todo.md")

        p = FakeProvider(self._aged(), can_archive=True)
        p.archive = _async(boom)
        with self.assertLogs("app.todo", "WARNING") as logs:
            got = run(p.items(now=100000, archive_after=86400))
        self.assertEqual(ids(got), ids(self._aged()))
        self.assertNotIn("/secret", "\n".join(logs.output))

    def test_items_does_not_write_when_nothing_to_do(self):
        p = FakeProvider(tree(), can_archive=True)
        got = run(p.items(now=100, archive_after=86400))
        self.assertEqual(p.calls, [])
        self.assertEqual(ids(got), ids(tree()))

    # -- a parent whose children are all done is done on read -----------------

    def _writer(self, items):
        """A provider that records ``complete_parents`` (it can persist)."""
        p = FakeProvider(items)

        async def complete_parents(stamps):
            p.calls.append(("complete_parents", dict(stamps)))

        p.complete_parents = complete_parents
        return p

    def test_items_completes_parent_of_all_done_children(self):
        p = self._writer(
            [
                I("p"),
                I("c1", parent="p", done=True, done_at=50),
                I("c2", parent="p", done=True, done_at=70),
            ]
        )
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertTrue(got["p"].done)
        self.assertEqual(got["p"].done_at, 70)
        self.assertEqual(p.calls, [("complete_parents", {"p": 70})])

    def test_items_completes_nested_parents_bottom_up(self):
        p = self._writer(
            [
                I("g"),
                I("p", parent="g"),
                I("c", parent="p", done=True, done_at=30),
                I("q", parent="g", done=True, done_at=20),
            ]
        )
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertEqual((got["p"].done, got["p"].done_at), (True, 30))
        self.assertEqual((got["g"].done, got["g"].done_at), (True, 30))
        self.assertEqual(p.calls, [("complete_parents", {"p": 30, "g": 30})])

    def test_items_parent_with_an_open_child_stays_open(self):
        p = self._writer(
            [I("p"), I("c1", parent="p", done=True, done_at=50), I("c2", parent="p")]
        )
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertFalse(got["p"].done)
        self.assertEqual(p.calls, [])

    def test_items_leaf_untouched(self):
        p = self._writer([I("a"), I("b", done=True, done_at=5)])
        got = run(p.items(now=100, archive_after=86400))
        self.assertEqual([(i.done, i.done_at) for i in got], [(False, None), (True, 5)])
        self.assertEqual(p.calls, [])

    def test_items_does_not_reopen_done_parent_with_open_child(self):
        p = self._writer([I("p", done=True, done_at=50), I("c", parent="p")])
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertEqual((got["p"].done, got["p"].done_at), (True, 50))
        self.assertFalse(got["c"].done)
        self.assertEqual(p.calls, [])

    def test_items_completion_without_child_stamps_uses_now(self):
        p = FakeProvider([I("p"), I("c", parent="p", done=True)])
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertEqual((got["p"].done, got["p"].done_at), (True, 100))

    def test_items_read_only_provider_gets_derived_done_without_writes(self):
        p = FakeProvider([I("p"), I("c", parent="p", done=True, done_at=50)])
        got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertEqual((got["p"].done, got["p"].done_at), (True, 50))
        self.assertEqual(p.calls, [])  # no set_done / set_done_many on a read

    def test_items_survives_a_failing_completion_write(self):
        p = FakeProvider([I("p"), I("c", parent="p", done=True, done_at=50)])

        async def boom(stamps):
            raise PermissionError(13, "Permission denied", "/secret/path/todo.md")

        p.complete_parents = boom
        with self.assertLogs("app.todo", "WARNING") as logs:
            got = {i.id: i for i in run(p.items(now=100, archive_after=86400))}
        self.assertEqual((got["p"].done, got["p"].done_at), (True, 50))
        self.assertNotIn("/secret", "\n".join(logs.output))

    def test_completed_parent_archives_after_newest_child(self):
        items = [I("p"), I("c", parent="p", done=True, done_at=1000)]
        p = FakeProvider(items, can_archive=True)
        self.assertEqual(
            ids(run(p.items(now=1000 + 86399, archive_after=86400))), ["p", "c"]
        )
        p = FakeProvider(items, can_archive=True)
        self.assertEqual(run(p.items(now=1000 + 86400, archive_after=86400)), [])

    def test_required_methods(self):
        p = TodoProvider("x", {}, None)
        with self.assertRaises(NotImplementedError):
            run(p.read())
        with self.assertRaises(NotImplementedError):
            run(p.set_done("a", True))


if __name__ == "__main__":
    unittest.main()
