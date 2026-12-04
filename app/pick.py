"""`pick`: reshape JSON with a small path/projection syntax.

Contract: v0 plan §1.4; vectors: spec/pick-vectors.json (Python only).

    $.issues[*].{key: key, title: fields.summary}

- ``$`` is the current element (the root at top level; optional).
- Segments: ``.key``, ``["key"]`` / ``['key']``, ``[N]``, ``[-N]``, ``[*]``
  (maps the rest of the path over a list, without flattening) and
  ``.{name: path, ...}`` (projection; paths are relative to the element).
  Projecting anything but an object (a scalar, null, or a list not reached
  through ``[*]``) gives ``None``.
- Missing elements give ``None``; ``[*]`` over a non-list gives ``[]``.
- Syntax errors raise ``PickError``; evaluation never raises.
"""

import re
from functools import lru_cache

_KEY_RE = re.compile(r"[A-Za-z0-9_-]+")
_INT_RE = re.compile(r"-?[0-9]+")  # [0-9]: \d matches Unicode digits
_ESCAPES = {"n": "\n", "\\": "\\", "'": "'", '"': '"'}


class PickError(ValueError):
    def __init__(self, message, pos=0):
        super().__init__("%s at %d" % (message, pos))
        self.message = message
        self.pos = pos


class _Parser:
    def __init__(self, src):
        self.src = src
        self.i = 0

    def ws(self):
        while self.i < len(self.src) and self.src[self.i].isspace():
            self.i += 1

    def peek(self):
        self.ws()
        return self.src[self.i] if self.i < len(self.src) else ""

    def expect(self, ch):
        if self.peek() != ch:
            raise PickError("expected %r" % ch, self.i)
        self.i += 1

    def key(self):
        self.ws()
        m = _KEY_RE.match(self.src, self.i)
        if not m:
            raise PickError("expected a key", self.i)
        self.i = m.end()
        return m.group(0)

    def string(self):
        q = self.src[self.i]
        start, out = self.i, []
        self.i += 1
        while self.i < len(self.src):
            c = self.src[self.i]
            if c == q:
                self.i += 1
                return "".join(out)
            if c == "\\" and self.i + 1 < len(self.src):
                self.i += 1
                c = _ESCAPES.get(self.src[self.i], self.src[self.i])
            out.append(c)
            self.i += 1
        raise PickError("unterminated string", start)

    def bracket(self):
        self.expect("[")
        c = self.peek()
        if c == "*":
            self.i += 1
            seg = ("star",)
        elif c in ("'", '"'):
            seg = ("key", self.string())
        else:
            m = _INT_RE.match(self.src, self.i)
            if not m:
                raise PickError("expected an index, '*' or a string", self.i)
            self.i = m.end()
            seg = ("idx", int(m.group(0)))
        self.expect("]")
        return seg

    def projection(self):
        self.expect("{")
        fields = []
        while self.peek() != "}":
            c = self.peek()
            name = self.string() if c in ("'", '"') else self.key()
            self.expect(":")
            fields.append((name, self.path()))
            if self.peek() == ",":
                self.i += 1
            elif self.peek() != "}":
                raise PickError("expected ',' or '}'", self.i)
        self.i += 1
        return ("proj", tuple(fields))

    def path(self):
        """``$``, a bare key or a bracket, then any number of segments."""
        segs = []
        c = self.peek()
        if c == "$":
            self.i += 1
        elif c == "[":
            segs.append(self.bracket())
        else:
            segs.append(("key", self.key()))
        while True:
            c = self.peek()
            if c == ".":
                self.i += 1
                if self.peek() == "{":
                    segs.append(self.projection())
                else:
                    segs.append(("key", self.key()))
            elif c == "[":
                segs.append(self.bracket())
            else:
                return tuple(segs)


@lru_cache(maxsize=512)
def parse(src):
    p = _Parser(src)
    segs = p.path()
    if p.peek():
        raise PickError("unexpected %r" % p.peek(), p.i)
    return segs


def _eval(segs, i, val):
    while i < len(segs):
        seg = segs[i]
        kind = seg[0]
        if kind == "star":
            if not isinstance(val, list):
                return []
            return [_eval(segs, i + 1, e) for e in val]
        if kind == "key":
            val = val.get(seg[1]) if isinstance(val, dict) else None
        elif kind == "idx":
            n = seg[1]
            if isinstance(val, list) and -len(val) <= n < len(val):
                val = val[n]
            else:
                val = None
        elif isinstance(val, dict):  # proj
            val = {name: _eval(path, 0, val) for name, path in seg[1]}
        else:  # projecting a scalar, a list (use [*]) or null
            val = None
        i += 1
    return val


def pick(data, expr):
    """Apply a pick expression to ``data``. ``None`` / ``""`` is identity."""
    if expr is None or expr == "":
        return data
    if not isinstance(expr, str):
        raise PickError("expression must be a string, not %s" % type(expr).__name__)
    return _eval(parse(expr), 0, data)
