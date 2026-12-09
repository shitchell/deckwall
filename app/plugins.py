"""Plugins: ``DIR/*.py`` modules providing a source ``KIND``, hot-reloaded by mtime.

A plugin module defines ``KIND`` (str), ``OPTIONS`` (dict), ``async def
fetch(options, ctx)`` and optionally ``ACTIONS`` (name -> async fn(options,
args, ctx)). ``OPTIONS`` uses the registry's types (``docs/config.md`` "Plugins");
``list()`` reports it through ``normalize_options()``, so ``boolean`` still works.

Plugins are single files. ``_*.py`` files are ignored, and importing helper
modules from the plugins dir is not supported in v0.

``poll()`` compares each file's (mtime_ns, size) with the last import attempt
and re-imports changed files. The source is read and compiled directly (no
bytecode cache, so nothing is written into the plugins dir and a same-second
edit can never run stale bytecode) into a fresh module with a new name. A
failed (re)import keeps the previous module serving and records the error,
which ``list()`` reports.

Threading: ``poll()``/``load_all()`` do blocking file I/O and run plugin
import code, so call them off the event loop (``loop.run_in_executor``).
They build a new state snapshot and swap it in with one assignment, so
``get()`` and ``list()`` on the loop thread are safe while a poll runs.
Concurrent polls are serialised by a lock.
"""

import copy
import inspect
import itertools
import os
import sys
import threading
import traceback
import types

_counter = itertools.count(1)

# OPTIONS ``type`` aliases -> the registry vocabulary (spec/registry.json): older plugins
# wrote ``boolean`` and friends; the settings form only knows the registry's names.
TYPE_ALIASES = {
    "boolean": "bool",
    "int": "number",
    "integer": "number",
    "float": "number",
    "str": "string",
    "text": "string",
    "array": "list",
    "enum": "select",
    "object": "json",
    "dict": "json",
}


def normalize_options(options):
    """A copy of a plugin's ``OPTIONS`` in the registry vocabulary: type aliases
    renamed (``boolean`` -> ``bool``) and plain-string ``options`` of a select made
    ``[{value, label}]``. Anything else is kept as is (OPTIONS is documentation)."""
    out = {}
    for name, spec in (options or {}).items():
        spec = copy.deepcopy(spec)
        if isinstance(spec, dict):
            t = spec.get("type")
            if isinstance(t, str) and t in TYPE_ALIASES:
                spec["type"] = TYPE_ALIASES[t]
            if isinstance(spec.get("options"), list):
                spec["options"] = [
                    {"value": o, "label": str(o)} if not isinstance(o, dict) else o
                    for o in spec["options"]
                ]
        out[name] = spec
    return out


class _ValidationError(Exception):
    """A plugin imported but doesn't satisfy the plugin contract."""


class _Entry:
    """One plugin file. Never mutated once published in a snapshot."""

    def __init__(self, path, stamp, module, load_error, dup_error=None):
        self.path = path
        self.stamp = stamp  # (mtime_ns, size) of the last import attempt
        self.module = module  # last module that imported and validated
        self.load_error = load_error  # error from the last import attempt
        self.dup_error = dup_error  # set when another file already owns KIND

    @property
    def kind(self):
        return getattr(self.module, "KIND", None) if self.module else None

    @property
    def error(self):
        return self.load_error or self.dup_error


def _stamp(path):
    st = os.stat(path)
    return (st.st_mtime_ns, st.st_size)


def _validate(module):
    kind = getattr(module, "KIND", None)
    if not isinstance(kind, str) or not kind:
        raise _ValidationError("plugin must define KIND (a non-empty str)")
    if not inspect.iscoroutinefunction(getattr(module, "fetch", None)):
        raise _ValidationError("plugin must define async def fetch(options, ctx)")
    if not isinstance(getattr(module, "OPTIONS", {}), dict):
        raise _ValidationError("OPTIONS must be a dict")
    actions = getattr(module, "ACTIONS", {})
    if not isinstance(actions, dict):
        raise _ValidationError("ACTIONS must be a dict")
    for name, fn in actions.items():
        if not callable(fn):
            raise _ValidationError("ACTIONS[%r] is not callable" % (name,))


def _import(path):
    with open(path, "rb") as f:
        code = compile(f.read(), path, "exec", dont_inherit=True)
    stem = os.path.splitext(os.path.basename(path))[0]
    name = "_plugin_%s_%d" % (stem, next(_counter))
    module = types.ModuleType(name)
    module.__file__ = path
    sys.modules[name] = module
    try:
        exec(code, module.__dict__)
        _validate(module)
    except BaseException:
        sys.modules.pop(name, None)
        raise
    return module


def _format_error(exc, path):
    if isinstance(exc, SyntaxError):
        return "SyntaxError: %s (line %s)" % (exc.msg, exc.lineno)
    if isinstance(exc, _ValidationError):
        return str(exc)
    lines = [
        fr.lineno
        for fr in traceback.extract_tb(exc.__traceback__)
        if fr.filename == path
    ]
    where = " (line %s)" % lines[-1] if lines else ""
    return "%s: %s%s" % (type(exc).__name__, exc, where)


class PluginManager:
    def __init__(self, dir, log):
        self.dir = dir
        self.log = log
        self._lock = threading.Lock()
        # (entries: path -> _Entry, kinds: kind -> module); swapped atomically
        self._state = ({}, {})

    def load_all(self):
        """Import every plugin file (same as the first ``poll()``)."""
        return self.poll()

    def poll(self):
        """Re-import new or changed files, drop deleted ones. Returns True on change."""
        with self._lock:
            old, _ = self._state
            current = {}
            if os.path.isdir(self.dir):
                for name in sorted(os.listdir(self.dir)):
                    if name.endswith(".py") and not name.startswith("_"):
                        path = os.path.join(self.dir, name)
                        try:
                            current[path] = _stamp(path)
                        except OSError:
                            pass  # vanished between listdir and stat
            changed = False
            entries = {}
            for path in old:
                if path not in current:
                    self._drop(old[path].module)
                    self.log.info("plugin removed: %s", path)
                    changed = True
            for path, stamp in current.items():
                prev = old.get(path)
                if prev is not None and prev.stamp == stamp:
                    entries[path] = prev
                else:
                    entries[path] = self._load(path, stamp, prev)
                    changed = True
            if changed:
                self._state = self._index(entries)
            return changed

    def _load(self, path, stamp, prev):
        prev_module = prev.module if prev is not None else None
        try:
            module = _import(path)
        except KeyboardInterrupt:
            raise
        except BaseException as e:
            error = _format_error(e, path)
            self.log.error("plugin %s failed to load: %s", path, error)
            return _Entry(path, stamp, prev_module, error)
        self._drop(prev_module)
        self.log.info("plugin loaded: %s (KIND=%s)", path, module.KIND)
        return _Entry(path, stamp, module, None)

    @staticmethod
    def _drop(module):
        if module is not None:
            sys.modules.pop(module.__name__, None)

    def _index(self, entries):
        kinds = {}
        owners = {}
        out = {}
        for path in sorted(entries):
            e = entries[path]
            dup = None
            kind = e.kind
            if kind is not None:
                if kind in kinds:
                    dup = "duplicate KIND %r (already provided by %s)" % (
                        kind,
                        os.path.basename(owners[kind]),
                    )
                    if dup != e.dup_error:
                        self.log.error("plugin %s: %s", path, dup)
                else:
                    kinds[kind] = e.module
                    owners[kind] = path
            if dup != e.dup_error:
                e = _Entry(e.path, e.stamp, e.module, e.load_error, dup)
            out[path] = e
        return out, kinds

    def get(self, kind):
        """The module serving ``kind``, or None."""
        return self._state[1].get(kind)

    def list(self):
        """``[{kind, options, actions, file, error}]``, sorted by file."""
        entries = self._state[0]
        out = []
        for path in sorted(entries):
            e = entries[path]
            m = e.module
            out.append(
                {
                    "kind": e.kind,
                    "options": (
                        normalize_options(getattr(m, "OPTIONS", {})) if m else {}
                    ),
                    "actions": sorted(getattr(m, "ACTIONS", {})) if m else [],
                    "file": path,
                    "error": e.error,
                }
            )
        return out
