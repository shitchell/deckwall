"""Todo providers: the item model, the shared rules and the provider base class.

Every provider (the built-in ``text`` one, and plugin providers exporting ``PROVIDER``)
subclasses ``TodoProvider`` and implements ``read`` and ``set_done`` (plus ``add``,
``remove`` and ``archive`` when it can). The rules every provider shares (cascade,
progress, archive timing, order) live here, once, as pure functions over lists of
``Item``s, and the base's template methods (``items``, ``toggle``, ``add_item``,
``remove_item``) apply them.
"""

import logging
import re
import time

from app.sources import SourceError

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
TEXT_MAX = 500
NOT_FOUND = "item not found (the list changed); refreshing"
log = logging.getLogger("app.todo")


class TodoError(SourceError):
    """A todo operation failed; the message is safe to show and log."""


class Item:
    """One todo item. ``created``/``done_at`` are epoch seconds or None;
    ``parent`` is a provider-local id; ``provider`` is ``"<node>:<name>"``."""

    __slots__ = (
        "id",
        "text",
        "done",
        "parent",
        "created",
        "done_at",
        "url",
        "provider",
    )

    def __init__(
        self,
        id,
        text="",
        done=False,
        parent=None,
        created=None,
        done_at=None,
        url=None,
        provider=None,
    ):
        self.id = id
        self.text = text
        self.done = done
        self.parent = parent
        self.created = created
        self.done_at = done_at
        self.url = url
        self.provider = provider

    @property
    def key(self):
        """Unique across providers: ``"<node>:<name>/<id>"`` (just the id when
        ``provider`` is unset)."""
        return _wire_key(self.provider, self.id)

    def to_wire(self):
        out = {k: getattr(self, k) for k in self.__slots__}
        out["key"] = self.key
        return out

    def __repr__(self):
        return "Item(%r, done=%r, parent=%r)" % (self.id, self.done, self.parent)


def _wire_key(provider, id):
    return "%s/%s" % (provider, id) if provider else id


def clean_text(text):
    """Text safe to write as one checklist line: no line breaks, no comment
    markers (they would forge a line or a metadata comment), capped, non-empty."""
    text = "" if text is None else str(text)
    text = text.replace("\r", "").replace("\n", "")
    while "<!--" in text or "-->" in text:
        text = text.replace("<!--", "").replace("-->", "")
    text = text.strip()[:TEXT_MAX].strip()
    if not text:
        raise TodoError("text is required")
    return text


def check_item_id(id):
    if not isinstance(id, str) or not ID_RE.match(id):
        raise TodoError("bad item id")
    return id


def _key(item, id=None):
    return (item.provider, item.id if id is None else id)


def _children(items):
    """{(provider, parent id): [child, ...]} in input order; orphans are roots."""
    known = {_key(i) for i in items}
    kids = {}
    roots = []
    for i in items:
        if i.parent is not None and _key(i, i.parent) in known:
            kids.setdefault(_key(i, i.parent), []).append(i)
        else:
            roots.append(i)
    return roots, kids


def _preorder(starts, kids, arrange=None, seen=None):
    """``[(item, depth)]``: each start and its descendants, children right after
    their parent (``arrange(siblings)`` orders each group). Iterative, and each
    item is visited once (``seen``: object ids), so a cycle or a deep chain can't
    recurse or loop forever."""
    arrange = arrange or (lambda group: group)
    seen = set() if seen is None else seen
    out = []
    stack = [(i, 0) for i in reversed(arrange(starts))]
    while stack:
        item, d = stack.pop()
        if id(item) in seen:
            continue
        seen.add(id(item))
        out.append((item, d))
        for c in reversed(arrange(kids.get(_key(item), []))):
            stack.append((c, d + 1))
    return out


def _walk(items, arrange=None):
    """``_preorder`` from the roots; items no root reaches (only a parent cycle
    does that) then start their own trees, in input order."""
    roots, kids = _children(items)
    seen = set()
    out = _preorder(roots, kids, arrange, seen)
    for i in items:
        if id(i) not in seen:
            out.extend(_preorder([i], kids, arrange, seen))
    return out


def _subtree(item, kids):
    return [i for i, _d in _preorder([item], kids)]


def cascade(items, id, done):
    """The ``(id, done)`` changes that setting ``id`` to ``done`` implies, within
    one provider: checking checks every descendant, and the parent when its last
    open child is checked (recursively); unchecking unchecks every ancestor and
    leaves the children as they are."""
    by_id = {i.id: i for i in items}
    if id not in by_id:
        raise TodoError(NOT_FOUND)
    _roots, kids = _children(items)
    state = {i.id: i.done for i in items}
    changes = [(id, done)]
    state[id] = done
    target = by_id[id]
    if done:
        for d in _subtree(target, kids)[1:]:
            if not state[d.id]:
                state[d.id] = True
                changes.append((d.id, True))
    node = target
    climbed = {target.id}
    while node.parent is not None and node.parent in by_id:
        if node.parent in climbed:  # a parent cycle: stop
            break
        climbed.add(node.parent)
        parent = by_id[node.parent]
        if done:
            if state[parent.id] or not all(
                state[c.id] for c in kids.get(_key(parent), [])
            ):
                break
            state[parent.id] = True
            changes.append((parent.id, True))
        elif state[parent.id]:
            state[parent.id] = False
            changes.append((parent.id, False))
        node = parent
    return changes


def progress(items):
    """``{item.key: {"done", "total"}}`` over direct children; leaves are absent.
    Keyed by ``Item.key`` so a merged list with the same id in two providers is safe."""
    _roots, kids = _children(items)
    return {
        _wire_key(*k): {"done": sum(1 for c in cs if c.done), "total": len(cs)}
        for k, cs in kids.items()
    }


def depth_of(items):
    """``{item.key: depth}`` (0 = top level)."""
    return {i.key: d for i, d in _walk(items)}


def _siblings(group):
    open_ = [i for i in group if not i.done]
    done = [i for i in group if i.done]
    stamped = [i for i in done if i.done_at is not None]
    stamped.sort(key=lambda i: -i.done_at)  # stable: file order among equals
    return open_ + stamped + [i for i in done if i.done_at is None]


def order(items):
    """Open siblings first in input (file) order, then done siblings newest
    ``done_at`` first (missing last), at every level; children follow their parent."""
    return [i for i, _d in _walk(items, _siblings)]


def finished_trees(items, older_than, now):
    """``[[ids]]``: top-level trees whose items are all done and whose newest
    ``done_at`` is at least ``older_than`` seconds before ``now``."""
    roots, kids = _children(items)
    out = []
    for r in roots:
        sub = _subtree(r, kids)
        if not all(i.done and i.done_at is not None for i in sub):
            continue
        if max(i.done_at for i in sub) <= now - older_than:
            out.append([i.id for i in sub])
    return out


def completed_parents(items, now):
    """``{id: done_at}``: open items that have children, all done, within one
    provider. Applied bottom-up, so a parent completed here counts as a done child
    of its own parent. ``done_at`` is the newest child's (``now`` when no child has
    one). The reverse (a done parent with an open child) is left alone."""
    _roots, kids = _children(items)
    state = {_key(i): (i.done, i.done_at) for i in items}
    out = {}
    for item, _d in sorted(_walk(items), key=lambda pair: -pair[1]):
        cs = kids.get(_key(item))
        if item.done or not cs or not all(state[_key(c)][0] for c in cs):
            continue
        stamps = [state[_key(c)][1] for c in cs if state[_key(c)][1] is not None]
        ts = max(stamps) if stamps else now
        state[_key(item)] = (True, ts)
        out[item.id] = ts
    return out


class TodoProvider:
    """A todo backend. ``name`` is its key in ``settings.todo.providers``,
    ``config`` that entry (a dict), ``ctx`` the ``SourceContext``."""

    KIND = None
    can_add = False
    can_remove = False
    can_archive = False

    def __init__(self, name, config, ctx):
        self.name = name
        self.config = config or {}
        self.ctx = ctx

    # -- what a provider implements ------------------------------------------

    async def read(self):
        """All items, in file (or backend) order."""
        raise NotImplementedError

    async def set_done(self, id, done):
        raise NotImplementedError

    async def set_done_many(self, changes, now=None):
        """Apply ``[(id, done)]``; ``now`` is the ``done_at`` for newly done items.
        Override to write once."""
        for id, done in changes:
            await self.set_done(id, done)

    async def add(self, text, parent=None):
        """Add an item; returns its id."""
        raise TodoError("%s can't add items" % self.KIND)

    async def remove(self, id):
        """Delete an item and its subtree."""
        raise TodoError("%s can't remove items" % self.KIND)

    async def archive(self, trees, stamps):
        """Move ``trees`` (``[[ids]]``) out of the list after stamping ``done_at``
        from ``stamps`` (``{id: now}``) on done items that lack one. Returns the ids
        it actually archived (None: all of ``trees``); only those are hidden."""
        raise TodoError("%s can't archive items" % self.KIND)

    async def complete_parents(self, stamps):
        """Mark the open items in ``stamps`` (``{id: done_at}``, bottom-up order)
        done with that ``done_at``, each only if all its children are (still) done.
        Called by ``items()`` when a read finds a parent whose children were all
        checked outside deckwall. The default writes nothing: the read shows the
        parents done anyway (derived), and a read never calls ``set_done``."""
        return None

    # -- template methods (the shared rules) ---------------------------------

    async def items(self, now=None, archive_after=86400):
        """Read, mark done the parents whose children are all done, start the
        archive timer of done items without ``done_at``, and archive (or, without
        ``can_archive``, hide) finished trees that are old."""
        now = time.time() if now is None else now
        items = await self.read()
        await self._finish_parents(items, now)
        if self.can_archive:
            stamps = {i.id: now for i in items if i.done and i.done_at is None}
            for i in items:
                if i.id in stamps:
                    i.done_at = now
        else:
            stamps = {}
        trees = finished_trees(items, archive_after, now)
        gone = {id for t in trees for id in t}
        if self.can_archive and (trees or stamps):
            try:
                archived = await self.archive(trees, stamps)
            except Exception as e:
                # A failed archive must not hide the list: log, show everything.
                log.warning(
                    "todo provider %s: archive failed: %s",
                    self.name,
                    e if isinstance(e, TodoError) else type(e).__name__,
                )
                archived = ()
            if archived is not None:
                gone = set(archived)
        return [i for i in items if i.id not in gone]

    async def _finish_parents(self, items, now):
        """The cascade's "last open child checks the parent", also on read: the
        children may have been checked outside deckwall (the file edited by hand)."""
        stamps = completed_parents(items, now)
        if not stamps:
            return
        for i in items:
            if i.id in stamps:
                i.done, i.done_at = True, stamps[i.id]
        try:
            await self.complete_parents(stamps)
        except Exception as e:
            # A failed write must not break the read: log, show them done anyway.
            log.warning(
                "todo provider %s: completing parents failed: %s",
                self.name,
                e if isinstance(e, TodoError) else type(e).__name__,
            )

    async def _known(self, id):
        check_item_id(id)
        items = await self.read()
        if not any(i.id == id for i in items):
            raise TodoError(NOT_FOUND)
        return items

    async def toggle(self, id, done=None, now=None):
        """Set (``done`` None: flip) an item and apply the cascade in one call."""
        items = await self._known(id)
        if done is None:
            done = not next(i for i in items if i.id == id).done
        changes = cascade(items, id, bool(done))
        await self.set_done_many(changes, time.time() if now is None else now)
        return changes

    async def add_item(self, text, parent=None):
        if not self.can_add:
            raise TodoError("%s can't add items" % self.KIND)
        text = clean_text(text)
        if parent is not None:
            await self._known(parent)
        return await self.add(text, parent)

    async def remove_item(self, id):
        if not self.can_remove:
            raise TodoError("%s can't remove items" % self.KIND)
        await self._known(id)
        await self.remove(id)


# The built-in providers, by kind. Imported last: ``text`` subclasses the base above.
from app.todo.text import TextProvider  # noqa: E402

BUILTIN = {"text": TextProvider}
