"""Registry (spec/registry.json, app/registry.py): completeness against the CSS and
DEFAULT_SETTINGS, structural lint, value validation (warnings) and GET /api/registry."""

import glob
import json
import os
import re
import shutil
import tempfile
import unittest

from app import registry
from app.config import DEFAULT_SETTINGS, Store

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSS_DIR = os.path.join(ROOT, "app", "ui", "css")
_MISSING = object()


def css_text(path):
    with open(path, encoding="utf-8") as f:
        return re.sub(r"/\*.*?\*/", "", f.read(), flags=re.S)


def css_vars_used():
    """Every --name defined or used in app/ui/css/*.css -> [files]."""
    out = {}
    for path in sorted(glob.glob(os.path.join(CSS_DIR, "*.css"))):
        for name in re.findall(r"(?<![\w-])--[a-zA-Z][\w-]*", css_text(path)):
            out.setdefault(name, set()).add(os.path.basename(path))
    return out


def root_defaults(path=os.path.join(CSS_DIR, "base.css")):
    """Declarations of the top-level ``:root`` blocks (not inside @media)."""
    text = css_text(path)
    out = {}
    depth, start = 0, 0
    for i, c in enumerate(text):
        if c == "{":
            if depth == 0:
                selector, body_start = text[start:i].strip(), i + 1
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                if selector == ":root":
                    for decl in text[body_start:i].split(";"):
                        name, sep, value = decl.partition(":")
                        if sep and name.strip().startswith("--"):
                            out[name.strip()] = " ".join(value.split())
                start = i + 1
    return out


def settings_paths(defaults, prefix=""):
    """Dotted paths of every leaf, or container with an empty-object default."""
    out = []
    for k, v in defaults.items():
        if isinstance(v, dict) and v:
            out.extend(settings_paths(v, prefix + k + "."))
        else:
            out.append(prefix + k)
    return out


def get_path(obj, dotted):
    for part in dotted.split("."):
        if not isinstance(obj, dict) or part not in obj:
            return _MISSING
        obj = obj[part]
    return obj


class StructureTest(unittest.TestCase):
    def setUp(self):
        self.reg = registry.load()

    def test_lint_is_clean(self):
        self.assertEqual(registry.lint(self.reg), [])

    def test_lint_catches_problems(self):
        bad = json.loads(json.dumps(self.reg))
        bad["themeVars"]["--x"] = {"label": "", "group": "Nope", "type": "colour"}
        bad["settings"]["y"] = {
            "label": "Y",
            "group": "System",
            "type": "select",
            "level": "basic",
            "default": "c",
            "options": [{"value": "a", "label": "A"}],
            "choices": "themes",
        }
        msgs = " ".join(registry.lint(bad))
        for needle in (
            "--x",
            "label",
            "group",
            "type",
            "level",
            "y",
            "default",
            "choices",
        ):
            self.assertIn(needle, msgs)

    def test_roles_mark_what_a_satellite_uses(self):
        sat = [
            n
            for n, e in self.reg["settings"].items()
            if "satellite" in registry.roles(e)
        ]
        self.assertEqual(
            sat,
            [
                "sourceTimeout",
                "todo.providers",
                "todo.archiveAfter",
                "node.name",
                "discovery.enabled",
                "discovery.port",
                "discovery.every",
                "open.command",
                "server.port",
                "server.maxBodyMB",
                "server.allowedHosts",
                "update.mode",
                "update.every",
                "update.prerelease",
            ],
        )
        self.assertEqual(registry.roles(self.reg["settings"]["theme"]), ["home"])
        bad = json.loads(json.dumps(self.reg))
        bad["settings"]["theme"]["roles"] = ["kiosk"]
        bad["settings"]["gestures"]["roles"] = []
        bad["themeVars"]["--accent"]["roles"] = ["home"]
        msgs = registry.lint(bad)
        for name in ("settings theme", "settings gestures", "themeVars --accent"):
            self.assertTrue(
                any(m.startswith(name + ": roles") for m in msgs), (name, msgs)
            )

    def test_rule_entries_name_their_shared_editor(self):
        schema = lambda name: self.reg["settings"][name].get("schema")
        self.assertEqual(
            schema("cues.enabled"), {"type": "rule", "of": {"type": "bool"}}
        )
        self.assertEqual(schema("theme")["of"]["type"], "theme")
        self.assertEqual(schema("dashboard")["of"]["type"], "dashboard")
        self.assertEqual(schema("sourceEvery")["of"]["type"], "duration")
        self.assertEqual(schema("menuIcon.style"), {"type": "mergeRule"})
        self.assertEqual(schema("gestures"), {"type": "gesture"})
        # Phase 4: the json settings have forms too.
        self.assertEqual(schema("chrome")["value"]["type"], "mergeRule")
        self.assertEqual(schema("open.command")["item"]["type"], "string")
        self.assertEqual(schema("server.allowedHosts")["item"]["type"], "string")
        self.assertTrue(schema("nodes")["readOnly"])
        bad = json.loads(json.dumps(self.reg))
        bad["settings"]["gestures"]["schema"] = {"type": "gesture", "lable": "x"}
        bad["settings"]["longPressMs"]["schema"] = {"type": "rule"}
        msgs = " ".join(registry.lint(bad))
        self.assertIn("gestures: schema", msgs)
        self.assertIn("lable", msgs)
        self.assertIn("longPressMs: schema is only for rule and json entries", msgs)

    def test_no_setting_needs_json(self):
        # Graphical config: every rule or json setting names the form that edits it.
        for name, e in self.reg["settings"].items():
            if e["type"] in ("rule", "json"):
                self.assertIn("schema", e, name)
                self.assertNotEqual(e["schema"]["type"], "json", name)

    def test_entries_carry_name_and_kind(self):
        e = self.reg["themeVars"]["--card-bg"]
        self.assertEqual((e["name"], e["kind"]), ("--card-bg", "themeVars"))
        e = self.reg["settings"]["albums.screenMax"]
        self.assertEqual((e["name"], e["kind"]), ("albums.screenMax", "settings"))

    def test_load_is_cached_and_reloads_on_change(self):
        self.assertIs(registry.load(), registry.load())
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        path = os.path.join(tmp, "registry.json")
        with open(registry.REGISTRY_PATH, encoding="utf-8") as f:
            raw = json.load(f)
        with open(path, "w") as f:
            json.dump(raw, f)
        self.assertIn("--bg", registry.load(path)["themeVars"])
        del raw["themeVars"]["--bg"]
        with open(path, "w") as f:
            json.dump(raw, f)
        os.utime(path, (1, 1))  # force a different mtime
        self.assertNotIn("--bg", registry.load(path)["themeVars"])

    def test_levels_and_choices_hints(self):
        s = self.reg["settings"]
        self.assertEqual(
            (s["theme"]["level"], s["theme"]["choices"]), ("advanced", "themes")
        )
        self.assertEqual(
            (s["dashboard"]["level"], s["dashboard"]["choices"]),
            ("basic", "dashboards"),
        )

    def test_new_v01_variables_present(self):
        names = set(self.reg["themeVars"])
        want = {"--surface-1", "--surface-2", "--surface-3"}
        want |= {"--elevation-1", "--elevation-2", "--elevation-3"}
        want |= {"--radius-s", "--radius-m", "--radius-l"}
        want |= {"--font-size-%s" % s for s in ("display", "title", "body", "label")}
        want |= {"--motion-fast", "--motion-medium", "--motion-slow", "--ease"}
        want |= {"--bg-image", "--bg-size", "--bg-repeat", "--bg-position"}
        want |= {"--bg-dim", "--bg-blur", "--card-style"}
        want |= {"--glass-blur", "--glass-tint", "--glass-border"}
        self.assertEqual(want - names, set())
        styles = [o["value"] for o in self.reg["themeVars"]["--card-style"]["options"]]
        self.assertEqual(styles, ["solid", "tonal", "outlined", "glass"])

    def test_clock_and_units_settings(self):
        from app import config

        for key, default, choices in (
            ("clock", "24h", ["24h", "12h"]),
            ("units", "metric", ["metric", "imperial"]),
        ):
            e = self.reg["settings"][key]
            self.assertEqual(e["type"], "select")
            self.assertEqual(e["level"], "basic")
            self.assertEqual(e["group"], "System")
            self.assertEqual(e["default"], default)
            self.assertEqual([o["value"] for o in e["options"]], choices)
            self.assertNotIn(
                "satellite", registry.roles(e)
            )  # satellites format nothing
            self.assertEqual(config.DEFAULT_SETTINGS[key], default)

    def test_unknown_clock_value_warns(self):
        from app import config

        warnings = config.settings_warnings({"clock": "13h"})
        # a known setting with a bad value, not an "unknown setting"
        self.assertTrue(
            any("clock" in w and "unknown setting" not in w for w in warnings), warnings
        )

    def test_photo_fit_settings(self):
        from app import config

        self.assertEqual(
            config.DEFAULT_SETTINGS["photos"], {"fit": "cover", "letterbox": "black"}
        )
        fit = self.reg["settings"]["photos.fit"]
        box = self.reg["settings"]["photos.letterbox"]
        for e in (fit, box):
            self.assertEqual(
                (e["group"], e["level"], e["type"]), ("Photos", "basic", "select")
            )
        self.assertEqual([o["value"] for o in fit["options"]], ["cover", "contain"])
        self.assertEqual(
            [o["value"] for o in box["options"]], ["black", "transparent", "blur"]
        )
        self.assertIn("Fit", box["help"])
        lb = self.reg["themeVars"]["--letterbox-blur"]
        self.assertEqual((lb["type"], lb["level"]), ("blur", "advanced"))

    def test_cues_entries(self):
        s = self.reg["settings"]
        want = {
            "cues.enabled": ("rule", "basic"),
            "cues.volume": ("number", "basic"),
            "cues.cooldown": ("duration", "advanced"),
            "cues.holdMax": ("duration", "advanced"),
        }
        for name, (typ, level) in want.items():
            with self.subTest(name=name):
                e = s[name]
                self.assertEqual((e["type"], e["level"]), (typ, level))
                self.assertEqual(e["group"], "Dashboards")
                self.assertTrue(e["help"])
        self.assertEqual((s["cues.volume"]["min"], s["cues.volume"]["max"]), (0, 1))
        self.assertIn("at night", s["cues.enabled"]["help"])


class CompletenessTest(unittest.TestCase):
    def setUp(self):
        self.reg = registry.load()

    def test_every_css_variable_has_an_entry(self):
        missing = {
            n: sorted(f)
            for n, f in css_vars_used().items()
            if n not in self.reg["themeVars"]
        }
        self.assertEqual(missing, {})

    def test_theme_defaults_match_base_css(self):
        root = root_defaults()
        for name, e in self.reg["themeVars"].items():
            with self.subTest(name=name):
                self.assertIn(name, root, "declare a default in base.css :root")
                self.assertEqual(e["default"], root[name])

    def test_every_default_setting_has_an_entry(self):
        missing = [
            p for p in settings_paths(DEFAULT_SETTINGS) if p not in self.reg["settings"]
        ]
        self.assertEqual(missing, [])

    def test_settings_entries_exist_and_defaults_match(self):
        for name, e in self.reg["settings"].items():
            with self.subTest(name=name):
                value = get_path(DEFAULT_SETTINGS, name)
                self.assertIsNot(value, _MISSING, "not in DEFAULT_SETTINGS")
                self.assertIn("default", e)
                self.assertEqual(e["default"], value)

    def test_only_rule_and_json_may_omit_default_in_the_file(self):
        with open(registry.REGISTRY_PATH, encoding="utf-8") as f:
            raw = json.load(f)
        for kind in ("themeVars", "settings"):
            for name, e in raw[kind].items():
                if "default" not in e:
                    self.assertEqual(kind, "settings", name)
                    self.assertIn(e["type"], ("rule", "json"), name)

    def test_gestures_default_is_filled_from_code(self):
        self.assertEqual(
            self.reg["settings"]["gestures"]["default"], DEFAULT_SETTINGS["gestures"]
        )


class VectorsTest(unittest.TestCase):
    def test_shared_vectors(self):
        with open(os.path.join(ROOT, "spec", "registry-vectors.json")) as f:
            vectors = json.load(f)["vectors"]
        self.assertGreaterEqual(len(vectors), 40)
        reg = registry.load()
        for kind, name, value, ok in vectors:
            with self.subTest(name=name, value=value):
                problem = registry.check(reg[kind][name], value)
                self.assertEqual(problem is None, ok, problem)


class ThemeVarsTest(unittest.TestCase):
    def test_defaults_are_valid(self):
        reg = registry.load()
        vars_ = {n: e["default"] for n, e in reg["themeVars"].items()}
        self.assertEqual(registry.validate_theme_vars(vars_), [])

    def test_good_values(self):
        good = {
            "--bg": "#000",
            "--fg": "rgba(1, 2, 3, 0.5)",
            "--accent": "hsl(200 50% 50% / 0.4)",
            "--card-bg": "transparent",
            "--muted": "#11223344",
            "--card-radius": "0",
            "--gap": "1.5rem",
            "--glass-blur": "40px",
            "--bg-blur": "0",
            "--bg-image": 'url("/media/a/b.jpg?size=screen")',
            "--bg-dim": "0.4",
            "--card-style": "glass",
            "--motion-fast": "0ms",
            "--motion-slow": ".5s",
            "--font": "Georgia, serif",
            "--shadow": "none",
        }
        self.assertEqual(registry.validate_theme_vars(good), [])
        self.assertEqual(
            registry.validate_theme_vars({"--bg-image": "linear-gradient(#000, #fff)"}),
            [],
        )
        self.assertEqual(registry.validate_theme_vars({"--gap": "var(--card-pad)"}), [])

    def test_bad_values_warn(self):
        cases = {
            "--bg": "#12",
            "--card-bg": "rgb 1 2 3",
            "--gap": "big",
            "--glass-blur": "41px",
            "--bg-blur": "4em",
            "--bg-dim": "2",
            "--auto-cols": "x",
            "--card-style": "fuzzy",
            "--motion-fast": "fast",
            "--bg-image": "photo.jpg",
            "--font": "",
        }
        for name, value in cases.items():
            with self.subTest(name=name):
                w = registry.validate_theme_vars({name: value})
                self.assertEqual(len(w), 1, w)
                self.assertIn(name, w[0])

    def test_unknown_var_warns_unless_the_theme_css_uses_it(self):
        w = registry.validate_theme_vars({"--card-backgrond": "#000"})
        self.assertEqual(len(w), 1)
        self.assertIn("--card-backgrond", w[0])
        css = ".card { outline: 1px solid var( --my-line) }"
        self.assertEqual(registry.validate_theme_vars({"--my-line": "#fff"}, css), [])
        # only var(--name) counts, and not a longer name that starts the same
        for css in ("var(--my-line-2)", "var(--my-lines)", "/* --my-line */"):
            with self.subTest(css=css):
                w = registry.validate_theme_vars({"--my-line": "#fff"}, css)
                self.assertEqual(len(w), 1)

    def test_non_string_values_are_left_to_config_validation(self):
        # config.validate already errors on these; don't double-report.
        self.assertEqual(registry.validate_theme_vars({"--bg": 3}), [])

    def test_example_themes_are_clean(self):
        for path in glob.glob(
            os.path.join(ROOT, "examples", "*", "config", "themes", "*.json")
        ):
            with open(path, encoding="utf-8") as f:
                theme = json.load(f)
            with self.subTest(path=path):
                self.assertEqual(
                    registry.validate_theme_vars(theme["vars"], theme.get("css", "")),
                    [],
                )


class SettingsTest(unittest.TestCase):
    def test_defaults_and_examples_are_valid(self):
        self.assertEqual(registry.validate_settings(DEFAULT_SETTINGS), [])
        for path in glob.glob(
            os.path.join(ROOT, "examples", "*", "config", "settings.json")
        ):
            with open(path, encoding="utf-8") as f:
                obj = json.load(f)
            with self.subTest(path=path):
                self.assertEqual(registry.validate_settings(obj), [])

    def test_good_values(self):
        good = {
            "longPressMs": 800,
            "swipeMinPx": 9,
            "focus": {"mode": "fullscreen"},
            "albums": {"root": "/sdcard/Pictures", "cache": None, "quality": 70},
            "screen": {"manualHold": "2h"},
            "sourceTimeout": 30,
            "discovery": {"enabled": False},
            "server": {"allowedHosts": ["k88.lan"]},
            "nodes": {"work": {"url": "http://w:8088"}},
            "theme": ["midnight", {"when": "time.hour > 7", "value": "daylight"}],
            "unknownKey": "left to settings_warnings",
        }
        self.assertEqual(registry.validate_settings(good), [])

    def test_bad_values_warn(self):
        cases = [
            ({"longPressMs": "slow"}, "longPressMs"),
            ({"longPressMs": True}, "longPressMs"),
            ({"longPressMs": 5000}, "longPressMs"),
            ({"focus": {"mode": "huge"}}, "focus.mode"),
            ({"discovery": {"enabled": "yes"}}, "discovery.enabled"),
            ({"screen": {"manualHold": "soon"}}, "screen.manualHold"),
            ({"node": {"name": 7}}, "node.name"),
            ({"nodes": []}, "nodes"),
            ({"server": {"allowedHosts": "k88.lan"}}, "server.allowedHosts"),
        ]
        for obj, name in cases:
            with self.subTest(obj=obj):
                w = registry.validate_settings(obj)
                self.assertEqual(len(w), 1, w)
                self.assertIn(name, w[0])

    def test_cues_settings(self):
        self.assertEqual(
            registry.validate_settings(
                {
                    "cues": {
                        "enabled": [True, {"when": "time.hour >= 22", "value": False}],
                        "volume": 0,
                        "cooldown": "0s",
                        "holdMax": "30m",
                    }
                }
            ),
            [],
        )
        self.assertEqual(registry.validate_settings({"cues": {"volume": 1}}), [])
        for obj, name in [
            ({"cues": {"volume": 1.5}}, "cues.volume"),
            ({"cues": {"volume": -0.1}}, "cues.volume"),
            ({"cues": {"volume": "loud"}}, "cues.volume"),
            ({"cues": {"cooldown": "soon"}}, "cues.cooldown"),
            ({"cues": {"holdMax": "forever"}}, "cues.holdMax"),
        ]:
            with self.subTest(obj=obj):
                w = registry.validate_settings(obj)
                self.assertEqual(len(w), 1, w)
                self.assertIn(name, w[0])

    def test_non_object_containers_are_skipped(self):
        # {"albums": 3}: the shape problem is settings_warnings' business.
        self.assertEqual(registry.validate_settings({"albums": 3}), [])


class StoreHookTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        self.store = Store(self.dir)

    def test_theme_put_returns_registry_warnings(self):
        out = self.store.put("themes", "t", {"vars": {"--bg": "#zz", "--fg": "#fff"}})
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("--bg", out["warnings"][0])
        self.assertEqual(
            self.store.get("themes", "t")["vars"]["--bg"], "#zz"
        )  # still written

    def test_settings_put_and_patch_return_registry_warnings(self):
        out = self.store.put_settings({"longPressMs": "x"})
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("longPressMs", out["warnings"][0])
        out = self.store.patch_settings({"focus": {"mode": "huge"}})
        self.assertEqual(len(out["warnings"]), 2)


class RegistryFailureTest(unittest.TestCase):
    def test_broken_registry_is_one_warning_not_an_error(self):
        dir_ = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, dir_)
        store = Store(dir_)
        orig = registry.REGISTRY_PATH
        registry.REGISTRY_PATH = os.path.join(dir_, "missing.json")
        self.addCleanup(setattr, registry, "REGISTRY_PATH", orig)
        with self.assertLogs("app.config", "ERROR"):
            out = store.put_settings({"longPressMs": "x"})
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("registry", out["warnings"][0])
        with self.assertLogs("app.config", "ERROR"):
            out = store.put("themes", "t", {"vars": {"--bg": "#zz"}})
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("registry", out["warnings"][0])


class ApiTest(unittest.TestCase):
    def setUp(self):
        from tests.server_helper import TestServer

        self.srv = TestServer()
        self.addCleanup(self.srv.close)

    def test_get_registry_public_and_cacheable(self):
        self.srv.app.auth.iterations = 1000
        self.srv.request("POST", "/api/auth/pin", {"pin": "2468"})
        self.srv.cookies.clear()
        status, headers, body = self.srv.request("GET", "/api/registry")
        self.assertEqual(status, 200)
        self.assertIn("max-age", headers.get("cache-control", ""))
        self.assertEqual(body["version"], 1)
        self.assertEqual(body["themeVars"]["--card-bg"]["label"], "Card background")
        self.assertEqual(
            body["settings"]["gestures"]["default"], DEFAULT_SETTINGS["gestures"]
        )


# Theme vars that no stylesheet reads with var(): the JS file that consumes each one.
JS_CONSUMED = {
    "--card-style": os.path.join("app", "ui", "js", "card.js"),
    "--todo-indent": os.path.join("app", "ui", "js", "views", "todo.js"),
}


class ReverseCompletenessTest(unittest.TestCase):
    """Every registry theme var must DO something: an entry no CSS reads is a control
    in the theme editor that changes nothing."""

    def test_every_theme_var_is_consumed(self):
        used = set()
        for path in glob.glob(os.path.join(CSS_DIR, "*.css")):
            used.update(re.findall(r"var\(\s*(--[a-zA-Z][\w-]*)", css_text(path)))
        unused = []
        for name in registry.load()["themeVars"]:
            if name in used:
                continue
            js = JS_CONSUMED.get(name)
            if js:
                with open(os.path.join(ROOT, js), encoding="utf-8") as f:
                    if "'%s'" % name in f.read():
                        continue
            unused.append(name)
        self.assertEqual(unused, [])


if __name__ == "__main__":
    unittest.main()
