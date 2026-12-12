import copy
import json
import os
import shutil
import stat
import tempfile
import unittest
from unittest import mock

from app import config
from app.config import (
    DEFAULT_SETTINGS,
    Store,
    ValidationError,
    parse_duration,
    validate,
)


class TmpStoreCase(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.store = Store(self.root)

    def tearDown(self):
        shutil.rmtree(self.root)

    def path(self, *parts):
        return os.path.join(self.root, "config", *parts)


class TestParseDuration(unittest.TestCase):
    def test_units(self):
        self.assertEqual(parse_duration("3s"), 3.0)
        self.assertEqual(parse_duration("500ms"), 0.5)
        self.assertEqual(parse_duration("10m"), 600.0)
        self.assertEqual(parse_duration("1h"), 3600.0)
        self.assertEqual(parse_duration("1.5s"), 1.5)
        self.assertEqual(parse_duration(" 2m "), 120.0)

    def test_numbers_are_seconds(self):
        self.assertEqual(parse_duration(5), 5.0)
        self.assertEqual(parse_duration(0.25), 0.25)
        self.assertIsInstance(parse_duration(5), float)

    def test_invalid(self):
        for bad in [
            "",
            "3",
            "s",
            "3x",
            "-1s",
            "abc",
            None,
            [],
            True,
            -2,
            float("nan"),
            float("inf"),
            "infs",
            "nans",
        ]:
            with self.assertRaises(ValueError, msg=repr(bad)):
                parse_duration(bad)


class TestDefaults(unittest.TestCase):
    def test_contract_values(self):
        d = DEFAULT_SETTINGS
        self.assertEqual(d["dashboard"], "main")
        self.assertEqual(d["theme"], "midnight")
        self.assertEqual(d["sourceEvery"], [])
        self.assertEqual(d["sourceTimeout"], "20s")
        self.assertEqual(d["longPressMs"], 600)
        self.assertEqual(d["swipeMinPx"], 60)
        self.assertEqual(d["focus"], {"mode": "zoom", "margin": 48})
        self.assertEqual(d["menuIcon"]["corner"], "tr")
        self.assertEqual(len(d["gestures"]), 11)
        self.assertEqual(d["screen"]["dashboardSwitchToast"], "all")
        self.assertEqual(d["layoutEdit"], {"enabled": True, "collision": "swap"})
        self.assertEqual(d["links"], {"openIn": "local"})
        self.assertEqual(d["open"], {"command": []})
        self.assertEqual(
            d["cues"],
            {"enabled": True, "volume": 0.6, "cooldown": "5s", "holdMax": "1h"},
        )
        # dashboards switch with two fingers, so one-finger drags stay free to scroll
        for dir, which in (("left", "next"), ("right", "prev")):
            self.assertIn(
                {
                    "gesture": {"type": "swipe", "dir": dir, "fingers": 2},
                    "when": "!ui.focused",
                    "do": {"dashboard": which},
                },
                d["gestures"],
            )
        one_finger_switch = [
            g
            for g in d["gestures"]
            if isinstance(g["gesture"], dict)
            and g["gesture"].get("type") == "swipe"
            and not g["gesture"].get("fingers")
            and isinstance(g["do"], dict)
            and "dashboard" in g["do"]
        ]
        self.assertEqual(one_finger_switch, [])
        # a circle anywhere, or a swipe in from the right edge, opens the menu
        self.assertIn({"gesture": "circle", "do": {"menu": "global"}}, d["gestures"])
        self.assertIn(
            {
                "gesture": {"type": "swipe", "dir": "left", "zone": "right-edge"},
                "when": "!ui.focused",
                "do": {"menu": "global"},
            },
            d["gestures"],
        )
        self.assertEqual(d["albums"]["screenMax"], 1280)
        self.assertEqual(d["auth"], {"sessionDays": 365})
        self.assertEqual(d["node"], {"role": "home", "name": None})
        self.assertEqual(d["node"]["role"], "home")
        self.assertEqual(d["discovery"]["port"], 8089)
        self.assertEqual(
            d["server"], {"port": 8088, "maxBodyMB": 64, "allowedHosts": []}
        )
        self.assertEqual(d["show"], {"defaultTtl": "15m", "history": 20})
        self.assertEqual(
            d["screen"],
            {
                "manualHold": "30m",
                "dashboardSwitchToast": "all",
                "dashboardSwitchToastStack": False,
                "dashboardPager": True,
                "dashboardPagerBlur": True,
                "dashboardPagerBackground": "keep",
                "dashboardPagerSnapMs": "220ms",
            },
        )


class TestSettings(TmpStoreCase):
    def test_defaults_when_absent(self):
        self.assertEqual(self.store.settings(), DEFAULT_SETTINGS)

    def test_deep_merge(self):
        self.store.put_settings(
            {
                "theme": "paper",
                "albums": {"screenMax": 1024},
                "gestures": [{"gesture": "tap", "do": "focus"}],
                "nodes": {"work": {"url": "http://x"}},
            }
        )
        s = self.store.settings()
        self.assertEqual(s["theme"], "paper")
        # dicts merge
        self.assertEqual(s["albums"]["screenMax"], 1024)
        self.assertEqual(s["albums"]["thumbMax"], 320)
        # lists replace
        self.assertEqual(s["gestures"], [{"gesture": "tap", "do": "focus"}])
        self.assertEqual(s["nodes"], {"work": {"url": "http://x"}})
        self.assertEqual(s["server"]["port"], 8088)

    def test_todo_defaults_and_providers_warn_nothing(self):
        # todo.providers defaults to {} so any provider name is allowed (no
        # "unknown setting" warnings under it); plan 2026-12-09-todo, Q13.
        self.assertEqual(
            DEFAULT_SETTINGS["todo"], {"providers": {}, "archiveAfter": "24h"}
        )
        self.store.put_settings(
            {
                "todo": {
                    "providers": {
                        "text": {"kind": "text", "path": "~/todo.md"},
                        "jira": {"kind": "jira-todo", "jql": "assignee = me"},
                    },
                    "archiveAfter": "48h",
                }
            }
        )
        s = self.store.settings()
        self.assertEqual(s["todo"]["providers"]["text"]["path"], "~/todo.md")
        self.assertEqual(s["todo"]["archiveAfter"], "48h")
        self.assertEqual(config.settings_warnings(s), [])

    def test_scalar_replaces_dict_and_null_overrides(self):
        self.store.put_settings({"focus": "fullscreen", "dashboard": None})
        s = self.store.settings()
        self.assertEqual(s["focus"], "fullscreen")
        self.assertIsNone(s["dashboard"])

    def test_merge_does_not_mutate_defaults(self):
        before = copy.deepcopy(DEFAULT_SETTINGS)
        self.store.put_settings({"albums": {"screenMax": 1}})
        s = self.store.settings()
        s["albums"]["thumbMax"] = 0
        s["gestures"].append("x")
        self.assertEqual(DEFAULT_SETTINGS, before)

    def test_put_settings_rejects_non_object(self):
        with self.assertRaises(ValidationError):
            self.store.put_settings([1, 2])

    def test_put_settings_returns_obj_and_warnings(self):
        out = self.store.put_settings({"theme": "paper"})
        self.assertEqual(out, {"obj": {"theme": "paper"}, "warnings": []})

    def test_unknown_top_level_key_is_warning(self):
        out = self.store.put_settings({"theme": "paper", "colour": "red"})
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("colour", out["warnings"][0])
        # still written
        self.assertEqual(self.store.settings()["colour"], "red")

    def test_settings_undo(self):
        self.store.put_settings({"theme": "a"})
        self.store.put_settings({"theme": "b"})
        self.assertEqual(
            self.store.undo(), {"kind": "settings", "id": "settings", "op": "put"}
        )
        self.assertEqual(self.store.settings()["theme"], "a")
        self.store.undo()
        self.assertFalse(os.path.exists(self.path("settings.json")))
        self.assertEqual(self.store.settings()["theme"], "midnight")


class TestCrud(TmpStoreCase):
    def test_put_get_delete(self):
        src = {"id": "w", "kind": "static", "value": 1}
        self.assertEqual(
            self.store.put("sources", "w", src), {"obj": src, "warnings": []}
        )
        self.assertEqual(self.store.get("sources", "w"), src)
        with open(self.path("sources", "w.json")) as f:
            self.assertEqual(json.load(f), src)
        self.store.delete("sources", "w")
        self.assertIsNone(self.store.get("sources", "w"))
        self.assertFalse(os.path.exists(self.path("sources", "w.json")))

    def test_id_filled_from_argument(self):
        out = self.store.put("themes", "dark", {"vars": {"--bg": "#000"}})
        self.assertEqual(out["obj"]["id"], "dark")
        self.assertEqual(out["warnings"], [])

    def test_id_mismatch_is_error(self):
        with self.assertRaises(ValidationError) as cm:
            self.store.put("themes", "dark", {"id": "light", "vars": {}})
        self.assertTrue(any("id" in e for e in cm.exception.errors))

    def test_bad_kind_and_bad_id(self):
        with self.assertRaises(KeyError):
            self.store.put("widgets", "a", {})
        for bad in ["", "A", "-x", "a/b", "../x", "a" * 65, "a.b"]:
            with self.assertRaises(ValueError, msg=bad):
                self.store.put("themes", bad, {"vars": {}})
            with self.assertRaises(ValueError, msg=bad):
                self.store.get("themes", bad)

    def test_delete_missing_raises(self):
        with self.assertRaises(KeyError):
            self.store.delete("cards", "nope")

    def test_all(self):
        self.store.put("sources", "s1", {"kind": "static", "value": 2})
        self.store.put("cards", "c1", {"view": "bignum", "source": "s1"})
        self.store.put_settings({"theme": "paper"})
        self.store.secrets.set("tok", "hunter2")
        a = self.store.all()
        self.assertEqual(
            set(a),
            {
                "settings",
                "sources",
                "cards",
                "dashboards",
                "themes",
                "webhooks",
                "menus",
            },
        )
        self.assertEqual(a["settings"]["theme"], "paper")
        self.assertEqual(a["settings"]["server"]["port"], 8088)
        self.assertEqual(list(a["sources"]), ["s1"])
        self.assertEqual(a["cards"]["c1"]["view"], "bignum")
        self.assertEqual(a["webhooks"], {})
        self.assertNotIn("hunter2", json.dumps(a))
        self.assertNotIn("secrets", a)

    def test_atomic_write_leaves_no_temp_files(self):
        for i in range(3):
            self.store.put("sources", "s", {"kind": "static", "value": i})
        self.assertEqual(os.listdir(self.path("sources")), ["s.json"])


class TestUndo(TmpStoreCase):
    def test_undo_of_update_restores(self):
        self.store.put("sources", "s", {"kind": "static", "value": 1})
        self.store.put("sources", "s", {"kind": "static", "value": 2})
        self.assertEqual(self.store.undo(), {"kind": "sources", "id": "s", "op": "put"})
        self.assertEqual(self.store.get("sources", "s")["value"], 1)

    def test_undo_of_create_removes_file(self):
        self.store.put("sources", "s", {"kind": "static", "value": 1})
        self.store.undo()
        self.assertFalse(os.path.exists(self.path("sources", "s.json")))
        self.assertIsNone(self.store.get("sources", "s"))

    def test_undo_of_delete_restores(self):
        self.store.put("sources", "s", {"kind": "static", "value": 1})
        self.store.delete("sources", "s")
        self.assertEqual(
            self.store.undo(), {"kind": "sources", "id": "s", "op": "delete"}
        )
        self.assertEqual(self.store.get("sources", "s")["value"], 1)

    def test_undo_empty_returns_none(self):
        self.assertIsNone(self.store.undo())

    def test_undo_is_lifo_and_pops(self):
        self.store.put("themes", "a", {"vars": {}})
        self.store.put("themes", "b", {"vars": {}})
        self.assertEqual(len(self.store.backups()), 2)
        self.assertEqual(self.store.undo()["id"], "b")
        self.assertEqual(self.store.undo()["id"], "a")
        self.assertEqual(self.store.backups(), [])
        self.assertIsNone(self.store.undo())
        themes = self.store.all()["themes"]  # only the built-in presets remain
        self.assertEqual([t for t in themes.values() if not t.get("builtin")], [])

    def test_backup_files_and_manifest(self):
        self.store.put("themes", "a", {"vars": {}})
        b = self.store.backups()
        self.assertEqual(len(b), 1)
        self.assertEqual(b[0]["kind"], "themes")
        self.assertEqual(b[0]["id"], "a")
        self.assertEqual(b[0]["op"], "put")
        self.assertIn("seq", b[0])
        self.assertIn("at", b[0])
        names = os.listdir(self.path(".backups"))
        self.assertIn("%d-themes-a.json" % b[0]["seq"], names)

    def test_backups_newest_first(self):
        self.store.put("themes", "a", {"vars": {}})
        self.store.put("themes", "b", {"vars": {}})
        self.assertEqual([x["id"] for x in self.store.backups()], ["b", "a"])

    def test_keeps_only_last_100(self):
        for i in range(105):
            self.store.put("sources", "s", {"kind": "static", "value": i})
        b = self.store.backups()
        self.assertEqual(len(b), 100)
        files = [n for n in os.listdir(self.path(".backups")) if n.endswith(".json")]
        self.assertEqual(len(files), 100)
        for _ in range(100):
            self.store.undo()
        # the oldest 5 backups were pruned, so value 4 remains
        self.assertEqual(self.store.get("sources", "s")["value"], 4)
        self.assertIsNone(self.store.undo())

    def test_backups_survive_restart(self):
        self.store.put("themes", "a", {"vars": {"--x": "1"}})
        self.store.put("themes", "a", {"vars": {"--x": "2"}})
        again = Store(self.root)
        again.put("themes", "b", {"vars": {}})
        seqs = [x["seq"] for x in again.backups()]
        self.assertEqual(len(set(seqs)), 3)
        again.undo()
        again.undo()
        self.assertEqual(again.get("themes", "a")["vars"]["--x"], "1")


class TestOnChange(TmpStoreCase):
    def test_called_after_writes(self):
        calls = []
        self.store.on_change(lambda k, i, op: calls.append((k, i, op)))
        self.store.put("sources", "s", {"kind": "static", "value": 1})
        self.store.delete("sources", "s")
        self.store.put_settings({"theme": "x"})
        self.store.undo()  # undo settings -> settings file removed
        self.store.undo()  # undo delete -> source restored
        self.assertEqual(
            calls,
            [
                ("sources", "s", "put"),
                ("sources", "s", "delete"),
                ("settings", "settings", "put"),
                ("settings", "settings", "delete"),
                ("sources", "s", "put"),
            ],
        )

    def test_not_called_on_failed_write(self):
        calls = []
        self.store.on_change(lambda *a: calls.append(a))
        with self.assertRaises(ValidationError):
            self.store.put("sources", "s", {"kind": "bogus"})
        self.assertEqual(calls, [])
        self.assertEqual(self.store.backups(), [])

    def test_sees_new_state(self):
        seen = []
        self.store.on_change(
            lambda k, i, op: seen.append(self.store.get("sources", "s"))
        )
        self.store.put("sources", "s", {"kind": "static", "value": 7})
        self.assertEqual(seen[0]["value"], 7)


class TestSecrets(TmpStoreCase):
    def test_roundtrip_and_mode(self):
        s = self.store.secrets
        self.assertEqual(s.names(), [])
        self.assertIsNone(s.get("jira"))
        s.set("jira", "abc")
        s.set("ado", "def")
        self.assertEqual(s.get("jira"), "abc")
        self.assertEqual(s.names(), ["ado", "jira"])
        p = self.path("secrets.json")
        self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)
        s.delete("jira")
        self.assertEqual(s.names(), ["ado"])
        self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)

    def test_persists(self):
        self.store.secrets.set("k", "v")
        self.assertEqual(Store(self.root).secrets.get("k"), "v")

    def test_existing_loose_mode_is_tightened(self):
        os.makedirs(self.path(), exist_ok=True)
        p = self.path("secrets.json")
        with open(p, "w") as f:
            json.dump({"a": "b"}, f)
        os.chmod(p, 0o644)
        self.store.secrets.set("c", "d")
        self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)
        self.assertEqual(self.store.secrets.get("a"), "b")

    def test_not_backed_up_and_no_on_change(self):
        calls = []
        self.store.on_change(lambda *a: calls.append(a))
        self.store.secrets.set("k", "topsecret")
        self.store.secrets.delete("k")
        self.assertEqual(calls, [])
        self.assertEqual(self.store.backups(), [])
        bdir = self.path(".backups")
        if os.path.isdir(bdir):
            for n in os.listdir(bdir):
                with open(os.path.join(bdir, n)) as f:
                    self.assertNotIn("topsecret", f.read())

    def test_value_must_be_string(self):
        with self.assertRaises(ValueError):
            self.store.secrets.set("k", 5)

    def test_delete_missing_raises(self):
        with self.assertRaises(KeyError):
            self.store.secrets.delete("nope")


def errs(kind, obj):
    return validate(kind, obj)


class TestValidateSource(unittest.TestCase):
    def test_valid_kinds(self):
        ok = [
            {"id": "a", "kind": "http", "request": {"url": "http://x"}},
            {"id": "a", "kind": "command", "cmd": "ls"},
            {"id": "a", "kind": "command", "cmd": ["ls", "-l"]},
            {"id": "a", "kind": "file", "path": "todo.md"},
            {"id": "a", "kind": "static", "value": None},
            {"id": "a", "kind": "album", "albums": ["x"]},
            {"id": "a", "kind": "plugin", "plugin": "weather"},
            {"id": "a", "kind": "merge", "inputs": [{"source": "b"}]},
        ]
        for o in ok:
            self.assertEqual(errs("sources", o), [], o)

    def test_missing_kind_specific_keys(self):
        bad = [
            {"id": "a", "kind": "http"},
            {"id": "a", "kind": "http", "request": {}},
            {"id": "a", "kind": "command"},
            {"id": "a", "kind": "file"},
            {"id": "a", "kind": "static"},
            {"id": "a", "kind": "album", "albums": "x"},
            {"id": "a", "kind": "plugin"},
            {"id": "a", "kind": "merge"},
            {"id": "a", "kind": "nope"},
            {"id": "a"},
            {"kind": "static", "value": 1},
        ]
        for o in bad:
            self.assertNotEqual(errs("sources", o), [], o)

    def test_optionals(self):
        base = {"id": "a", "kind": "static", "value": 1}
        good = [
            {"every": "10s"},
            {"every": 30},
            {"every": [{"when": "screen.on", "value": "5s"}, {"value": "1m"}]},
            {"timeout": "5s"},
            {"pick": "$.a[*].b"},
            {"node": "work"},
            {"actions": {"go": {"url": "http://x"}}},
            {"actions": {"go": {"url": "http://x", "refresh": False}}},
        ]
        for extra in good:
            self.assertEqual(errs("sources", dict(base, **extra)), [], extra)
        bad = [
            {"every": "soon"},
            {"timeout": "x"},
            {"pick": "$.[[["},
            {"node": 3},
            {"actions": []},
            {"actions": {"go": {"url": "http://x", "refresh": "no"}}},
        ]
        for extra in bad:
            self.assertNotEqual(errs("sources", dict(base, **extra)), [], extra)

    def test_not_an_object(self):
        self.assertNotEqual(errs("sources", []), [])


class TestValidateMerge(unittest.TestCase):
    BASE = {"id": "m", "kind": "merge", "inputs": [{"source": "a"}]}

    def assertRejected(self, extra, needle):
        obj = dict(self.BASE, **extra)
        e = errs("sources", obj)
        self.assertTrue(any(needle in m for m in e), (obj, e))

    def test_valid(self):
        self.assertEqual(errs("sources", self.BASE), [])
        full = dict(
            self.BASE,
            inputs=[
                {"source": "a", "label": "libre", "pick": "$.items"},
                {"source": "b", "pick": ""},
                {"source": "c", "pick": None},
            ],
            dedupe="id",
            sort={"by": "at", "desc": True},
            limit=5,
            pick="$.items",
        )
        self.assertEqual(errs("sources", full), [])
        self.assertEqual(errs("sources", dict(self.BASE, sort={"by": "at"})), [])

    def test_inputs_required(self):
        obj = {"id": "m", "kind": "merge"}
        self.assertIn(
            "merge source needs inputs (a non-empty list)", errs("sources", obj)
        )
        self.assertRejected({"inputs": []}, "merge source needs inputs")
        self.assertRejected({"inputs": {"source": "a"}}, "merge source needs inputs")

    def test_input_not_an_object(self):
        self.assertRejected({"inputs": ["a"]}, "inputs[0] must be an object")

    def test_input_source(self):
        self.assertRejected({"inputs": [{}]}, "inputs[0].source must be a string")
        self.assertRejected(
            {"inputs": [{"source": "a"}, {"source": 3}]},
            "inputs[1].source must be a string",
        )

    def test_cannot_include_itself(self):
        self.assertRejected(
            {"inputs": [{"source": "m"}]}, "inputs[0]: merge cannot include itself"
        )

    def test_label_and_pick_types(self):
        self.assertRejected(
            {"inputs": [{"source": "a", "label": 3}]},
            "inputs[0].label must be a string",
        )
        self.assertRejected(
            {"inputs": [{"source": "a", "pick": 3}]}, "inputs[0].pick must be a string"
        )

    def test_bad_pick(self):
        self.assertRejected(
            {"inputs": [{"source": "a", "pick": "$.[[["}]}, "inputs[0].pick:"
        )

    def test_dedupe(self):
        self.assertRejected({"dedupe": 3}, "dedupe must be a string")

    def test_sort(self):
        for bad, msg in (
            ("at", "sort must be a key {by, desc?, as?} or a non-empty list"),
            ([], "sort must be a key {by, desc?, as?} or a non-empty list"),
            (None, "sort must be a key {by, desc?, as?} or a non-empty list"),
            ({}, "sort.by must be a non-empty string"),
            ({"by": 3}, "sort.by must be a non-empty string"),
            ({"by": "at", "desc": "yes"}, "sort.desc must be a boolean"),
            ({"by": "at", "as": "date"}, 'sort.as must be "time"'),
            ([{"by": "a"}, {"desc": True}], "sort[1].by must be a non-empty string"),
        ):
            self.assertRejected({"sort": bad}, msg)

    def test_sort_list_and_as_time(self):
        sort = [{"by": "needs_you", "desc": True}, {"by": "at", "as": "time"}]
        self.assertEqual(errs("sources", dict(self.BASE, sort=sort)), [])
        one = {"by": "at", "desc": True, "as": "time"}
        self.assertEqual(errs("sources", dict(self.BASE, sort=one)), [])

    def test_limit(self):
        for bad in (0, -1, 1.5, "3", True, False, None):
            self.assertRejected({"limit": bad}, "limit must be a positive integer")

    def test_node_not_allowed(self):
        self.assertRejected({"node": "work"}, "merge runs on the node that defines it")

    def test_unknown_inputs_and_cycles_not_checked_here(self):
        # One object at a time: cycles and unknown ids are run-time errors.
        obj = dict(self.BASE, inputs=[{"source": "nope"}, {"source": "other-merge"}])
        self.assertEqual(errs("sources", obj), [])


class TestValidateTodo(unittest.TestCase):
    BASE = {"id": "t", "kind": "todo"}

    def assertRejected(self, extra, needle):
        obj = dict(self.BASE, **extra)
        e = errs("sources", obj)
        self.assertTrue(any(needle in m for m in e), (obj, e))

    def test_valid(self):
        self.assertEqual(errs("sources", self.BASE), [])
        full = dict(
            self.BASE, **{"from": ["k88:text", "libre:my_list-2"], "addTo": "k88:text"}
        )
        self.assertEqual(errs("sources", full), [])
        self.assertEqual(errs("sources", dict(self.BASE, addTo="home:text")), [])

    def test_from_shape(self):
        for bad in ("k88:text", None, {"a": 1}):
            self.assertRejected({"from": bad}, "from must be a list")
        for bad in ("text", "K88:text", "k88:", ":text", "a:b:c", 3, "k88 :text"):
            self.assertRejected(
                {"from": ["k88:text", bad]}, 'from[1] must be "node:provider"'
            )
        self.assertRejected({"from": ["a:b", "a:b"]}, "from[1] is a duplicate")

    def test_empty_from_means_absent(self):
        # The settings form saves [] when every entry is removed; its help says
        # "Empty: every provider on this node".
        self.assertEqual(errs("sources", dict(self.BASE, **{"from": []})), [])
        self.assertEqual(
            errs("sources", dict(self.BASE, **{"from": [], "addTo": "home:text"})), []
        )

    def test_add_to(self):
        self.assertRejected({"addTo": "nope"}, 'addTo must be "node:provider"')
        self.assertRejected({"addTo": 5}, 'addTo must be "node:provider"')
        self.assertRejected(
            {"from": ["a:b"], "addTo": "a:c"}, "addTo must be one of from"
        )

    def test_node_and_actions_refused(self):
        self.assertRejected(
            {"node": "work"}, "node: a todo source reaches each provider's node itself"
        )
        self.assertRejected(
            {"actions": {}},
            "actions: todo sources have toggle, add and remove built in",
        )


class TestTodoNodeChecks(TmpStoreCase):
    """Checks that need this node's name: done by ``Store.put``."""

    def setUp(self):
        super().setUp()
        self.store.put_settings({"node": {"name": "k88"}})

    def rejected(self, obj, needle):
        with self.assertRaises(ValidationError) as cm:
            self.store.put("sources", "t", dict({"id": "t", "kind": "todo"}, **obj))
        self.assertTrue(any(needle in m for m in cm.exception.errors), cm.exception)

    def test_two_refs_to_one_local_provider(self):
        self.rejected(
            {"from": ["k88:text", "home:text"]},
            "from[1] names the same provider as from[0]",
        )
        self.rejected(
            {"from": ["home:a", "libre:a", "k88:a"]},
            "from[2] names the same provider as from[0]",
        )
        ok = {"id": "t", "kind": "todo", "from": ["k88:a", "libre:a", "home:b"]}
        self.store.put("sources", "t", ok)

    def test_add_to_without_from_must_be_local(self):
        self.rejected({"addTo": "libre:text"}, "addTo must be on this node")
        for ok in ("home:text", "k88:text"):
            self.store.put("sources", "t", {"id": "t", "kind": "todo", "addTo": ok})

    def test_empty_from_is_absent(self):
        self.store.put("sources", "t", {"id": "t", "kind": "todo", "from": []})
        for ok in ("home:text", "k88:text"):
            self.store.put(
                "sources", "t", {"id": "t", "kind": "todo", "from": [], "addTo": ok}
            )
        self.rejected({"from": [], "addTo": "libre:text"}, "addTo must be on this node")

    def test_home_alone_needs_no_node_name(self):
        self.store.put_settings({})
        self.rejected({"from": ["home:a", "home:a"]}, "from[1]")
        self.rejected({"addTo": "k88:text"}, "addTo must be on this node")


class TestValidateCard(TmpStoreCase):
    def test_valid(self):
        self.assertEqual(
            errs(
                "cards",
                {
                    "id": "c",
                    "view": "list",
                    "source": "s",
                    "title": "T",
                    "options": {},
                    "chips": [],
                    "on": [],
                    "size": "w",
                },
            ),
            [],
        )

    def test_invalid(self):
        for o in [
            {"id": "c"},
            {"id": "c", "view": 3},
            {"id": "c", "view": "x", "size": "xl"},
            {"id": "c", "view": "x", "options": []},
            {"id": "c", "view": "x", "chips": {}},
            {"id": "c", "view": "x", "on": {}},
        ]:
            self.assertNotEqual(errs("cards", o), [], o)

    def test_items(self):
        ok = {
            "id": "c",
            "view": "list",
            "items": {"on": [], "detail": "**{{item.text}}**", "expandMany": True},
        }
        self.assertEqual(errs("cards", ok), [])
        self.assertEqual(errs("cards", {"id": "c", "view": "list", "items": {}}), [])
        cases = [
            ([], "items must be an object"),
            ({"on": {}}, "items.on must be a list"),
            ({"detail": 3}, "items.detail must be a string"),
            ({"expandMany": "yes"}, "items.expandMany must be a boolean"),
        ]
        for items, msg in cases:
            out = errs("cards", {"id": "c", "view": "list", "items": items})
            self.assertEqual(out, [msg], items)

    def test_focus_mode(self):
        def card(**kw):
            return errs("cards", dict({"id": "c", "view": "clock"}, **kw))

        for ok in ("expand", "magnify", False):
            self.assertEqual(card(focus=ok), [], ok)
        msg = 'focus must be "expand", "magnify" or false'
        for bad in (True, "zoom", 0, None, {}):
            self.assertEqual(card(focus=bad), [msg], bad)
        # focus is the card's own; the focused overlay can't change it
        self.assertEqual(
            card(focused={"focus": "magnify"}),
            ["focused.focus can't be overridden"],
        )

    def test_show_title(self):
        def card(**kw):
            return errs("cards", dict({"id": "c", "view": "clock"}, **kw))

        for ok in (
            True,
            False,
            [False, {"when": "card.focused", "value": True}],
            [True, {"when": "", "value": False}, {"value": True}],
            {"when": "ui.compact", "value": False},
            [],
        ):
            self.assertEqual(card(showTitle=ok), [], ok)
        msg = "showTitle must be true, false or a rule spec of booleans"
        for bad in ("yes", 1, 0, None, "false", {"value": "no"}):
            out = card(showTitle=bad)
            self.assertEqual(len(out), 1, bad)
            self.assertTrue(out[0].startswith("showTitle"), out)
        self.assertEqual(card(showTitle="yes"), [msg])
        self.assertEqual(card(showTitle=None), [msg])
        self.assertEqual(card(showTitle=1), [msg])
        cases = [
            ([1], "showTitle[0] must be true, false or {when, value}"),
            (["x", True], "showTitle[0] must be true, false or {when, value}"),
            ([True, {"when": "card.focused"}], "showTitle[1].value must be a boolean"),
            ([True, {"when": "x", "value": 1}], "showTitle[1].value must be a boolean"),
            ([True, {"when": 3, "value": True}], "showTitle[1].when must be a string"),
            ({"value": "no"}, "showTitle.value must be a boolean"),
        ]
        for spec, msg in cases:
            self.assertEqual(card(showTitle=spec), [msg], spec)
        out = card(showTitle=[True, {"when": "card.(", "value": False}])
        self.assertEqual(len(out), 1)
        self.assertTrue(out[0].startswith("showTitle[1].when: "), out)
        # Allowed in the focused overlay too, checked the same way.
        self.assertEqual(card(focused={"showTitle": True}), [])
        self.assertEqual(
            card(focused={"showTitle": "no"}),
            ["focused.showTitle must be true, false or a rule spec of booleans"],
        )

    def test_focused_overlay(self):
        def card(focused):
            return errs("cards", {"id": "c", "view": "table", "focused": focused})

        ok = {
            "view": "text",
            "title": "All",
            "options": {"header": True},
            "chips": [],
            "items": {"on": [], "detail": "x", "expandMany": False},
            "style": {"--card-bg": "red"},
        }
        self.assertEqual(card(ok), [])
        self.assertEqual(card({}), [])
        self.assertEqual(card({"style": [{"when": "true", "--x": "1"}]}), [])
        self.assertEqual(card([]), ["focused must be an object"])
        cases = [
            ({"view": 3}, "focused.view must be a string"),
            ({"title": 3}, "focused.title must be a string"),
            ({"options": []}, "focused.options must be an object"),
            ({"chips": {}}, "focused.chips must be a list"),
            ({"items": []}, "focused.items must be an object"),
            ({"items": {"on": {}}}, "focused.items.on must be a list"),
            ({"items": {"detail": 3}}, "focused.items.detail must be a string"),
            (
                {"items": {"expandMany": 1}},
                "focused.items.expandMany must be a boolean",
            ),
        ]
        for focused, msg in cases:
            self.assertEqual(card(focused), [msg], focused)
        for key in ("id", "source", "size", "visible", "cues"):
            self.assertEqual(
                card({key: "x"}), ["focused.%s can't be overridden" % key], key
            )
        self.assertEqual(
            card({"on": [], "bogus": 1}),
            [
                "focused.bogus is not allowed (allowed: chips, items, options, "
                "showTitle, style, title, view)",
                "focused.on is not allowed (allowed: chips, items, options, "
                "showTitle, style, title, view)",
            ],
        )

    def test_unknown_source_is_warning(self):
        out = self.store.put("cards", "c", {"view": "bignum", "source": "ghost"})
        self.assertEqual(out["obj"]["id"], "c")
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("ghost", out["warnings"][0])
        self.store.put("sources", "real", {"kind": "static", "value": 1})
        out = self.store.put("cards", "d", {"view": "bignum", "source": "real"})
        self.assertEqual(out["warnings"], [])


class TestValidateCardCues(unittest.TestCase):
    def card(self, cues):
        return errs("cards", {"id": "c", "view": "list", "source": "s", "cues": cues})

    def test_basic_valid(self):
        for cues in [
            {},
            {"on": "added", "sound": "ping"},
            {
                "mode": "basic",
                "on": "changed",
                "watch": ["state", "title"],
                "sound": "alert",
                "highlight": {"style": "field", "for": "45s"},
                "toast": "{{row.title}} needs you",
            },
            {"on": "any", "highlight": {}},
            {"sound": None, "highlight": None},
        ]:
            self.assertEqual(self.card(cues), [], cues)

    def test_cues_must_be_an_object(self):
        self.assertEqual(self.card([]), ["cues must be an object"])
        self.assertEqual(self.card("ping"), ["cues must be an object"])

    def test_basic_invalid(self):
        cases = [
            ({"mode": "fancy"}, "cues.mode must be one of basic, advanced"),
            ({"on": "removed"}, "cues.on must be one of added, changed, any"),
            ({"watch": "state"}, "cues.watch must be a list of strings"),
            ({"watch": ["state", 3]}, "cues.watch must be a list of strings"),
            ({"sound": "boom"}, "cues.sound must be one of chime, ping, pop, alert"),
            ({"highlight": "tint"}, "cues.highlight must be an object"),
            (
                {"highlight": {"style": "glow"}},
                "cues.highlight.style must be one of tint, badge, pulse, field",
            ),
            (
                {"highlight": {"for": "soon"}},
                "cues.highlight.for: invalid duration 'soon' (must be > 0)",
            ),
            (
                {"highlight": {"for": 0}},
                "cues.highlight.for: invalid duration 0 (must be > 0)",
            ),
            ({"toast": 3}, "cues.toast must be a string"),
        ]
        for cues, msg in cases:
            self.assertEqual(self.card(cues), [msg], cues)

    def test_advanced_valid(self):
        cues = {
            "mode": "advanced",
            "rules": [
                {
                    "when": "row.state == 'needs-you' && 'state' in change.fields",
                    "sound": "alert",
                    "highlight": {"style": "pulse", "for": "1m"},
                    "toast": "{{row.title}}",
                },
                {"sound": "pop"},
                {},
            ],
        }
        self.assertEqual(self.card(cues), [])
        self.assertEqual(self.card({"mode": "advanced", "rules": []}), [])

    def test_advanced_invalid(self):
        cases = [
            ({"mode": "advanced"}, "cues.rules must be a list (advanced mode)"),
            (
                {"mode": "advanced", "rules": {}},
                "cues.rules must be a list (advanced mode)",
            ),
            ({"mode": "advanced", "rules": ["x"]}, "cues.rules[0] must be an object"),
            (
                {"mode": "advanced", "rules": [{"when": 3}]},
                "cues.rules[0].when must be a string",
            ),
            (
                {"mode": "advanced", "rules": [{}, {"sound": "boom"}]},
                "cues.rules[1].sound must be one of chime, ping, pop, alert",
            ),
            (
                {"mode": "advanced", "rules": [{"highlight": {"style": "x"}}]},
                "cues.rules[0].highlight.style must be one of tint, badge, pulse, field",
            ),
            (
                {"mode": "advanced", "rules": [{"toast": []}]},
                "cues.rules[0].toast must be a string",
            ),
        ]
        for cues, msg in cases:
            self.assertEqual(self.card(cues), [msg], cues)

    def test_advanced_when_must_parse(self):
        out = self.card({"mode": "advanced", "rules": [{"when": "row.state =="}]})
        self.assertEqual(len(out), 1, out)
        self.assertTrue(out[0].startswith("cues.rules[0].when: "), out)

    def test_rules_checked_even_in_basic_mode(self):
        # A Basic/Advanced switch can leave rules behind; they must still be sound.
        out = self.card({"mode": "basic", "rules": [{"sound": "boom"}]})
        self.assertEqual(
            out, ["cues.rules[0].sound must be one of chime, ping, pop, alert"]
        )

    def test_vocabulary_mirrors_rules_js(self):
        import re

        path = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            "app",
            "ui",
            "js",
            "cues",
            "rules.js",
        )
        with open(path, encoding="utf-8") as f:
            js = f.read()

        def js_list(name):
            m = re.search(r"export const %s = \[([^\]]*)\]" % name, js)
            self.assertIsNotNone(m, name)
            return tuple(re.findall(r"'([^']*)'", m.group(1)))

        self.assertEqual(config.CUE_SOUNDS, js_list("SOUNDS"))
        self.assertEqual(config.CUE_HIGHLIGHT_STYLES, js_list("HIGHLIGHT_STYLES"))
        # Basic `on` values: the keys of rules.js BASIC_WHEN, in order.
        m = re.search(r"const BASIC_WHEN = \{([^}]*)\}", js)
        self.assertIsNotNone(m, "BASIC_WHEN")
        keys = tuple(re.findall(r"^\s*(\w+):", m.group(1), re.M))
        self.assertEqual(config.CUE_ON, keys)


class TestValidateDashboard(unittest.TestCase):
    def test_valid(self):
        o = {
            "id": "main",
            "cards": ["a", "b"],
            "theme": "midnight",
            "bare": False,
            "layouts": {
                "landscape": {"grid": [4, 3], "place": {"a": [0, 0, 2, 2]}},
                "portrait": {"grid": [2, 5], "place": {"b": [0, 4, 2, 1]}},
            },
        }
        self.assertEqual(errs("dashboards", o), [])

    def test_invalid(self):
        def dash(**kw):
            return dict({"id": "d", "cards": ["a"]}, **kw)

        for o in [
            {"id": "d"},
            dash(cards="a"),
            dash(cards=[1]),
            dash(bare="yes"),
            dash(title=3),
            dash(theme=1),
            dash(layouts={"sideways": {"grid": [1, 1], "place": {}}}),
            dash(layouts={"landscape": {"grid": [0, 3], "place": {}}}),
            dash(layouts={"landscape": {"grid": [4], "place": {}}}),
            dash(layouts={"landscape": {"grid": [4, 3], "place": {"a": [3, 0, 2, 1]}}}),
            dash(layouts={"landscape": {"grid": [4, 3], "place": {"a": [0, 2, 1, 2]}}}),
            dash(
                layouts={"landscape": {"grid": [4, 3], "place": {"a": [-1, 0, 1, 1]}}}
            ),
            dash(layouts={"landscape": {"grid": [4, 3], "place": {"a": [0, 0, 0, 1]}}}),
            dash(layouts={"landscape": {"grid": [4, 3], "place": {"a": [0, 0]}}}),
        ]:
            self.assertNotEqual(errs("dashboards", o), [], o)


class TestValidateThemeWebhook(unittest.TestCase):
    def test_theme(self):
        self.assertEqual(
            errs("themes", {"id": "t", "vars": {"--bg": "#000"}, "css": "a{}"}), []
        )
        for o in [
            {"id": "t"},
            {"id": "t", "vars": {"bg": "#000"}},
            {"id": "t", "vars": {"--bg": 0}},
            {"id": "t", "vars": {}, "css": 1},
        ]:
            self.assertNotEqual(errs("themes", o), [], o)

    def test_webhook(self):
        self.assertEqual(
            errs(
                "webhooks",
                {
                    "id": "w",
                    "url": "http://x",
                    "when": "type == 'x'",
                    "method": "PUT",
                    "headers": {},
                    "body": {"a": "{{x}}"},
                    "enabled": False,
                },
            ),
            [],
        )
        for o in [
            {"id": "w"},
            {"id": "w", "url": 1},
            {"id": "w", "url": "u", "enabled": "no"},
            {"id": "w", "url": "u", "headers": []},
        ]:
            self.assertNotEqual(errs("webhooks", o), [], o)

    def test_webhook_when_is_parsed(self):
        # As cues rules are: a bad `when` is refused on save, naming the field, instead
        # of the webhook being silently disabled at start (webhooks.py logs and skips it).
        ok = {"id": "w", "url": "u"}
        for when in ("", "type == 'action.done'", None):
            self.assertEqual(errs("webhooks", dict(ok, when=when)), [], when)
        out = errs("webhooks", dict(ok, when="type =="))
        self.assertEqual(len(out), 1, out)
        self.assertTrue(out[0].startswith("when: "), out)
        self.assertEqual(
            errs("webhooks", dict(ok, when=True)), ["when must be a string"]
        )
        # A disabled webhook with a bad `when` can still be saved (e.g. to switch it
        # off); it is parsed again when enabled.
        self.assertEqual(errs("webhooks", dict(ok, when="type ==", enabled=False)), [])
        self.assertNotEqual(
            errs("webhooks", dict(ok, when="type ==", enabled=True)), []
        )


class TestValidateMenu(unittest.TestCase):
    def test_good_menu(self):
        good = {
            "id": "m",
            "title": "{{card.title}}",
            "items": [
                {"label": "Refresh", "when": "source.id", "do": "refresh"},
                {"label": "Open", "do": {"open": "/x"}, "confirm": True},
                {"label": "Always", "when": True, "do": None},
                {
                    "from": {"action": "list", "args": {"n": 3}},
                    "label": "{{entry.name}}",
                    "do": {"menu": "global"},
                },
                {"from": {"action": "list"}, "label": "x", "do": "refresh"},
            ],
        }
        self.assertEqual(errs("menus", good), [])
        self.assertEqual(errs("menus", {"id": "m", "items": []}), [])

    def test_errors(self):
        item = {"label": "a", "do": "refresh"}
        cases = [
            ({"id": "m"}, "items must be a list"),
            ({"id": "m", "items": {}}, "items must be a list"),
            ({"id": "m", "items": [1]}, "items[0] must be an object"),
            (
                {"id": "m", "items": [item, {"do": 1}]},
                "items[1].label must be a string",
            ),
            (
                {"id": "m", "items": [{"label": 1, "do": 1}]},
                "items[0].label must be a string",
            ),
            ({"id": "m", "items": [{"label": "a"}]}, "items[0].do is required"),
            (
                {"id": "m", "items": [dict(item, **{"from": {"action": 1}})]},
                "items[0].from.action must be a string",
            ),
            (
                {"id": "m", "items": [dict(item, **{"from": {}})]},
                "items[0].from.action must be a string",
            ),
            (
                {"id": "m", "items": [dict(item, **{"from": "list"})]},
                "items[0].from must be an object",
            ),
            (
                {
                    "id": "m",
                    "items": [dict(item, **{"from": {"action": "a", "args": []}})],
                },
                "items[0].from.args must be an object",
            ),
            (
                {"id": "m", "items": [dict(item, when=1)]},
                "items[0].when must be a string or boolean",
            ),
            (
                {"id": "m", "items": [dict(item, confirm="yes")]},
                "items[0].confirm must be a boolean",
            ),
            ({"id": "m", "title": 1, "items": []}, "title must be a string"),
        ]
        for obj, msg in cases:
            self.assertIn(msg, errs("menus", obj), obj)


class TestValidationError(unittest.TestCase):
    def test_carries_errors(self):
        e = ValidationError(["a", "b"])
        self.assertEqual(e.errors, ["a", "b"])
        self.assertIn("a", str(e))

    def test_exported_kinds(self):
        self.assertEqual(
            config.KINDS,
            ("sources", "cards", "dashboards", "themes", "webhooks", "menus"),
        )


class TestReviewFixes(TmpStoreCase):
    # 1. empty pick is identity
    def test_empty_pick_skips_validation(self):
        base = {"id": "a", "kind": "static", "value": 1}
        self.assertEqual(errs("sources", dict(base, pick="")), [])
        self.assertEqual(errs("sources", dict(base, pick=None)), [])

    # 2. a failing listener neither raises nor stops later listeners
    def test_listener_exception_is_contained(self):
        calls = []

        def boom(*a):
            raise RuntimeError("listener bug")

        self.store.on_change(boom)
        self.store.on_change(lambda *a: calls.append(a))
        with self.assertLogs("app.config", "ERROR"):
            out = self.store.put("themes", "t", {"vars": {}})
        self.assertEqual(out["obj"]["id"], "t")
        self.assertEqual(calls, [("themes", "t", "put")])

    # 3. bad files are ignored, logged and listed in problems()
    def write_raw(self, rel, text):
        p = self.path(rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(text)

    def test_bad_settings_json_falls_back(self):
        for text in ["{nope", "[1, 2]", '"str"']:
            self.write_raw("settings.json", text)
            with self.assertLogs("app.config", "ERROR"):
                self.store = Store(self.root)  # fresh log-once state
                self.assertEqual(self.store.settings(), DEFAULT_SETTINGS)
            self.assertEqual(self.store.raw_settings(), {})
            self.assertEqual(self.store.all()["settings"], DEFAULT_SETTINGS)
            probs = self.store.problems()
            self.assertEqual([p["file"] for p in probs], ["settings.json"])
            self.assertTrue(probs[0]["error"])

    def test_bad_object_files_listed_in_problems(self):
        self.store.put("themes", "good", {"vars": {}})
        self.write_raw(os.path.join("themes", "broken.json"), "{")
        self.write_raw(os.path.join("cards", "list.json"), "[]")
        with self.assertLogs("app.config", "ERROR"):
            a = self.store.all()
        user = [k for k, t in a["themes"].items() if not t.get("builtin")]
        self.assertEqual(user, ["good"])
        self.assertEqual(a["cards"], {})
        files = sorted(p["file"] for p in self.store.problems())
        self.assertEqual(
            files,
            [os.path.join("cards", "list.json"), os.path.join("themes", "broken.json")],
        )

    def test_no_problems_when_clean(self):
        self.store.put("themes", "good", {"vars": {}})
        self.assertEqual(self.store.problems(), [])

    # 4. raw_settings / patch_settings
    def test_raw_settings_and_patch(self):
        self.assertEqual(self.store.raw_settings(), {})
        self.store.put_settings({"theme": "paper", "albums": {"screenMax": 1024}})
        out = self.store.patch_settings({"albums": {"thumbMax": 200}, "swipeMinPx": 9})
        self.assertEqual(out["warnings"], [])
        raw = {
            "theme": "paper",
            "albums": {"screenMax": 1024, "thumbMax": 200},
            "swipeMinPx": 9,
        }
        self.assertEqual(out["obj"], raw)
        self.assertEqual(self.store.raw_settings(), raw)
        # null deletes, reverting to the default
        self.store.patch_settings({"theme": None, "albums": {"screenMax": None}})
        self.assertEqual(
            self.store.raw_settings(), {"albums": {"thumbMax": 200}, "swipeMinPx": 9}
        )
        s = self.store.settings()
        self.assertEqual(s["theme"], "midnight")
        self.assertEqual(s["albums"]["screenMax"], 1280)
        self.assertEqual(s["albums"]["thumbMax"], 200)

    def test_patch_is_undoable_and_notifies(self):
        calls = []
        self.store.on_change(lambda *a: calls.append(a))
        self.store.put_settings({"theme": "a"})
        self.store.patch_settings({"theme": "b"})
        self.assertEqual(calls[-1], ("settings", "settings", "put"))
        self.store.undo()
        self.assertEqual(self.store.raw_settings(), {"theme": "a"})

    def test_patch_never_stores_nulls_inside_a_new_object(self):
        # A dict patched over a missing key, or over a non-dict, is merged into {}:
        # its nulls are deletions, so they must not be stored.
        self.store.put_settings({"chrome": "x"})
        self.store.patch_settings(
            {
                "albums": {"root": None, "screenMax": 900},
                "chrome": {"a": None, "b": {"c": None, "d": 1}},
            }
        )
        self.assertEqual(
            self.store.raw_settings(),
            {"albums": {"screenMax": 900}, "chrome": {"b": {"d": 1}}},
        )

    def test_put_settings_is_full_replace(self):
        self.store.put_settings({"theme": "a", "swipeMinPx": 1})
        self.store.put_settings({"theme": "b"})
        self.assertEqual(self.store.raw_settings(), {"theme": "b"})

    def test_patch_rejects_non_object(self):
        with self.assertRaises(ValidationError):
            self.store.patch_settings("x")

    # 5. secrets: reserved names
    def test_reserved_secret_names(self):
        sec = self.store.secrets
        self.assertEqual(config.SECRET_PIN, "_auth.pin")
        self.assertEqual(config.SECRET_TOKENS, "_auth.tokens")
        self.assertEqual(config.SECRET_NODE_TOKEN, "_node.token")
        self.assertEqual(config.node_token_secret("work"), "_nodes.work.token")
        with self.assertRaises(ValueError):
            sec.set("_auth.pin", "h")
        sec.set("_auth.pin", "hash", reserved=True)
        sec.set("jira", "t")
        self.assertEqual(sec.names(), ["jira"])
        self.assertEqual(sec.names(include_reserved=True), ["_auth.pin", "jira"])
        self.assertEqual(sec.get("_auth.pin"), "hash")
        with self.assertRaises(ValueError):
            sec.delete("_auth.pin")
        sec.delete("_auth.pin", reserved=True)
        self.assertEqual(sec.names(include_reserved=True), ["jira"])

    def test_secretish_settings_warn(self):
        out = self.store.put_settings(
            {
                "auth": {"pin": "1234", "sessionDays": 7},
                "node": {"token": "x"},
                "nodes": {"work": {"url": "http://w", "token": "t"}},
            }
        )
        w = " ".join(out["warnings"])
        self.assertIn("auth.pin", w)
        self.assertIn("node.token", w)
        self.assertIn("_nodes.work.token", w)
        self.assertEqual(len(out["warnings"]), 3)

    # 6. "settings" is not a kind for get/delete
    def test_get_delete_settings_kind_rejected(self):
        self.store.put_settings({"theme": "a"})
        with self.assertRaises(KeyError):
            self.store.get("settings", "settings")
        with self.assertRaises(KeyError):
            self.store.delete("settings", "settings")
        with self.assertRaises(KeyError):
            self.store.get("widgets", "a")
        self.assertEqual(self.store.raw_settings(), {"theme": "a"})

    # 7. directory fsync after replace / unlink
    def test_directory_is_fsynced(self):
        synced = []
        real_fsync = os.fsync
        real_open = os.open

        dirfds = {}

        def fake_open(path, flags, *a):
            fd = real_open(path, flags, *a)
            if os.path.isdir(path):
                dirfds[fd] = path
            return fd

        def fake_fsync(fd):
            if fd in dirfds:
                synced.append(dirfds[fd])
            return real_fsync(fd)

        with mock.patch("os.open", fake_open), mock.patch("os.fsync", fake_fsync):
            self.store.put("themes", "t", {"vars": {}})
            self.store.delete("themes", "t")
        self.assertIn(self.path("themes"), synced)
        self.assertGreaterEqual(synced.count(self.path("themes")), 2)

    # 8. backup seq never reused
    def test_seq_never_reused_after_undo(self):
        self.store.put("themes", "a", {"vars": {}})
        self.store.put("themes", "b", {"vars": {}})
        first = self.store.backups()[0]["seq"]
        self.store.undo()
        self.store.put("themes", "c", {"vars": {}})
        self.assertGreater(self.store.backups()[0]["seq"], first)
        # and across restarts
        again = Store(self.root)
        again.undo()
        again.undo()
        again.put("themes", "d", {"vars": {}})
        self.assertGreater(again.backups()[0]["seq"], first + 1)

    # 9. missing backup file: drop the entry and continue
    def test_undo_skips_missing_backup_file(self):
        self.store.put("sources", "s", {"kind": "static", "value": 1})
        self.store.put("sources", "s", {"kind": "static", "value": 2})
        self.store.put("sources", "s", {"kind": "static", "value": 3})
        newest = self.store.backups()[0]["file"]
        os.unlink(self.path(".backups", newest))
        with self.assertLogs("app.config", "ERROR"):
            r = self.store.undo()
        self.assertEqual(r["id"], "s")
        # the 2->3 backup was lost; the 1->2 one was applied
        self.assertEqual(self.store.get("sources", "s")["value"], 1)
        self.assertEqual(len(self.store.backups()), 1)

    def test_undo_all_backups_missing_returns_none(self):
        self.store.put("themes", "a", {"vars": {}})
        os.unlink(self.path(".backups", self.store.backups()[0]["file"]))
        with self.assertLogs("app.config", "ERROR"):
            self.assertIsNone(self.store.undo())
        self.assertEqual(self.store.backups(), [])

    # 12. every > 0, dict every invalid, nulls over dict defaults
    def test_every_rules(self):
        base = {"id": "a", "kind": "static", "value": 1}
        for bad in [0, "0s", {"value": "5s"}, float("nan")]:
            self.assertNotEqual(errs("sources", dict(base, every=bad)), [], bad)
        self.assertEqual(errs("sources", dict(base, every=[{"value": "5s"}])), [])

    def test_null_over_dict_default(self):
        out = self.store.put_settings({"albums": None, "focus": None, "theme": None})
        self.assertEqual(len(out["warnings"]), 2)
        self.assertIn("albums", " ".join(out["warnings"]))
        s = self.store.settings()
        self.assertEqual(s["albums"], DEFAULT_SETTINGS["albums"])
        self.assertEqual(s["focus"], DEFAULT_SETTINGS["focus"])
        self.assertIsNone(s["theme"])  # scalar default: null replaces

    # 13. put returns a copy
    def test_put_returns_copy(self):
        obj = {"vars": {"--a": "1"}}
        out = self.store.put("themes", "t", obj)
        obj["vars"]["--a"] = "caller mutated"
        self.assertEqual(out["obj"]["vars"]["--a"], "1")
        self.assertEqual(self.store.get("themes", "t")["vars"]["--a"], "1")
        raw = {"albums": {"screenMax": 1}}
        s = self.store.put_settings(raw)
        raw["albums"]["screenMax"] = 2
        self.assertEqual(s["obj"]["albums"]["screenMax"], 1)


if __name__ == "__main__":
    unittest.main()
