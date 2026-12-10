"""``file`` sources, plus the markdown-checklist parser used by actions."""

import os
import re
import tempfile
import threading

from app.sources import SourceError
from app.sources.command import parse_text

CHECK_RE = re.compile(r"^\s*[-*] \[([ xX])\](?: (.*?))?\r?$")
BOM = "\ufeff"

# One process-wide lock for read-modify-write of checklist files: the
# ``checklist.*`` action builtins and the todo ``text`` provider share it, so the
# two can't interleave on one file.
FILE_LOCK = threading.Lock()


def atomic_write(path, text):
    # Write through symlinks, so a linked checklist stays a link.
    path = os.path.realpath(path)
    try:
        mode = os.stat(path).st_mode & 0o7777
    except FileNotFoundError:
        mode = None
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def newline_of(lines):
    """The file's line ending: that of its first terminated line, else ``\\n``."""
    for line in lines:
        if line.endswith("\n"):
            return "\r\n" if line.endswith("\r\n") else "\n"
    return "\n"


def split_lines(text):
    """Lines with their endings kept, so ``"".join`` gives back ``text``."""
    return re.findall(r"[^\n]*\n|[^\n]+$", text)


def checklist_items(lines):
    items = []
    for i, line in enumerate(lines):
        m = CHECK_RE.match(line.rstrip("\n"))
        if m:
            items.append(
                {
                    "id": str(i),
                    "text": m.group(2) or "",
                    "done": m.group(1) != " ",
                    "line": i,
                }
            )
    return items


def read_text(path):
    """``(bom, text)``: a leading UTF-8 BOM is split off so parsers never see it."""
    try:
        with open(path, "r", encoding="utf-8", newline="") as f:
            text = f.read()
    except OSError as e:
        raise SourceError("cannot read file: %s" % e.strerror)
    if text.startswith(BOM):
        return BOM, text[1:]
    return "", text


async def fetch(src, ctx):
    path = src.get("path")
    if not path:
        raise SourceError("path is required")
    _bom, text = read_text(ctx.resolve_path(path))
    fmt = src.get("format") or "text"
    if fmt == "md-checklist":
        return checklist_items(split_lines(text))
    return parse_text(text, fmt)
