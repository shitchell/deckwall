"""Config schemas (spec/schemas/*.json, app/schemas.py): every file parses and uses
only known types; the checker catches bad nodes; GET /api/schemas serves them."""

import glob
import json
import os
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
        self.assertEqual(v["command"]["fields"]["cmd"]["type"], "template")
        self.assertEqual(v["file"]["fields"]["path"]["type"], "template")
        self.assertEqual(v["merge"]["fields"]["sort"]["type"], "sort")
        self.assertEqual(src["fields"]["actions"]["value"]["type"], "sourceAction")
        self.assertEqual(src["fields"]["every"]["of"]["type"], "duration")
        self.assertNotIn('"todo"', json.dumps(src))


class CheckerTest(unittest.TestCase):
    def problems(self, schema):
        return schemas.check(schema)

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


if __name__ == "__main__":
    unittest.main()
