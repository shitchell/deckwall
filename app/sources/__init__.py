"""Sources: fetch a value for a configured source (contract: plan §1.7)."""

import asyncio
import base64
import copy
import importlib
import json
import logging
import os
import time
import urllib.parse

from app import units
from app.pick import PickError, pick
from app.template import render_obj

DEFAULT_TIMEOUT = 20.0
RAW_LIMIT = 64 * 1024

# kind -> (module name, the source key whose templates are rendered, or None)
KINDS = {
    "http": ("http", "request"),
    "command": ("command", "cmd"),
    "file": ("file", "path"),
    "static": ("static", None),
    "album": ("album", None),
    "plugin": ("plugin", "options"),
    "merge": ("merge", None),
    "todo": ("todo", None),
}


class SourceError(Exception):
    """A source or action failed; the message is safe to show and log."""


def public_secrets(get):
    """Wrap a secrets callable so reserved (``_``-prefixed) names resolve to None:
    templates must never reach the PIN hash, API tokens or node tokens."""

    def lookup(name):
        if not isinstance(name, str) or name.startswith("_"):
            return None
        return get(name)

    return lookup


class SourceContext:
    """What a source kind, action or plugin may use."""

    def __init__(
        self,
        secrets=None,
        log=None,
        emit=None,
        store=None,
        albums=None,
        plugins=None,
        data_dir=".",
        settings=None,
        todo=None,
    ):
        if secrets is None:
            secrets = store.secrets.get if store is not None else (lambda name: None)
        self.secrets = public_secrets(secrets)
        self.log = log or logging.getLogger("app.sources")
        self.emit = emit or (lambda type, **data: None)
        self.store = store
        self.albums = albums
        self.plugins = plugins
        self.data_dir = data_dir
        # The App's settings() (stat-cached): called before a source's fields are
        # rendered, so a hand-edited settings.json reaches units.system() (|time, ...).
        self.settings = settings
        # The node's TodoService (app/todo/service.py), set by the App.
        self.todo = todo

    def refresh_settings(self):
        if self.settings is not None:
            self.settings()

    def resolve_path(self, path):
        """Resolve ``path`` against the data dir unless it is absolute."""
        return os.path.join(self.data_dir, os.path.expanduser(path))

    async def http_json(self, url, headers=None, timeout=10):
        """GET ``url`` and return the parsed JSON body (raises ``SourceError``)."""
        from app.sources import http

        return await http.request(
            {"url": url, "headers": headers or {}, "timeout": timeout}, strict_json=True
        )


def timeout_of(src, spec=None):
    """Seconds: ``spec["timeout"]``, else ``src["timeout"]``, else the default."""
    from app.config import parse_duration

    for obj in (spec, src):
        if isinstance(obj, dict) and obj.get("timeout") is not None:
            try:
                return parse_duration(obj["timeout"])
            except ValueError as e:
                raise SourceError(str(e))
    return DEFAULT_TIMEOUT


def template_ctx(src, **extra):
    # Never put action args or a card item into the context of a source's own
    # fields (cmd above all): they come from clients and would allow injection.
    return dict(
        {"now": time.time(), "source": src, "settings": units.system()}, **extra
    )


MASK = "[secret]"


def _b64_cores(value):
    """Base64 forms of ``value``: alone, and the chars it fully determines at
    each byte offset inside a longer encoded string (e.g. Basic ``user:pass``)."""
    raw = value.encode("utf-8")
    forms = {base64.b64encode(raw).decode("ascii").rstrip("=")}
    for pad in range(3):
        enc = base64.b64encode(b"\0" * pad + raw).decode("ascii")
        start = 4 if pad else 0
        end = 4 * ((pad + len(raw)) // 3)
        if end - start >= 4:
            forms.add(enc[start:end])
    return forms


class Redactor:
    """Wraps a secrets callable, records what it resolves, scrubs it back out."""

    def __init__(self, secrets):
        self._secrets = secrets
        self._forms = set()

    def __call__(self, name):
        value = self._secrets(name)
        if value is not None and str(value) != "":
            v = str(value)
            self._forms.update({v, urllib.parse.quote(v, safe="")} | _b64_cores(v))
        return value

    def scrub(self, obj):
        if isinstance(obj, str):
            for form in sorted(self._forms, key=len, reverse=True):
                obj = obj.replace(form, MASK)
            return obj
        if isinstance(obj, dict):
            return {self.scrub(k): self.scrub(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [self.scrub(v) for v in obj]
        return obj

    def error(self, e):
        return SourceError(self.scrub(str(e)))

    def context(self, ctx):
        """A shallow copy of ``ctx`` whose ``secrets`` go through this redactor."""
        wrapped = copy.copy(ctx)
        wrapped.secrets = self
        return wrapped


async def _fetch_raw(src, ctx):
    kind = src.get("kind")
    if kind not in KINDS:
        raise SourceError("unknown source kind: %r" % (kind,))
    module_name, field = KINDS[kind]
    module = importlib.import_module("app.sources." + module_name)
    if field is not None and field in src:
        ctx.refresh_settings()
        src = dict(src)
        src[field] = render_obj(src[field], template_ctx(src), secrets=ctx.secrets)
    try:
        return await module.fetch(src, ctx)
    except SourceError:
        raise
    except asyncio.CancelledError:
        raise
    except Exception as e:
        raise SourceError("%s: %s" % (type(e).__name__, e))


def _apply_pick(src, raw):
    try:
        return pick(raw, src.get("pick"))
    except PickError as e:
        raise SourceError("pick: %s" % e)


async def run_source(src, ctx):
    """Fetch ``src`` and apply its ``pick``. Raises ``SourceError``."""
    red = Redactor(ctx.secrets)
    try:
        return _apply_pick(src, await _fetch_raw(src, red.context(ctx)))
    except SourceError as e:
        raise red.error(e) from None


def _cap(value):
    """``(value, truncated)``: over ``RAW_LIMIT`` serialised -> truncated JSON text."""
    text = json.dumps(value, default=str)
    if len(text) > RAW_LIMIT:
        return text[:RAW_LIMIT], True
    return value, False


async def test_source(src, ctx):
    """Dry-run ``src``: ``{"raw", "picked", "error", "ms", "truncated"}``.

    Every resolved secret is scrubbed from the whole result."""
    t0 = time.monotonic()
    red = Redactor(ctx.secrets)
    out = {"raw": None, "picked": None, "error": None}
    try:
        out["raw"] = await _fetch_raw(src, red.context(ctx))
        out["picked"] = _apply_pick(src, out["raw"])
    except SourceError as e:
        out["error"] = str(e)
    out["ms"] = round((time.monotonic() - t0) * 1000, 1)
    out = red.scrub(out)
    out["raw"], raw_cut = _cap(out["raw"])
    out["picked"], picked_cut = _cap(out["picked"])
    out["truncated"] = raw_cut or picked_cut
    return out
