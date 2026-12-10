import json
import os
import re
import time
import unittest

# The vectors expect local time = UTC.
os.environ["TZ"] = "UTC"
time.tzset()

from app import units  # noqa: E402
from app.template import Zoned  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "spec", "units-vectors.json"), encoding="utf-8") as f:
    VECTORS = json.load(f)

T = 1700000000  # 2023-11-14T22:13:20Z


def _in(v):
    return Zoned(*v["zoned"]) if isinstance(v, dict) and "zoned" in v else v


class UnitsVectorTest(unittest.TestCase):
    def setUp(self):
        units.set_system(None)

    def test_vector_count(self):
        self.assertGreaterEqual(len(VECTORS), 50)

    def test_vectors(self):
        for v in VECTORS:
            with self.subTest(v["name"]):
                if v["fn"] == "format":
                    got = units.format(
                        v["kind"],
                        _in(v["in"]),
                        v["prefs"],
                        v.get("from"),
                        v.get("variant"),
                    )
                else:
                    got = units.resolve_prefs(v["options"], v["settings"])
                self.assertEqual(got, v["result"])
                self.assertEqual(type(got), type(v["result"]))

    def test_every_kind_has_vectors(self):
        kinds = {v["kind"] for v in VECTORS if v["fn"] == "format"}
        for kind in units.KINDS:
            self.assertIn(kind, kinds)

    def test_every_variant_and_unit_has_vectors(self):
        seen = {
            (v["kind"], v.get("variant"), v.get("from"))
            for v in VECTORS
            if v["fn"] == "format"
        }
        for kind, spec in units.KINDS.items():
            for variant in spec["variants"]:
                self.assertTrue(
                    any(k == kind and va == variant for k, va, _ in seen),
                    (kind, variant),
                )
            for unit in spec["units"]:
                self.assertTrue(
                    any(k == kind and fr == unit for k, _, fr in seen), (kind, unit)
                )


class UnitsBehaviourTest(unittest.TestCase):
    def tearDown(self):
        units.set_system(None)

    def test_set_system(self):
        self.assertEqual(units.system(), {"clock": "24h", "units": "metric"})
        units.set_system({"clock": "12h", "units": "imperial"})
        self.assertEqual(units.system(), {"clock": "12h", "units": "imperial"})
        self.assertEqual(units.format("time", T), "10:13 PM")
        self.assertEqual(units.format("temp", 11.1), "52°")
        units.set_system({"clock": "bogus"})
        self.assertEqual(units.system(), {"clock": "24h", "units": "metric"})

    def test_system_returns_a_copy(self):
        units.system()["clock"] = "12h"
        self.assertEqual(units.system()["clock"], "24h")

    def test_prefs_of_order(self):
        units.set_system({"clock": "12h", "units": "imperial"})
        # nothing in the context: the system prefs, never a hard-coded default
        self.assertEqual(units.prefs_of({}), {"clock": "12h", "units": "imperial"})
        self.assertEqual(units.prefs_of(None), {"clock": "12h", "units": "imperial"})
        # ctx.settings beats the system prefs
        ctx = {"settings": {"clock": "24h"}}
        self.assertEqual(units.prefs_of(ctx), {"clock": "24h", "units": "imperial"})
        # ctx.prefs beats ctx.settings
        ctx = {
            "prefs": {"clock": "12h", "units": "metric"},
            "settings": {"clock": "24h"},
        }
        self.assertEqual(units.prefs_of(ctx), {"clock": "12h", "units": "metric"})
        # an invalid ctx.prefs value is re-validated and falls through
        ctx = {"prefs": {"clock": "25h"}, "settings": {"clock": "24h"}}
        self.assertEqual(units.prefs_of(ctx), {"clock": "24h", "units": "imperial"})

    def test_parse_iso_and_to_epoch(self):
        self.assertEqual(units.parse_iso("2023-11-14T22:13:20Z"), T)
        self.assertIsNone(units.parse_iso("nope"))
        self.assertEqual(units.to_epoch(T * 1000), T)
        self.assertEqual(units.to_epoch(Zoned(T, 480, "x")), T)
        self.assertIsNone(units.to_epoch(True))
        self.assertIsNone(units.to_epoch(10**400))

    def test_huge_ints_pass_through(self):
        # Python ints have no size limit; converting one must not raise OverflowError.
        for kind in ("temp", "speed", "precip", "distance", "time", "date"):
            with self.subTest(kind):
                self.assertEqual(
                    units.format(kind, 10**400, {"units": "imperial"}), 10**400
                )
                self.assertEqual(units.format(kind, -(10**400)), -(10**400))

    def test_overflow_in_a_kind_passes_the_value_through(self):
        saved = units.KINDS["temp"]["fn"]

        def boom(v, src, variant, prefs):
            raise OverflowError

        units.KINDS["temp"]["fn"] = boom
        try:
            self.assertEqual(units.format("temp", 5), 5)
        finally:
            units.KINDS["temp"]["fn"] = saved

    def test_time_follows_local_zone(self):
        os.environ["TZ"] = "Asia/Manila"  # +0800, no DST
        time.tzset()
        try:
            self.assertEqual(units.format("time", T, {"clock": "24h"}), "06:13")
        finally:
            os.environ["TZ"] = "UTC"
            time.tzset()


class KindParityTest(unittest.TestCase):
    def test_js_and_python_have_the_same_kinds(self):
        # A kind added in one language only would pass that language's vectors check.
        with open(
            os.path.join(ROOT, "app", "ui", "js", "units.js"), encoding="utf-8"
        ) as f:
            src = f.read()
        block = src[
            src.index("const KINDS = {") : src.index("};", src.index("const KINDS = {"))
        ]
        js = sorted(re.findall(r"^\s+(\w+): \{", block, re.M))
        self.assertEqual(js, sorted(units.KINDS))


if __name__ == "__main__":
    unittest.main()
