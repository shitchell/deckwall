import json
import os
import unittest

from app.pick import PickError, pick

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "spec", "pick-vectors.json"), encoding="utf-8") as f:
    VECTORS = json.load(f)


class PickVectorTest(unittest.TestCase):
    def test_vector_count(self):
        self.assertGreaterEqual(len(VECTORS), 30)

    def test_vectors(self):
        for v in VECTORS:
            with self.subTest(v["name"]):
                if v.get("error"):
                    with self.assertRaises(PickError):
                        pick(v.get("data"), v["expr"])
                else:
                    got = pick(v["data"], v["expr"])
                    self.assertEqual(got, v["result"])


class PickBehaviourTest(unittest.TestCase):
    def test_error_carries_position(self):
        with self.assertRaises(PickError) as cm:
            pick({}, "$.a b")
        self.assertEqual(cm.exception.pos, 4)

    def test_pick_error_is_value_error(self):
        self.assertTrue(issubclass(PickError, ValueError))

    def test_does_not_mutate_input(self):
        data = {"l": [{"a": 1}]}
        pick(data, "$.l[*].{b: a}")
        self.assertEqual(data, {"l": [{"a": 1}]})


if __name__ == "__main__":
    unittest.main()
