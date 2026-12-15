"""The built-in ``text`` todo provider: a markdown checklist file.

Two-space indentation nests; a trailing HTML comment holds the metadata::

    - [ ] Move house <!-- id:k3f9 c:2026-12-09T22:00 -->
      - [x] Book van <!-- id:p01x c:2026-12-09T22:01 d:2026-12-10T08:00 -->

A line without the comment gets an id from its text; deckwall adds the comment the
next time it writes the file. Every other line is kept byte for byte.
"""

import asyncio
import hashlib
import os
import random
import re
import time

from app.sources.file import BOM, FILE_LOCK, atomic_write, newline_of, split_lines
from app.todo import ID_RE, NOT_FOUND, Item, TodoError, TodoProvider

LINE_RE = re.compile(
    r"^(?P<indent>[ \t]*)[-*] \[(?P<mark>[ xX])\](?: (?P<rest>.*?))?(?P<nl>\r?\n)?$"
)
META_RE = re.compile(r"\s*<!--((?:\s*[a-z]+:\S+)*)\s*-->\s*$")
STAMP = "%Y-%m-%dT%H:%M"  # local time, minutes: readable when the file is opened
FENCES = ("```", "~~~")
B36 = "0123456789abcdefghijklmnopqrstuvwxyz"
_rand = random.SystemRandom()


class ParsedFile:
    """``bom`` + ``"".join(lines)`` is the file; ``entries`` are its checklist lines:
    ``{line, level, indent, bullet, mark, item, meta, explicit_id}``."""

    def __init__(self, bom, lines, entries):
        self.bom = bom
        self.lines = lines
        self.entries = entries


def _now():
    return time.time()


def stamp(ts):
    return time.strftime(STAMP, time.localtime(ts))


def _unstamp(value):
    try:
        return time.mktime(time.strptime(value, STAMP))
    except (ValueError, OverflowError):
        return None


def _base36(n):
    out = ""
    while n:
        n, r = divmod(n, 36)
        out = B36[r] + out
    return out or "0"


def text_id(text):
    digest = int(hashlib.sha1(text.strip().encode("utf-8")).hexdigest(), 16)
    return "t" + _base36(digest)[:5]


def new_id(taken):
    while True:
        id = "".join(_rand.choice(B36) for _ in range(4))
        if id not in taken:
            return id


def _level(indent):
    return len(indent.replace("\t", "  ")) // 2


def _meta(rest):
    """``(text, {key: value})`` from a line's text after the mark."""
    m = META_RE.search(rest)
    if not m:
        return rest.strip(), {}
    meta = {}
    for pair in m.group(1).split():
        k, v = pair.split(":", 1)
        meta.setdefault(k, v)
    return rest[: m.start()].strip(), meta


def parse(text):
    bom = ""
    if text.startswith(BOM):
        bom, text = BOM, text[1:]
    lines = split_lines(text)
    entries = []
    fence = None  # the open code fence's marker (``` or ~~~): lines inside aren't items
    for i, line in enumerate(lines):
        head = line.lstrip()[:3]
        if fence is None and head in FENCES:
            fence = head
            continue
        if fence is not None:
            if head == fence:
                fence = None
            continue
        m = LINE_RE.match(line)
        if not m:
            continue
        body, meta = _meta(m.group("rest") or "")
        indent = m.group("indent")
        item = Item(
            None,
            text=body,
            done=m.group("mark") != " ",
            created=_unstamp(meta["c"]) if "c" in meta else None,
            done_at=_unstamp(meta["d"]) if "d" in meta else None,
        )
        entries.append(
            {
                "line": i,
                "level": _level(indent),
                "indent": indent,
                "bullet": line[len(indent)],
                "mark": m.group("mark"),
                "item": item,
                "meta": meta,
                "explicit_id": False,
            }
        )
    _assign_ids(entries)
    stack = []  # entries of the current ancestry, shallowest first
    for e in entries:
        while stack and stack[-1]["level"] >= e["level"]:
            stack.pop()
        e["item"].parent = stack[-1]["item"].id if stack else None
        stack.append(e)
    return ParsedFile(bom, lines, entries)


def _assign_ids(entries):
    """A valid comment id is kept (the first of duplicates); other lines get a
    text-derived id, made unique in file order with ``-2``, ``-3``..."""
    taken = set()
    for e in entries:
        id = e["meta"].get("id")
        if id and ID_RE.match(id) and id not in taken:
            e["item"].id = id
            e["explicit_id"] = True
            taken.add(id)
    for e in entries:
        if e["explicit_id"]:
            continue
        base = text_id(e["item"].text)
        id, n = base, 1
        while id in taken:
            n += 1
            id = "%s-%d" % (base, n)
        e["item"].id = id
        taken.add(id)


def render_line(entry, nl):
    """The entry as a line, its metadata comment written: ``id c d`` then other keys.

    A ``c:``/``d:`` value that doesn't parse is written back as it was (``d:`` only
    while the item is done). An invalid or duplicate ``id:`` is replaced by the
    item's own id: two ids for one line can't both be kept."""
    item = entry["item"]
    mark = entry["mark"]
    if item.done != (mark != " "):
        mark = "x" if item.done else " "
    meta = ["id:" + item.id]
    raw = entry["meta"]
    if item.created is not None:
        meta.append("c:" + stamp(item.created))
    elif "c" in raw:
        meta.append("c:" + raw["c"])
    if item.done and item.done_at is not None:
        meta.append("d:" + stamp(item.done_at))
    elif item.done and "d" in raw:
        meta.append("d:" + raw["d"])
    meta.extend(
        "%s:%s" % (k, v) for k, v in entry["meta"].items() if k not in ("id", "c", "d")
    )
    text = item.text + " " if item.text else ""
    return "%s%s [%s] %s<!-- %s -->%s" % (
        entry["indent"],
        entry["bullet"],
        mark,
        text,
        " ".join(meta),
        nl,
    )


def _reason(e):
    """An OSError's message without its path (paths stay out of errors)."""
    return e.strerror or type(e).__name__


def _ending(line, nl):
    """The line's own ending (``nl`` style when it has one), so the last line of a
    file without a trailing newline stays without one."""
    return nl if line.endswith("\n") else ""


def _subtree(entries, k):
    """Entries ``k`` and its descendants: the run of deeper entries after it."""
    out = [entries[k]]
    for e in entries[k + 1 :]:
        if e["level"] <= entries[k]["level"]:
            break
        out.append(e)
    return out


class TextProvider(TodoProvider):
    """A markdown checklist file (``config["path"]``; relative to the data dir).
    Every method works under ``FILE_LOCK``, re-reading the file; every write
    re-renders every checklist line with its comment, then writes atomically."""

    KIND = "text"
    can_add = True
    can_remove = True
    can_archive = True

    def __init__(self, name, config, ctx):
        super().__init__(name, config, ctx)
        path = self.config.get("path")
        if not path or not isinstance(path, str):
            raise TodoError("text provider needs path")
        self.path = (
            ctx.resolve_path(path) if ctx is not None else os.path.expanduser(path)
        )

    # -- blocking helpers (executor, under FILE_LOCK) -------------------------

    def _load(self):
        try:
            with open(self.path, "r", encoding="utf-8", newline="") as f:
                return parse(f.read())
        except FileNotFoundError:
            return parse("")
        except OSError as e:
            raise TodoError("cannot read todo file: %s" % _reason(e))
        except UnicodeDecodeError:
            raise TodoError("cannot read todo file: not valid UTF-8")

    def _render(self, parsed, drop=()):
        """The file's lines with every checklist line re-rendered and the entries
        whose ids are in ``drop`` left out."""
        nl = newline_of(parsed.lines)
        lines = list(parsed.lines)
        for e in parsed.entries:
            line = lines[e["line"]]
            if e["item"].id in drop:
                lines[e["line"]] = None
            else:
                lines[e["line"]] = render_line(e, _ending(line, nl))
        return lines

    def _save(self, parsed, lines):
        try:
            atomic_write(
                self.path, parsed.bom + "".join(x for x in lines if x is not None)
            )
        except OSError as e:
            raise TodoError("cannot write todo file: %s" % _reason(e))

    def _entry(self, parsed, id):
        for k, e in enumerate(parsed.entries):
            if e["item"].id == id:
                return k, e
        raise TodoError(NOT_FOUND)

    async def _locked(self, fn, *args):
        def work():
            with FILE_LOCK:
                return fn(*args)

        return await asyncio.get_running_loop().run_in_executor(None, work)

    # -- the provider ---------------------------------------------------------

    async def read(self):
        return await self._locked(lambda: [e["item"] for e in self._load().entries])

    async def set_done(self, id, done):
        await self.set_done_many([(id, done)])

    def _set_done_many(self, changes, now):
        parsed = self._load()
        for id, done in changes:
            item = self._entry(parsed, id)[1]["item"]
            if done and not item.done:
                item.done_at = now
            elif not done:
                item.done_at = None
            item.done = bool(done)
        self._save(parsed, self._render(parsed))

    async def set_done_many(self, changes, now=None):
        now = _now() if now is None else now
        await self._locked(self._set_done_many, list(changes), now)

    def _add(self, text, parent):
        parsed = self._load()
        entries = parsed.entries
        nl = newline_of(parsed.lines)
        id = new_id({e["item"].id for e in entries})
        if parent is not None:
            k, pe = self._entry(parsed, parent)
            pos = _subtree(entries, k)[-1]["line"] + 1
            indent, bullet = pe["indent"] + "  ", pe["bullet"]
        else:
            pos = entries[-1]["line"] + 1 if entries else len(parsed.lines)
            indent, bullet = "", "-"
        entry = {
            "indent": indent,
            "bullet": bullet,
            "mark": " ",
            "meta": {},
            "item": Item(id, text=text, created=_now()),
        }
        lines = self._render(parsed)
        if pos == len(lines) and lines and not lines[-1].endswith("\n"):
            lines[-1] += nl
        lines.insert(pos, render_line(entry, nl))
        self._save(parsed, lines)
        return id

    async def add(self, text, parent=None):
        return await self._locked(self._add, text, parent)

    def _remove(self, id):
        parsed = self._load()
        k, _e = self._entry(parsed, id)
        drop = {e["item"].id for e in _subtree(parsed.entries, k)}
        self._save(parsed, self._render(parsed, drop))

    async def remove(self, id):
        await self._locked(self._remove, id)

    def _archive(self, trees, stamps):
        parsed = self._load()
        by_id = {e["item"].id: e for e in parsed.entries}
        for id, ts in stamps.items():
            e = by_id.get(id)
            if e and e["item"].done and e["item"].done_at is None:
                e["item"].done_at = ts
        # Archive only trees that are still whole and done (the file may have
        # changed since the read that chose them).
        drop = set()
        for tree in trees:
            if tree and tree[0] in by_id:
                k = parsed.entries.index(by_id[tree[0]])
                sub = _subtree(parsed.entries, k)
                if all(e["item"].done for e in sub):
                    drop.update(e["item"].id for e in sub)
        if not drop and not stamps:
            return []
        nl = newline_of(parsed.lines)
        if drop:
            moved = [render_line(e, nl) for e in parsed.entries if e["item"].id in drop]
            self._append_archive(moved, nl)
        # Only after the archive is on disk: a crash (or a failing write) in between
        # leaves the items in both files, never in neither; the next archive skips
        # the lines the archive already holds.
        self._save(parsed, self._render(parsed, drop))
        return sorted(drop)

    def _complete_parents(self, stamps):
        parsed = self._load()
        entries = parsed.entries
        changed = False
        # Bottom-up (descendants follow their parent in the file), re-checking
        # each against the file as it is now, under the lock.
        for k in range(len(entries) - 1, -1, -1):
            item = entries[k]["item"]
            if item.id not in stamps or item.done:
                continue
            kids = [e for e in _subtree(entries, k)[1:] if e["item"].parent == item.id]
            if kids and all(e["item"].done for e in kids):
                item.done, item.done_at = True, stamps[item.id]
                changed = True
        if changed:
            self._save(parsed, self._render(parsed))

    async def complete_parents(self, stamps):
        await self._locked(self._complete_parents, dict(stamps))

    def archive_path(self):
        """``<stem>.done.md`` beside the real file (a symlink's target)."""
        return os.path.splitext(os.path.realpath(self.path))[0] + ".done.md"

    def _append_archive(self, lines, nl):
        """Append ``lines``, skipping any the archive already holds verbatim (an
        earlier archive whose main-file write failed). Whole lines, not ids: a
        new item may reuse the 4-char id of one archived long ago."""
        path = self.archive_path()
        try:
            try:
                with open(
                    path, "r", encoding="utf-8", errors="replace", newline=""
                ) as f:
                    have = f.read()
            except FileNotFoundError:
                have = ""
            seen = {x.rstrip("\r\n") for x in split_lines(have)}
            lines = [x for x in lines if x.rstrip("\r\n") not in seen]
            if not lines:
                return
            if have and not have.endswith("\n"):
                lines = [nl] + lines
            with open(path, "a", encoding="utf-8", newline="") as f:
                f.write("".join(lines))
                f.flush()
                os.fsync(f.fileno())
        except OSError as e:
            raise TodoError("cannot write todo archive: %s" % _reason(e))

    async def archive(self, trees, stamps):
        return await self._locked(self._archive, trees, stamps)
