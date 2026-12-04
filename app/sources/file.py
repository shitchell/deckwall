"""``file`` sources, plus the markdown-checklist parser used by actions."""

import re

from app.sources import SourceError
from app.sources.command import parse_text

CHECK_RE = re.compile(r"^\s*[-*] \[([ xX])\](?: (.*?))?\r?$")
BOM = "\ufeff"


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
