"""``plugin`` sources call ``plugins.get(KIND).fetch(options, ctx)``."""

from app.sources import SourceError


def get_plugin(ctx, kind):
    module = ctx.plugins.get(kind) if ctx.plugins is not None else None
    if module is None:
        raise SourceError("unknown plugin: %r" % (kind,))
    return module


async def fetch(src, ctx):
    return await get_plugin(ctx, src.get("plugin")).fetch(src.get("options") or {}, ctx)
