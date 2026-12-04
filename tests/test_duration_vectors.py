"""app.config.parse_duration against the shared vectors in spec/duration-vectors.json
(the JS twin, views/util.js durationSeconds, runs the same file in tests/js/views.test.mjs).
"""

import json
import os
import unittest

from app.config import parse_duration

VECTORS = os.path.join(os.path.dirname(__file__), "..", "spec", "duration-vectors.json")


class TestDurationVectors(unittest.TestCase):
    def test_vectors(self):
        with open(VECTORS, encoding="utf-8") as f:
            vectors = json.load(f)
        self.assertGreaterEqual(len(vectors), 30)
        for v in vectors:
            with self.subTest(input=v["in"]):
                if v.get("error"):
                    with self.assertRaises(ValueError):
                        parse_duration(v["in"])
                else:
                    self.assertAlmostEqual(
                        parse_duration(v["in"]), v["seconds"], places=9
                    )


if __name__ == "__main__":
    unittest.main()
