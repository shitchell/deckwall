"""Command-line entry point. Each subcommand registers itself in build_parser()."""

import argparse
import getpass
import json
import os
import re
import socket
import sys
import urllib.parse

from app import VERSION

PROG = "deckwall"


def cmd_version(args):
    print("{} {}".format(PROG, VERSION))
    return 0


def cmd_serve(args):
    from app import server

    try:
        return server.serve(args.data, port=args.port, role=args.role, host=args.host)
    except (OSError, ValueError) as e:
        print("serve: %s" % e, file=sys.stderr)
        return 1


# --- client commands (all go through the HTTP API; see app/client.py) ----------


class UsageError(Exception):
    pass


def connect(args, token=True, explicit=False):
    """A Client for the resolved server. ``explicit``: refuse a discovered or
    default server (login must never hand a PIN to whoever answered on the LAN)."""
    from app import client

    server, tok, origin = client.resolve(
        getattr(args, "server", None),
        getattr(args, "token", None) if token else None,
        os.environ if token else dict(os.environ, DECKWALL_TOKEN=""),
        client.load_config(),
    )
    if explicit and origin not in ("flag", "env", "config"):
        raise UsageError(
            "no server given: pass --server URL (or set $DECKWALL_SERVER); "
            "a discovered server is never trusted with credentials"
        )
    return client.Client(server, tok if token else None)


def token_name(hostname=None):
    """The API token name ``login`` creates: ``cli-<host>``, cleaned to the server's
    token-name rules."""
    host = hostname or socket.gethostname()
    return "cli-" + re.sub(r"[^A-Za-z0-9_.@-]", "-", host)[:60]


def show(value):
    """A value for a human message: ``-`` for None."""
    return "-" if value is None else str(value)


def seg(value):
    """One URL path segment."""
    return urllib.parse.quote(value, safe="")


def dump(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def out(args, data, human=None):
    """Data commands print compact JSON; mutations print ``human`` unless --json."""
    if human is None or getattr(args, "json", False):
        print(dump(data))
    else:
        print(human)
    return 0


def read_stdin():
    try:
        return sys.stdin.buffer.read().decode("utf-8")
    except UnicodeDecodeError as e:
        raise UsageError("stdin is not UTF-8: %s" % e)


def read_value(value):
    """``-`` reads stdin, ``@path`` reads a UTF-8 file, ``@@x`` is the literal ``@x``,
    anything else is literal."""
    if value == "-":
        return read_stdin()
    if value.startswith("@@"):
        return value[1:]
    if value.startswith("@"):
        try:
            with open(value[1:], encoding="utf-8") as f:
                return f.read()
        except OSError as e:
            raise UsageError("cannot read %s: %s" % (value[1:], e.strerror))
        except UnicodeDecodeError as e:
            raise UsageError("%s is not UTF-8: %s" % (value[1:], e))
    return value


def read_json(value, what="JSON"):
    text = read_value(value)
    try:
        return json.loads(text)
    except ValueError as e:
        raise UsageError("invalid %s: %s" % (what, e))


def read_secret(prompt):
    """A secret from the terminal (no echo) or, when piped, all of stdin minus one
    trailing newline. Never from argv."""
    if sys.stdin.isatty():
        value = getpass.getpass(prompt)
    else:
        value = read_stdin()
        if value.endswith("\n"):
            value = value[:-1]
            if value.endswith("\r"):
                value = value[:-1]
    if not value:
        raise UsageError("empty value")
    return value


def payload_from(args, text=None):
    """A show / claude-card payload from --title/--md/--html/--view/--data."""
    p = {}
    if text is not None:
        # TEXT is literal (so "@guy lunch" works); only "-" reads stdin.
        p["view"], p["data"] = "text", read_stdin() if text == "-" else text
    if args.md is not None:
        p["md"] = read_value(args.md)
    if args.html is not None:
        p["html"] = read_value(args.html if args.html == "-" else "@" + args.html)
    if args.view is not None:
        p["view"] = args.view
    if args.data is not None:
        p["data"] = read_json(args.data, "--data JSON")
    if not p:
        raise UsageError("give TEXT, --md, --html or --view/--data")
    if args.options is not None:
        p["options"] = read_json(args.options, "--options JSON")
    if args.title is not None:
        p["title"] = args.title
    return p


def cmd_show(args):
    p = payload_from(args, args.text)
    if args.ttl is not None:
        p["ttl"] = args.ttl
    if args.pin:
        p["pin"] = True
    if args.canvas:
        p["canvas"] = True
    res = connect(args).call("POST", "/api/show", p)
    return out(args, res, "shown %s" % res["id"])


def cmd_dismiss(args):
    path = "/api/show" + ("?id=" + seg(args.id) if args.id else "")
    res = connect(args).call("DELETE", path)
    return out(args, res, "dismissed" if res.get("dismissed") else "nothing to dismiss")


def cmd_card(args):
    c = connect(args)
    if args.clear:
        return out(args, c.call("DELETE", "/api/claude/card"), "claude card cleared")
    res = c.call("PUT", "/api/claude/card", payload_from(args))
    return out(args, res, "claude card set")


def cmd_screen(args):
    c = connect(args)
    body = {}
    for key in ("dashboard", "focus", "toast"):
        if getattr(args, key) is not None:
            body[key] = getattr(args, key)
    if not body:
        return out(args, c.get("/api/screen"))
    res = c.call("POST", "/api/screen", body)
    return out(
        args,
        res,
        "screen: dashboard %s, focus %s"
        % (show(res.get("dashboard")), show(res.get("focus"))),
    )


def cmd_get(args):
    c = connect(args)
    if args.what in ("screen", "values"):
        return out(args, c.get("/api/" + args.what))
    if args.kind is None:
        return out(args, c.get("/api/config"))
    if args.kind == "settings":
        return out(args, c.get("/api/config/settings"))
    if args.id is not None:
        return out(args, c.get("/api/config/%s/%s" % (seg(args.kind), seg(args.id))))
    cfg = c.get("/api/config")
    if args.kind not in cfg:
        raise UsageError("unknown config kind %r" % args.kind)
    return out(args, cfg[args.kind])


def cmd_config(args):
    c = connect(args)
    if args.op == "undo":
        res = c.call("POST", "/api/config/undo")
        return out(args, res, "undid %s %s/%s" % (res["op"], res["kind"], res["id"]))
    path = "/api/config/%s/%s" % (seg(args.kind), seg(args.id))
    if args.op == "rm":
        return out(args, c.call("DELETE", path), "removed %s/%s" % (args.kind, args.id))
    res = c.call("PUT", path, read_json(args.value))
    for w in res.get("warnings") or []:
        print("warning: %s" % (w,), file=sys.stderr)
    return out(args, res, "saved %s/%s" % (args.kind, args.id))


def cmd_sources(args):
    c = connect(args)
    if args.op == "ls":
        sources = c.get("/api/config")["sources"]
        values = c.get("/api/values")
        rows = []
        for id in sorted(sources):
            v = values.get(id) or {}
            rows.append(
                {
                    "id": id,
                    "kind": sources[id].get("kind"),
                    "state": v.get("state"),
                    "at": v.get("at"),
                    "error": v.get("error"),
                }
            )
        return out(args, rows)
    path = "/api/sources/%s/%s" % (seg(args.id), args.op)
    return out(args, c.call("POST", path))


def cmd_action(args):
    body = {"args": {}}
    for kv in args.arg or []:
        key, eq, value = kv.partition("=")
        if not eq or not key:
            raise UsageError("--arg wants KEY=VALUE, got %r" % kv)
        body["args"][key] = value
    if args.item is not None:
        try:
            body["item"] = json.loads(args.item)
        except ValueError:
            body["item"] = args.item
    path = "/api/sources/%s/actions/%s" % (seg(args.source), seg(args.name))
    res = connect(args).call("POST", path, body)
    result = res.get("result")
    return out(args, res, "ok" if result is None else dump(result))


def cmd_albums(args):
    c = connect(args)
    if args.op == "ls":
        return out(args, c.get("/api/albums"))
    a = seg(args.album)
    if args.op == "mk":
        res = c.call("POST", "/api/albums", {"name": args.album})
        return out(args, res, "created album %s" % res["name"])
    if args.op == "rm":
        path = "/api/albums/" + a + ("?force=1" if args.force else "")
        return out(args, c.call("DELETE", path), "removed album %s" % args.album)
    if args.op == "put":
        res = c.upload("/api/albums/%s/photos" % a, args.files)
        for r in res.get("rejected") or []:
            print("rejected %s: %s" % (r["filename"], r["error"]), file=sys.stderr)
        return out(args, res, "added %s" % ", ".join(res["added"]))
    # get: stream the zip
    dest = args.output or args.album + ".zip"
    resp = c.open("GET", "/api/albums/%s/zip" % a)
    size = 0
    with resp:
        f = sys.stdout.buffer if dest == "-" else open(dest, "wb")
        try:
            for chunk in iter(lambda: resp.read(65536), b""):
                f.write(chunk)
                size += len(chunk)
        finally:
            if f is not sys.stdout.buffer:
                f.close()
    if dest == "-":
        return 0
    return out(
        args, {"file": dest, "bytes": size}, "wrote %s (%d bytes)" % (dest, size)
    )


def cmd_events(args):
    def disconnected(reason):
        print("%s: disconnected (%s), retrying" % (PROG, reason), file=sys.stderr)
        if args.status:
            print(dump({"type": "watch.disconnected", "reason": reason}), flush=True)

    def reconnected():
        print("%s: reconnected" % PROG, file=sys.stderr)
        if args.status:
            print(dump({"type": "watch.reconnected"}), flush=True)

    seen = 0
    stream = connect(args).events(
        when=args.when,
        since=args.since,
        on_disconnect=disconnected,
        on_reconnect=reconnected,
    )
    for ev in stream:
        print(dump(ev), flush=True)
        seen += 1
        if args.count and seen >= args.count:
            break
    return 0


def cmd_nodes(args):
    c = connect(args)
    if args.op == "ls":
        return out(args, c.get("/api/nodes"))
    token = args.node_token
    if token in (None, "-"):
        token = read_secret("node token: ")
    res = c.call(
        "POST", "/api/nodes/pair", {"name": args.name, "url": args.url, "token": token}
    )
    return out(args, res, "paired %s (%s)" % (res["name"], res["url"]))


def update_line(st):
    """One human line for an /api/update status."""
    line = "%s %s: %s" % (
        st.get("node") or "this node",
        st.get("version"),
        st.get("state"),
    )
    if st.get("latest") and st.get("latest") != st.get("version"):
        line += " (latest %s)" % st["latest"]
    if st.get("reason"):
        line += " - %s" % st["reason"]
    return line


def cmd_update(args):
    c = connect(args)
    node = getattr(args, "node", None)
    base = (
        "/api/update/nodes/%s/" % urllib.parse.quote(node, safe="")
        if node
        else "/api/update/"
    )
    if args.op == "status":
        if node:
            nodes = c.get("/api/update/nodes")["nodes"]
            st = next((n for n in nodes if n.get("node") == node), None)
            if st is None:
                raise UsageError("no paired node %r" % node)
        else:
            st = c.get("/api/update")
        return out(args, st)
    st = c.call("POST", base + args.op, {})
    return out(args, st, update_line(st))


def cmd_login(args):
    from app import client

    c = connect(args, token=False, explicit=True)
    pin = read_secret("PIN: ")
    resp = c.open(
        "POST",
        "/api/login",
        json.dumps({"pin": pin}).encode(),
        {"Content-Type": "application/json"},
    )
    with resp:
        resp.read()
        cookies = resp.headers.get_all("Set-Cookie") or []
    hdrs = {}
    for cookie in cookies:
        pair = cookie.split(";", 1)[0].strip()
        if pair.partition("=")[2]:
            hdrs["Cookie"] = pair
            break
    name = token_name()
    res = c.call("POST", "/api/auth/tokens", {"name": name}, headers=hdrs)
    client.save_config(client.store_token(client.load_config(), c.server, res["token"]))
    return out(
        args,
        {"server": c.server, "token_name": name, "config": client.config_path()},
        "logged in to %s; token %s saved to %s"
        % (c.server, name, client.config_path()),
    )


def cmd_secret(args):
    value = read_secret("value for %s: " % args.name)
    res = connect(args).call("PUT", "/api/secrets/" + seg(args.name), {"value": value})
    return out(args, res, "secret %s set" % args.name)


def add_client_commands(parser, sub):
    """Client options work before the command (``deckwall --json show x``) and after it."""
    parser.add_argument("--server", help=argparse.SUPPRESS)
    parser.add_argument("--token", help=argparse.SUPPRESS)
    parser.add_argument("--json", action="store_true", help=argparse.SUPPRESS)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--server",
        default=argparse.SUPPRESS,
        help="server URL (else $DECKWALL_SERVER, "
        "~/.config/deckwall/cli.json, LAN discovery, http://localhost:8088)",
    )
    common.add_argument(
        "--token",
        default=argparse.SUPPRESS,
        help="API token; prefer $DECKWALL_TOKEN (argv is visible to other users)",
    )
    common.add_argument(
        "--json",
        action="store_true",
        default=argparse.SUPPRESS,
        help="always print JSON",
    )

    def cmd(parent, name, func, help):
        p = parent.add_parser(name, help=help, parents=[common])
        p.set_defaults(func=func, client=True)
        return p

    def group(name, help):
        g = sub.add_parser(name, help=help).add_subparsers(dest="op", metavar="OP")
        g.required = True
        return g

    def payload_opts(p):
        p.add_argument("--md", help="markdown (TEXT, @file or - for stdin)")
        p.add_argument("--html", metavar="FILE", help="html file (or - for stdin)")
        p.add_argument("--view", help="view name (text, markdown, html, bignum, ...)")
        p.add_argument("--data", help="view data: JSON, @file or -")
        p.add_argument("--options", help="view options: JSON, @file or -")
        p.add_argument("--title")

    p = cmd(sub, "show", cmd_show, "show something on the screen now")
    p.add_argument("text", nargs="?", help="plain text (or - for stdin)")
    payload_opts(p)
    p.add_argument("--ttl", help="how long, e.g. 30s, 15m (default settings.show)")
    p.add_argument("--pin", action="store_true", help="stay until dismissed")
    p.add_argument("--canvas", action="store_true", help="use the claude dashboard")

    p = cmd(sub, "dismiss", cmd_dismiss, "dismiss the active show")
    p.add_argument("--id")

    p = cmd(sub, "card", cmd_card, "set or clear the claude card")
    p.add_argument("card", choices=("claude",))
    payload_opts(p)
    p.add_argument("--clear", action="store_true")

    p = cmd(sub, "screen", cmd_screen, "get or change the screen state")
    p.add_argument("--dashboard", help="dashboard id, or auto to end the manual hold")
    p.add_argument("--focus", help="card id to focus")
    p.add_argument("--toast", help="a short toast message")

    g = group("get", "read state")
    cmd(g, "screen", cmd_get, "screen state").set_defaults(what="screen")
    cmd(g, "values", cmd_get, "every source's latest value").set_defaults(what="values")
    p = cmd(g, "config", cmd_get, "config, a kind's objects, or one object")
    p.set_defaults(what="config")
    p.add_argument(
        "kind", nargs="?", help="sources, cards, dashboards, ... or settings"
    )
    p.add_argument("id", nargs="?")

    g = group("config", "change config")
    p = cmd(g, "set", cmd_config, "create or replace an object")
    p.add_argument("kind")
    p.add_argument("id")
    p.add_argument("value", help="JSON, @file.json or -")
    p = cmd(g, "rm", cmd_config, "delete an object")
    p.add_argument("kind")
    p.add_argument("id")
    cmd(g, "undo", cmd_config, "undo the last config change")

    g = group("sources", "list, test or refresh sources")
    cmd(g, "ls", cmd_sources, "sources with their state")
    for op, help in (("test", "test a source"), ("refresh", "run a source now")):
        cmd(g, op, cmd_sources, help).add_argument("id")

    p = cmd(sub, "action", cmd_action, "invoke a source action")
    p.add_argument("source")
    p.add_argument("name")
    p.add_argument("--arg", action="append", metavar="KEY=VALUE")
    p.add_argument("--item", help="the item (JSON, else a string)")

    g = group("albums", "photo albums")
    cmd(g, "ls", cmd_albums, "list albums")
    cmd(g, "mk", cmd_albums, "create an album").add_argument("album")
    p = cmd(g, "put", cmd_albums, "upload photos")
    p.add_argument("album")
    p.add_argument("files", nargs="+")
    p = cmd(g, "get", cmd_albums, "download an album as a zip")
    p.add_argument("album")
    p.add_argument("-o", "--output", help="output file (default ALBUM.zip, - = stdout)")
    p = cmd(g, "rm", cmd_albums, "delete an album")
    p.add_argument("album")
    p.add_argument("--force", action="store_true", help="even when not empty")

    g = group("events", "the event bus")
    p = cmd(g, "watch", cmd_events, "print one JSON line per event, forever")
    p.add_argument("--when", help="filter expression, e.g. type == 'action.done'")
    p.add_argument("--since", type=int, help="replay buffered events after this id")
    p.add_argument("--count", type=int, help="exit after this many events")
    p.add_argument(
        "--status",
        action="store_true",
        help="also print watch.disconnected / watch.reconnected lines",
    )

    g = group("nodes", "satellites")
    cmd(g, "ls", cmd_nodes, "paired and discovered nodes")
    p = cmd(g, "pair", cmd_nodes, "pair a satellite")
    p.add_argument("name")
    p.add_argument("url")
    p.add_argument(
        "node_token", metavar="TOKEN", nargs="?", help="its node token (default: stdin)"
    )

    g = group("update", "self-update from GitHub releases")
    for op, help in (
        ("status", "version, latest release and update state"),
        ("check", "check for a new release now"),
        ("apply", "install the latest release and restart"),
    ):
        p = cmd(g, op, cmd_update, help)
        p.add_argument("--node", help="a paired satellite (through the home node)")

    cmd(sub, "login", cmd_login, "log in with the PIN and save an API token")

    g = group("secret", "write-only secrets")
    p = cmd(g, "set", cmd_secret, "set a secret (value read from stdin)")
    p.add_argument("name")


def build_parser():
    parser = argparse.ArgumentParser(
        prog=PROG, description="Dashboard server and client."
    )
    sub = parser.add_subparsers(dest="command", metavar="COMMAND")
    sub.required = True

    p = sub.add_parser("serve", help="run the server")
    p.add_argument("--data", default="./data", help="data directory (default ./data)")
    p.add_argument("--port", type=int, help="port (default: settings.server.port)")
    p.add_argument(
        "--role", choices=("home", "satellite"), help="default: settings.node.role"
    )
    p.add_argument("--host", default="0.0.0.0", help="bind address (default 0.0.0.0)")
    p.set_defaults(func=cmd_serve)

    add_client_commands(parser, sub)

    p = sub.add_parser("version", help="print the version")
    p.set_defaults(func=cmd_version)

    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    if not getattr(args, "client", False):
        return args.func(args)
    from app.client import ClientError

    try:
        return args.func(args)
    except ClientError as e:
        print("%s: %s" % (PROG, e.message), file=sys.stderr)
        details = e.details if isinstance(e.details, list) else [e.details]
        for d in details:
            if d is not None:
                print("  %s" % (d,), file=sys.stderr)
        return 1
    except UsageError as e:
        print("%s: %s" % (PROG, e), file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130
    except BrokenPipeError:
        return 0
