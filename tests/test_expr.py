import json
import os
import unittest

from app import expr
from app.expr import ExprError

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_vectors(name):
    with open(os.path.join(ROOT, "spec", name), encoding="utf-8") as f:
        return json.load(f)


def strict_equal(a, b):
    """Equality under the spec's `==` semantics: bools are never numbers."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(strict_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(strict_equal(a[k], b[k]) for k in a)
    return type(a) is type(b) and a == b


class ExprVectorTest(unittest.TestCase):
    vectors = load_vectors("expr-vectors.json")

    def test_vector_count(self):
        self.assertGreaterEqual(len(self.vectors), 80)

    def test_vectors(self):
        for i, v in enumerate(self.vectors):
            with self.subTest(i=i, expr=v["expr"], note=v.get("note")):
                ctx = v.get("ctx", {})
                if v.get("error"):
                    with self.assertRaises(ExprError):
                        expr.evaluate(v["expr"], ctx)
                    # trailing space: matches("") is True by contract, and
                    # each distinct `when` is logged only once.
                    with self.assertLogs("app.expr", "WARNING"):
                        self.assertIs(expr.matches(v["expr"] + " ", ctx), False)
                else:
                    got = expr.evaluate(v["expr"], ctx)
                    self.assertTrue(
                        strict_equal(got, v["result"]),
                        "got %r, want %r" % (got, v["result"]),
                    )
                    self.assertIs(
                        expr.matches(v["expr"], ctx), expr.truthy(v["result"])
                    )


class ExprApiTest(unittest.TestCase):
    def test_matches_empty_is_true(self):
        self.assertIs(expr.matches(None, {}), True)
        self.assertIs(expr.matches("", {}), True)

    def test_matches_non_string_is_false(self):
        with self.assertLogs("app.expr", "WARNING"):
            self.assertIs(expr.matches(True, {}), False)

    def test_matches_logs_once_per_expression(self):
        src = "bad =="
        with self.assertLogs("app.expr", "WARNING") as cm:
            for _ in range(3):
                self.assertIs(expr.matches(src, {}), False)
            expr.matches("also bad ==", {})
        self.assertEqual(len(cm.records), 2)

    def test_matches_logs_regex_error_once(self):
        with self.assertLogs("app.expr", "WARNING") as cm:
            for _ in range(3):
                self.assertIs(expr.matches("s =~ '(+'", {"s": "x"}), False)
        self.assertEqual(len(cm.records), 1)

    def test_parse_error_has_position(self):
        with self.assertRaises(ExprError) as cm:
            expr.parse("a == @")
        self.assertEqual(cm.exception.pos, 5)
        self.assertIsInstance(cm.exception.message, str)

    def test_non_string_raises_expr_error(self):
        for bad in (None, 1, ["a"], {"a": 1}):
            with self.assertRaises(ExprError):
                expr.parse(bad)
            with self.assertRaises(ExprError):
                expr.evaluate(bad, {})

    def test_matches_never_raises(self):
        class Unprintable:
            def __repr__(self):
                raise RuntimeError("no repr")

        self.assertIs(expr.matches(Unprintable(), {}), False)

    def test_regex_compiled_at_parse_time_with_ascii(self):
        import re

        node = expr.parse("s =~ '(?i)^HE$'")
        rx = node[3][1]
        self.assertTrue(rx.flags & re.ASCII and rx.flags & re.IGNORECASE)
        self.assertEqual(rx.pattern, "^HE\\Z")

    def test_parse_is_cached(self):
        self.assertIs(expr.parse("a.b == 1"), expr.parse("a.b == 1"))

    def test_evaluate_accepts_node(self):
        node = expr.parse("n > 1")
        self.assertIs(expr.evaluate(node, {"n": 2}), True)
        self.assertIs(expr.evaluate(node, {"n": 0}), False)

    def test_evaluate_none_ctx(self):
        self.assertIsNone(expr.evaluate("a.b", None))

    def test_truthy(self):
        for v in (None, False, 0, 0.0, "", [], {}):
            self.assertIs(expr.truthy(v), False, repr(v))
        for v in (True, 1, -1, 0.1, "0", [0], {"a": None}):
            self.assertIs(expr.truthy(v), True, repr(v))

    def test_paths_ignore_object_attributes(self):
        class Obj:
            x = 1

        self.assertIsNone(expr.evaluate("o.x", {"o": Obj()}))


if __name__ == "__main__":
    unittest.main()
