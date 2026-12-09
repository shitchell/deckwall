"""Shared sort semantics (spec/sort.md): app/sorting.py against spec/sort-vectors.json.

The JS twin (app/ui/js/sorting.js) runs the same file in tests/js/sorting.test.mjs.
"""

import copy
import json
import os
import unittest

from app.sorting import parse_time, sort_errors, sort_rows, sorted_indices

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "spec", "sort-vectors.json"), encoding="utf-8") as f:
    VECTORS = json.load(f)


class SortVectorTest(unittest.TestCase):
    def test_vector_count(self):
        self.assertGreaterEqual(len([v for v in VECTORS if v["fn"] == "sort"]), 30)
        self.assertGreaterEqual(len([v for v in VECTORS if v["fn"] == "time"]), 30)

    def test_sort_vectors(self):
        for v in VECTORS:
            if v["fn"] != "sort":
                continue
            with self.subTest(v["name"]):
                rows = v["rows"]
                self.assertEqual(sorted_indices(rows, v["sort"]), v["order"])
                self.assertEqual(
                    sort_rows(rows, v["sort"]), [rows[i] for i in v["order"]]
                )

    def test_error_vectors(self):
        errors = [v for v in VECTORS if v["fn"] == "errors"]
        self.assertGreaterEqual(len(errors), 5)
        for v in errors:
            with self.subTest(v["name"]):
                self.assertEqual(sort_errors(v["sort"]), v["errors"])

    def test_time_vectors(self):
        for v in VECTORS:
            if v["fn"] != "time":
                continue
            with self.subTest(v["name"]):
                got = parse_time(v["in"])
                if v["seconds"] is None:
                    self.assertIsNone(got)
                else:
                    self.assertIsNotNone(got)
                    self.assertAlmostEqual(got, v["seconds"], delta=1e-5)


class SortBehaviourTest(unittest.TestCase):
    def test_does_not_mutate_input(self):
        rows = [{"n": 2}, {"n": 1}]
        before = copy.deepcopy(rows)
        out = sort_rows(rows, {"by": "n"})
        self.assertEqual(rows, before)
        self.assertIsNot(out, rows)
        self.assertIs(out[0], rows[1])  # rows themselves are not copied

    def test_non_list_rows(self):
        self.assertEqual(sort_rows(None, {"by": "n"}), [])
        self.assertEqual(sorted_indices("abc", {"by": "n"}), [])

    def test_bool_epoch_is_not_a_time(self):
        self.assertIsNone(parse_time(False))

    def test_nan_and_inf_are_unsortable(self):
        rows = [{"n": float("nan")}, {"n": 1}, {"n": float("inf")}]
        self.assertEqual(sorted_indices(rows, {"by": "n"}), [1, 0, 2])
        self.assertIsNone(parse_time(float("nan")))


class SortErrorsTest(unittest.TestCase):
    def test_valid(self):
        for ok in (
            {"by": "a"},
            {"by": "a.b", "desc": True},
            {"by": "t", "desc": False, "as": "time"},
            [{"by": "a"}, {"by": "t", "as": "time", "desc": True}],
        ):
            self.assertEqual(sort_errors(ok), [], ok)

    def test_invalid(self):
        cases = [
            ("at", "sort must be a key {by, desc?, as?} or a non-empty list of them"),
            (None, "sort must be a key {by, desc?, as?} or a non-empty list of them"),
            ([], "sort must be a key {by, desc?, as?} or a non-empty list of them"),
            ({}, "sort.by must be a non-empty string"),
            ({"by": ""}, "sort.by must be a non-empty string"),
            ({"by": 3}, "sort.by must be a non-empty string"),
            ({"by": "a", "desc": "yes"}, "sort.desc must be a boolean"),
            ({"by": "a", "as": "date"}, 'sort.as must be "time"'),
            ({"by": "a", "dsc": True}, "sort: unknown key dsc"),
            ([{"by": "a"}, "b"], "sort[1] must be an object {by, desc?, as?}"),
            ([{"by": "a"}, {"by": "b", "as": 1}], 'sort[1].as must be "time"'),
        ]
        for spec, msg in cases:
            with self.subTest(spec=spec):
                self.assertIn(msg, sort_errors(spec))

    def test_where_prefix(self):
        self.assertEqual(
            sort_errors({"by": 1}, "options.sort"),
            ["options.sort.by must be a non-empty string"],
        )


if __name__ == "__main__":
    unittest.main()
