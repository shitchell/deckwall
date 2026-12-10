import json
import math
import os
import time
import unittest

from app import template, units

# strftime vectors expect local time = UTC.
os.environ["TZ"] = "UTC"
time.tzset()

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "spec", "template-vectors.json"), encoding="utf-8") as f:
    VECTORS = json.load(f)

FNS = {
    "render": template.render,
    "render_value": template.render_value,
    "render_obj": template.render_obj,
    "check": template.check,
}


class TemplateVectorTest(unittest.TestCase):
    def setUp(self):
        units.set_system(None)  # a value leaked by another test must not change results

    def test_vector_count(self):
        self.assertGreaterEqual(len(VECTORS), 40)

    def test_py_only_is_only_for_secret_resolution(self):
        for v in VECTORS:
            if v.get("py_only"):
                self.assertIn("secrets", v, v["name"])
                self.assertIn("secret:", json.dumps(v["tpl"]), v["name"])
                self.assertIn("result_without_secrets", v, v["name"])

    def test_js_only_is_only_for_iana_zones(self):
        for v in VECTORS:
            if v.get("js_only"):
                self.assertIn("tz:", v["tpl"], v["name"])
                self.assertFalse(v.get("py_only"), v["name"])

    def test_vectors(self):
        for v in VECTORS:
            if v.get("js_only"):  # IANA zone names: Python 3.8 has no zoneinfo
                continue
            with self.subTest(v["name"]):
                secrets = v.get("secrets")
                resolver = secrets.get if secrets is not None else None
                got = FNS[v["fn"]](v["tpl"], v["ctx"], secrets=resolver)
                self.assertEqual(got, v["result"])
                # bool/int distinction is lost by assertEqual (True == 1)
                self.assertEqual(type(got), type(v["result"]))
                if isinstance(got, float):  # 0.0 == -0.0, so compare signs too
                    self.assertEqual(
                        math.copysign(1, got), math.copysign(1, v["result"])
                    )

    def test_py_only_vectors_without_resolver(self):
        for v in VECTORS:
            if not v.get("py_only"):
                continue
            with self.subTest(v["name"]):
                got = FNS[v["fn"]](v["tpl"], v["ctx"])
                self.assertEqual(got, v["result_without_secrets"])


class TemplateBehaviourTest(unittest.TestCase):
    def tearDown(self):
        units.set_system(None)

    def test_temperature_converters_pass_a_huge_integer_through(self):
        big = 10**400
        for name in ("celsius", "fahrenheit"):
            self.assertIs(template.FILTERS[name](big, None, {}), big)

    def test_filters_receive_the_context(self):
        seen = []
        template.FILTERS["_spy"] = lambda v, arg, ctx: seen.append(ctx) or v
        try:
            ctx = {"x": 1, "prefs": {"clock": "12h", "units": "metric"}}
            template.render("{{ x | _spy }}", ctx)
        finally:
            del template.FILTERS["_spy"]
        self.assertEqual(seen, [ctx])

    def test_units_filters_follow_the_system_prefs_without_settings(self):
        units.set_system({"clock": "12h", "units": "imperial"})
        self.assertEqual(
            template.render("{{ t | time }}", {"t": 1700000000}), "10:13 PM"
        )
        self.assertEqual(template.render("{{ x | temp }}", {"x": 11.1}), "52°")
        self.assertEqual(
            template.render("{{ t | strftime }}", {"t": 1700000000}),
            "2023-11-14 10:13 PM",
        )

    def test_strftime_called_directly_follows_the_system_clock(self):
        units.set_system({"clock": "12h"})
        self.assertEqual(template.strftime(1700000000), "2023-11-14 10:13 PM")
        self.assertEqual(template.strftime(1700000000, "%H:%M"), "22:13")

    def test_tz_unresolvable_name_renders_empty_and_warns_once(self):
        # Never a confident wrong answer: a zone we can't resolve renders "", so
        # `default:` applies, rather than silently using UTC.
        tpl = "{{ t | tz:'Mars/Olympus' | strftime:'%H:%M %Z' | default:'?' }}"
        with self.assertLogs("app.template", level="WARNING") as cm:
            self.assertEqual(template.render(tpl, {"t": 1700000000}), "?")
            self.assertEqual(template.render(tpl, {"t": 1700000001}), "?")
        self.assertEqual(len(cm.output), 1)
        self.assertIn("Mars/Olympus", cm.output[0])

    def test_tz_iana_name_without_zoneinfo_renders_empty(self):
        saved = template._ZoneInfo
        template._ZoneInfo = None
        template._zone_for.cache_clear()
        try:
            with self.assertLogs("app.template", level="WARNING") as cm:
                tpl = "[{{ t | tz:'America/New_York' | strftime:'%H:%M' }}]"
                self.assertEqual(template.render(tpl, {"t": 1700000000}), "[]")
                tpl = "{{ t | tz:'America/New_York' }}"
                self.assertIsNone(template.render_value(tpl, {"t": 1700000000}))
            self.assertIn("America/New_York", "\n".join(cm.output))
        finally:
            template._ZoneInfo = saved
            template._zone_for.cache_clear()

    @unittest.skipIf(template._ZoneInfo is None, "no zoneinfo on this Python")
    def test_tz_iana_name_with_zoneinfo(self):
        tpl = "{{ t | tz:'America/New_York' | strftime:'%Y-%m-%d %H:%M %Z %z' }}"
        self.assertEqual(
            template.render(tpl, {"t": 1700000000}), "2023-11-14 17:13 EST -0500"
        )
        self.assertEqual(
            template.render(tpl, {"t": "2024-07-04T18:30:15Z"}),
            "2024-07-04 14:30 EDT -0400",
        )
        self.assertEqual(template.render("[{{ t | tz:'Mars/Arsia' }}]", {"t": 1}), "[]")

    def test_huge_numbers_render_empty_not_crash(self):
        for tpl in (
            "[{{ t | strftime:'%Y' }}]",
            "[{{ t | strftime_utc:'%Y' }}]",
            "[{{ t | tz:'+08:00' }}]",
        ):
            with self.subTest(tpl):
                self.assertEqual(template.render(tpl, {"t": 10**400}), "[]")
                self.assertEqual(template.render(tpl, {"t": -(10**400)}), "[]")

    def test_render_value_of_a_tz_tag_is_a_string(self):
        got = template.render_value("{{ t | tz:'+08:00' }}", {"t": 1700000000})
        self.assertEqual(got, "2023-11-15T06:13:20+08:00")
        self.assertIs(type(got), str)
        got = template.render_obj({"a": ["{{ t | tz:'-05:00' }}"]}, {"t": 1700000000})
        self.assertEqual(got, {"a": ["2023-11-14T17:13:20-05:00"]})

    def test_local_percent_z_is_gmt_offset_form(self):
        # Matches the browser (template.js): "UTC" at +0, else GMT+h[:mm].
        cases = {
            "UTC": "UTC +0000",
            "Asia/Manila": "GMT+8 +0800",
            "America/New_York": "GMT-5 -0500",
            "Asia/Kolkata": "GMT+5:30 +0530",
            "America/St_Johns": "GMT-3:30 -0330",
        }
        try:
            for zone, want in cases.items():
                with self.subTest(zone):
                    os.environ["TZ"] = zone
                    time.tzset()
                    got = template.render(
                        "{{ t | strftime:'%Z %z' }}", {"t": 1700000000}
                    )
                    self.assertEqual(got, want)
        finally:
            os.environ["TZ"] = "UTC"
            time.tzset()

    def test_naive_local_time_in_a_dst_gap_uses_the_offset_before_it(self):
        os.environ["TZ"] = "America/New_York"
        time.tzset()
        try:
            utc = "{{ t | strftime_utc:'%H:%M' }}"
            self.assertEqual(template.render(utc, {"t": "2024-04-02T02:30"}), "06:30")
            self.assertEqual(template.render(utc, {"t": "2024-03-10T02:30"}), "07:30")
        finally:
            os.environ["TZ"] = "UTC"
            time.tzset()

    def test_tz_invalid_zone_warns(self):
        with self.assertLogs("app.template", level="WARNING") as cm:
            self.assertEqual(template.render("{{ t | tz:'+99:00' }}", {"t": 1}), "")
        self.assertIn("+99:00", "\n".join(cm.output))

    def test_strftime_local_follows_tz(self):
        os.environ["TZ"] = "Asia/Manila"  # +0800, no DST
        time.tzset()
        try:
            ctx = {"t": 1700000000}
            self.assertEqual(
                template.render("{{ t | strftime:'%H:%M %z' }}", ctx), "06:13 +0800"
            )
            self.assertEqual(
                template.render("{{ t | strftime_utc:'%H:%M %z' }}", ctx),
                "22:13 +0000",
            )
        finally:
            os.environ["TZ"] = "UTC"
            time.tzset()

    def test_secret_without_resolver_logs_warning(self):
        with self.assertLogs("app.template", level="WARNING") as cm:
            self.assertEqual(template.render("{{secret:tok}}", {}), "")
        self.assertIn("tok", "\n".join(cm.output))

    def test_secret_value_is_never_logged(self):
        with self.assertLogs("app.template", level="WARNING") as cm:
            template.render("{{secret:tok}}{{ x | nofilter }}", {}, secrets={}.get)
            template.render("{{secret:a}}", {}, secrets={"a": "hunter2"}.get)
        self.assertNotIn("hunter2", "\n".join(cm.output))

    def test_invalid_int_arg_logs_warning(self):
        with self.assertLogs("app.template", level="WARNING") as cm:
            self.assertEqual(template.render("{{ n | round:9.5 }}", {"n": 1}), "1")
        self.assertIn("round", "\n".join(cm.output))

    def test_render_obj_does_not_mutate_input(self):
        obj = {"a": ["{{ x }}"]}
        out = template.render_obj(obj, {"x": 1})
        self.assertEqual(obj, {"a": ["{{ x }}"]})
        self.assertEqual(out, {"a": [1]})

    def test_render_obj_handles_tuples_as_lists(self):
        self.assertEqual(template.render_obj(("{{ x }}",), {"x": 2}), [2])


if __name__ == "__main__":
    unittest.main()
