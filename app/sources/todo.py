"""The ``todo`` source kind: this node's (or, with ``from``, several nodes') todo
providers, merged and ordered by the node's ``TodoService`` (app/todo/service.py)."""

from app.sources import SourceError


async def fetch(src, ctx):
    todo = getattr(ctx, "todo", None)
    if todo is None:
        raise SourceError("todo lists aren't available here")
    return await todo.read(src)
