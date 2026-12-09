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
  device or a real credential, like other satellite writes (``require_kiosk_or_login``).
- The satellite's status and JSON body pass through (a 422's ``details`` map onto form
  fields), with this node's token for it scrubbed. Its 401/403 (a wrong token) is a 502;
  a route it doesn't have (an older version: its router's bare 404/405) is a **501**
  with ``"unsupported": true``; unreachable is a **502** with ``"offline": true``.
"""

import urllib.parse

from app.config import KINDS
from app.httpd import HTTPError, Response

CONFIG_TIMEOUT = 10.0  # seconds for a config read or write on a satellite
TEST_TIMEOUT = 60.0  # a draft source's Test (its own timeout applies there)
_ROUTER_MISS = ("not found", "method not allowed")  # httpd.Router's own errors


def _q(s):
    return urllib.parse.quote(s, safe="")


def add_routes(r, app, require_kiosk_or_login):
    async def forward(req, path, timeout=CONFIG_TIMEOUT, transform=None):
        if app.role != "home":
            raise HTTPError(404, "only a home node edits satellites")
        name = req.params["name"]
        if req.method not in ("GET", "HEAD"):
            require_kiosk_or_login(req)
        body = req.body if req.method not in ("GET", "HEAD") else None
        try:
            status, obj = await app.nodes.forward(
                name, req.method, path, body or None, timeout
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
        return await forward(req, "/api/config/settings")

    async def undo(req):
        return await forward(req, "/api/config/undo")

    async def backups(req):
        return await forward(req, "/api/config/backups")

    async def obj(req):
        kind = kind_of(req)
        return await forward(req, "/api/config/%s/%s" % (kind, _q(req.params["id"])))

    async def secrets(req):
        return await forward(req, "/api/secrets")

    async def secret(req):
        return await forward(req, "/api/secrets/" + _q(req.params["secret"]))

    async def test(req):
        path = "/api/sources/%s/test" % _q(req.params["id"])
        return await forward(req, path, TEST_TIMEOUT)

    def plain(path):
        async def handler(req):
            return await forward(req, path)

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
    for what in ("schemas", "registry", "health"):
        r.add("GET", "%s/%s" % (base, what), plain("/api/" + what))
