"""Config schemas (spec/schemas/*.json, app/schemas.py): every file parses and uses
only known types; the checker catches bad nodes; GET /api/schemas serves them."""

import glob
import json
import os
import re
import shutil
import tempfile
import unittest

from app import schemas
from tests.server_helper import TestServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA_DIR = os.path.join(ROOT, "spec", "schemas")


def walk(node, path="$"):
    """Yield (path, node) for every schema node."""
    yield path, node
    if not isinstance(node, dict):
        return
    for key in ("fields",):
        for k, sub in (node.get(key) or {}).items():
            yield from walk(sub, "%s.%s" % (path, k))
    for key in ("item", "value", "of"):
        if isinstance(node.get(key), dict):
            yield from walk(node[key], "%s<%s>" % (path, key))
    for k, var in (node.get("variants") or {}).items():
        for f, sub in (var.get("fields") or {}).items():
            yield from walk(sub, "%s{%s}.%s" % (path, k, f))
    for k, sub in (node.get("defs") or {}).items():
        yield from walk(sub, "%s$defs.%s" % (path, k))


class SchemaFilesTest(unittest.TestCase):
    def test_every_file_parses_and_passes_the_checker(self):
        files = sorted(glob.glob(os.path.join(SCHEMA_DIR, "*.json")))
        self.assertTrue(files, "no schema files")
        for path in files:
            with open(path, encoding="utf-8") as f:
                schema = json.load(f)
            self.assertEqual(schemas.check(schema), [], path)

    def test_only_known_types(self):
        loaded = schemas.load()
        self.assertIn("sources", loaded)
        for kind, schema in loaded.items():
            for path, node in walk(schema):
                self.assertIn(node.get("type"), schemas.TYPES, "%s %s" % (kind, path))

    def test_sources_cover_every_kind_and_common_field(self):
        from app.config import SOURCE_KINDS

        src = schemas.load()["sources"]
        self.assertEqual(src["by"], "kind")
        self.assertEqual(sorted(src["variants"]), sorted(SOURCE_KINDS))
        for key in ("every", "timeout", "pick", "node", "actions"):
            self.assertIn(key, src["fields"])
        self.assertEqual(src["fields"]["every"]["type"], "rule")
        self.assertEqual(src["fields"]["timeout"]["type"], "duration")
        self.assertEqual(src["fields"]["node"]["type"], "node")

    def test_sources_use_the_shared_editors(self):
        src = schemas.load()["sources"]
        v = src["variants"]
        self.assertEqual(
            v["http"]["fields"]["request"]["fields"]["url"]["type"], "template"
        )
        headers = v["http"]["fields"]["request"]["fields"]["headers"]
        self.assertEqual(headers["value"]["type"], "template")
        self.assertEqual(v["command"]["fields"]["cmd"]["type"], "textOrList")
        self.assertEqual(v["file"]["fields"]["path"]["type"], "template")
        self.assertEqual(v["merge"]["fields"]["sort"]["type"], "sort")
        self.assertEqual(src["fields"]["actions"]["value"]["type"], "sourceAction")
        self.assertEqual(src["fields"]["every"]["of"]["type"], "duration")
        for path, node in walk(src):  # no placeholder "todo" keys left in a node
            self.assertNotIn("todo", node, path)

    def test_todo_variant(self):
        src = schemas.load()["sources"]
        todo = src["variants"]["todo"]["fields"]
        self.assertEqual(todo["from"]["type"], "list")
        self.assertEqual(todo["from"]["item"]["type"], "string")
        self.assertEqual(todo["addTo"]["type"], "string")
        self.assertTrue(todo["from"].get("help"))
        self.assertTrue(todo["addTo"].get("help"))
        # A todo source can't have node or actions (app/config.py _validate_todo).
        self.assertIn("todo", src["fields"]["node"]["showIf"])
        self.assertIn("todo", src["fields"]["actions"]["showIf"])


class CardsSchemaTest(unittest.TestCase):
    """spec/schemas/cards.json: every view has an options form, and the round-trip
    fixtures (tests/fixtures/cards.json) are valid cards. The form-side checks (every
    option a view reads has a field; fixtures round-trip) are in tests/js/cardform.test.mjs.
    """

    def setUp(self):
        self.cards = schemas.load()["cards"]

    def test_every_view_has_an_options_def(self):
        with open(os.path.join(ROOT, "app", "ui", "js", "views", "index.js")) as f:
            src = f.read()
        names = re.search(r"export const views = \{([^}]*)\}", src).group(1)
        views = sorted(n.strip() for n in names.split(",") if n.strip())
        self.assertEqual(
            sorted(o["value"] for o in self.cards["fields"]["view"]["options"]), views
        )
        for v in views:
            self.assertIn("options." + v, self.cards["defs"])
        self.assertEqual(
            self.cards["fields"]["options"],
            {"type": "ref", "ref": "options.{view}", "label": "Options"},
        )

    def test_common_fields_use_the_shared_editors(self):
        f = self.cards["fields"]
        self.assertEqual(f["title"]["type"], "template")
        self.assertEqual(f["source"]["type"], "source")
        self.assertEqual(f["visible"]["type"], "rule")
        self.assertEqual(f["showTitle"]["type"], "rule")
        self.assertEqual(f["showTitle"]["of"], {"type": "bool", "default": True})
        self.assertEqual(f["focused"]["fields"]["showTitle"]["type"], "rule")
        self.assertEqual(f["on"]["type"], "gesture")
        self.assertEqual(f["cues"]["type"], "cues")
        self.assertEqual(f["focused"]["type"], "overlay")
        self.assertEqual(self.cards["defs"]["style"]["type"], "mergeRule")
        from app.config import FOCUSED_KEYS, FOCUS_MODES

        self.assertEqual(sorted(f["focused"]["fields"]), sorted(FOCUSED_KEYS))
        self.assertEqual([o["value"] for o in f["focus"]["options"]], list(FOCUS_MODES))
        col = self.cards["defs"]["column"]
        self.assertEqual(col["shorthand"], "key")
        self.assertEqual(col["fields"]["do"]["type"], "action")
        self.assertEqual(col["fields"]["drop"]["type"], "boolOrNumber")

    def test_fixtures_are_valid_cards(self):
        from app.config import validate

        with open(os.path.join(ROOT, "tests", "fixtures", "cards.json")) as f:
            cards = json.load(f)["cards"]
        self.assertGreaterEqual(len(cards), 30)
        for card in cards:
            self.assertEqual(validate("cards", card), [], card["id"])


def fixtures(kind):
    with open(os.path.join(ROOT, "tests", "fixtures", kind + ".json")) as f:
        return json.load(f)[kind]


class KindSchemasTest(unittest.TestCase):
    """Phase 4: dashboards, menus, webhooks and themes have a schema whose fields cover
    what app/config.py checks, and the round-trip fixtures (tests/fixtures/<kind>.json)
    are valid objects of that kind. The form side is tests/js/kindforms.test.mjs."""

    def setUp(self):
        self.all = schemas.load()

    def test_every_config_kind_has_a_schema(self):
        from app.config import KINDS

        for kind in KINDS:
            if kind != "settings":
                self.assertIn(kind, self.all, kind)

    def test_fixtures_are_valid(self):
        from app.config import validate

        for kind in ("dashboards", "menus", "webhooks", "themes"):
            objs = fixtures(kind)
            self.assertGreaterEqual(len(objs), 5, kind)
            for obj in objs:
                self.assertEqual(validate(kind, obj), [], "%s %s" % (kind, obj["id"]))

    def test_dashboards(self):
        f = self.all["dashboards"]["fields"]
        self.assertEqual(f["theme"]["type"], "theme")
        self.assertEqual(f["bare"]["type"], "bool")
        self.assertEqual(f["cards"]["type"], "list")
        self.assertEqual(f["cards"]["item"]["type"], "card")
        self.assertEqual(f["layouts"]["type"], "layouts")

    def test_menus(self):
        item = self.all["menus"]["fields"]["items"]["item"]
        self.assertEqual(item["fields"]["do"]["type"], "action")
        self.assertEqual(item["fields"]["when"]["type"], "expr")
        self.assertEqual(item["fields"]["label"]["type"], "template")
        frm = item["fields"]["from"]
        self.assertTrue(frm["optional"])
        self.assertEqual(sorted(frm["fields"]), ["action", "args"])

    def test_webhooks(self):
        f = self.all["webhooks"]["fields"]
        self.assertEqual(f["url"]["type"], "template")
        self.assertEqual(f["when"]["type"], "expr")
        self.assertEqual(f["body"]["type"], "textOrJson")
        self.assertEqual(f["headers"]["value"]["type"], "template")
        self.assertEqual(f["enabled"]["default"], True)

    def test_themes(self):
        f = self.all["themes"]["fields"]
        self.assertEqual(f["vars"]["type"], "themeVars")
        self.assertEqual(f["css"]["type"], "code")
        self.assertEqual(sorted(f["preview"]["fields"]), ["accent", "bg", "card"])
        for k in (
            "builtin",
            "base",
            "preset",
        ):  # served keys the server strips on a write
            self.assertTrue(f[k]["hidden"], k)

    def test_widget_types_match_the_renderer(self):
        # The JS twin lists (editors.js WIDGET_TYPES, cardeditor.js CARD_WIDGET_TYPES).
        def js_list(path, name):
            with open(os.path.join(ROOT, path)) as f:
                src = f.read()
            body = re.search(r"export const %s = \[([^\]]*)\]" % name, src).group(1)
            return tuple(re.findall(r"'([^']+)'", body))

        # "rule" is a registry leaf type too, so app/schemas.py lists it with the leaves.
        js_widgets = js_list("app/ui/js/editors.js", "WIDGET_TYPES")
        self.assertEqual(
            tuple(t for t in js_widgets if t != "rule"), schemas.WIDGET_TYPES
        )
        self.assertEqual(
            js_list("app/ui/js/cardeditor.js", "CARD_WIDGET_TYPES"),
            schemas.CARD_WIDGET_TYPES,
        )


class CheckerTest(unittest.TestCase):
    def problems(self, schema):
        return schemas.check(schema)

    def test_phase4_keys(self):
        obj = lambda **k: dict({"type": "object", "fields": {}}, **k)
        self.assertEqual(self.problems(obj(optional=True, addLabel="Add it")), [])
        self.assertIn(
            "optional must be true or false",
            " ".join(self.problems(obj(optional="yes"))),
        )
        ok_map = {
            "type": "map",
            "value": {"type": "string"},
            "keyOptions": [{"value": "a", "label": "A"}],
        }
        self.assertEqual(self.problems(ok_map), [])
        bad_map = dict(ok_map, keyOptions=["a"])
        self.assertIn("keyOptions", " ".join(self.problems(bad_map)))
        ex = {"type": "expr", "now": False, "snippets": [["a == 1", "A is one"]]}
        self.assertEqual(self.problems(ex), [])
        self.assertIn("snippets", " ".join(self.problems(dict(ex, snippets=["a"]))))
        self.assertIn(
            "now must be true or false", " ".join(self.problems(dict(ex, now=0)))
        )
        for t in ("layouts", "themeVars", "textOrJson"):
            self.assertEqual(self.problems({"type": t, "label": "x"}), [], t)

    def test_good_nodes(self):
        self.assertEqual(
            self.problems(
                {
                    "type": "object",
                    "fields": {
                        "a": {"type": "string", "showIf": "b == 1"},
                        "b": {"type": "number", "level": "advanced"},
                        "c": {
                            "type": "select",
                            "options": [{"value": "x", "label": "X"}],
                        },
                        "d": {"type": "list", "item": {"type": "node"}},
                        "e": {"type": "map", "value": {"type": "json"}},
                        "f": {"type": "rule", "of": {"type": "duration"}},
                        "g": {"type": "rule", "of": {"type": "theme"}},
                        "h": {"type": "expr"},
                        "i": {"type": "template", "placeholder": "{{x}}"},
                        "j": {"type": "mergeRule"},
                        "k": {"type": "action"},
                        "l": {"type": "gesture"},
                        "m": {"type": "icon"},
                        "n": {"type": "sort"},
                        "o": {"type": "sourceAction"},
                        "p": {"type": "dashboard"},
                        "q": {"type": "card"},
                        "r": {"type": "menu"},
                        "s": {"type": "code"},
                    },
                }
            ),
            [],
        )

    def test_bad_nodes(self):
        cases = [
            ({"type": "nope"}, "unknown type"),
            ({"label": "x"}, "unknown type"),
            ({"type": "object"}, "fields"),
            ({"type": "list"}, "item"),
            ({"type": "map"}, "value"),
            ({"type": "oneOf", "variants": {}}, "by"),
            ({"type": "oneOf", "by": "kind"}, "variants"),
            ({"type": "select"}, "options"),
            ({"type": "select", "options": ["a"]}, "options"),
            ({"type": "string", "level": "expert"}, "level"),
            ({"type": "string", "showIf": "a =="}, "showIf"),
            ({"type": "string", "todo": "later"}, "todo"),
            ({"type": "rule", "of": {"type": "object", "fields": {}}}, "of"),
            ({"type": "pluginOptions"}, "plugin"),
            (
                {"type": "object", "fields": {"a": {"type": "list", "item": {}}}},
                "$.a<item>",
            ),
            (
                {
                    "type": "oneOf",
                    "by": "kind",
                    "variants": {"x": {"fields": {"y": {"type": "bad"}}}},
                },
                "${x}.y",
            ),
        ]
        for schema, want in cases:
            got = self.problems(schema)
            self.assertTrue(got, schema)
            self.assertIn(want, "; ".join(got), schema)

    def test_strict_keys_and_cross_checks(self):
        obj = lambda **f: {"type": "object", "fields": f}
        cases = [
            (
                {
                    "type": "oneOf",
                    "by": "kind",
                    "variants": {"x": {"feilds": {"a": {"type": "string"}}}},
                },
                "${x}: unknown key 'feilds'",
            ),
            (
                {"type": "oneOf", "by": "kind", "variants": {"x": {"label": "X"}}},
                "${x}: a variant needs fields",
            ),
            (obj(a={"type": "string", "showif": "b"}), "$.a: unknown key 'showif'"),
            (obj(a={"type": "string", "lable": "A"}), "$.a: unknown key 'lable'"),
            (obj(a={"type": "string", "requried": True}), "unknown key 'requried'"),
            (obj(a={"type": "number", "options": []}), "unknown key 'options'"),
            ({"type": "object", "fields": {}, "item": {}}, "unknown key 'item'"),
            (
                obj(
                    a={
                        "type": "select",
                        "default": "z",
                        "options": [{"value": "x", "label": "X"}],
                    }
                ),
                "default 'z' is not one of its options",
            ),
            (obj(o={"type": "pluginOptions", "plugin": "plugn"}), "no sibling 'plugn'"),
            (obj(a={"type": "string", "showIf": "knd == 'x'"}), "unknown key 'knd'"),
        ]
        for schema, want in cases:
            got = "; ".join(self.problems(schema))
            self.assertIn(want, got, schema)
        # showIf may name any key of the object: in a oneOf, the discriminator, the
        # common fields and every variant's fields
        good = {
            "type": "oneOf",
            "by": "kind",
            "variants": {
                "a": {"fields": {"x": {"type": "string", "showIf": "y"}}},
                "b": {"fields": {"y": {"type": "bool"}}},
            },
            "fields": {
                "z": {"type": "string", "showIf": "kind != 'a' && x"},
                "p": {"type": "plugin"},
                "o": {"type": "pluginOptions", "plugin": "p"},
            },
        }
        self.assertEqual(self.problems(good), [])

    def test_load_reads_a_dir_and_skips_non_json(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        with open(os.path.join(d, "cards.json"), "w") as f:
            json.dump({"type": "object", "fields": {}}, f)
        with open(os.path.join(d, "README.md"), "w") as f:
            f.write("# not a schema")
        self.assertEqual(schemas.load(d), {"cards": {"type": "object", "fields": {}}})


class SchemasApiTest(unittest.TestCase):
    def test_get_schemas_is_public_and_cached(self):
        srv = TestServer()
        self.addCleanup(srv.close)
        status, headers, body = srv.request("GET", "/api/schemas")
        self.assertEqual(status, 200)
        self.assertEqual(body, schemas.load())
        self.assertIn("max-age", headers.get("cache-control", ""))

    def test_get_schemas_needs_no_session_under_a_pin(self):
        srv = TestServer()
        self.addCleanup(srv.close)
        self.assertEqual(srv.request("POST", "/api/auth/pin", {"pin": "1234"})[0], 200)
        srv.cookies.clear()
        self.assertEqual(srv.request("GET", "/api/schemas")[0], 200)
        self.assertEqual(srv.request("GET", "/api/registry")[0], 200)


class Phase3CheckerTest(unittest.TestCase):
    """The keys and types the card schema added: ref/defs, shorthand, readOnly, blank,
    multiline, boolOrNumber, cues and overlay (twin: tests/js/schemaform.test.mjs)."""

    def test_good(self):
        schema = {
            "type": "object",
            "fields": {
                "v": {"type": "string", "readOnly": True, "blank": True},
                "o": {"type": "ref", "ref": "opt.{v}", "refRoot": True},
                "d": {"type": "ref", "ref": "d"},
                "c": {
                    "type": "object",
                    "shorthand": "k",
                    "fields": {"k": {"type": "string"}},
                },
                "t": {"type": "template", "multiline": True},
                "b": {"type": "boolOrNumber", "numberLabel": "N", "min": 1},
                "q": {"type": "cues"},
                "f": {"type": "overlay", "fields": {"x": {"type": "string"}}},
            },
            "defs": {"d": {"type": "string"}},
        }
        self.assertEqual(schemas.check(schema), [])

    def test_bad(self):
        obj = lambda fields, **extra: dict(type="object", fields=fields, **extra)
        cases = [
            (obj({"a": {"type": "ref", "ref": "nope"}}, defs={}), "no def 'nope'"),
            (obj({"a": {"type": "ref", "ref": "x.{vew}"}}), "unknown key 'vew'"),
            (obj({"a": {"type": "ref"}}), "ref needs ref"),
            (obj({"a": {"type": "string"}}, shorthand="b"), "no field 'b'"),
            (
                obj({"a": {"type": "object", "fields": {}, "defs": {}}}),
                "unknown key 'defs'",
            ),
            (obj({}, defs={"d": {"type": "bad"}}), "$defs.d: unknown type"),
            (obj({"a": {"type": "number", "blank": True}}), "unknown key 'blank'"),
            ({"type": "overlay"}, "overlay needs fields"),
        ]
        for schema, want in cases:
            self.assertIn(want, "; ".join(schemas.check(schema)), schema)

    def test_review_cycles_and_flag_types(self):
        obj = lambda fields, **extra: dict(type="object", fields=fields, **extra)
        cases = [
            (
                obj(
                    {"a": {"type": "ref", "ref": "a"}},
                    defs={"a": {"type": "ref", "ref": "a"}},
                ),
                "ref cycle: a -> a",
            ),
            (
                obj(
                    {"n": {"type": "ref", "ref": "node"}},
                    defs={"node": obj({"c": {"type": "ref", "ref": "node"}})},
                ),
                "ref cycle: node -> node",
            ),
            (
                obj(
                    {"a": {"type": "ref", "ref": "x", "refRoot": "yes"}},
                    defs={"x": {"type": "string"}},
                ),
                "refRoot must be true or false",
            ),
            (
                obj({"a": {"type": "string", "readOnly": 1}}),
                "readOnly must be true or false",
            ),
            (
                obj({"a": {"type": "string", "blank": "y"}}),
                "blank must be true or false",
            ),
            (
                obj({"a": {"type": "template", "multiline": 0}}),
                "multiline must be true or false",
            ),
            (obj({"a": {"type": "string", "readOnlyIf": "b =="}}), "readOnlyIf"),
            (
                obj({"a": {"type": "string", "readOnlyIf": "zz"}}),
                "readOnlyIf names unknown key 'zz'",
            ),
        ]
        for schema, want in cases:
            self.assertIn(want, "; ".join(schemas.check(schema)), schema)
        tree = obj(
            {"t": {"type": "ref", "ref": "tree"}},
            defs={
                "tree": obj(
                    {"kids": {"type": "list", "item": {"type": "ref", "ref": "tree"}}}
                )
            },
        )
        self.assertEqual(schemas.check(tree), [])


if __name__ == "__main__":
    unittest.main()
