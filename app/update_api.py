"""The self-update API routes (``app/updater.py``), added by ``api.build_router``.

- ``GET /api/update``: this node's status (open read, like ``/api/health``).
- ``POST /api/update/check``: check now; returns the status.
- ``POST /api/update/apply``: install the latest release, then restart (exit 75).
- ``GET /api/update/nodes``: home only; every paired satellite's ``/api/update``.
- ``POST /api/update/nodes/{name}/check|apply``: home only; the same on a satellite,
  through its node token.

Writes pass the usual guard (a PIN or, on a satellite, the node token). ``apply`` and
the satellite writes also need the kiosk (loopback) or a real credential on a home
node, like ``POST /api/open`` and remote actions: installing code is not something
any LAN browser may do just because no PIN is set.
"""

import asyncio
import json
import urllib.error
import urllib.request

from app.config import node_token_secret
from app.nodes import node_urlopen
from app.httpd import HTTPError, Response
from app.updater import EXIT_UPDATED, UpdateError

NODE_TIMEOUT = 8.0
RESTART_DELAY = 1.0  # seconds: let the apply response reach the client first
OPS = ("check", "apply")


def node_request(app, name, method, path):
    """``(status, body)`` from paired node ``name`` (blocking), with its token."""
    info = app.nodes.paired().get(name)
    if info is None:
        raise KeyError(name)
    token = app.store.secrets.get(node_token_secret(name))
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None
    if method != "GET":
        headers["Content-Type"] = "application/json"
        data = b"{}"
    req = urllib.request.Request(
        info["url"].rstrip("/") + path, data=data, headers=headers, method=method
    )
    try:
        with node_urlopen(req, NODE_TIMEOUT) as resp:
            status, body = resp.status, resp.read(1 << 20)
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read(1 << 16)
    except (urllib.error.URLError, OSError, ValueError) as e:
        return 0, {"error": "unreachable: %s" % (getattr(e, "reason", None) or e,)}
    try:
        obj = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        obj = None
    if not isinstance(obj, dict):
        obj = {"error": "invalid response (HTTP %d)" % status}
    return status, obj


def add_routes(r, app, require_kiosk_or_login):
    upd = app.updater
    run = app.run

    def restart_soon():
        loop = asyncio.get_running_loop()
        loop.call_later(RESTART_DELAY, app.request_exit, EXIT_UPDATED)

    async def status(req):
        return Response.json(await run(upd.status))

    async def check(req):
        return Response.json(await run(upd.check, True))

    async def apply(req):
        require_kiosk_or_login(req)
        try:
            st = await run(upd.apply, False, True)
        except UpdateError as e:
            raise HTTPError(409, str(e))
        restart_soon()
        return Response.json(st, 202)

    async def nodes_status(req):
        if app.role != "home":
            raise HTTPError(404, "only a home node lists satellites")
        names = sorted(await run(app.nodes.paired))

        async def one(name):
            code, body = await run(node_request, app, name, "GET", "/api/update")
            if code != 200:
                return {"node": name, "error": body.get("error") or "HTTP %d" % code}
            return dict(body, node=name)

        return Response.json(
            {"nodes": list(await asyncio.gather(*[one(n) for n in names]))}
        )

    async def node_op(req):
        if app.role != "home":
            raise HTTPError(404, "only a home node forwards to satellites")
        require_kiosk_or_login(req)
        name, op = req.params["name"], req.params["op"]
        if op not in OPS:
            raise HTTPError(404, "no such operation")
        try:
            code, body = await run(node_request, app, name, "POST", "/api/update/" + op)
        except KeyError:
            raise HTTPError(404, "no such node")
        if code == 0:
            raise HTTPError(502, "node %s %s" % (name, body.get("error")))
        if code >= 400:
            raise HTTPError(
                409 if code == 409 else 502,
                "node %s: %s" % (name, body.get("error") or "HTTP %d" % code),
            )
        return Response.json(dict(body, node=name), code)

    r.add("GET", "/api/update", status)
    r.add("POST", "/api/update/check", check)
    r.add("POST", "/api/update/apply", apply)
    r.add("GET", "/api/update/nodes", nodes_status)
    r.add("POST", "/api/update/nodes/{name}/{op}", node_op)
