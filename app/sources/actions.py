"""Source actions: http templates, checklist builtins, plugin actions."""

import asyncio
import inspect
import os
import tempfile
import threading

from app.sources import Redactor, SourceError, template_ctx
from app.sources import http
from app.sources.file import CHECK_RE, checklist_items, read_text, split_lines
from app.sources.plugin import get_plugin
from app.template import render_obj

_file_lock = threading.Lock()


def _atomic_write(path, text):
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


def _find(items, args):
    """The item named by ``args.id`` and/or ``args.text``. With both, both must
    match: a stale id (the file changed under the client) must not hit the
    wrong line."""
    has_id = args.get("id") is not None
    has_text = args.get("text") is not None
    if not (has_id or has_text):
        raise SourceError("args.id or args.text is required")
    want_text = str(args["text"]).strip() if has_text else None
    for item in items:
        if has_id and item["id"] != str(args["id"]):
            continue
        if has_text and item["text"].strip() != want_text:
            continue
        return item
    if has_id and has_text:
        raise SourceError("checklist changed, refresh")
    key = "id" if has_id else "text"
    raise SourceError("no checklist item with %s %r" % (key, args[key]))


def _newline(lines):
    for line in lines:
        if line.endswith("\n"):
            return "\r\n" if line.endswith("\r\n") else "\n"
    return "\n"


def _edit_checklist(op, path, args):
    """Blocking; run in the executor. The lock serialises read-modify-write."""
    with _file_lock:
        if op == "add" and not os.path.exists(path):
            bom, text = "", ""
        else:
            bom, text = read_text(path)
        lines = split_lines(text)
        items = checklist_items(lines)
        if op == "add":
            if not args.get("text"):
                raise SourceError("args.text is required")
            nl = _newline(lines)
            pos = items[-1]["line"] + 1 if items else len(lines)
            if pos == len(lines) and lines and not lines[-1].endswith("\n"):
                lines[-1] += nl
            lines.insert(pos, "- [ ] %s%s" % (str(args["text"]).strip(), nl))
        else:
            i = _find(items, args)["line"]
            if op == "toggle":
                m = CHECK_RE.match(lines[i])
                mark = " " if m.group(1) != " " else "x"
                lines[i] = lines[i][: m.start(1)] + mark + lines[i][m.end(1) :]
            elif op == "remove":
                del lines[i]
        _atomic_write(path, bom + "".join(lines))
        return checklist_items(lines)


BUILTINS = {
    "checklist.toggle": "toggle",
    "checklist.add": "add",
    "checklist.remove": "remove",
}


async def _builtin(src, name, args, ctx):
    op = BUILTINS.get(name)
    if op is None:
        raise SourceError("unknown builtin: %r" % (name,))
    if src.get("kind") != "file" or src.get("format") != "md-checklist":
        raise SourceError("%s needs a file source with format md-checklist" % name)
    path = render_obj(src.get("path"), template_ctx(src), secrets=ctx.secrets)
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        None, _edit_checklist, op, ctx.resolve_path(path), args
    )


async def _plugin(src, name, args, ctx):
    module = get_plugin(ctx, src.get("plugin"))
    fn = (getattr(module, "ACTIONS", None) or {}).get(name)
    if fn is None:
        raise SourceError("plugin %r has no action %r" % (src.get("plugin"), name))
    options = render_obj(
        src.get("options") or {}, template_ctx(src), secrets=ctx.secrets
    )
    result = fn(options, args, ctx)
    if inspect.isawaitable(result):
        result = await result
    return result


async def _dispatch(src, name, args, ctx, item):
    ctx.refresh_settings()  # action templates see a hand-edited clock/units too
    spec = (src.get("actions") or {}).get(name)
    if not isinstance(spec, dict):
        raise SourceError("source %r has no action %r" % (src.get("id"), name))
    if "builtin" in spec:
        return await _builtin(src, spec["builtin"], args, ctx)
    if "plugin" in spec:
        return await _plugin(src, spec["plugin"], args, ctx)
    tctx = template_ctx(src, args=args, item=item)
    rendered = render_obj(spec, tctx, secrets=ctx.secrets)
    return await http.request(rendered, src)


async def invoke(src, name, args, ctx, item=None):
    """Run ``src.actions[name]`` and emit ``action.done`` / ``action.failed``.

    Resolved secrets are scrubbed from the error (raised and emitted)."""
    args = args or {}
    red = Redactor(ctx.secrets)
    ctx = red.context(ctx)
    event = {"source": src.get("id"), "action": name, "args": args}
    if item is not None:
        event["item"] = item
    try:
        try:
            result = await _dispatch(src, name, args, ctx, item)
        except (SourceError, asyncio.CancelledError):
            raise
        except Exception as e:
            raise SourceError("%s: %s" % (type(e).__name__, e))
    except SourceError as e:
        err = red.error(e)
        ctx.emit("action.failed", error=str(err), **event)
        raise err from None
    ctx.emit("action.done", result=result, **event)
    return result
