"""``album`` sources: photos from one or more albums."""

import fnmatch
import random
import urllib.parse

from app.sources import SourceError


def media_url(album, path):
    segs = [album] + path.split("/")
    return "/media/" + "/".join(urllib.parse.quote(s, safe="") for s in segs)


def _matches(photo, pattern):
    target = photo["path"] if "/" in pattern else photo["name"]
    return fnmatch.fnmatchcase(target, pattern)


async def fetch(src, ctx):
    if ctx.albums is None:
        raise SourceError("albums are not available")
    names = src.get("albums") or []
    pattern = src.get("filter")
    items = []
    for album in names:
        try:
            photos = ctx.albums.list_photos(album, bool(src.get("recursive")))
        except Exception as e:
            raise SourceError("album %r: %s" % (album, e))
        for p in photos:
            if pattern and not _matches(p, pattern):
                continue
            items.append(
                {
                    "album": album,
                    "path": p["path"],
                    "name": p["name"],
                    "mtime": p["mtime"],
                    "url": media_url(album, p["path"]),
                }
            )
    order = src.get("order") or "name"
    if order == "name":
        items.sort(key=lambda i: (i["name"], i["album"], i["path"]))
    elif order == "mtime":
        items.sort(key=lambda i: (i["mtime"], i["album"], i["path"]))
    elif order == "random":
        random.shuffle(items)
    else:
        raise SourceError("unknown order: %r" % (order,))
    return items
