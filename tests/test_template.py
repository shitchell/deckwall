import json
import math
import os
import time
import unittest

from app import template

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
}


class TemplateVectorTest(unittest.TestCase):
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
    def test_tz_iana_name_renders_utc_and_warns_once(self):
        tpl = "{{ t | tz:'Asia/Manila' | strftime:'%H:%M %Z' }}"
        with self.assertLogs("app.template", level="WARNING") as cm:
            self.assertEqual(template.render(tpl, {"t": 1700000000}), "22:13 UTC")
            self.assertEqual(template.render(tpl, {"t": 1700000001}), "22:13 UTC")
        self.assertEqual(len(cm.output), 1)
        self.assertIn("Asia/Manila", cm.output[0])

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
