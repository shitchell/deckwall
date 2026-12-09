"""Built-in theme presets (app/themes/*.json): served read-only, merged under user
themes in /api/config, 409 on PUT/DELETE of a built-in id."""

import glob
import json
import os
import re
import shutil
import tempfile
import unittest

from app import config, registry
from app.config import Store

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PRESETS = ("midnight", "daylight", "glass", "contrast")


class PresetFilesTest(unittest.TestCase):
    def test_four_presets_ship(self):
        names = sorted(
            os.path.basename(p)[:-5]
            for p in glob.glob(os.path.join(config.THEMES_DIR, "*.json"))
        )
        self.assertEqual(names, sorted(PRESETS))

    def test_presets_are_valid_and_registry_clean(self):
        for id, theme in config.builtin_themes().items():
            with self.subTest(id=id):
                self.assertEqual(config.validate("themes", theme), [])
                self.assertEqual(
                    registry.validate_theme_vars(theme["vars"], theme.get("css", "")),
                    [],
                )
                self.assertEqual(theme["id"], id)
                self.assertIs(theme["builtin"], True)
                self.assertTrue(theme["label"])
                self.assertEqual(
                    sorted(theme["preview"]), ["accent", "bg", "card"], "preview keys"
                )

    def test_glass_preset_uses_glass_cards_over_an_image(self):
        v = config.builtin_themes()["glass"]["vars"]
        self.assertEqual(v["--card-style"], "glass")
        self.assertNotEqual(v.get("--bg-image", "none"), "none")

    def test_preset_gradients_avoid_the_three_stop_gpu_bug(self):
        # On the K88 (Adreno 405, WebView 106) every gradient Skia sees with exactly
        # 3 stops paints its first interval flat in the middle stop's colour, so
        # "#f08a5d 0, transparent 45%" (Blink pads it to 3 stops) shows nothing.
        # Presets give such layers a 4th stop (an exact premultiplied midpoint).
        for id, theme in config.builtin_themes().items():
            for name, value in theme["vars"].items():
                for g in _gradients(value):
                    with self.subTest(theme=id, var=name, gradient=g):
                        self.assertNotEqual(_skia_stop_count(g), 3)

    def test_builtin_themes_returns_fresh_copies(self):
        a = config.builtin_themes()
        a["glass"]["vars"]["--bg"] = "#f00"
        self.assertNotEqual(config.builtin_themes()["glass"]["vars"]["--bg"], "#f00")


def _split_top(s, sep):
    """Split s on sep at paren depth 0."""
    out, depth, cur = [], 0, ""
    for ch in s:
        depth += ch == "("
        depth -= ch == ")"
        if ch == sep and depth == 0:
            out.append(cur.strip())
            cur = ""
        else:
            cur += ch
    out.append(cur.strip())
    return [x for x in out if x]


def _gradients(value):
    """The argument lists of every *-gradient(...) in a CSS value."""
    found, i = [], 0
    while True:
        i = value.find("gradient(", i)
        if i < 0:
            return found
        start = j = i + len("gradient(")
        depth = 1
        while depth:
            depth += {"(": 1, ")": -1}.get(value[j], 0)
            j += 1
        found.append(value[start : j - 1])
        i = j


GEOMETRY = re.compile(
    r"^(to |at |from |circle|ellipse|closest|farthest|[-\d.]+(deg|turn|g?rad)\b)"
)


def _skia_stop_count(args):
    """Stops Blink hands to Skia: explicit stops, plus one at each end when the
    first stop is not at 0 or the last is not at 100%."""
    parts = _split_top(args, ",")
    if GEOMETRY.match(parts[0]):
        parts = parts[1:]
    stops = []
    for p in parts:
        tokens = _split_top(p, " ")
        if len(tokens) == 1 and re.match(r"^[-\d.]", tokens[0]):
            continue  # colour hint
        stops.extend(tokens[1:] or [None])
    n = len(stops)
    if stops[0] not in (None, "0", "0%", "0px"):
        n += 1
    if stops[-1] not in (None, "100%"):
        n += 1
    return n


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        self.store = Store(self.dir)

    def test_all_merges_builtins_under_user_themes(self):
        self.store.put("themes", "mine", {"vars": {"--bg": "#000"}})
        themes = self.store.all()["themes"]
        self.assertEqual(set(themes), set(PRESETS) | {"mine"})
        self.assertIs(themes["glass"]["builtin"], True)
        self.assertNotIn("builtin", themes["mine"])

    def test_get_falls_back_to_the_builtin(self):
        self.assertIs(self.store.get("themes", "contrast")["builtin"], True)
        self.assertIsNone(self.store.get("themes", "nope"))

    def test_put_and_delete_of_a_builtin_are_refused(self):
        with self.assertRaises(config.ReadOnlyError):
            self.store.put("themes", "glass", {"vars": {}})
        with self.assertRaises(config.ReadOnlyError):
            self.store.delete("themes", "glass")
        self.assertEqual(self.store.backups(), [])

    def write_user(self, id, obj):
        path = os.path.join(self.dir, "config", "themes")
        os.makedirs(path, exist_ok=True)
        with open(os.path.join(path, id + ".json"), "w") as f:
            json.dump(obj, f)

    def test_a_user_file_with_a_builtin_id_overlays_it(self):
        # v0 installs carry themes/daylight.json: it overlays the preset, so the
        # preset's newer variables still apply and the user's values win.
        self.write_user(
            "glass",
            {"id": "glass", "label": "Mine", "vars": {"--bg": "#123456"}, "css": "b{}"},
        )
        preset = config.builtin_themes()["glass"]
        for t in (
            self.store.all()["themes"]["glass"],
            self.store.get("themes", "glass"),
        ):
            self.assertIs(t["builtin"], False)
            self.assertEqual(t["base"], "glass")
            self.assertEqual(t["label"], "Mine")
            self.assertEqual(t["preview"], preset["preview"])
            self.assertEqual(t["vars"]["--bg"], "#123456")
            self.assertEqual(t["vars"]["--card-style"], "glass")
            self.assertTrue(t["css"].endswith("b{}"))
            # The bare preset carries the preview too, so an editor can tell an
            # unchanged picker tile from the user's own.
            self.assertEqual(
                t["preset"],
                {
                    "label": preset["label"],
                    "vars": preset["vars"],
                    "preview": preset["preview"],
                },
            )

    def test_overlay_css_appends_after_the_presets(self):
        self.write_user("glass", {"vars": {}, "css": "user{}"})
        orig = config.builtin_themes

        def with_css():
            out = orig()
            out["glass"]["css"] = "preset{}"
            return out

        config.builtin_themes = with_css
        self.addCleanup(setattr, config, "builtin_themes", orig)
        self.assertEqual(self.store.get("themes", "glass")["css"], "preset{}\nuser{}")

    def test_an_overlay_stays_editable_and_deleting_it_restores_the_preset(self):
        self.write_user("midnight", {"vars": {"--bg": "#123456"}})
        out = self.store.put(
            "themes",
            "midnight",
            {"vars": {"--bg": "#000"}, "builtin": False, "base": "x"},
        )
        self.assertNotIn("builtin", out["obj"])
        self.assertNotIn("base", out["obj"])
        out = self.store.put("themes", "midnight", {"vars": {}, "preset": {"vars": {}}})
        self.assertNotIn("preset", out["obj"])
        with open(os.path.join(self.dir, "config", "themes", "midnight.json")) as f:
            self.assertNotIn("preset", json.load(f))  # not stored
        self.store.delete("themes", "midnight")
        self.assertIs(self.store.get("themes", "midnight")["builtin"], True)

    def test_builtin_flag_is_not_stored_on_user_themes(self):
        out = self.store.put("themes", "copy", {"vars": {}, "builtin": True})
        self.assertNotIn("builtin", out["obj"])
        self.assertNotIn("builtin", self.store.get("themes", "copy"))


class ApiTest(unittest.TestCase):
    def setUp(self):
        from tests.server_helper import TestServer

        self.srv = TestServer()
        self.addCleanup(self.srv.close)

    def test_config_lists_builtins(self):
        status, _, body = self.srv.request("GET", "/api/config")
        self.assertEqual(status, 200)
        self.assertIs(body["themes"]["daylight"]["builtin"], True)
        status, _, body = self.srv.request("GET", "/api/config/themes/glass")
        self.assertEqual((status, body["builtin"]), (200, True))

    def test_deleting_an_overlay_sends_the_preset_back_over_sse(self):
        # a v0-style user file overlaying the daylight preset
        tdir = os.path.join(self.srv.data_dir, "config", "themes")
        os.makedirs(tdir, exist_ok=True)
        with open(os.path.join(tdir, "daylight.json"), "w") as f:
            json.dump({"id": "daylight", "vars": {"--bg": "#fff"}}, f)
        self.srv.request("PUT", "/api/config/themes/mine", {"vars": {}})

        def trigger(_events):
            self.srv.request("DELETE", "/api/config/themes/daylight")
            self.srv.request("POST", "/api/config/undo")  # restores the overlay
            self.srv.request("POST", "/api/config/undo")  # undoes the put of mine

        events = self.srv.sse("/api/live", count=4, after=trigger)
        cfg = [e["data"] for e in events[1:] if e["event"] == "config"]
        got = [(c["id"], c["op"], c.get("obj", {}).get("builtin")) for c in cfg]
        self.assertEqual(
            got,
            [
                ("daylight", "put", True),  # the delete, sent as the preset
                ("daylight", "put", False),  # undo: the overlay again
                ("mine", "delete", None),  # an ordinary delete stays a delete
            ],
        )

    def test_put_and_delete_builtin_409(self):
        status, _, body = self.srv.request(
            "PUT", "/api/config/themes/glass", {"vars": {"--bg": "#000"}}
        )
        self.assertEqual(status, 409)
        self.assertIn("built-in", json.dumps(body))
        status, _, _ = self.srv.request("DELETE", "/api/config/themes/glass")
        self.assertEqual(status, 409)
        status, _, _ = self.srv.request(
            "PUT", "/api/config/themes/glass-copy", {"vars": {"--card-style": "glass"}}
        )
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()
