"""The ``text`` todo provider: the markdown checklist format and its writes."""

import asyncio
import os
import shutil
import tempfile
import threading
import time
import unittest
from unittest import mock

# c:/d: stamps are local time; the expectations assume UTC.
os.environ["TZ"] = "UTC"
time.tzset()

from app.sources import SourceContext  # noqa: E402
from app.todo import BUILTIN, TodoError  # noqa: E402
from app.todo.text import (  # noqa: E402
    LINE_RE,
    TextProvider,
    new_id,
    parse,
    render_line,
    stamp,
)

DOC = (
    "# Home\n"
    "- [ ] Move house <!-- id:k3f9 c:2026-12-09T22:00 -->\n"
    "  - [x] Book van <!-- id:p01x c:2026-12-09T22:01 d:2026-12-10T08:00 -->\n"
    "  - [ ] Pack\n"
    "Some prose\n"
    "- [ ] Pack\n"
)


def T(*parts):
    return time.mktime(tuple(parts) + (0,) * (6 - len(parts)) + (0, 0, -1))


class ParseTest(unittest.TestCase):
    def test_parse_nesting_and_meta(self):
        p = parse(DOC)
        ids = [e["item"].id for e in p.entries]
        self.assertEqual(ids[:2], ["k3f9", "p01x"])
        self.assertEqual(p.entries[1]["item"].parent, "k3f9")
        self.assertEqual(p.entries[2]["item"].parent, "k3f9")
        self.assertIsNone(p.entries[3]["item"].parent)
        self.assertTrue(p.entries[1]["item"].done)
        self.assertEqual(
            p.entries[1]["item"].done_at, time.mktime((2026, 12, 10, 8, 0, 0, 0, 0, -1))
        )
        self.assertEqual(p.entries[0]["item"].created, T(2026, 12, 9, 22, 0))
        self.assertEqual(p.entries[0]["item"].text, "Move house")
        self.assertEqual([e["line"] for e in p.entries], [1, 2, 3, 5])
        self.assertEqual([e["level"] for e in p.entries], [0, 1, 1, 0])
        self.assertEqual(
            [e["explicit_id"] for e in p.entries], [True, True, False, False]
        )

    def test_hand_typed_ids_from_text_and_unique(self):
        p = parse(DOC)
        a, b = p.entries[2]["item"].id, p.entries[3]["item"].id
        self.assertTrue(a.startswith("t"))
        self.assertEqual(b, a + "-2")
        self.assertEqual(parse(DOC).entries[2]["item"].id, a)  # stable across reads

    def test_round_trip(self):
        p = parse(DOC)
        self.assertEqual(p.bom + "".join(p.lines), DOC)

    def test_round_trip_bom_and_crlf(self):
        doc = "\ufeff" + DOC.replace("\n", "\r\n")
        p = parse(doc)
        self.assertEqual(p.bom, "\ufeff")
        self.assertEqual(p.bom + "".join(p.lines), doc)
        self.assertEqual(p.entries[0]["item"].text, "Move house")
        self.assertEqual(p.entries[0]["item"].id, "k3f9")
        self.assertEqual(p.entries[3]["item"].text, "Pack")

    def test_no_trailing_newline(self):
        p = parse("- [ ] a")
        self.assertEqual(p.entries[0]["item"].text, "a")
        self.assertEqual("".join(p.lines), "- [ ] a")

    def test_duplicate_explicit_id(self):
        doc = "- [ ] one <!-- id:aaaa -->\n- [ ] two <!-- id:aaaa -->\n"
        p = parse(doc)
        self.assertEqual(p.entries[0]["item"].id, "aaaa")
        self.assertTrue(p.entries[0]["explicit_id"])
        self.assertNotEqual(p.entries[1]["item"].id, "aaaa")
        self.assertFalse(p.entries[1]["explicit_id"])

    def test_invalid_explicit_id_ignored(self):
        p = parse("- [ ] x <!-- id:../x -->\n")
        self.assertFalse(p.entries[0]["explicit_id"])
        self.assertTrue(p.entries[0]["item"].id.startswith("t"))

    def test_level_jump_parents_to_nearest_shallower(self):
        doc = "- [ ] a\n        - [ ] deep\n  - [ ] mid\n"
        p = parse(doc)
        a, deep, mid = (e["item"] for e in p.entries)
        self.assertEqual(deep.parent, a.id)
        self.assertEqual(mid.parent, a.id)
        self.assertEqual([e["level"] for e in p.entries], [0, 4, 1])

    def test_tab_counts_as_two_spaces(self):
        p = parse("- [ ] a\n\t- [ ] b\n")
        self.assertEqual(p.entries[1]["level"], 1)
        self.assertEqual(p.entries[1]["item"].parent, p.entries[0]["item"].id)

    def test_non_checklist_lines_ignored(self):
        doc = "```\ncode - [ ] not\n```\n- not a box\n* [x] star\n"
        p = parse(doc)
        self.assertEqual([e["item"].text for e in p.entries], ["star"])
        self.assertTrue(p.entries[0]["item"].done)

    def test_empty_text(self):
        p = parse("- [ ]\n- [ ] <!-- id:abcd -->\n")
        self.assertEqual([e["item"].text for e in p.entries], ["", ""])
        self.assertEqual(p.entries[1]["item"].id, "abcd")

    def test_fenced_checklist_lines_are_not_items(self):
        doc = (
            "- [ ] a\n"
            "```md\n- [ ] in fence\n~~~\n- [ ] still in\n```\n"
            "~~~\n- [ ] tilde fence\n~~~\n"
            "- [ ] b\n"
        )
        p = parse(doc)
        self.assertEqual([e["item"].text for e in p.entries], ["a", "b"])
        self.assertEqual("".join(p.lines), doc)

    def test_unparseable_meta_kept_on_render(self):
        p = parse("- [ ] x <!-- id:abcd c:yesterday zz:1 -->\n")
        self.assertIsNone(p.entries[0]["item"].created)
        self.assertEqual(
            render_line(p.entries[0], "\n"),
            "- [ ] x <!-- id:abcd c:yesterday zz:1 -->\n",
        )
        p = parse("- [x] x <!-- id:abcd d:soon -->\n")
        self.assertEqual(
            render_line(p.entries[0], "\n"), "- [x] x <!-- id:abcd d:soon -->\n"
        )

    def test_invalid_id_is_replaced_on_render(self):
        p = parse("- [ ] x <!-- id:ABC -->\n")
        e = p.entries[0]
        self.assertEqual(
            render_line(e, "\n"), "- [ ] x <!-- id:%s -->\n" % e["item"].id
        )

    def test_unknown_meta_kept(self):
        p = parse("- [ ] x <!-- id:abcd due:2027-01-01 c:2026-12-09T22:00 -->\n")
        e = p.entries[0]
        self.assertEqual(e["meta"]["due"], "2027-01-01")
        self.assertEqual(e["item"].text, "x")

    def test_bad_stamp_is_none(self):
        p = parse("- [x] x <!-- id:abcd d:yesterday -->\n")
        self.assertIsNone(p.entries[0]["item"].done_at)


class RenderTest(unittest.TestCase):
    def test_render_adds_comment(self):
        p = parse(DOC)
        e = p.entries[2]
        self.assertEqual(
            render_line(e, "\n"), "  - [ ] Pack <!-- id:%s -->\n" % e["item"].id
        )

    def test_render_same_line(self):
        p = parse(DOC)
        for i in (0, 1):
            e = p.entries[i]
            self.assertEqual(render_line(e, "\n"), p.lines[e["line"]])

    def test_render_meta_order_and_extra_keys(self):
        p = parse(
            "* [X] x <!-- due:2027 d:2026-12-10T08:00 id:abcd c:2026-12-09T22:00 -->"
        )
        self.assertEqual(
            render_line(p.entries[0], "\r\n"),
            "* [X] x <!-- id:abcd c:2026-12-09T22:00 d:2026-12-10T08:00 due:2027 -->\r\n",
        )

    def test_render_reflects_item_changes(self):
        p = parse(DOC)
        e = p.entries[1]
        e["item"].done = False
        self.assertEqual(
            render_line(e, "\n"),
            "  - [ ] Book van <!-- id:p01x c:2026-12-09T22:01 -->\n",
        )
        e = p.entries[0]
        e["item"].done = True
        e["item"].done_at = T(2026, 12, 11, 9, 30)
        self.assertEqual(
            render_line(e, "\n"),
            "- [x] Move house <!-- id:k3f9 c:2026-12-09T22:00 d:2026-12-11T09:30 -->\n",
        )

    def test_rendered_line_parses_back(self):
        p = parse(DOC)
        for e in p.entries:
            line = render_line(e, "\n")
            self.assertTrue(LINE_RE.match(line))
            q = parse(line).entries[0]
            self.assertEqual(q["item"].id, e["item"].id)
            self.assertEqual(q["item"].text, e["item"].text)
            self.assertEqual(q["item"].done, e["item"].done)

    def test_stamp(self):
        self.assertEqual(stamp(T(2026, 12, 9, 22, 0)), "2026-12-09T22:00")

    def test_new_id(self):
        taken = {"abcd"}
        for _ in range(50):
            i = new_id(taken)
            self.assertRegex(i, r"^[a-z0-9]{4}$")
            self.assertNotIn(i, taken)
            taken.add(i)


NOW = T(2026, 12, 11, 9, 30)

FILE = (
    "# Home\n"
    "- [ ] Move house <!-- id:k3f9 c:2026-12-09T22:00 -->\n"
    "  - [ ] Book van <!-- id:p01x c:2026-12-09T22:01 -->\n"
    "  Some prose\n"
    "  - [ ] Pack\n"
    "- [ ] Bins\n"
    "Tail prose\n"
)


def run(coro):
    return asyncio.run(coro)


class ProviderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.path = os.path.join(self.tmp, "todo.md")
        self.ctx = SourceContext(data_dir=self.tmp)
        patcher = mock.patch("app.todo.text._now", return_value=NOW)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, text):
        with open(self.path, "w", encoding="utf-8", newline="") as f:
            f.write(text)

    def text(self, path=None):
        with open(path or self.path, encoding="utf-8", newline="") as f:
            return f.read()

    def provider(self, path="todo.md"):
        return TextProvider("text", {"kind": "text", "path": path}, self.ctx)

    def ids(self):
        return {i.text: i.id for i in run(self.provider().read())}

    def test_builtin_and_flags(self):
        self.assertIs(BUILTIN["text"], TextProvider)
        p = self.provider()
        self.assertEqual(p.KIND, "text")
        self.assertTrue(p.can_add and p.can_remove and p.can_archive)

    def test_needs_path(self):
        with self.assertRaisesRegex(TodoError, "text provider needs path"):
            TextProvider("text", {"kind": "text"}, self.ctx)

    def test_missing_file_reads_empty(self):
        self.assertEqual(run(self.provider().read()), [])

    def test_unreadable_file(self):
        os.mkdir(self.path)
        with self.assertRaisesRegex(TodoError, "^cannot read todo file: "):
            run(self.provider().read())

    def test_undecodable_file(self):
        with open(self.path, "wb") as f:
            f.write(b"- [ ] \xff\xfe bad\n")
        with self.assertRaisesRegex(TodoError, "^cannot read todo file: "):
            run(self.provider().read())

    def test_write_error_is_safe(self):
        self.write("- [ ] a <!-- id:aaaa -->\n")
        with mock.patch(
            "app.todo.text.atomic_write",
            side_effect=PermissionError(13, "Permission denied", self.path),
        ):
            with self.assertRaises(TodoError) as cm:
                run(self.provider().toggle("aaaa", now=NOW))
        self.assertEqual(str(cm.exception), "cannot write todo file: Permission denied")

    def test_failing_main_write_does_not_duplicate_archive(self):
        self.write(
            "- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n- [ ] Open <!-- id:pppp -->\n"
        )
        done = os.path.join(self.tmp, "todo.done.md")
        with mock.patch(
            "app.todo.text.atomic_write",
            side_effect=PermissionError(13, "Permission denied", self.path),
        ):
            for _ in range(3):
                got = run(self.provider().items(now=NOW, archive_after=86400))
                self.assertEqual([i.id for i in got], ["oooo", "pppp"])
        self.assertEqual(
            self.text(done), "- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n"
        )
        # once the main file is writable again, the archive completes without a copy
        got = run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual([i.id for i in got], ["pppp"])
        self.assertEqual(
            self.text(done), "- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n"
        )
        self.assertEqual(self.text(), "- [ ] Open <!-- id:pppp -->\n")

    def test_archive_beside_symlink_target(self):
        sub = os.path.join(self.tmp, "sub")
        os.mkdir(sub)
        real = os.path.join(sub, "list.md")
        with open(real, "w") as f:
            f.write("- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n")
        os.symlink(real, self.path)
        run(self.provider().items(now=NOW, archive_after=86400))
        self.assertTrue(os.path.exists(os.path.join(sub, "list.done.md")))
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "todo.done.md")))

    def test_fenced_lines_untouched_by_writes(self):
        self.write("- [ ] a <!-- id:aaaa -->\n```\n- [ ] code\n```\n")
        run(self.provider().toggle("aaaa", now=NOW))
        self.assertEqual(
            self.text(),
            "- [x] a <!-- id:aaaa d:2026-12-11T09:30 -->\n```\n- [ ] code\n```\n",
        )

    def test_read_does_not_write(self):
        self.write(FILE)
        items = run(self.provider().read())
        self.assertEqual(
            [i.text for i in items], ["Move house", "Book van", "Pack", "Bins"]
        )
        self.assertEqual(self.text(), FILE)

    def test_toggle_parent_writes_all_lines_and_stamps(self):
        self.write(FILE)
        pack = self.ids()["Pack"]
        bins = self.ids()["Bins"]
        run(self.provider().toggle("k3f9", now=NOW))
        self.assertEqual(
            self.text(),
            "# Home\n"
            "- [x] Move house <!-- id:k3f9 c:2026-12-09T22:00 d:2026-12-11T09:30 -->\n"
            "  - [x] Book van <!-- id:p01x c:2026-12-09T22:01 d:2026-12-11T09:30 -->\n"
            "  Some prose\n"
            "  - [x] Pack <!-- id:%s d:2026-12-11T09:30 -->\n"
            "- [ ] Bins <!-- id:%s -->\n"
            "Tail prose\n" % (pack, bins),
        )

    def test_uncheck_clears_done_at(self):
        self.write("- [x] a <!-- id:aaaa d:2026-12-10T08:00 -->\n")
        run(self.provider().toggle("aaaa", now=NOW))
        self.assertEqual(self.text(), "- [ ] a <!-- id:aaaa -->\n")

    def test_crlf_and_bom_kept(self):
        self.write("\ufeff# H\r\n- [ ] a <!-- id:aaaa -->\r\nprose\r\n")
        run(self.provider().toggle("aaaa", now=NOW))
        self.assertEqual(
            self.text(),
            "\ufeff# H\r\n- [x] a <!-- id:aaaa d:2026-12-11T09:30 -->\r\nprose\r\n",
        )

    def test_unknown_id(self):
        self.write(FILE)
        with self.assertRaisesRegex(TodoError, "item not found"):
            run(self.provider().set_done_many([("zzzz", True)], NOW))
        self.assertEqual(self.text(), FILE)

    def test_add_top_level_after_last_item(self):
        self.write(FILE)
        with mock.patch("app.todo.text.new_id", return_value="nnnn"):
            self.assertEqual(run(self.provider().add_item("New")), "nnnn")
        lines = self.text().splitlines(True)
        self.assertEqual(lines[6], "- [ ] New <!-- id:nnnn c:2026-12-11T09:30 -->\n")
        self.assertEqual(lines[7], "Tail prose\n")

    def test_add_sub_item_after_parent_subtree(self):
        self.write(FILE)
        with mock.patch("app.todo.text.new_id", return_value="nnnn"):
            run(self.provider().add_item("Tape", parent="k3f9"))
        lines = self.text().splitlines(True)
        self.assertEqual(lines[4][:10], "  - [ ] Pa")
        self.assertEqual(lines[5], "  - [ ] Tape <!-- id:nnnn c:2026-12-11T09:30 -->\n")
        self.assertTrue(lines[6].startswith("- [ ] Bins"))

    def test_add_sub_item_to_leaf_indents(self):
        self.write(FILE)
        with mock.patch("app.todo.text.new_id", return_value="nnnn"):
            run(self.provider().add_item("Van keys", parent="p01x"))
        lines = self.text().splitlines(True)
        self.assertEqual(
            lines[3], "    - [ ] Van keys <!-- id:nnnn c:2026-12-11T09:30 -->\n"
        )
        items = {i.id: i for i in run(self.provider().read())}
        self.assertEqual(items["nnnn"].parent, "p01x")

    def test_add_creates_missing_file(self):
        with mock.patch("app.todo.text.new_id", return_value="nnnn"):
            run(self.provider().add_item("First"))
        self.assertEqual(
            self.text(), "- [ ] First <!-- id:nnnn c:2026-12-11T09:30 -->\n"
        )

    def test_add_to_file_without_items_or_trailing_newline(self):
        self.write("# H\r\nprose")
        with mock.patch("app.todo.text.new_id", return_value="nnnn"):
            run(self.provider().add_item("x"))
        self.assertEqual(
            self.text(),
            "# H\r\nprose\r\n- [ ] x <!-- id:nnnn c:2026-12-11T09:30 -->\r\n",
        )

    def test_new_id_avoids_taken(self):
        self.write("- [ ] a <!-- id:aaaa -->\n")
        with mock.patch("app.todo.text.new_id", wraps=new_id) as m:
            run(self.provider().add_item("b"))
        self.assertIn("aaaa", m.call_args[0][0])

    def test_remove_drops_subtree(self):
        self.write(FILE)
        run(self.provider().remove_item("k3f9"))
        bins = self.ids()["Bins"]
        self.assertEqual(
            self.text(),
            "# Home\n  Some prose\n- [ ] Bins <!-- id:%s -->\nTail prose\n" % bins,
        )

    def test_archive_moves_old_finished_tree(self):
        old = T(2026, 12, 10, 8, 0)  # 25.5 h before NOW
        self.write(
            "# H\n"
            "- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n"
            "  - [x] Kid <!-- id:kkkk d:2026-12-10T07:00 -->\n"
            "- [x] Recent <!-- id:rrrr d:2026-12-11T09:00 -->\n"
            "- [ ] Open <!-- id:pppp -->\n"
        )
        self.assertEqual(stamp(old), "2026-12-10T08:00")
        got = run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual([i.id for i in got], ["rrrr", "pppp"])
        self.assertEqual(
            self.text(),
            "# H\n"
            "- [x] Recent <!-- id:rrrr d:2026-12-11T09:00 -->\n"
            "- [ ] Open <!-- id:pppp -->\n",
        )
        self.assertEqual(
            self.text(os.path.join(self.tmp, "todo.done.md")),
            "- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n"
            "  - [x] Kid <!-- id:kkkk d:2026-12-10T07:00 -->\n",
        )

    def test_archive_appends(self):
        done = os.path.join(self.tmp, "todo.done.md")
        with open(done, "w") as f:
            f.write("- [x] Before <!-- id:bbbb -->")
        self.write("- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n")
        run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual(
            self.text(done),
            "- [x] Before <!-- id:bbbb -->\n- [x] Old <!-- id:oooo d:2026-12-10T08:00 -->\n",
        )
        self.assertEqual(self.text(), "")

    def test_first_read_stamps_done_without_d(self):
        self.write("- [x] Hand checked\n- [ ] Open <!-- id:pppp -->\n")
        got = run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual([i.text for i in got], ["Hand checked", "Open"])
        hid = got[0].id
        self.assertEqual(
            self.text(),
            "- [x] Hand checked <!-- id:%s d:2026-12-11T09:30 -->\n"
            "- [ ] Open <!-- id:pppp -->\n" % hid,
        )
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "todo.done.md")))

    def test_read_completes_parent_of_hand_checked_children(self):
        self.write(
            "# H\n"
            "- [ ] Skill <!-- id:pppp c:2026-12-09T22:00 -->\n"
            "  - [x] One <!-- id:aaaa d:2026-12-11T08:00 -->\n"
            "  - [x] Two <!-- id:bbbb d:2026-12-11T09:10 -->\n"
            "  - [x] Three <!-- id:cccc d:2026-12-10T12:00 -->\n"
        )
        got = run(self.provider().items(now=NOW, archive_after=86400))
        self.assertTrue(got[0].done)
        self.assertEqual(got[0].done_at, T(2026, 12, 11, 9, 10))
        self.assertEqual(
            self.text(),
            "# H\n"
            "- [x] Skill <!-- id:pppp c:2026-12-09T22:00 d:2026-12-11T09:10 -->\n"
            "  - [x] One <!-- id:aaaa d:2026-12-11T08:00 -->\n"
            "  - [x] Two <!-- id:bbbb d:2026-12-11T09:10 -->\n"
            "  - [x] Three <!-- id:cccc d:2026-12-10T12:00 -->\n",
        )

    def test_read_completes_nested_parents(self):
        self.write(
            "- [ ] G <!-- id:gggg -->\n"
            "  - [ ] P <!-- id:pppp -->\n"
            "    - [x] C <!-- id:cccc d:2026-12-11T07:00 -->\n"
            "  - [x] Q <!-- id:qqqq d:2026-12-11T06:00 -->\n"
        )
        run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual(
            self.text(),
            "- [x] G <!-- id:gggg d:2026-12-11T07:00 -->\n"
            "  - [x] P <!-- id:pppp d:2026-12-11T07:00 -->\n"
            "    - [x] C <!-- id:cccc d:2026-12-11T07:00 -->\n"
            "  - [x] Q <!-- id:qqqq d:2026-12-11T06:00 -->\n",
        )

    def test_read_leaves_parent_with_open_child_and_done_parent_alone(self):
        doc = (
            "- [ ] P <!-- id:pppp -->\n"
            "  - [x] A <!-- id:aaaa d:2026-12-11T07:00 -->\n"
            "  - [ ] B <!-- id:bbbb -->\n"
            "- [x] D <!-- id:dddd d:2026-12-11T07:00 -->\n"
            "  - [ ] E <!-- id:eeee -->\n"
        )
        self.write(doc)
        run(self.provider().items(now=NOW, archive_after=86400))
        self.assertEqual(self.text(), doc)

    def test_read_completion_is_idempotent(self):
        self.write(
            "- [ ] P <!-- id:pppp -->\n  - [x] A <!-- id:aaaa d:2026-12-11T07:00 -->\n"
        )
        run(self.provider().items(now=NOW, archive_after=86400))
        with mock.patch("app.todo.text.atomic_write") as write:
            got = run(self.provider().items(now=NOW, archive_after=86400))
        write.assert_not_called()
        self.assertTrue(got[0].done)

    def test_read_completion_write_failure_still_returns_done_parent(self):
        doc = (
            "- [ ] P <!-- id:pppp -->\n  - [x] A <!-- id:aaaa d:2026-12-11T07:00 -->\n"
        )
        self.write(doc)
        with mock.patch(
            "app.todo.text.atomic_write",
            side_effect=PermissionError(13, "Permission denied", self.path),
        ):
            with self.assertLogs("app.todo", "WARNING"):
                got = run(self.provider().items(now=NOW, archive_after=86400))
        self.assertTrue(got[0].done)
        self.assertEqual(self.text(), doc)

    def test_complete_parents_rechecks_under_lock(self):
        doc = "- [ ] P <!-- id:pppp -->\n  - [ ] A <!-- id:aaaa -->\n"
        self.write(doc)  # A was reopened since the read that chose P
        run(self.provider().complete_parents({"pppp": NOW}))
        self.assertEqual(self.text(), doc)

    def test_archive_skips_tree_changed_since_read(self):
        self.write("- [ ] Old <!-- id:oooo d:2026-12-10T08:00 -->\n")
        run(self.provider().archive([["oooo"]], {}))
        self.assertEqual(self.text(), "- [ ] Old <!-- id:oooo d:2026-12-10T08:00 -->\n")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "todo.done.md")))

    def test_symlink_stays_a_symlink(self):
        real = os.path.join(self.tmp, "real.md")
        with open(real, "w") as f:
            f.write("- [ ] a <!-- id:aaaa -->\n")
        os.symlink(real, self.path)
        run(self.provider().toggle("aaaa", now=NOW))
        self.assertTrue(os.path.islink(self.path))
        self.assertIn("- [x] a", self.text(real))

    def test_concurrent_writes_all_land(self):
        self.write(
            "".join("- [ ] old%d <!-- id:old%d -->\n" % (n, n) for n in range(20))
        )
        errors = []

        def adder():
            try:
                p = self.provider()
                for n in range(20):
                    run(p.add_item("new%d" % n))
            except Exception as e:  # pragma: no cover - reported below
                errors.append(e)

        def toggler():
            try:
                p = self.provider()
                for n in range(20):
                    run(p.toggle("old%d" % n, done=True, now=NOW))
            except Exception as e:  # pragma: no cover
                errors.append(e)

        with mock.patch("app.todo.text.new_id", wraps=new_id):
            threads = [threading.Thread(target=adder), threading.Thread(target=toggler)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        self.assertEqual(errors, [])
        items = run(self.provider().read())
        self.assertEqual(len(items), 40)
        self.assertTrue(all(i.done for i in items if i.text.startswith("old")))
        self.assertEqual(sum(1 for i in items if i.text.startswith("new")), 20)


if __name__ == "__main__":
    unittest.main()
