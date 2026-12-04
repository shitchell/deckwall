import json
import os
import unittest

from app import rules
from tests.test_expr import strict_equal

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

with open(os.path.join(ROOT, "spec", "rules-vectors.json"), encoding="utf-8") as f:
    VECTORS = json.load(f)


class RulesVectorTest(unittest.TestCase):
    def test_vector_count(self):
        self.assertGreaterEqual(len(VECTORS), 25)
        fns = {v["fn"] for v in VECTORS}
        self.assertEqual(fns, {"resolve_value", "resolve_merge", "matching", "explain"})

    def test_vectors(self):
        for i, v in enumerate(VECTORS):
            with self.subTest(i=i, fn=v["fn"], note=v.get("note")):
                fn = getattr(rules, v["fn"])
                if v["fn"] == "resolve_value" and "default" in v:
                    got = fn(v["spec"], v["ctx"], v["default"])
                else:
                    got = fn(v["spec"], v["ctx"])
                self.assertTrue(
                    strict_equal(got, v["result"]),
                    "got %r, want %r" % (got, v["result"]),
                )


class RulesApiTest(unittest.TestCase):
    def test_default_keyword(self):
        self.assertEqual(rules.resolve_value([], {}, default=4), 4)

    def test_merge_does_not_mutate_spec(self):
        spec = [{"when": "true", "a": 1}, {"b": 2}]
        before = json.dumps(spec)
        out = rules.resolve_merge(spec, {})
        out["c"] = 3
        self.assertEqual(json.dumps(spec), before)

    def test_resolve_value_strips_when_without_mutating(self):
        spec = [{"when": "true", "a": 1}]
        self.assertEqual(rules.resolve_value(spec, {}), {"a": 1})
        self.assertEqual(spec, [{"when": "true", "a": 1}])


if __name__ == "__main__":
    unittest.main()
