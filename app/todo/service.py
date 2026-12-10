"""This node's todo providers: built from ``settings.todo.providers``, read and acted
on locally. (Across nodes, ``addTo`` checks and plugin providers come later.)"""

import asyncio
import logging
import time
import traceback

from app.sources import Redactor, SourceError
from app.todo import BUILTIN, Item, TodoError, check_item_id, depth_of, order
from app.todo import progress as progress_of

DEFAULT_ARCHIVE_AFTER = 86400.0
OPS = ("toggle", "add", "remove")
ITEM_FIELDS = Item.__slots__


GENERIC_ERROR = "todo provider failed (see log)"
log = logging.getLogger("app.todo")


def _client_error(e, red, name):
    """The message a client may see: a ``SourceError``'s own (scrubbed); for
    anything else (an OSError carries paths) a generic one, the details logged."""
    if isinstance(e, SourceError):
        return red.scrub(str(e))
    tb = "".join(traceback.format_exception(type(e), e, e.__traceback__))
    log.error("todo provider %s failed:\n%s", name, red.scrub(tb))
    return GENERIC_ERROR


class TodoService:
    def __init__(self, settings, plugins, ctx, nodes=None, clock=time.time):
        self.settings = settings  # a callable returning the effective settings
        self.plugins = plugins
        self.ctx = ctx
        self.nodes = nodes
        self.clock = clock
        self._locks = {}  # provider name -> (loop, asyncio.Lock)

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
        if cls is None:
            raise TodoError("unknown todo provider kind '%s'" % kind)
        return cls(name, config, self.ctx if ctx is None else ctx)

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

    def _default_add_to(self, src):
        """``addTo``, as one of ``_refs(src)``. Without ``from`` the refs are
        ``"<this node>:<name>"``, so a local ``addTo`` ("home:x") is renamed to
        match, and a missing one is this node's first provider that can add."""
        add_to = src.get("addTo")
        if src.get("from"):
            return add_to or None
        prefix = self.node_name()
        if add_to:
            name, local = self._split(add_to)
            return "%s:%s" % (prefix, name) if local else add_to
        for d in self.describe():
            if d["can_add"]:
                return "%s:%s" % (prefix, d["name"])
        return None

    async def _read_ref(self, ref):
        name, local = self._split(ref)
        if not local:
            node = ref.partition(":")[0]
            return {
                "state": "error",
                "error": "node %s: remote todo providers aren't supported yet" % node,
                "items": [],
                "can_add": False,
                "can_remove": False,
            }
        return (await self.read_local([name]))[name]

    async def read(self, src):
        """The value of a todo source (shape: plan 2026-12-09-todo, Task 5)."""
        refs = self._refs(src)
        add_to = self._default_add_to(src)
        now = self.clock()
        items, caps, providers, states = [], {}, [], {}
        for ref in refs:
            got = await self._read_ref(ref)
            states[ref] = got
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
                    "at": now,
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
                offline=False,
                can_add=caps[item.provider][0],
                can_remove=caps[item.provider][1],
            )
            out.append(w)
        done = sum(1 for w in out if w["done"])
        add_state = states[add_to]["state"] if add_to in states else None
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

    async def act(self, src, name, args):
        """Run the implicit todo action ``name`` (toggle/add/remove) of ``src``,
        on the provider the args name (``add`` without a parent: ``addTo``)."""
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
        if ref not in self._refs(src):
            raise TodoError("provider %s is not in this list" % ref)
        pname, local = self._split(ref)
        if not local:
            node = ref.partition(":")[0]
            raise TodoError(
                "node %s: remote todo providers aren't supported yet" % node
            )
        op_args = {k: v for k, v in args.items() if k != "provider"}
        return await self.act_local(pname, name, op_args)
