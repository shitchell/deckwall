"""Editing a paired satellite's config from the home node (``api.build_router`` adds these).

A satellite serves no UI; the home's settings page edits it through these routes, which
mirror the satellite's own:

| Home route (``/api/nodes/{name}`` + …) | Satellite route |
|---|---|
| ``GET /config`` | ``GET /api/config`` |
| ``GET /config/settings`` | ``GET /api/config/settings`` |
| ``PUT``/``PATCH /config/settings`` | the same |
| ``POST /config/undo``, ``GET /config/backups`` | the same |
| ``GET``/``PUT``/``DELETE /config/{kind}/{id}`` | the same |
| ``GET /secrets``, ``PUT``/``DELETE /secrets/{secret}`` | the same (names only; write-only) |
| ``POST /sources/{id}/test`` | the same: the draft runs **on the satellite** |
| ``GET /schemas``, ``GET /registry``, ``GET /health`` | the same (its own version's) |

Rules:

- Only a paired node (404 otherwise). The URL and token come from the stored pairing;
  nothing in the request picks a host, so this is no open proxy.
- Reads need what other protected GETs need (a session or API token when a PIN is set;
  ``api._protected_get``). Writes, and Test (it runs code there), need the kiosk on this
  device or a credential, like other satellite writes (``require_kiosk_or_login``).
  Without a PIN that is no barrier (anyone on the LAN can mint an API token): an
  accepted risk, see DECISIONS "Editing satellites from the home's settings page".
- ``{id}`` must be an id and ``{secret}`` a plain name (400, nothing sent). A settings
  PATCH that mentions ``node.role`` or ``auth``, or a PUT that changes them, is a 422.
  ``HEAD`` is sent as ``GET``. A satellite's schemas must pass ``schemas.check`` and use
  no ``__proto__``/``constructor``/``prototype`` key (else 502 ``invalid``).
- The satellite's status and JSON body pass through (a 422's ``details`` map onto form
  fields), with this node's token for it scrubbed. Its 401/403 (a wrong token) is a 502;
  a route it doesn't have (an older version: its router's bare 404/405) is a **501**
  with ``"unsupported": true``; unreachable is a **502** with ``"offline": true``.
"""

import re
import urllib.parse

from app import schemas as schemas_mod
from app.config import KINDS, check_id
from app.httpd import HTTPError, Response

CONFIG_TIMEOUT = 10.0  # seconds for a config read or write on a satellite
TEST_TIMEOUT = 60.0  # a draft source's Test (its own timeout applies there)
_ROUTER_MISS = ("not found", "method not allowed")  # httpd.Router's own errors
# A secret name sent on: no dots-only names, slashes, queries or fragments, and no
# reserved ("_…") names (the satellite refuses those too).
_SECRET_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
# Keys a schema may never use: the settings page's forms walk paths made of them.
_BAD_KEYS = ("__proto__", "constructor", "prototype")
# Settings the home never changes on a satellite: switching its role from afar would
# leave an open home node after its restart, and auth is its own business.
_FIXED = "%s: change it on the satellite itself, not through the home node"


def _q(s):
    return urllib.parse.quote(s, safe="")


def _bad_keys(obj, depth=0):
    """True when ``obj`` has a key in ``_BAD_KEYS`` at any depth (or is absurdly deep)."""
    if depth > 64:
        return True
    if isinstance(obj, dict):
        return any(k in _BAD_KEYS or _bad_keys(v, depth + 1) for k, v in obj.items())
    if isinstance(obj, list):
        return any(_bad_keys(v, depth + 1) for v in obj)
    return False


def _fixed_changes(body, raw, patch):
    """The fixed settings (``node.role``, ``auth``) that ``body`` would change on a
    satellite whose stored settings are ``raw``: a PATCH mentioning them at all, a PUT
    whose values differ."""
    out = []
    node = body.get("node")
    if patch:
        if (isinstance(node, dict) and "role" in node) or (
            node is None and "node" in body
        ):
            out.append(_FIXED % "node.role")
        if "auth" in body:
            out.append(_FIXED % "auth")
        return out
    old_node = raw.get("node") if isinstance(raw.get("node"), dict) else {}
    new_node = node if isinstance(node, dict) else {}
    if new_node.get("role") != old_node.get("role"):
        out.append(_FIXED % "node.role")
    if body.get("auth") != raw.get("auth"):
        out.append(_FIXED % "auth")
    return out


def add_routes(r, app, require_kiosk_or_login):
    async def forward(req, path, timeout=CONFIG_TIMEOUT, transform=None):
        if app.role != "home":
            raise HTTPError(404, "only a home node edits satellites")
        name = req.params["name"]
        if req.method not in ("GET", "HEAD"):
            require_kiosk_or_login(req)
        body = req.body if req.method not in ("GET", "HEAD") else None
        method = "GET" if req.method == "HEAD" else req.method  # HEAD: as its GET
        try:
            status, obj = await app.nodes.forward(
                name, method, path, body or None, timeout
            )
        except KeyError:
            raise HTTPError(404, "no such node")
        err = obj.get("error") if isinstance(obj, dict) else None
        if status == 0:
            return Response.json({"error": err, "offline": True}, 502)
        if status in (401, 403):
            return Response.json(
                {
                    "error": "node %s refused this node's token (pair it again): %s"
                    % (name, err or "HTTP %d" % status)
                },
                502,
            )
        if status in (404, 405) and err in _ROUTER_MISS:
            return Response.json(
                {
                    "error": "node %s has no %s %s: it runs an older version; "
                    "update it" % (name, req.method, path),
                    "unsupported": True,
                },
                501,
            )
        if status >= 500:
            return Response.json(
                {"error": "node %s: %s" % (name, err or "HTTP %d" % status)}, 502
            )
        if obj is None:
            return Response.json(
                {
                    "error": "node %s sent an invalid response (HTTP %d)"
                    % (name, status)
                },
                502,
            )
        if transform is not None and 200 <= status < 300:
            obj = transform(obj)
            if isinstance(obj, Response):
                return obj
        return Response.json(obj, status)

    def kind_of(req):
        kind = req.params["kind"]
        if kind not in KINDS:
            raise HTTPError(404, "unknown config kind %r" % kind)
        return kind

    def drop_plugin_files(cfg):
        # As GET /api/nodes/{name}/plugins: the satellite's file paths stay there.
        if isinstance(cfg, dict) and isinstance(cfg.get("plugins"), list):
            cfg["plugins"] = [
                (
                    {k: v for k, v in p.items() if k != "file"}
                    if isinstance(p, dict)
                    else p
                )
                for p in cfg["plugins"]
            ]
        return cfg

    async def config(req):
        return await forward(req, "/api/config", transform=drop_plugin_files)

    async def settings(req):
        if req.method in ("PUT", "PATCH"):
            body = req.json() if req.body else None
            if not isinstance(body, dict):
                raise HTTPError(400, "the JSON body must be an object")
            raw = {}
            if req.method == "PUT":
                # Compare with what the satellite has now (its whole file is sent).
                try:
                    status, cur = await app.nodes.forward(
                        req.params["name"], "GET", "/api/config/settings"
                    )
                except KeyError:
                    raise HTTPError(404, "no such node")
                if status != 200 or not isinstance(cur, dict):
                    return await forward(req, "/api/config/settings")  # its error
                raw = cur.get("raw") if isinstance(cur.get("raw"), dict) else {}
            bad = _fixed_changes(body, raw, req.method == "PATCH")
            if bad:
                raise HTTPError(422, "validation failed", bad)
        return await forward(req, "/api/config/settings")

    async def undo(req):
        return await forward(req, "/api/config/undo")

    async def backups(req):
        return await forward(req, "/api/config/backups")

    def id_of(req):
        try:
            return check_id(req.params["id"])
        except ValueError as e:
            raise HTTPError(400, str(e))

    async def obj(req):
        kind = kind_of(req)
        return await forward(req, "/api/config/%s/%s" % (kind, _q(id_of(req))))

    async def secrets(req):
        return await forward(req, "/api/secrets")

    async def secret(req):
        name = req.params["secret"]
        if not _SECRET_RE.match(name):
            raise HTTPError(400, "secret name must match %s" % _SECRET_RE.pattern)
        return await forward(req, "/api/secrets/" + _q(name))

    async def test(req):
        path = "/api/sources/%s/test" % _q(id_of(req))
        return await forward(req, path, TEST_TIMEOUT)

    def checked_schemas(out):
        # The page builds its forms from these: refuse what the home's own checker
        # refuses, or a key that would walk an object's prototype. The page then
        # uses the home's schemas.
        problems = []
        if not isinstance(out, dict) or _bad_keys(out):
            problems.append("a key the forms can't use")
        else:
            for kind, schema in out.items():
                problems += ["%s: %s" % (kind, p) for p in schemas_mod.check(schema)]
        if problems:
            return Response.json(
                {
                    "error": "the satellite sent schemas the forms can't use: %s"
                    % "; ".join(problems[:5]),
                    "invalid": True,
                },
                502,
            )
        return out

    def plain(path, transform=None):
        async def handler(req):
            return await forward(req, path, transform=transform)

        return handler

    base = "/api/nodes/{name}"
    r.add("GET", base + "/config", config)
    r.add("GET", base + "/config/settings", settings)
    r.add("PUT", base + "/config/settings", settings)
    r.add("PATCH", base + "/config/settings", settings)
    r.add("POST", base + "/config/undo", undo)
    r.add("GET", base + "/config/backups", backups)
    for method in ("GET", "PUT", "DELETE"):
        r.add(method, base + "/config/{kind}/{id}", obj)
    r.add("GET", base + "/secrets", secrets)
    r.add("PUT", base + "/secrets/{secret}", secret)
    r.add("DELETE", base + "/secrets/{secret}", secret)
    r.add("POST", base + "/sources/{id}/test", test)
    r.add("GET", base + "/schemas", plain("/api/schemas", checked_schemas))
    for what in ("registry", "health"):
        r.add("GET", "%s/%s" % (base, what), plain("/api/" + what))
