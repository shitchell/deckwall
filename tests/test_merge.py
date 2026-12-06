"""merge source: pure combine() over cached input entries."""

import copy
import unittest

from app.sources.merge import combine


def entry(value, state="ok", error=None, at=100.0):
    return {"value": value, "state": state, "error": error, "at": at}


class TestCombine(unittest.TestCase):
    def test_concat_tags_and_sums(self):
        spec = {"inputs": [{"source": "a", "label": "libre"}, {"source": "b"}]}
        out = combine(
            spec,
            {
                "a": entry(
                    {
                        "total": 2,
                        "needs_you": 1,
                        "host": "libre",
                        "items": [{"id": "x"}, {"id": "y"}],
                    }
                ),
                "b": entry({"total": 1, "needs_you": 0, "items": [{"id": "z"}]}),
            },
        )
        self.assertEqual([r["id"] for r in out["items"]], ["x", "y", "z"])
        self.assertEqual(out["items"][0]["_source"], "a")
        self.assertEqual(out["items"][0]["_label"], "libre")
        self.assertEqual(out["items"][2]["_label"], "b")  # label defaults to source id
        self.assertEqual((out["total"], out["needs_you"]), (3, 1))
        self.assertNotIn("host", out)  # strings are not merged
        self.assertEqual((out["count"], out["ok"], out["failed"]), (3, 2, 0))

    def test_list_value_and_scalar_object(self):
        spec = {"inputs": [{"source": "l"}, {"source": "s"}]}
        out = combine(
            spec, {"l": entry([1, 2]), "s": entry({"outlook": 3, "teams": 4})}
        )
        self.assertEqual(out["items"], [1, 2])  # non-dict rows are not tagged
        self.assertEqual((out["outlook"], out["teams"]), (3, 4))

    def test_groups(self):
        spec = {"inputs": [{"source": "a", "label": "A"}]}
        out = combine(spec, {"a": entry({"items": [{"id": 1}], "n": 5}, at=7.0)})
        g = out["groups"][0]
        self.assertEqual(g["source"], "a")
        self.assertEqual(g["label"], "A")
        self.assertEqual(g["state"], "ok")
        self.assertIsNone(g["error"])
        self.assertEqual(g["at"], 7.0)
        self.assertEqual(g["count"], 1)
        self.assertEqual(g["items"], [{"id": 1, "_source": "a", "_label": "A"}])
        self.assertEqual(g["data"], {"n": 5})  # rows live in g["items"], not data

    def test_group_data_for_list_and_scalar_object(self):
        spec = {"inputs": [{"source": "l"}, {"source": "s"}]}
        out = combine(spec, {"l": entry([{"id": 1}]), "s": entry({"n": 2})})
        self.assertIsNone(out["groups"][0]["data"])
        self.assertEqual(out["groups"][1]["data"], {"n": 2})

    def test_failed_input_keeps_last_rows(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}]}
        out = combine(
            spec,
            {
                "a": entry({"items": [{"id": 1}]}, state="error", error="offline"),
                "b": entry({"items": [{"id": 2}]}),
            },
        )
        self.assertEqual(len(out["items"]), 2)
        self.assertEqual((out["ok"], out["failed"]), (1, 1))
        self.assertEqual(out["groups"][0]["error"], "offline")

    def test_missing_input_entry_is_pending(self):
        out = combine({"inputs": [{"source": "a"}]}, {})
        self.assertEqual(out["groups"][0]["state"], "pending")
        self.assertEqual(out["items"], [])
        self.assertEqual(out["failed"], 0)

    def test_pick_per_input(self):
        spec = {"inputs": [{"source": "a", "pick": "$.issues[*].{id: key}"}]}
        out = combine(spec, {"a": entry({"issues": [{"key": "K-1"}]})})
        self.assertEqual(out["items"][0]["id"], "K-1")

    def test_dedupe_sort_limit(self):
        spec = {
            "inputs": [{"source": "a"}, {"source": "b"}],
            "dedupe": "id",
            "sort": {"by": "t", "desc": True},
            "limit": 2,
        }
        out = combine(
            spec,
            {
                "a": entry({"items": [{"id": 1, "t": 5}, {"id": 2, "t": 9}]}),
                "b": entry({"items": [{"id": 1, "t": 99}, {"id": 3}]}),
            },
        )
        self.assertEqual(
            [r["id"] for r in out["items"]], [2, 1]
        )  # first id 1 wins (t=5)
        self.assertEqual(out["count"], 2)

    def test_limit_must_be_a_real_int(self):
        rows = {"a": entry({"items": [{"id": 1}, {"id": 2}]})}
        for limit in (True, False, 1.0, "1"):
            out = combine({"inputs": [{"source": "a"}], "limit": limit}, rows)
            self.assertEqual(out["count"], 2, limit)
        out = combine({"inputs": [{"source": "a"}], "limit": 1}, rows)
        self.assertEqual(out["count"], 1)

    def test_sort_missing_last_and_mixed_types(self):
        spec = {"inputs": [{"source": "a"}], "sort": {"by": "t"}}
        out = combine(
            spec, {"a": entry({"items": [{"t": "b"}, {}, {"t": "a"}, {"t": 1}]})}
        )
        self.assertEqual([r.get("t") for r in out["items"]], [1, "a", "b", None])

    def test_reserved_counters_not_summed(self):
        out = combine(
            {"inputs": [{"source": "a"}]}, {"a": entry({"count": 50, "ok": 9})}
        )
        self.assertEqual((out["count"], out["ok"]), (0, 1))

    def test_bool_not_summed(self):
        out = combine({"inputs": [{"source": "a"}]}, {"a": entry({"flag": True})})
        self.assertNotIn("flag", out)

    def test_sort_desc_bools_and_missing_last(self):
        spec = {"inputs": [{"source": "a"}], "sort": {"by": "t", "desc": True}}
        rows = [{"t": 1}, {"t": True}, {"t": 5}, {}]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual([r.get("t", "-") for r in out["items"]], [5, 1, True, "-"])

    def test_sort_desc_numbers_before_strings(self):
        spec = {"inputs": [{"source": "a"}], "sort": {"by": "t", "desc": True}}
        rows = [{"t": "a"}, {"t": 2}, {"t": "b"}, {"t": 1}]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual([r["t"] for r in out["items"]], [2, 1, "b", "a"])

    def test_sort_list_form_and_as_time(self):
        # The shared sort (app/sorting.py, spec/sort.md): tie-breaks and instants.
        spec = {
            "inputs": [{"source": "a"}],
            "sort": [
                {"by": "n", "desc": True},
                {"by": "t", "desc": True, "as": "time"},
            ],
        }
        rows = [
            {"id": 1, "n": 0, "t": "2026-12-06T15:59:42-05:00"},
            {"id": 2, "n": 1, "t": "2026-12-06T20:00:00Z"},
            {"id": 3, "n": 0, "t": "2026-12-06T22:31:08.308Z"},
            {"id": 4, "n": 1, "t": "2026-12-06T21:00:00Z"},
        ]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual([r["id"] for r in out["items"]], [4, 2, 3, 1])

    def test_sort_before_limit_keeps_newest(self):
        spec = {
            "inputs": [{"source": "a"}],
            "sort": {"by": "t", "desc": True, "as": "time"},
            "limit": 1,
        }
        rows = [{"t": "2026-12-06T23:00:00+05:00"}, {"t": "2026-12-06T19:00:00Z"}]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual(out["items"], [dict(rows[1], _source="a", _label="a")])

    def test_dedupe_dict_keys_ignore_key_order(self):
        spec = {"inputs": [{"source": "a"}], "dedupe": "k"}
        rows = [{"k": {"x": 1, "y": 2}, "n": 1}, {"k": {"y": 2, "x": 1}, "n": 2}]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual([r["n"] for r in out["items"]], [1])

    def test_bare_numeric_values_sum_under_value(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}]}
        out = combine(spec, {"a": entry(3), "b": entry(4)})
        self.assertEqual(out["value"], 7)
        self.assertEqual(out["items"], [])

    def test_bare_bool_value_not_summed(self):
        out = combine({"inputs": [{"source": "a"}]}, {"a": entry(True)})
        self.assertNotIn("value", out)

    def test_merge_of_merges_keeps_innermost_origin(self):
        inner = combine(
            {"inputs": [{"source": "a", "label": "A"}]},
            {"a": entry({"items": [{"id": 1}], "n": 2})},
        )
        out = combine(
            {"inputs": [{"source": "m", "label": "M"}, {"source": "b"}]},
            {"m": entry(inner), "b": entry({"items": [{"id": 2}]})},
        )
        self.assertEqual(
            [(r["_source"], r["_label"]) for r in out["items"]],
            [("a", "A"), ("b", "b")],
        )
        self.assertEqual(out["n"], 2)
        self.assertEqual((out["count"], out["ok"]), (2, 2))

    def test_pending_counter(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}, {"source": "c"}]}
        out = combine(spec, {"a": entry({}), "b": entry({}, state="error")})
        self.assertEqual((out["ok"], out["failed"], out["pending"]), (1, 1, 1))

    def test_pending_not_summed_from_input(self):
        out = combine({"inputs": [{"source": "a"}]}, {"a": entry({"pending": 9})})
        self.assertEqual(out["pending"], 0)

    def test_dotted_keys_for_sort_and_dedupe(self):
        spec = {"inputs": [{"source": "a"}], "dedupe": "m.id", "sort": {"by": "m.t"}}
        rows = [
            {"m": {"id": 1, "t": 9}},
            {"m": {"id": 2, "t": 3}},
            {"m": {"id": 1, "t": 0}},
            {"m": {"id": 3}},
        ]
        out = combine(spec, {"a": entry({"items": rows})})
        self.assertEqual([r["m"]["id"] for r in out["items"]], [2, 1, 3])

    def test_float_and_int_sum(self):
        spec = {"inputs": [{"source": "a"}, {"source": "b"}]}
        out = combine(spec, {"a": entry({"n": 1}), "b": entry({"n": 2.5})})
        self.assertEqual(out["n"], 3.5)

    def test_items_not_a_list_gives_no_rows(self):
        out = combine(
            {"inputs": [{"source": "a"}]}, {"a": entry({"items": {"x": 1}, "n": 1})}
        )
        self.assertEqual(out["items"], [])
        self.assertEqual(out["n"], 1)

    def test_none_value_skips_pick(self):
        spec = {"inputs": [{"source": "a", "pick": "$.issues[*]"}]}
        out = combine(spec, {"a": entry(None)})
        self.assertEqual(out["groups"][0]["state"], "ok")
        self.assertEqual(out["items"], [])
        self.assertEqual(out["ok"], 1)

    def test_input_value_not_mutated(self):
        value = {"items": [{"id": 1, "m": {"t": 1}}], "n": 1}
        before = copy.deepcopy(value)
        combine(
            {"inputs": [{"source": "a"}], "sort": {"by": "m.t"}, "dedupe": "id"},
            {"a": entry(value)},
        )
        self.assertEqual(value, before)
