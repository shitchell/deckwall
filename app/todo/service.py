"""Todo providers: this node's, built from ``settings.todo.providers`` (the built-in
``text`` kind, or a plugin's ``PROVIDER``), and a todo source's, merged across nodes
(a remote provider is read and acted on through ``app.nodes``; an offline one shows
its last good items). ``check_source`` checks ``from``/``addTo`` when one is saved."""

import asyncio
import copy
import math
import logging
import time
import traceback

from app.sources import Redactor, SourceError
from app.todo import (
    BUILTIN,
    ID_RE,
    Item,
    TodoError,
    check_item_id,
    depth_of,
    order,
)
from app.todo import progress as progress_of

DEFAULT_ARCHIVE_AFTER = 86400.0
OPS = ("toggle", "add", "remove")
ITEM_FIELDS = Item.__slots__


GENERIC_ERROR = "todo provider failed (see log)"
# A satellite's reply, per provider: more items or levels than this is refused.
REMOTE_MAX_ITEMS = 2000
REMOTE_MAX_DEPTH = 16
log = logging.getLogger("app.todo")


def _client_error(e, red, name):
    """The message a client may see: a ``SourceError``'s own (scrubbed); for
    anything else (an OSError carries paths) a generic one, the details logged."""
    if isinstance(e, SourceError):
        return red.scrub(str(e))
    tb = "".join(traceback.format_exception(type(e), e, e.__traceback__))
    log.error("todo provider %s failed:\n%s", name, red.scrub(tb))
    return GENERIC_ERROR


def _is_id(v):
    return isinstance(v, str) and bool(ID_RE.match(v))


def _is_time(v):
    """None or a finite number (NaN/Infinity would go out as invalid JSON)."""
    if v is None:
        return True
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _is_web_url(v):
    return isinstance(v, str) and v.lower().startswith(("http://", "https://"))


def _valid_wire_item(w):
    return (
        isinstance(w, dict)
        and _is_id(w.get("id"))
        and isinstance(w.get("text"), str)
        and isinstance(w.get("done"), bool)
        and (w.get("parent") is None or _is_id(w.get("parent")))
        and _is_time(w.get("created"))
        and _is_time(w.get("done_at"))
        and (w.get("url") is None or isinstance(w.get("url"), str))
    )


def _valid_tree(items):
    """Remote items form a tree the rules can walk: at most ``REMOTE_MAX_ITEMS``,
    unique ids, every parent in the same list, no cycles, at most
    ``REMOTE_MAX_DEPTH`` levels."""
    if len(items) > REMOTE_MAX_ITEMS:
        return False
    parent = {}
    for w in items:
        if w["id"] in parent:
            return False
        parent[w["id"]] = w.get("parent")
    if any(p is not None and p not in parent for p in parent.values()):
        return False
    depth = {}  # id -> levels from the root (1 = top level)
    for start in parent:
        path, node = [], start
        while node is not None and node not in depth:
            if node in path or len(path) > REMOTE_MAX_DEPTH:
                return False  # a cycle, or far too deep already
            path.append(node)
            node = parent[node]
        base = 0 if node is None else depth[node]
        for k, n in enumerate(reversed(path)):
            depth[n] = base + k + 1
            if depth[n] > REMOTE_MAX_DEPTH:
                return False
    return True


def _remote_entry(got):
    """A satellite's ``read`` entry for one provider, checked (None: invalid).
    Satellites are paired, but their reply still never reaches the merge unchecked."""
    if not isinstance(got, dict):
        return None
    state = got.get("state")
    if state == "error":
        error = got.get("error")
        return {
            "state": "error",
            "error": error if isinstance(error, str) else GENERIC_ERROR,
            "items": [],
            "can_add": False,
            "can_remove": False,
        }
    items = got.get("items")
    if state != "ok" or not isinstance(items, list):
        return None
    if not all(_valid_wire_item(w) for w in items) or not _valid_tree(items):
        return None
    return {
        "state": "ok",
        "error": None,
        "items": items,
        "can_add": got.get("can_add") is True,
        "can_remove": got.get("can_remove") is True,
    }


def _dedupe(xs):
    out = []
    for x in xs:
        if x not in out:
            out.append(x)
    return out


class TodoService:
    def __init__(self, settings, plugins, ctx, nodes=None, clock=time.time):
        self.settings = settings  # a callable returning the effective settings
        self.plugins = plugins
        self.ctx = ctx
        self.nodes = nodes
        self.clock = clock
        self._locks = {}  # provider name -> (loop, asyncio.Lock)
        self._last = {}  # provider key -> (its last good read, when)

    def _lock(self, name):
        """One lock per provider, so an operation's read, cascade and write are
        not interleaved with another's (two last-child toggles still check the
        parent). Rebuilt when the event loop changes (tests run several)."""
        loop = asyncio.get_event_loop()
        held = self._locks.get(name)
        if held is None or held[0] is not loop:
            held = (loop, asyncio.Lock())
            self._locks[name] = held
        return held[1]

    # -- configuration --------------------------------------------------------

    def _todo(self):
        todo = (self.settings() or {}).get("todo")
        return todo if isinstance(todo, dict) else {}

    def configs(self):
        """``{name: config}`` in settings order; missing or malformed -> ``{}``."""
        providers = self._todo().get("providers")
        return dict(providers) if isinstance(providers, dict) else {}

    def archive_after(self):
        from app.config import parse_duration

        try:
            return parse_duration(self._todo().get("archiveAfter", "24h"))
        except ValueError:
            return DEFAULT_ARCHIVE_AFTER

    def node_name(self):
        return ((self.settings() or {}).get("node") or {}).get("name") or "home"

    def _kind_of(self, config):
        kind = config.get("kind") if isinstance(config, dict) else None
        return kind if isinstance(kind, str) else None

    def _make(self, name, ctx=None):
        configs = self.configs()
        if name not in configs:
            raise TodoError("no todo provider '%s'" % name)
        config = configs[name]
        kind = self._kind_of(config)
        cls = BUILTIN.get(kind)
        if cls is None and kind is not None and self.plugins is not None:
            cls = self.plugins.provider(kind)  # the current module: hot reloads
        if cls is None:
            raise TodoError("unknown todo provider kind '%s'" % kind)
        # A copy: a provider can't change the settings it was built from.
        return cls(name, copy.deepcopy(config), self.ctx if ctx is None else ctx)

    def provider(self, name):
        """A fresh provider instance for ``name`` (raises ``TodoError``)."""
        return self._make(name)

    def describe(self):
        out = []
        for name, config in self.configs().items():
            entry = {
                "name": name,
                "kind": self._kind_of(config),
                "can_add": False,
                "can_remove": False,
                "can_archive": False,
                "error": None,
            }
            red = Redactor(self.ctx.secrets)
            try:
                p = self._make(name, red.context(self.ctx))
                entry.update(
                    can_add=bool(p.can_add),
                    can_remove=bool(p.can_remove),
                    can_archive=bool(p.can_archive),
                )
            except Exception as e:
                entry["error"] = _client_error(e, red, name)
            out.append(entry)
        return out

    # -- local reads and actions ----------------------------------------------

    async def _read_one(self, name, prefix, now, after):
        red = Redactor(self.ctx.secrets)
        try:
            p = self._make(name, red.context(self.ctx))
            items = await p.items(now=now, archive_after=after)
        except Exception as e:
            return {
                "state": "error",
                "error": _client_error(e, red, name),
                "items": [],
                "can_add": False,
                "can_remove": False,
            }
        wire = []
        for i in items:
            i.provider = "%s:%s" % (prefix, name)
            wire.append(i.to_wire())
        return {
            "state": "ok",
            "error": None,
            "items": red.scrub(wire),
            "can_add": bool(p.can_add),
            "can_remove": bool(p.can_remove),
        }

    async def read_local(self, names=None):
        """``{name: {"state", "error", "items", "can_add", "can_remove"}}``; one
        provider failing doesn't fail the others. Items carry ``provider`` =
        ``"<node>:<name>"``."""
        if names is None:
            names = list(self.configs())
        prefix, now, after = self.node_name(), self.clock(), self.archive_after()
        out = {}
        for name in names:
            out[name] = await self._read_one(name, prefix, now, after)
        return out

    async def act_local(self, name, op, args):
        """Run ``op`` (toggle/add/remove) on provider ``name``. Raises ``TodoError``
        (secrets scrubbed)."""
        if op not in OPS:
            raise TodoError("unknown todo operation '%s'" % op)
        if args is None or not isinstance(args, dict):
            raise TodoError("args must be an object")
        async with self._lock(name):
            return await self._act_local(name, op, args)

    async def _act_local(self, name, op, args):
        red = Redactor(self.ctx.secrets)
        try:
            p = self._make(name, red.context(self.ctx))
            if op == "toggle":
                done = args.get("done")
                changes = await p.toggle(
                    check_item_id(args.get("id")),
                    None if done is None else bool(done),
                    now=self.clock(),
                )
                return {"changes": [{"id": i, "done": d} for i, d in changes]}
            if op == "add":
                parent = args.get("parent")
                if parent is not None:
                    check_item_id(parent)
                return {"id": await p.add_item(args.get("text"), parent)}
            await p.remove_item(check_item_id(args.get("id")))
            return {"id": args["id"]}
        except Exception as e:
            raise TodoError(_client_error(e, red, name)) from None

    # -- a todo source (local providers only; remote ones come with Nodes) ------

    def _is_local(self, node):
        from app.scheduler import is_local_node

        return is_local_node(node, self.settings() or {})

    def _split(self, ref):
        """``(name, local)`` for ``"<node>:<name>"``."""
        from app.scheduler import is_local_node

        node, _sep, name = ref.partition(":")
        return name, is_local_node(node, self.settings() or {})

    def _refs(self, src):
        refs = src.get("from")
        if refs:
            # "home:x" and "<this node>:x" are one provider: keep the first.
            out, seen = [], set()
            for ref in refs:
                name, local = self._split(ref)
                same = ("", name) if local else ref
                if same not in seen:
                    seen.add(same)
                    out.append(ref)
            return out
        prefix = self.node_name()
        return ["%s:%s" % (prefix, name) for name in self.configs()]

    def _canon(self, src, ref):
        """``ref`` as ``_refs(src)`` names it: a local alias ("home:x" for a kept
        "k88:x") maps to the kept ref; anything else is returned unchanged."""
        if not isinstance(ref, str):
            return ref
        refs = self._refs(src)
        if ref in refs:
            return ref
        name, local = self._split(ref)
        if local:
            for kept in refs:
                if self._split(kept) == (name, True):
                    return kept
        return ref

    def _default_add_to(self, src):
        """``addTo``, as one of ``_refs(src)`` (a local alias renamed to the kept
        ref; without ``from`` the refs are ``"<this node>:<name>"``). Without
        ``addTo`` and ``from``: this node's first provider that can add."""
        add_to = src.get("addTo")
        if add_to:
            return self._canon(src, add_to)
        if src.get("from"):
            return None
        prefix = self.node_name()
        for d in self.describe():
            if d["can_add"]:
                return "%s:%s" % (prefix, d["name"])
        return None

    # -- reading across nodes --------------------------------------------------

    @staticmethod
    def _failed(state, error):
        return {
            "state": state,
            "error": error,
            "items": [],
            "can_add": False,
            "can_remove": False,
        }

    async def _read_node(self, node, names):
        """``{name: got}`` for providers ``names`` on remote ``node``; a node that
        can't be read gives every one of them the same failure."""
        from app.nodes import NodeUnreachable

        red = Redactor(self.ctx.secrets)
        if self.nodes is None:
            msg = "node %s: remote todo lists aren't available here" % node
            return {n: self._failed("error", msg) for n in names}
        try:
            got = await self.nodes.todo_read(node, names)
        except NodeUnreachable as e:
            return {n: self._failed("offline", red.scrub(str(e))) for n in names}
        except Exception as e:
            msg = _client_error(e, red, "%s:*" % node)
            return {n: self._failed("error", msg) for n in names}
        out = {}
        for n in names:
            entry = _remote_entry(got.get(n) if isinstance(got, dict) else None)
            if entry is None:
                msg = "node %s sent an invalid todo list for %s" % (node, n)
                entry = self._failed("error", msg)
            out[n] = entry
        return out

    async def _read_refs(self, refs):
        """``{ref: got}``: local providers read here, remote ones one request per
        node, all concurrently."""
        local, remote = {}, {}
        for ref in refs:
            name, is_local = self._split(ref)
            if is_local:
                local[ref] = name
            else:
                remote.setdefault(ref.partition(":")[0], []).append((ref, name))

        async def read_here():
            if not local:
                return {}
            got = await self.read_local(list(local.values()))
            return {ref: got[name] for ref, name in local.items()}

        async def read_there(node, pairs):
            got = await self._read_node(node, [name for _ref, name in pairs])
            return {ref: got[name] for ref, name in pairs}

        parts = await asyncio.gather(
            read_here(), *(read_there(n, pairs) for n, pairs in remote.items())
        )
        out = {}
        for part in parts:
            out.update(part)
        return out

    def _last_key(self, ref):
        name, local = self._split(ref)
        return ("", name) if local else ref

    def _with_last_good(self, ref, got, now):
        """``(got, at, offline)``: a good read is remembered; a failed one shows the
        last good items (flagged offline) and when they were read (None: never)."""
        key = self._last_key(ref)
        if got["state"] == "ok":
            self._last[key] = (got, now)
            return got, now, False
        last = self._last.get(key)
        if last is None:
            return got, None, True
        good, at = last
        shown = dict(got, items=good["items"])
        shown.update(can_add=good["can_add"], can_remove=good["can_remove"])
        return shown, at, True

    async def read(self, src):
        """The value of a todo source (shape: plan 2026-12-09-todo, Tasks 5 and 8).
        A provider that fails, or whose node is offline, never fails the source: it
        shows its last good items, ``offline``."""
        refs = self._refs(src)
        add_to = self._default_add_to(src)
        now = self.clock()
        got_all = await self._read_refs(refs)
        items, caps, providers, states, offline = [], {}, [], {}, {}
        for ref in refs:
            got, at, off = self._with_last_good(ref, got_all[ref], now)
            states[ref], offline[ref] = got["state"], off
            caps[ref] = (got["can_add"], got["can_remove"])
            for w in got["items"]:
                item = Item(**{k: w.get(k) for k in ITEM_FIELDS})
                item.provider = ref  # as the source names it ("home:x" stays so)
                items.append(item)
            providers.append(
                {
                    "provider": ref,
                    "state": got["state"],
                    "error": got["error"],
                    "at": at,
                    "count": len(got["items"]),
                }
            )
        prog, depth = progress_of(items), depth_of(items)
        out = []
        for item in order(items):
            w = item.to_wire()
            w.update(
                depth=depth.get(item.key, 0),
                progress=prog.get(item.key),
                offline=offline[item.provider],
                can_add=caps[item.provider][0],
                can_remove=caps[item.provider][1],
            )
            if not _is_web_url(w.get("url")):
                w["url"] = None
            out.append(w)
        done = sum(1 for w in out if w["done"])
        add_state = states.get(add_to)
        return {
            "items": out,
            "providers": providers,
            "addTo": add_to,
            "canAdd": bool(add_to in caps and caps[add_to][0] and add_state == "ok"),
            "addToState": add_state,
            "open": len(out) - done,
            "done": done,
            "total": len(out),
            "multi": len(refs) > 1,
        }

    # -- actions --------------------------------------------------------------

    def target(self, src, name, args):
        """``(ref, local)``: the provider the implicit action ``name`` of ``src``
        runs on (``add`` without a parent: ``addTo``), and whether it is on this
        node. The API decides from this whether the action needs the kiosk or a
        login. Raises ``TodoError``."""
        if name not in OPS:
            raise TodoError("unknown todo action '%s'" % name)
        if not isinstance(args, dict):
            raise TodoError("args must be an object")
        if name == "add" and args.get("parent") is None:
            ref = self._default_add_to(src)
            if ref is None:
                raise TodoError("this list has no provider to add to (addTo)")
        else:
            ref = args.get("provider")
            if not ref:
                raise TodoError("args.provider is required")
            ref = self._canon(src, ref)
        if ref not in self._refs(src):
            raise TodoError("provider %s is not in this list" % ref)
        return ref, self._split(ref)[1]

    async def act(self, src, name, args, target=None):
        """Run the implicit todo action ``name`` (toggle/add/remove) of ``src`` on
        the provider ``target`` names, here or on its node. ``target``: a ``(ref,
        local)`` the caller already resolved with ``target()`` (the API does, to
        decide its guard), used as is so the two can't disagree."""
        from app.nodes import NodeUnreachable

        if not isinstance(args, dict):
            raise TodoError("args must be an object")
        ref, local = self.target(src, name, args) if target is None else target
        pname = ref.partition(":")[2]
        op_args = {k: v for k, v in args.items() if k != "provider"}
        if local:
            return await self.act_local(pname, name, op_args)
        node = ref.partition(":")[0]
        if name in ("toggle", "remove"):
            check_item_id(op_args.get("id"))
        elif op_args.get("parent") is not None:
            check_item_id(op_args["parent"])
        if self.nodes is None:
            raise TodoError("node %s: remote todo lists aren't available here" % node)
        red = Redactor(self.ctx.secrets)
        try:
            return await self.nodes.todo_act(node, pname, name, op_args)
        except NodeUnreachable:
            raise TodoError("%s is offline" % node) from None
        except Exception as e:
            raise TodoError(_client_error(e, red, ref)) from None

    # -- checks on save (plan 2026-12-09-todo, open question 6) ----------------

    async def _node_providers(self, node):
        """``(providers or None, problem)``: ``problem`` is ``("error"|"warning",
        message)`` when the node's providers can't be listed."""
        from app.nodes import NodeNotPaired, NodeUnreachable

        if self.nodes is None:
            return None, ("warning", "node %s can't be reached from here" % node)
        try:
            return await self.nodes.todo_providers(node), None
        except NodeUnreachable:
            return None, ("warning", "node %s is offline" % node)
        except NodeNotPaired:
            return None, ("error", "node %s isn't paired" % node)
        except SourceError as e:
            red = Redactor(self.ctx.secrets)
            return None, ("warning", red.scrub(str(e)))

    async def check_source(self, obj):
        """``(errors, warnings)`` for saving todo source ``obj``: every provider in
        ``from`` exists and ``addTo`` can add. A node that can't be reached is a
        warning (its providers aren't checked), not an error."""
        if not isinstance(obj, dict) or obj.get("kind") != "todo":
            return [], []
        refs = obj.get("from") if isinstance(obj.get("from"), list) else []
        refs = [r for r in refs if isinstance(r, str) and ":" in r]
        add_to = obj.get("addTo") if isinstance(obj.get("addTo"), str) else None
        nodes = []
        for ref in refs + ([add_to] if add_to else []):
            node = ref.partition(":")[0]
            if node not in nodes:
                nodes.append(node)
        listed = {}  # node -> {name: describe entry} or a problem
        for node in nodes:
            if self._is_local(node):
                listed[node] = {d["name"]: d for d in self.describe()}
            else:
                got, problem = await self._node_providers(node)
                listed[node] = (
                    problem
                    if problem
                    else {d.get("name"): d for d in got if isinstance(d, dict)}
                )
        errors, warnings = [], []
        add_node = add_to.partition(":")[0] if add_to else None
        for node in nodes:
            found = listed[node]
            if isinstance(found, tuple):  # reported once, on addTo when it's there
                field = "addTo" if node == add_node else "from"
                kind, msg = found
                if kind == "error":
                    errors.append("%s: %s" % (field, msg))
                else:
                    warnings.append("%s: %s; not checked" % (field, msg))
        for field, ref in [("from", r) for r in refs] + [("addTo", add_to)]:
            if ref is None:
                continue
            node, _sep, name = ref.partition(":")
            found = listed[node]
            if isinstance(found, tuple):
                continue
            entry = found.get(name)
            if entry is None:
                if field == "addTo" and ref in refs:
                    continue  # already reported under from
                errors.append("%s: %s has no todo provider '%s'" % (field, node, name))
            elif field == "addTo" and entry.get("can_add") is not True:
                errors.append("addTo: %s can't add items" % ref)
        return _dedupe(errors), _dedupe(warnings)
