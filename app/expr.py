"""`when` expressions: a small, safe condition language (spec: spec/expr.md).

A hand-written tokenizer and recursive-descent parser; nothing is ever eval'ed.
The JS twin is app/ui/js/expr.js; both pass spec/expr-vectors.json.
"""

import functools
import logging
import re

log = logging.getLogger(__name__)

MAX_DEPTH = 64
_KEYWORDS = {"true": True, "false": False, "null": None}
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_-]*")
_NUMBER = re.compile(r"-?[0-9]+(?:\.[0-9]+)?")
_OPS = ("..", "==", "!=", "<=", ">=", "=~", "!~", "&&", "||", "<", ">", "!")
_PUNCT = "()[],."
_ESCAPES = {"\\": "\\", "'": "'", '"': '"', "n": "\n"}
_CMP_OPS = ("==", "!=", "<", "<=", ">", ">=", "=~", "!~")


class ExprError(Exception):
    def __init__(self, message, pos=0):
        super().__init__("%s (at %d)" % (message, pos))
        self.message = message
        self.pos = pos


class Node(tuple):
    """An AST node: (kind, *fields). Kinds: lit, path, list, not, and, or, cmp, range, re."""

    __slots__ = ()

    def __new__(cls, *items):
        return super().__new__(cls, items)


# --- tokenizer ---------------------------------------------------------------


def _tokenize(src):
    """Return a list of (kind, value, pos); kind in num, str, ident, op, end."""
    toks = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if c in " \t\r\n":
            i += 1
            continue
        m = _NUMBER.match(src, i)
        if m:
            text = m.group()
            if m.end() < n and (src[m.end()].isalnum() or src[m.end()] == "_"):
                raise ExprError("invalid number", i)
            toks.append(("num", float(text) if "." in text else int(text), i))
            i = m.end()
            continue
        if c in "'\"":
            i = _read_string(src, i, toks)
            continue
        m = _IDENT.match(src, i)
        if m:
            toks.append(("ident", m.group(), i))
            i = m.end()
            continue
        for op in _OPS:
            if src.startswith(op, i):
                toks.append(("op", op, i))
                i += len(op)
                break
        else:
            if c in _PUNCT:
                toks.append(("op", c, i))
                i += 1
            else:
                raise ExprError("unexpected character %r" % c, i)
    toks.append(("end", None, n))
    return toks


def _read_string(src, start, toks):
    quote = src[start]
    out = []
    i = start + 1
    while i < len(src):
        c = src[i]
        if c == quote:
            toks.append(("str", "".join(out), start))
            return i + 1
        if c == "\\":
            if i + 1 >= len(src) or src[i + 1] not in _ESCAPES:
                raise ExprError("invalid escape", i)
            out.append(_ESCAPES[src[i + 1]])
            i += 2
            continue
        out.append(c)
        i += 1
    raise ExprError("unterminated string", start)


# --- parser ------------------------------------------------------------------


class _Parser:
    def __init__(self, src):
        self.toks = _tokenize(src)
        self.i = 0
        self.depth = 0

    def peek(self):
        return self.toks[self.i]

    def at(self, kind, value=None):
        t = self.toks[self.i]
        return t[0] == kind and (value is None or t[1] == value)

    def next(self):
        t = self.toks[self.i]
        self.i += 1
        return t

    def expect(self, value):
        t = self.peek()
        if not (t[0] == "op" and t[1] == value):
            raise ExprError("expected %r" % value, t[2])
        return self.next()

    def enter(self):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise ExprError("expression nested too deeply", self.peek()[2])

    def leave(self):
        self.depth -= 1

    def parse(self):
        if self.at("end"):
            raise ExprError("empty expression", 0)
        node = self.expr()
        if not self.at("end"):
            raise ExprError("unexpected token", self.peek()[2])
        return node

    def expr(self):
        return self.or_()

    def or_(self):
        parts = [self.and_()]
        while self.at("op", "||"):
            self.next()
            parts.append(self.and_())
        return parts[0] if len(parts) == 1 else Node("or", tuple(parts))

    def and_(self):
        parts = [self.not_()]
        while self.at("op", "&&"):
            self.next()
            parts.append(self.not_())
        return parts[0] if len(parts) == 1 else Node("and", tuple(parts))

    def not_(self):
        if self.at("op", "!"):
            self.next()
            self.enter()
            node = Node("not", self.not_())
            self.leave()
            return node
        return self.cmp()

    def cmp(self):
        left = self.operand()
        t = self.peek()
        op = None
        if t[0] == "op" and t[1] in _CMP_OPS:
            op = t[1]
            self.next()
        elif t[0] == "ident" and t[1] == "in":
            op = "in"
            self.next()
        elif t[0] == "ident" and t[1] == "not":
            self.next()
            if not self.at("ident", "in"):
                raise ExprError("expected 'in' after 'not'", self.peek()[2])
            self.next()
            op = "not in"
        if left[0] == "range":
            raise ExprError("a range is only valid after 'in'", t[2])
        if op is None:
            return left
        if op in ("=~", "!~"):
            rt = self.next()
            if rt[0] != "str" or self.at("op", ".."):
                raise ExprError(
                    "the right side of %s must be a string literal" % op, rt[2]
                )
            return Node("cmp", op, left, Node("re", compile_regex(rt[1], rt[2])))
        rpos = self.peek()[2]
        right = self.operand()
        if right[0] == "range" and op not in ("in", "not in"):
            raise ExprError("a range is only valid after 'in'", rpos)
        return Node("cmp", op, left, right)

    def operand(self):
        lo = self.atom()
        if self.at("op", ".."):
            self.next()
            return Node("range", lo, self.atom())
        return lo

    def atom(self):
        kind, val, pos = self.next()
        if kind in ("num", "str"):
            return Node("lit", val)
        if kind == "ident":
            if val in _KEYWORDS:
                return Node("lit", _KEYWORDS[val])
            if val in ("in", "not"):
                raise ExprError("unexpected keyword %r" % val, pos)
            return self.path(val)
        if kind == "op" and val == "(":
            self.enter()
            node = self.expr()
            self.expect(")")
            self.leave()
            return node
        if kind == "op" and val == "[":
            self.enter()
            items = []
            if not self.at("op", "]"):
                items.append(self.expr())
                while self.at("op", ","):
                    self.next()
                    items.append(self.expr())
            self.expect("]")
            self.leave()
            return Node("list", tuple(items))
        raise ExprError("unexpected %s" % ("end" if kind == "end" else repr(val)), pos)

    def path(self, first):
        steps = [first]
        while True:
            if self.at("op", "."):
                self.next()
                t = self.next()
                if t[0] != "ident":
                    raise ExprError("expected a key after '.'", t[2])
                steps.append(t[1])
            elif self.at("op", "["):
                self.next()
                t = self.next()
                if t[0] != "num" or not isinstance(t[1], int) or t[1] < 0:
                    raise ExprError("index must be a non-negative integer", t[2])
                steps.append(t[1])
                self.expect("]")
            else:
                return Node("path", tuple(steps))


@functools.lru_cache(maxsize=512)
def _parse_cached(src):
    return _Parser(src).parse()


def parse(src):
    """Parse `src` into a Node (LRU-cached). Raises ExprError(message, pos)."""
    if not isinstance(src, str):
        raise ExprError("expression must be a string", 0)
    return _parse_cached(src)


# --- evaluation --------------------------------------------------------------


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _eq(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if _is_num(a) or _is_num(b):
        return _is_num(a) and _is_num(b) and a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_eq(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_eq(a[k], b[k]) for k in a)
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return a is None and b is None


def truthy(v):
    if v is None or v is False:
        return False
    if _is_num(v):
        return v != 0
    if isinstance(v, (str, list, dict)):
        return len(v) > 0
    return True


_ESC_OK = set("dDwWsSbBntrfv")  # plus \\xHH and \\uHHHH; no digit escapes
_HEX = re.compile(r"[0-9A-Fa-f]+")
_GROUP_OK = (":", "=", "!")
_ASCII_ALNUM = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")


def portable_regex(pattern, pos=0):
    """Check `pattern` against the portable subset (spec/expr.md, "Portable regex").

    Returns (body, ignore_case); in `body` every unescaped `$` outside a class is
    rewritten to `\\Z`, so it matches only at the very end, as in JS. Raises ExprError.
    """
    ignore_case = pattern.startswith("(?i)")
    src = pattern[4:] if ignore_case else pattern
    out = []
    i, n, in_class = 0, len(src), False
    while i < n:
        c = src[i]
        if c == "\\":
            if i + 1 >= n:
                raise ExprError("regex ends with a backslash", pos)
            d = src[i + 1]
            size = {"x": 2, "u": 4}.get(d, 0)
            hexpart = src[i + 2 : i + 2 + size]
            if size and not (len(hexpart) == size and _HEX.fullmatch(hexpart)):
                raise ExprError(
                    "regex escape \\%s needs %d hex digits" % (d, size), pos
                )
            if not size and d in _ASCII_ALNUM and d not in _ESC_OK:
                raise ExprError("regex escape \\%s is not portable" % d, pos)
            out.append(src[i : i + 2 + size])
            i += 2 + size
            continue
        if in_class:
            in_class = c != "]"
            out.append(c)
            i += 1
            continue
        if c == "[":
            j = i + 1
            if src.startswith("^", j):
                j += 1
            if src.startswith("]", j):
                raise ExprError("regex class starting with ] is not portable", pos)
            in_class = True
            out.append(src[i:j])
            i = j
            continue
        group = src[i + 2 : i + 3]
        if c == "(" and src.startswith("?", i + 1) and group not in _GROUP_OK:
            raise ExprError("regex group (?%s is not portable" % group, pos)
        if c == "{" and src.startswith(",", i + 1):
            raise ExprError("regex quantifier {,n} is not portable", pos)
        out.append("\\Z" if c == "$" else c)
        i += 1
    return "".join(out), ignore_case


def compile_regex(pattern, pos=0):
    """Compile a portable regex with ASCII semantics. Raises ExprError."""
    body, ignore_case = portable_regex(pattern, pos)
    flags = re.ASCII | (re.IGNORECASE if ignore_case else 0)
    try:
        return re.compile(body, flags)
    except re.error as e:
        raise ExprError("invalid regex %r: %s" % (pattern, e), pos)


def _step(cur, key):
    if isinstance(cur, dict):
        return cur.get(key if isinstance(key, str) else str(key))
    if isinstance(cur, list) and isinstance(key, int):
        return cur[key] if key < len(cur) else None
    return None


def _in(left, node, ctx):
    if node[0] == "range":
        lo, hi = _eval(node[1], ctx), _eval(node[2], ctx)
        return _is_num(left) and _is_num(lo) and _is_num(hi) and lo <= left <= hi
    right = _eval(node, ctx)
    if isinstance(right, list):
        return any(_eq(left, x) for x in right)
    if isinstance(right, (str, dict)):
        return isinstance(left, str) and left in right
    return False


def _cmp(op, left, right):
    if op == "==":
        return _eq(left, right)
    if op == "!=":
        return not _eq(left, right)
    if op in ("=~", "!~"):
        # right is the regex compiled at parse time
        hit = isinstance(left, str) and right.search(left) is not None
        return hit if op == "=~" else not hit
    if not (
        (_is_num(left) and _is_num(right))
        or (isinstance(left, str) and isinstance(right, str))
    ):
        return False
    if op == "<":
        return left < right
    if op == "<=":
        return left <= right
    if op == ">":
        return left > right
    return left >= right


def _eval(node, ctx):
    kind = node[0]
    if kind == "lit":
        return node[1]
    if kind == "path":
        cur = ctx
        for key in node[1]:
            cur = _step(cur, key)
            if cur is None:
                return None
        return cur
    if kind == "list":
        return [_eval(x, ctx) for x in node[1]]
    if kind == "not":
        return not truthy(_eval(node[1], ctx))
    if kind == "and":
        return all(truthy(_eval(x, ctx)) for x in node[1])
    if kind == "or":
        return any(truthy(_eval(x, ctx)) for x in node[1])
    if kind == "cmp":
        op, left = node[1], _eval(node[2], ctx)
        if op == "in":
            return _in(left, node[3], ctx)
        if op == "not in":
            return not _in(left, node[3], ctx)
        right = node[3]
        return _cmp(op, left, right[1] if right[0] == "re" else _eval(right, ctx))
    raise ExprError("bad node %r" % (kind,), 0)  # pragma: no cover


def evaluate(src_or_node, ctx):
    """Evaluate an expression (source string or parsed Node) against `ctx`."""
    node = src_or_node if isinstance(src_or_node, Node) else parse(src_or_node)
    return _eval(node, ctx if ctx is not None else {})


_logged = set()
_LOGGED_MAX = 1024


def matches(when, ctx):
    """True if `when` holds in `ctx`. None/"" is True; any error is False (logged once)."""
    if when is None or when == "":
        return True
    try:
        return truthy(evaluate(when, ctx))
    except Exception as e:  # parse, regex, or a non-string `when`
        try:
            key = when if isinstance(when, str) else repr(when)
            if key not in _logged:
                if len(_logged) >= _LOGGED_MAX:
                    _logged.clear()
                _logged.add(key)
                log.warning("when expression %r failed: %s", when, e)
        except Exception:  # logging must never make matches() raise
            pass
        return False
