"""The JSON/SSE HTTP API (plan §1.9). ``build_router(app)`` returns an ``httpd.Router``.

``app`` is a ``server.App``: it carries ``store``, ``bus``, ``albums``, ``plugins``,
``scheduler``, ``screen``, ``auth``, ``nodes``, ``webhooks``, ``clients``,
``source_ctx``, ``role``, ``log_path`` and ``run(fn, *args)`` (executor helper).

Request guards (one ``before`` hook, in order):

1. Host allowlist (DNS rebinding): IP literals, ``localhost``, the node name (and
   ``<name>.local``) and ``settings.server.allowedHosts``; anything else -> 421.
2. ``Origin: null`` (sandboxed frames, e.g. html cards) -> 403; a non-GET/HEAD request
   whose ``Origin`` host:port differs from its ``Host`` -> 403 (CSRF).
3. Non-GET/HEAD requests with a body or a Content-Type must be ``application/json``
   (``multipart/form-data`` only on the photo upload route) -> 415.
4. Auth (-> 401).
   - Every node: ``POST /api/node/prove`` is open (it reveals nothing without the node
     token; throttled per client IP and overall, see ``app.auth.begin_prove``).
   - Satellite: everything except ``GET /api/health`` needs ``Bearer <node token>``, an
     API token or a PIN session.
   - Home: ``/api/sources/{id}/run`` needs the node token (or a credential) whenever one
     is set; ``POST/DELETE /api/auth/node-token`` always need a session or API token.
     When a PIN is set, every other non-GET endpoint except login/logout and the
     kiosk's ``POST /api/client/state`` / ``/api/client/event`` (strictly validated), plus
     ``GET /api/secrets``, ``/api/logs``, ``/api/auth/tokens`` and ``/api/nodes/{name}/…``,
     needs the session cookie or an API token.
   - Home, in the routes themselves: forwarding a source action to a satellite,
     ``POST /api/open`` and every write to a satellite's config through
     ``/api/nodes/{name}/...`` (``app/node_config.py``) need a loopback client (the
     kiosk) or a session/API token, PIN or not (-> 403). Its GETs are protected GETs.

Blocking work (config files, secrets, PBKDF2, album files) runs in the executor.
"""

import asyncio
import ipaddress
import json
import os
import re
import time
import urllib.parse

from app import VERSION, expr, registry, schemas
from app.albums import AlbumError, is_photo
from app.auth import COOKIE
from app.config import (
    KINDS,
    ReadOnlyError,
    ValidationError,
    check_id,
    node_token_secret,
    patch_obj,
    validate,
)
from app.httpd import SSE, HTTPError, Response, Router, content_disposition
from app.sources import (
    Redactor,
    SourceError,
    run_source as run_src,
    test_source,
    timeout_of,
)
from app.nodes import node_address
from app.scheduler import is_local_node
from app.sources.actions import invoke, source_actions
from app.todo import TodoError
from app.todo.service import OPS as TODO_OPS
from app import node_config, update_api

LIVE_TYPES = (
    "source.changed",
    "source.error",
    "screen.changed",
    "config.changed",
    "node.online",
    "node.offline",
    "node.moved",
    "screen.reload",
)
LIVE_WHEN = "type in [%s]" % ", ".join("'%s'" % t for t in LIVE_TYPES)
RUN_MAX_AGE = 5.0  # seconds a cached value counts as fresh for /run
ACTION_REFRESH_WAIT = 5.0  # seconds an action waits for its source to refresh
MAX_LOG_LINES = 5000
_UPLOAD_SUFFIX = "/photos"
_SECRETISH = (("auth", "pin"), ("auth", "tokens"), ("node", "token"))


# --------------------------------------------------------------------- helpers


def ok(**extra):
    return Response.json(dict({"ok": True}, **extra))


def body_obj(req, required=False):
    """The JSON body as a dict ({} when empty and not required)."""
    if not req.body:
        if required:
            raise HTTPError(400, "a JSON object body is required")
        return {}
    data = req.json()
    if not isinstance(data, dict):
        raise HTTPError(400, "the JSON body must be an object")
    return data


def json_safe(value):
    """``value`` if JSON-serialisable, else a copy with unknown types as strings."""
    try:
        json.dumps(value)
        return value
    except (TypeError, ValueError):
        return json.loads(json.dumps(value, default=str))


def parse_int(value, name):
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise HTTPError(400, "%s must be an integer" % name)


def parse_when(req):
    """``?when=`` validated up front (the bus would silently match nothing)."""
    when = req.query.get("when") or None
    if when:
        try:
            expr.parse(when)
        except expr.ExprError as e:
            raise HTTPError(400, "invalid when: %s" % e)
    return when


def last_event_id(req):
    """``Last-Event-ID`` header, else ``?last_event_id=`` (header wins)."""
    raw = req.headers.get("last-event-id")
    if raw is None or raw.strip() == "":
        raw = req.query.get("last_event_id")
    return parse_int(raw, "last event id")


def secretish_settings(obj):
    """Paths of secret-ish values in a settings object (they belong in secrets)."""
    found = []
    if not isinstance(obj, dict):
        return found
    for section, key in _SECRETISH:
        sect = obj.get(section)
        if isinstance(sect, dict) and sect.get(key) is not None:
            found.append("%s.%s" % (section, key))
    nodes = obj.get("nodes")
    if isinstance(nodes, dict):
        for name, node in nodes.items():
            if isinstance(node, dict) and node.get("token") is not None:
                found.append("nodes.%s.token" % name)
    return found


async def with_pings(sub, every):
    """Yield events from ``sub``, or None after ``every`` seconds without one."""
    nxt = None
    try:
        while True:
            if nxt is None:
                nxt = asyncio.ensure_future(sub.__anext__())
            done, _ = await asyncio.wait({nxt}, timeout=every)
            if not done:
                yield None
                continue
            fut, nxt = nxt, None
            try:
                event = fut.result()
            except StopAsyncIteration:
                return
            yield event
    finally:
        if nxt is not None and not nxt.done():
            nxt.cancel()
        sub.close()


def _is_upload(req):
    p = req.path
    return (
        req.method == "POST"
        and p.startswith("/api/albums/")
        and p.endswith(_UPLOAD_SUFFIX)
        and p.count("/") == 4
    )


def _is_run(req):
    parts = req.path.split("/")
    return (
        req.method == "POST"
        and len(parts) == 5
        and parts[1:3] == ["api", "sources"]
        and parts[4] == "run"
    )


_PUBLIC = {("POST", "/api/login"), ("POST", "/api/logout")}
# Open even with a PIN on a home node, so a kiosk that never logged in still reports
# what it shows (bodies are validated strictly). Satellites never exempt them.
_CLIENT_REPORTS = {("POST", "/api/client/state"), ("POST", "/api/client/event")}
# Open on every node, whatever the role or PIN: a node proof reveals nothing without the
# node token (design 2026-12-15-node-follow).
_PROVE = ("POST", "/api/node/prove")
_NONCE_RE = re.compile(r"^[0-9a-f]{32,128}$")
_DEFAULT_PORTS = {"http": "80", "https": "443"}


def _split_host(value):
    """``(host, port)`` from a Host header value (``[v6]:port`` aware), lower-cased."""
    v = value.strip().lower()
    if v.startswith("["):
        end = v.find("]")
        if end < 0:
            return v, None
        rest = v[end + 1 :]
        return v[1:end], rest[1:] if rest.startswith(":") else None
    if v.count(":") == 1:
        host, port = v.split(":")
        return host, port
    return v, None


def _is_ip(host):
    try:
        ipaddress.ip_address(host.split("%", 1)[0])
        return True
    except ValueError:
        return False


def host_allowed(value, settings, node_name):
    """Host allowlist (DNS-rebinding guard): IP literals, localhost, the node name
    (and ``<name>.local``) and ``settings.server.allowedHosts``."""
    host = _split_host(value)[0].rstrip(".")
    if not host or _is_ip(host) or host == "localhost":
        return True
    name = (node_name(settings) or "").lower()
    if name and host in (name, name + ".local"):
        return True
    extra = (settings.get("server") or {}).get("allowedHosts") or []
    return host in {str(h).lower().rstrip(".") for h in extra if isinstance(h, str)}


def same_origin(origin, host):
    """True when ``origin``'s host:port is the request's Host (default ports implied)."""
    if not host:
        return False
    parts = urllib.parse.urlsplit(origin.strip().lower())
    if not parts.scheme or not parts.netloc:
        return False
    default = _DEFAULT_PORTS.get(parts.scheme)
    o_host, o_port = _split_host(parts.netloc)
    h_host, h_port = _split_host(host)
    return o_host == h_host and (o_port or default) == (h_port or default)


_PROTECTED_GETS = ("/api/secrets", "/api/logs", "/api/auth/tokens")
# GET /api/nodes/<name>/...: a satellite answers only with its node token, so the home
# node relays its plugins, config, secrets' names, schemas... only to an authenticated
# caller (app/node_config.py).
_PROTECTED_GET_RE = re.compile(r"^/api/nodes/[^/]+/.")


def _protected_get(path):
    return path in _PROTECTED_GETS or bool(_PROTECTED_GET_RE.match(path))


UNSAFE_URL = "URL has characters that can't be passed safely"
# Whitespace, C0/C1 controls, quotes and backticks: never part of a well-formed URL,
# and what would let a URL break out of an argument if an opener ever hit a shell.
_UNSAFE_URL_RE = re.compile("[\\s\x00-\x1f\x7f-\x9f\"'`]")


def url_passable(url):
    """True when ``url`` has no character that could break out of an argv slot."""
    return isinstance(url, str) and not _UNSAFE_URL_RE.search(url)


def is_loopback(req):
    """True when the request's peer is a loopback address (the kiosk on this device)."""
    host = req.client[0] if getattr(req, "client", None) else ""
    try:
        ip = ipaddress.ip_address(str(host).split("%", 1)[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return (mapped or ip).is_loopback


# ---------------------------------------------------------------------- router


def build_router(app):
    r = Router()
    run = app.run

    # --- guards ---------------------------------------------------------

    def deny(status, message):
        return Response.json({"error": message}, status)

    def guard(req):
        safe = req.method in ("GET", "HEAD")
        host = req.headers.get("host")
        if host is not None and not host_allowed(host, app.settings(), app.nodes.name):
            return deny(
                421, "unknown Host %r (see settings.server.allowedHosts)" % host
            )
        origin = req.headers.get("origin")
        if origin is not None and origin.strip().lower() == "null":
            return deny(403, "requests from opaque origins are not allowed")
        if not safe and origin is not None and not same_origin(origin, host):
            return deny(403, "cross-origin request refused")
        if not safe:
            ctype = req.headers.get("content-type")
            if req.body or ctype is not None:
                mime = (ctype or "").split(";")[0].strip().lower()
                if mime != "application/json" and not (
                    mime == "multipart/form-data" and _is_upload(req)
                ):
                    return deny(415, "Content-Type must be application/json")

        auth = app.auth
        if (req.method, req.path) == _PROVE:
            return None
        if app.role == "satellite":
            # Everything but health needs a node token, an API token or a session.
            if safe and req.path == "/api/health":
                return None
            if auth.node_authenticated(req) or auth.credentialed(req):
                return None
            return deny(401, "node token or API token required")
        if _is_run(req) and auth.node_token_set():
            if auth.node_authenticated(req) or auth.credentialed(req):
                return None
            return deny(401, "node token required")
        if req.path == "/api/auth/node-token" and not safe:
            # Always needs a real credential, PIN or not.
            if auth.credentialed(req):
                return None
            return deny(401, "authentication required (session or API token)")
        if (req.method, req.path) in _PUBLIC or (
            req.method,
            req.path,
        ) in _CLIENT_REPORTS:
            return None
        needs = not safe or _protected_get(req.path)
        if needs and not auth.authenticated(req):
            return deny(401, "authentication required")
        return None

    r.before(guard)

    def require_kiosk_or_login(req):
        """Satellite writes and browser launches from a home node: the kiosk on this
        device (loopback) or a real credential (PIN session or API token). Without a
        PIN, ``authenticated()`` is true for everyone, so it isn't enough here.
        A satellite's own routes already need the node token."""
        if app.role == "satellite":
            return
        if is_loopback(req) or app.auth.credentialed(req):
            return
        raise HTTPError(403, "remote actions need the kiosk or a login")

    def route(method, pattern):
        def deco(fn):
            r.add(method, pattern, fn)
            return fn

        return deco

    # --- health / auth --------------------------------------------------

    @route("GET", "/api/health")
    async def health(req):
        name = await run(app.nodes.name)
        return Response.json(
            {
                "ok": True,
                "version": VERSION,
                "role": app.role,
                "node": name,
                "uptime": round(time.time() - app.started, 1),
                "auth": {
                    "pin": app.auth.pin_set(),
                    "authenticated": app.auth.authenticated(req),
                },
            }
        )

    def session_days():
        days = (app.store.settings().get("auth") or {}).get("sessionDays", 365)
        return days if isinstance(days, (int, float)) and days > 0 else 365

    def with_session(resp, days):
        resp.set_cookie(COOKIE, app.auth.new_session(days), max_age=int(days * 86400))
        return resp

    @route("POST", "/api/login")
    async def login(req):
        data = body_obj(req, required=True)
        if not app.auth.pin_set():
            return ok(pin=False)
        ip = req.client[0] if req.client else "?"
        wait = app.auth.begin_login(ip)  # reserved before hashing
        if wait is not None:
            resp = Response.json({"error": "too many wrong PINs; try again later"}, 429)
            resp.set_header("Retry-After", str(int(wait) + 1))
            return resp
        good = False
        try:
            good = await run(app.auth.check_pin, data.get("pin"))
        finally:
            app.auth.end_login(ip, good)
        if not good:
            raise HTTPError(401, "wrong PIN")
        days = await run(session_days)
        return with_session(ok(pin=True), days)

    @route(*_PROVE)
    async def node_prove(req):
        """Prove this node holds its node token, for a home that heard it at a new
        address: ``{nonce}`` -> ``{node, mac}`` (``app.auth.node_proof``), bound to the
        address this request reached (this server's own socket, not the Host
        header)."""
        ip = req.client[0] if req.client else "?"
        wait = app.auth.begin_prove(ip)
        if wait is not None:
            resp = Response.json({"error": "too many requests; try again later"}, 429)
            resp.set_header("Retry-After", str(int(wait) + 1))
            return resp
        nonce = body_obj(req, required=True).get("nonce")
        if not isinstance(nonce, str) or not _NONCE_RE.match(nonce):
            raise HTTPError(400, "nonce must be 32-128 lower-case hex characters")
        name = await run(app.nodes.name)
        address = node_address(*req.local[:2])
        mac = await run(app.auth.node_proof, name, address, nonce)
        if mac is None:
            raise HTTPError(403, "this node has no usable node token")
        return Response.json({"node": name, "mac": mac})

    @route("POST", "/api/logout")
    async def logout(req):
        resp = ok()
        resp.set_cookie(COOKIE, "", max_age=0)
        return resp

    @route("POST", "/api/auth/pin")
    async def set_pin(req):
        data = body_obj(req, required=True)
        if "pin" not in data:
            raise HTTPError(400, "pin is required (a string, or null to clear)")
        try:
            await run(app.auth.set_pin, data["pin"])
        except ValueError as e:
            raise HTTPError(400, str(e))
        resp = ok(pin=data["pin"] is not None)
        if data["pin"] is not None:
            # Keep the caller logged in under the new PIN.
            with_session(resp, await run(session_days))
        return resp

    @route("GET", "/api/auth/tokens")
    async def list_tokens(req):
        return Response.json({"names": await run(app.auth.token_names)})

    @route("POST", "/api/auth/tokens")
    async def create_token(req):
        name = body_obj(req, required=True).get("name")
        try:
            token = await run(app.auth.create_token, name)
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json({"name": name, "token": token}, 201)

    @route("DELETE", "/api/auth/tokens/{name}")
    async def delete_token(req):
        try:
            await run(app.auth.delete_token, req.params["name"])
        except KeyError:
            raise HTTPError(404, "no such token")
        return ok()

    @route("POST", "/api/auth/node-token")
    async def set_node_token(req):
        token = body_obj(req).get("token")
        try:
            token = await run(app.auth.set_node_token, token)
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json({"token": token}, 201)

    @route("DELETE", "/api/auth/node-token")
    async def clear_node_token(req):
        await run(app.auth.clear_node_token)
        return ok()

    # --- config ---------------------------------------------------------

    async def config_view(authed):
        cfg = await run(app.store.all)
        cfg["plugins"] = app.plugins.list()
        if not authed and app.auth.pin_set():
            cfg["settings"].pop("auth", None)
        return cfg

    @route("GET", "/api/registry")
    async def get_registry(req):
        # Public: labels and defaults only. Changes only with a deploy.
        reg = await run(registry.load)
        return Response.json(reg, headers={"Cache-Control": "public, max-age=300"})

    @route("GET", "/api/schemas")
    async def get_schemas(req):
        # Public, like the registry: how each config kind is edited (spec/schemas).
        out = await run(schemas.load)
        return Response.json(out, headers={"Cache-Control": "public, max-age=300"})

    @route("GET", "/api/config")
    async def get_config(req):
        return Response.json(await config_view(app.auth.authenticated(req)))

    @route("GET", "/api/config/settings")
    async def get_settings(req):
        def read():
            return {
                "raw": app.store.raw_settings(),
                "effective": app.store.settings(),
                "problems": app.store.problems(),
            }

        out = await run(read)
        if not app.auth.authenticated(req):
            out["raw"].pop("auth", None)
            out["effective"].pop("auth", None)
        return Response.json(out)

    def nodes_changed(data, patch):
        """True when a settings write would change ``nodes`` (the paired nodes'
        URLs, where each node token is sent): only pairing may do that."""
        if patch and "nodes" not in data:
            return False
        old = app.store.raw_settings().get("nodes")
        if patch:
            base = {"nodes": old} if old is not None else {}
            return patch_obj(base, {"nodes": data["nodes"]}).get("nodes") != old
        return data.get("nodes") != old

    async def write_settings(req, fn):
        data = body_obj(req, required=True)
        bad = secretish_settings(data)
        if bad:
            raise HTTPError(
                422,
                "secret values do not belong in settings",
                ["%s: use the auth/nodes/secrets endpoints" % p for p in bad],
            )
        patch = fn == app.store.patch_settings
        if await run(nodes_changed, data, patch):
            raise HTTPError(
                422,
                "paired nodes change only by pairing",
                [
                    "nodes: pair or unpair with POST /api/nodes/pair and "
                    "DELETE /api/nodes/{name}, not a settings write"
                ],
            )
        try:
            result = await run(fn, data)
        except ValidationError as e:
            raise HTTPError(422, "validation failed", e.errors)
        app.scheduler.context_changed()
        return Response.json(result)

    @route("PUT", "/api/config/settings")
    async def put_settings(req):
        return await write_settings(req, app.store.put_settings)

    @route("PATCH", "/api/config/settings")
    async def patch_settings(req):
        return await write_settings(req, app.store.patch_settings)

    @route("POST", "/api/config/undo")
    async def undo(req):
        result = await run(app.store.undo)
        if result is None:
            raise HTTPError(409, "nothing to undo")
        return Response.json(result)

    @route("GET", "/api/config/backups")
    async def backups(req):
        return Response.json(await run(app.store.backups))

    def kind_of(req):
        kind = req.params["kind"]
        if kind not in KINDS:
            raise HTTPError(404, "unknown config kind %r" % kind)
        return kind

    @route("GET", "/api/config/{kind}/{id}")
    async def get_obj(req):
        kind = kind_of(req)
        try:
            obj = await run(app.store.get, kind, req.params["id"])
        except ValueError as e:
            raise HTTPError(400, str(e))
        if obj is None:
            raise HTTPError(404, "%s/%s not found" % (kind, req.params["id"]))
        return Response.json(obj)

    @route("PUT", "/api/config/{kind}/{id}")
    async def put_obj(req):
        kind = kind_of(req)
        data = req.json() if req.body else None
        todo_warnings = []
        if (
            kind == "sources"
            and isinstance(data, dict)
            and data.get("kind") == "todo"
            and not validate(kind, data)  # a bad shape: Store.put says so
        ):
            # Whether addTo can add needs the providers, here and on other nodes
            # (plan 2026-12-09-todo, open question 6). Not for a save that would
            # be refused anyway.
            try:
                await run(app.store._check_writable, kind, req.params["id"])
            except ReadOnlyError as e:
                raise HTTPError(409, str(e))
            errors, todo_warnings = await app.todo.check_source(data)
            if errors:
                raise HTTPError(422, "validation failed", errors)
        try:
            result = await run(app.store.put, kind, req.params["id"], data)
        except ReadOnlyError as e:
            raise HTTPError(409, str(e))
        except ValidationError as e:
            raise HTTPError(422, "validation failed", e.errors)
        except ValueError as e:
            raise HTTPError(400, str(e))
        if todo_warnings:
            result = dict(result, warnings=list(result.get("warnings") or []))
            result["warnings"].extend(todo_warnings)
        return Response.json(result)

    @route("DELETE", "/api/config/{kind}/{id}")
    async def delete_obj(req):
        kind = kind_of(req)
        try:
            await run(app.store.delete, kind, req.params["id"])
        except ReadOnlyError as e:
            raise HTTPError(409, str(e))
        except ValueError as e:
            raise HTTPError(400, str(e))
        except KeyError:
            raise HTTPError(404, "%s/%s not found" % (kind, req.params["id"]))
        return ok()

    # --- secrets --------------------------------------------------------

    @route("GET", "/api/secrets")
    async def secret_names(req):
        return Response.json({"names": await run(app.store.secrets.names)})

    @route("PUT", "/api/secrets/{name}")
    async def put_secret(req):
        value = body_obj(req, required=True).get("value")
        if not isinstance(value, str):
            raise HTTPError(400, "value must be a string")
        try:
            await run(app.store.secrets.set, req.params["name"], value)
        except ValueError as e:
            raise HTTPError(400, str(e))
        return ok()

    @route("DELETE", "/api/secrets/{name}")
    async def delete_secret(req):
        try:
            await run(app.store.secrets.delete, req.params["name"])
        except ValueError as e:
            raise HTTPError(400, str(e))
        except KeyError:
            raise HTTPError(404, "no such secret")
        return ok()

    # --- sources --------------------------------------------------------

    async def source_or_404(id):
        try:
            src = await run(app.store.get, "sources", id)
        except ValueError as e:
            raise HTTPError(400, str(e))
        if src is None:
            raise HTTPError(404, "source %r not found" % id)
        return src

    @route("POST", "/api/sources/{id}/test")
    async def test(req):
        id = req.params["id"]
        draft = body_obj(req)
        saved = not draft or set(draft) == {"options"}
        if not draft:
            src = await source_or_404(id)
        elif saved:
            # {"options"} only: the saved plugin source with these options merged
            # over its own, as POST /api/sources/{id}/run does (a home node's Test).
            src = await source_or_404(id)
            overrides = draft["options"]
            if not isinstance(overrides, dict):
                raise HTTPError(400, "options must be an object")
            if src.get("kind") != "plugin":
                raise HTTPError(400, "option overrides need a plugin source")
            src = dict(src, options=dict(src.get("options") or {}, **overrides))
        else:
            draft.setdefault("id", id)
            errors = validate("sources", draft)
            if errors:
                raise HTTPError(422, "validation failed", errors)
            src = draft
        node = src.get("node")
        if not is_local_node(node, await run(app.settings)):
            # The satellite holds the plugin and credentials: dry-run it there.
            require_kiosk_or_login(req)
            return Response.json(json_safe(await test_on_node(node, id, src, saved)))
        return Response.json(json_safe(await test_source(src, app.source_ctx)))

    async def test_on_node(node, id, src, saved):
        """``test_source`` on paired ``node``. A saved source runs as a real run does
        (``run_remote``): the node's own saved copy, with this copy's plugin options
        merged over it. A draft runs as sent. A node that can't run it is an error in
        the result (as a failed fetch is), never a 5xx. The node scrubs its secrets;
        this node's token for it is scrubbed here too."""
        t0 = time.monotonic()
        try:
            if saved:
                opts = src.get("options") if src.get("kind") == "plugin" else None
                r = await app.nodes.test_remote_saved(node, id, opts or None)
            else:
                r = await app.nodes.test_remote(node, id, src)
        except SourceError as e:
            r = {"error": str(e)}
        out = {k: r.get(k) for k in ("raw", "picked", "error")}
        ms = r.get("ms")
        ok_ms = isinstance(ms, (int, float)) and not isinstance(ms, bool)
        out["ms"] = ms if ok_ms else round((time.monotonic() - t0) * 1000, 1)
        out["truncated"] = r.get("truncated") is True
        if out["error"] is not None and not isinstance(out["error"], str):
            out["error"] = str(out["error"])
        red = Redactor(app.store.secrets.get)
        red(node_token_secret(node))
        return red.scrub(out)

    async def refresh_entry(id):
        try:
            return await app.scheduler.refresh(id)
        except KeyError:
            raise HTTPError(404, "source %r not found" % id)
        except RuntimeError as e:
            raise HTTPError(503, str(e))

    @route("POST", "/api/sources/{id}/refresh")
    async def refresh(req):
        return Response.json(json_safe(await refresh_entry(req.params["id"])))

    async def run_with_options(id, overrides):
        """One-off run of a plugin source with ``overrides`` merged over its saved
        options (a home node sends its copy's options, e.g. an edited JQL). The saved
        source and the cached value are left alone. Only plugin options can change;
        never the kind, plugin, URL or command."""
        if not isinstance(overrides, dict):
            raise HTTPError(400, "options must be an object")
        src = await source_or_404(id)
        if src.get("kind") != "plugin":
            raise HTTPError(400, "option overrides need a plugin source")
        merged = dict(src, options=dict(src.get("options") or {}, **overrides))
        try:
            value = await asyncio.wait_for(
                run_src(merged, app.source_ctx), timeout_of(merged)
            )
        except asyncio.TimeoutError:
            value, state, error = None, "error", "timed out"
        except SourceError as e:
            value, state, error = None, "error", str(e)
        else:
            state, error = "ok", None
        return Response.json(
            json_safe(
                {"value": value, "at": time.time(), "state": state, "error": error}
            )
        )

    @route("POST", "/api/sources/{id}/run")
    async def run_source(req):
        id = req.params["id"]
        body = body_obj(req)
        if "options" in body:
            return await run_with_options(id, body["options"])
        max_age = body.get("max_age", RUN_MAX_AGE)
        if not isinstance(max_age, (int, float)) or isinstance(max_age, bool):
            raise HTTPError(400, "max_age must be a number of seconds")
        entry = app.scheduler.snapshot().get(id)
        fresh = (
            entry is not None
            and entry.get("checked") is not None
            and time.time() - entry["checked"] <= max_age
        )
        if not fresh:
            entry = await refresh_entry(id)
        return Response.json(
            json_safe({k: entry.get(k) for k in ("value", "at", "state", "error")})
        )

    @route("POST", "/api/sources/{id}/actions/{name}")
    async def action(req):
        id, name = req.params["id"], req.params["name"]
        data = body_obj(req)
        args = data.get("args") or {}
        if not isinstance(args, dict):
            raise HTTPError(400, "args must be an object")
        src = await source_or_404(id)
        actions = source_actions(src)
        if name not in actions:
            raise HTTPError(404, "source %r has no action %r" % (id, name))
        node = src.get("node")
        local = is_local_node(node, await run(app.settings))
        todo_target = None
        if src.get("kind") == "todo":
            # A todo source has no node: each action's target provider decides
            # (plan 2026-12-09-todo, open question 7). A provider on another node is
            # a satellite write, so it needs the kiosk or a login.
            try:
                todo_target = app.todo.target(src, name, args)
            except TodoError as e:
                raise HTTPError(400, str(e))
            if not todo_target[1]:
                require_kiosk_or_login(req)
        elif not local:
            require_kiosk_or_login(req)
        try:
            if local:
                result = await invoke(
                    src,
                    name,
                    args,
                    app.source_ctx,
                    item=data.get("item"),
                    todo_target=todo_target,
                )
            else:
                # The satellite holds the credentials/plugin: run it there.
                result = await app.nodes.action_remote(
                    node, id, name, args, data.get("item")
                )
        except SourceError as e:
            raise HTTPError(502, str(e))
        spec = actions[name]
        if isinstance(spec, dict) and spec.get("refresh") is False:
            return ok(result=json_safe(result))
        # Let the UI see the effect: refresh the source, but don't hang on it.
        task = asyncio.ensure_future(app.scheduler.refresh(id))
        task.add_done_callback(lambda t: t.cancelled() or t.exception())
        await asyncio.wait({task}, timeout=ACTION_REFRESH_WAIT)
        return ok(result=json_safe(result))

    # --- todo providers (this node's; a home reaches a satellite's here) -----

    def todo_name(name):
        try:
            return check_id(name)
        except ValueError:
            raise HTTPError(400, "invalid todo provider name")

    @route("GET", "/api/todo/providers")
    async def todo_providers(req):
        return Response.json(
            {"node": app.todo.node_name(), "providers": app.todo.describe()}
        )

    @route("POST", "/api/todo/read")
    async def todo_read(req):
        names = body_obj(req).get("providers")
        if names is not None:
            if not isinstance(names, list):
                raise HTTPError(400, "providers must be a list of names")
            names = [todo_name(n) for n in names]
        providers = await app.todo.read_local(names)
        return Response.json(
            json_safe(
                {
                    "node": app.todo.node_name(),
                    "providers": providers,
                    "at": time.time(),
                }
            )
        )

    @route("POST", "/api/todo/providers/{name}/{op}")
    async def todo_op(req):
        name, op = todo_name(req.params["name"]), req.params["op"]
        if op not in TODO_OPS:
            raise HTTPError(404, "unknown todo operation %r" % op)
        if name not in app.todo.configs():
            raise HTTPError(404, "no todo provider %r" % name)
        args = body_obj(req).get("args") or {}
        event = {"source": None, "provider": name, "action": op, "args": args}
        try:
            if not isinstance(args, dict):
                raise TodoError("args must be an object")
            result = await app.todo.act_local(name, op, args)
        except TodoError as e:
            app.bus.emit("action.failed", error=str(e), **event)
            raise HTTPError(400, str(e))
        app.bus.emit("action.done", result=json_safe(result), **event)
        return ok(result=json_safe(result))

    @route("GET", "/api/values")
    async def values(req):
        return Response.json(json_safe(app.scheduler.snapshot()))

    # --- streams --------------------------------------------------------

    @route("GET", "/api/live")
    async def live(req):
        last_event_id(req)  # validated; a fresh snapshot supersedes replay
        authed = app.auth.authenticated(req)
        sub = app.bus.subscribe(when=LIVE_WHEN)  # before the snapshot: nothing lost
        try:
            recent = app.bus.recent(limit=1)
            snapshot = {
                "config": await config_view(authed),
                "values": json_safe(app.scheduler.snapshot()),
                "screen": app.screen.state(),
                "nodes": await run(app.nodes.status),
                "ui": getattr(app, "ui_rev", ""),
            }
        except BaseException:
            sub.close()
            raise
        snap_id = recent[-1]["id"] if recent else None

        async def frames():
            yield ("snapshot", snap_id, snapshot)
            async for ev in with_pings(sub, app.sse_ping):
                if ev is None:
                    yield ("ping", None, {})
                    continue
                if ev.get("id") is None:
                    return  # dropped as slow: the client reconnects for a snapshot
                for frame in await live_frames(ev):
                    yield frame

        return SSE(frames())

    async def live_frames(ev):
        """The SSE frames (``[(name, id, data)]``) a bus event becomes on /api/live."""
        t, eid = ev["type"], ev["id"]
        if t in ("source.changed", "source.error"):
            entry = app.scheduler.snapshot().get(ev.get("source"))
            if entry is None:
                return []
            return [("value", eid, json_safe(dict(entry, source=ev["source"])))]
        if t == "screen.changed":
            return [("screen", eid, ev["screen"])]
        if t == "screen.reload":
            return [("reload", eid, {})]
        if t in ("node.online", "node.offline", "node.moved"):
            return [("nodes", eid, await run(app.nodes.status))]
        if t != "config.changed":
            return []
        kind, op = ev.get("kind"), ev.get("op")
        data = {"kind": kind, "id": ev.get("config_id"), "op": op}
        if kind == "settings":
            # No obj: the UI refetches /api/config (redacted per caller). Settings
            # also hold the paired nodes, so send a nodes frame too.
            return [("config", eid, data), ("nodes", None, await run(app.nodes.status))]
        if op == "put" or (op == "delete" and kind == "themes"):
            try:
                obj = await run(app.store.get, kind, ev.get("config_id"))
            except (ValueError, KeyError):
                obj = None
            if obj is not None:
                # Deleting (or undoing) a theme that overlaid a preset brings the
                # preset back: clients get it as a put, not a removal.
                data.update(op="put", obj=obj)
        return [("config", eid, data)]

    @route("GET", "/api/events")
    async def events(req):
        when = parse_when(req)
        since = last_event_id(req)
        if since is None:
            since = parse_int(req.query.get("since"), "since")
        sub = app.bus.subscribe(when=when, since=since)

        async def frames():
            async for ev in with_pings(sub, app.sse_ping):
                if ev is None:
                    yield ("ping", None, {})
                    continue
                yield (None, ev.get("id"), json_safe(ev))
                if ev.get("id") is None:
                    return  # subscriber.dropped: resume with since=last_id

        return SSE(frames())

    @route("GET", "/api/events/recent")
    async def events_recent(req):
        when = parse_when(req)
        since = parse_int(req.query.get("since"), "since")
        limit = parse_int(req.query.get("limit"), "limit")
        return Response.json(
            json_safe(
                app.bus.recent(
                    since=since, when=when, limit=500 if limit is None else limit
                )
            )
        )

    # --- client ---------------------------------------------------------

    @route("POST", "/api/client/state")
    async def client_state(req):
        data = body_obj(req, required=True)
        try:
            report = app.clients.clean(data)
        except ValueError as e:
            raise HTTPError(400, str(e))
        key = data.get("client")
        key = key or "%s|%s" % (req.client[0], req.headers.get("user-agent", ""))
        changed = app.clients.report(key, report)
        ids = await app.update_in_use()
        if changed:
            app.bus.emit("client.state", **report)
        app.screen.evaluate()
        app.scheduler.context_changed()
        return ok(in_use=sorted(ids))

    @route("POST", "/api/client/event")
    async def client_event(req):
        try:
            event = app.clients.clean_event(body_obj(req, required=True))
        except ValueError as e:
            raise HTTPError(400, str(e))
        app.bus.emit("card.tap", **event)
        return ok()

    # --- screen / show / claude ------------------------------------------

    @route("GET", "/api/screen")
    async def get_screen(req):
        return Response.json(app.screen.state())

    @route("POST", "/api/screen/reload")
    async def screen_reload(req):
        """Every open screen reloads its page (e.g. after a deploy shipped new UI code)."""
        app.bus.emit("screen.reload")
        return ok()

    @route("POST", "/api/screen")
    async def post_screen(req):
        data = body_obj(req, required=True)
        fields = {k: data[k] for k in ("dashboard", "focus", "toast") if k in data}
        dash = fields.get("dashboard")
        if isinstance(dash, str) and dash != "auto":
            try:
                found = await run(app.store.get, "dashboards", dash)
            except ValueError:
                found = None
            if found is None:
                raise HTTPError(404, "dashboard %r not found" % dash)
        try:
            state = app.screen.set(**fields)
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json(state)

    @route("POST", "/api/show")
    async def show(req):
        try:
            sid = app.screen.show(body_obj(req, required=True))
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json({"id": sid})

    @route("DELETE", "/api/show")
    async def dismiss(req):
        sid = req.query.get("id") or None
        return ok(dismissed=app.screen.dismiss(sid, reason="api"))

    @route("GET", "/api/show/history")
    async def show_history(req):
        return Response.json(app.screen.history())

    @route("PUT", "/api/claude/card")
    async def put_claude(req):
        try:
            state = app.screen.set_claude_card(body_obj(req, required=True))
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json(state["claude"])

    @route("DELETE", "/api/claude/card")
    async def delete_claude(req):
        app.screen.set_claude_card(None)
        return ok()

    # --- albums ---------------------------------------------------------

    async def albums_call(fn, *args, **kwargs):
        try:
            return await run(fn, *args, **kwargs)
        except AlbumError as e:
            raise HTTPError(e.status, str(e))

    @route("GET", "/api/albums")
    async def list_albums(req):
        return Response.json(await albums_call(app.albums.list_albums))

    @route("POST", "/api/albums")
    async def create_album(req):
        name = body_obj(req, required=True).get("name")
        if not isinstance(name, str):
            raise HTTPError(400, "name must be a string")
        await albums_call(app.albums.create, name)
        return Response.json({"name": name}, 201)

    @route("PATCH", "/api/albums/{a}")
    async def rename_album(req):
        name = body_obj(req, required=True).get("name")
        if not isinstance(name, str):
            raise HTTPError(400, "name must be a string")
        await albums_call(app.albums.rename, req.params["a"], name)
        return Response.json({"name": name})

    @route("DELETE", "/api/albums/{a}")
    async def delete_album(req):
        force = req.query.get("force") in ("1", "true", "yes")
        await albums_call(app.albums.delete, req.params["a"], force=force)
        return ok()

    @route("GET", "/api/albums/{a}/photos")
    async def list_photos(req):
        recursive = req.query.get("recursive") in ("1", "true", "yes")
        return Response.json(
            await albums_call(app.albums.list_photos, req.params["a"], recursive)
        )

    @route("POST", "/api/albums/{a}/photos")
    async def upload(req):
        album = req.params["a"]
        files = [f for f in req.form()["files"] if f["field"] == "file"]
        if not files:
            raise HTTPError(400, "no 'file' fields in the upload")
        added, rejected = [], []
        for f in files:
            name = f["filename"] or ""
            if not is_photo(name):
                rejected.append(
                    {"filename": name, "error": "not a supported photo type"}
                )
                continue
            try:
                rel = await run(app.albums.add_photo, album, name, f["data"])
            except AlbumError as e:
                if e.status == 404:
                    raise HTTPError(404, str(e))
                rejected.append({"filename": name, "error": str(e)})
                continue
            added.append(rel)
        if added:
            await run(app.albums.scan)
        status = 201 if added else 400
        body = {"added": added, "rejected": rejected}
        if not added:
            body["error"] = "no photos were added"
        return Response.json(body, status)

    @route("DELETE", "/api/albums/{a}/photos/{path...}")
    async def delete_photo(req):
        await albums_call(app.albums.delete_photo, req.params["a"], req.params["path"])
        await run(app.albums.scan)
        return ok()

    @route("GET", "/api/albums/{a}/zip")
    async def zip_album(req):
        album = req.params["a"]
        gen = await albums_call(app.albums.zip_iter, album)
        done = object()

        async def chunks():
            try:
                while True:
                    chunk = await run(next, gen, done)
                    if chunk is done:
                        return
                    yield chunk
            finally:
                try:
                    await run(gen.close)
                except Exception:
                    pass

        return Response.stream(
            chunks(),
            "application/zip",
            headers={"Content-Disposition": content_disposition(album + ".zip")},
        )

    @route("GET", "/media/{album}/{path...}")
    async def media(req):
        size = req.query.get("size") or "screen"
        path = await albums_call(
            app.albums.media_path, req.params["album"], req.params["path"], size
        )
        return Response.file(path)

    # --- links ----------------------------------------------------------

    @route("POST", "/api/open")
    async def open_link(req):
        data = body_obj(req, required=True)
        url = data.get("url")
        parts = urllib.parse.urlsplit(url) if isinstance(url, str) else None
        if parts is None or parts.scheme not in ("http", "https") or not parts.netloc:
            raise HTTPError(400, "url must be an http(s) URL")
        if not url_passable(url):
            raise HTTPError(400, UNSAFE_URL)
        node = data.get("node")
        if node is not None and not isinstance(node, str):
            raise HTTPError(400, "node must be a string")
        settings = await run(app.settings)
        require_kiosk_or_login(req)
        if node not in (None, "", "local") and not is_local_node(node, settings):
            try:
                await app.nodes.open_remote(node, url)
            except SourceError as e:
                raise HTTPError(502, str(e))
            return ok(node=node)
        try:
            await run(app.open_url, url, settings)
        except ValueError as e:
            raise HTTPError(400, str(e))
        except OSError as e:
            raise HTTPError(502, "could not open: %s" % e)
        return ok()

    # --- nodes / plugins / logs -----------------------------------------

    @route("GET", "/api/nodes")
    async def list_nodes(req):
        return Response.json(await run(app.nodes.status))

    @route("POST", "/api/nodes/pair")
    async def pair(req):
        data = body_obj(req, required=True)
        try:
            node = await run(
                app.nodes.pair, data.get("name"), data.get("url"), data.get("token")
            )
        except ValueError as e:
            raise HTTPError(400, str(e))
        return Response.json(node, 201)

    @route("DELETE", "/api/nodes/{name}")
    async def unpair(req):
        try:
            await run(app.nodes.unpair, req.params["name"])
        except KeyError:
            raise HTTPError(404, "no such node")
        return ok()

    @route("GET", "/api/plugins")
    async def plugins(req):
        return Response.json(app.plugins.list())

    @route("GET", "/api/nodes/{name}/plugins")
    async def node_plugins(req):
        # A paired satellite's plugins (cached, short timeout), for the source form.
        name = req.params["name"]
        if name not in await run(app.nodes.paired):
            raise HTTPError(404, "no such node")
        try:
            return Response.json(await app.nodes.plugins_remote(name))
        except SourceError as e:
            raise HTTPError(502, str(e))

    @route("GET", "/api/logs")
    async def logs(req):
        n = parse_int(req.query.get("lines"), "lines")
        n = 200 if n is None else max(0, min(n, MAX_LOG_LINES))

        def tail():
            try:
                with open(app.log_path, encoding="utf-8", errors="replace") as f:
                    lines = f.read().splitlines()
            except FileNotFoundError:
                return []
            return lines[-n:] if n else []

        return Response.json({"lines": await run(tail)})

    # Self-update routes: /api/update... (app/update_api.py).
    update_api.add_routes(r, app, require_kiosk_or_login)
    # A paired satellite's config, edited from here: /api/nodes/{name}/config...
    # (app/node_config.py).
    node_config.add_routes(r, app, require_kiosk_or_login)

    # --- UI pages -------------------------------------------------------

    if app.role == "home":
        ui = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ui")
        for path, page in (
            ("/", "index.html"),
            ("/settings", "settings.html"),
            ("/albums", "albums.html"),
        ):

            async def page_handler(req, page=page):
                return Response.file(os.path.join(ui, page))

            r.add("GET", path, page_handler)

    return r
