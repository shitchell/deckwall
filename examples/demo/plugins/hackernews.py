"""Example plugin: the current top Hacker News story (two HTTP calls)."""

KIND = "hackernews"

OPTIONS = {
    "base": {
        "type": "string",
        "default": "https://hacker-news.firebaseio.com/v0",
        "label": "API base URL",
    },
}


async def fetch(options, ctx):
    base = (options.get("base") or OPTIONS["base"]["default"]).rstrip("/")
    ids = await ctx.http_json(base + "/topstories.json")
    if not isinstance(ids, list):
        raise ValueError("topstories: expected a list, got %s" % type(ids).__name__)
    if not ids:
        return None
    item = await ctx.http_json("%s/item/%s.json" % (base, ids[0]))
    if not isinstance(item, dict):
        raise ValueError(
            "item %s: expected an object, got %s" % (ids[0], type(item).__name__)
        )
    return {
        "id": item.get("id"),
        "title": item.get("title"),
        "url": item.get("url"),
        "score": item.get("score"),
        "by": item.get("by"),
        "comments": item.get("descendants", 0),
        "link": "https://news.ycombinator.com/item?id=%s" % item.get("id"),
    }
