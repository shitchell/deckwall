"""HTTP client for the CLI: server resolution, discovery, JSON calls and the event stream.

The CLI is a client of the HTTP API (docs/api.md) and never of server internals; the
only thing it shares with the server is the discovery tag constant.
"""

import http.client
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from app.nodes import DISCOVERY_TAG

DEFAULT_SERVER = "http://localhost:8088"
DISCOVERY_PORT = 8089  # settings.discovery.port's default
DISCOVERY_WAIT = 3.0
STREAM_TIMEOUT = 60.0  # both streams ping every 15 s; silence this long = reconnect


class ClientError(Exception):
    def __init__(self, status, message, details=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.details = details


def config_path():
    return os.path.join(os.path.expanduser("~"), ".config", "deckwall", "cli.json")


def load_config(path=None):
    try:
        with open(path or config_path(), encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return {}
    return cfg if isinstance(cfg, dict) else {}


def save_config(cfg, path=None):
    """Write the config file with mode 600; its directory is (re)set to 700."""
    path = path or config_path()
    d = os.path.dirname(path)
    os.makedirs(d, mode=0o700, exist_ok=True)
    os.chmod(d, 0o700)
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
        f.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def norm_url(url):
    return url.strip().rstrip("/")


def config_token(cfg, url):
    """The token stored for exactly ``url``. Tokens are bound to their server
    (``{"tokens": {url: token}}``); a legacy ``token`` counts only for
    ``cfg["server"]``."""
    tokens = cfg.get("tokens")
    if isinstance(tokens, dict):
        for k, v in tokens.items():
            if isinstance(k, str) and norm_url(k) == url and isinstance(v, str):
                return v
    server, legacy = cfg.get("server"), cfg.get("token")
    if isinstance(server, str) and norm_url(server) == url and isinstance(legacy, str):
        return legacy
    return None


def store_token(cfg, url, token):
    """``cfg`` updated in place: ``url`` becomes the server and gets ``token``."""
    tokens = cfg.get("tokens") if isinstance(cfg.get("tokens"), dict) else {}
    legacy, old = cfg.pop("token", None), cfg.get("server")
    if isinstance(legacy, str) and isinstance(old, str):
        tokens.setdefault(norm_url(old), legacy)
    tokens[url] = token
    cfg["tokens"] = tokens
    cfg["server"] = url
    return cfg


def discover(port=DISCOVERY_PORT, timeout=DISCOVERY_WAIT):
    """Listen for discovery broadcasts; the URL of the first ``home`` node, or None."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except OSError:
                pass
        try:
            sock.bind(("", port))
        except OSError:
            return None
        deadline = time.monotonic() + timeout
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                return None
            sock.settimeout(left)
            try:
                data, addr = sock.recvfrom(4096)
            except socket.timeout:
                return None
            try:
                msg = json.loads(data.decode("utf-8"))
            except ValueError:
                continue
            if (
                isinstance(msg, dict)
                and msg.get("app") == DISCOVERY_TAG
                and msg.get("role") == "home"
                and isinstance(msg.get("port"), int)
            ):
                return "http://%s:%d" % (addr[0], msg["port"])
    finally:
        sock.close()


def warn(msg):
    print("deckwall: " + msg, file=sys.stderr)


def resolve(server, token, env, cfg, discover=None, warn=warn):
    """``(server_url, token, origin)``.

    Server: flag, $DECKWALL_SERVER, config file, LAN discovery, localhost; ``origin`` is
    ``flag`` / ``env`` / ``config`` / ``discovered`` / ``default``. Token: flag,
    $DECKWALL_TOKEN, else the config token bound to that exact URL. No token is ever
    sent to a discovered server: anyone on the LAN can announce one."""
    url, origin = None, None
    for candidate, where in (
        (server, "flag"),
        (env.get("DECKWALL_SERVER"), "env"),
        (cfg.get("server"), "config"),
    ):
        if isinstance(candidate, str) and candidate.strip():
            url, origin = norm_url(candidate), where
            break
    if url is None:
        if discover is None:
            port = env.get("DECKWALL_DISCOVERY_PORT")
            found = globals()["discover"](
                port=int(port) if port and port.isdigit() else DISCOVERY_PORT
            )
        else:
            found = discover()
        url, origin = (found, "discovered") if found else (DEFAULT_SERVER, "default")
    tok = token or env.get("DECKWALL_TOKEN") or config_token(cfg, url)
    if tok and origin == "discovered":
        warn("not sending token to discovered server %s; pass --server" % url)
        tok = None
    return url, tok or None, origin


def iter_sse(fp):
    """Yield ``{"event", "id", "data"}`` dicts (data unparsed) from a byte stream."""
    cur = {}
    for raw in fp:
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if line == "":
            if cur:
                yield cur
                cur = {}
            continue
        if line.startswith(":"):
            continue
        key, _, value = line.partition(":")
        value = value[1:] if value.startswith(" ") else value
        if key == "data" and "data" in cur:
            cur["data"] += "\n" + value
        elif key in ("event", "id", "data"):
            cur[key] = value


def _error(status, payload):
    try:
        obj = json.loads(payload.decode("utf-8"))
    except ValueError:
        obj = None
    if isinstance(obj, dict) and "error" in obj:
        return ClientError(status, str(obj["error"]), obj.get("details"))
    text = payload.decode("utf-8", "replace").strip()[:200]
    return ClientError(status, text or "HTTP %d" % status)


class Client:
    def __init__(self, server, token=None, timeout=30):
        self.server = server.rstrip("/")
        self.token = token
        self.timeout = timeout

    def open(self, method, path, data=None, headers=None, timeout=None):
        """The raw urllib response (caller closes). HTTP errors -> ClientError."""
        hdrs = {"Accept": "application/json"}
        if self.token:
            hdrs["Authorization"] = "Bearer " + self.token
        hdrs.update(headers or {})
        req = urllib.request.Request(
            self.server + path, data=data, headers=hdrs, method=method
        )
        try:
            return urllib.request.urlopen(req, timeout=timeout or self.timeout)
        except urllib.error.HTTPError as e:
            raise _error(e.code, e.read()) from None
        except urllib.error.URLError as e:
            raise ClientError(
                0, "cannot reach %s: %s" % (self.server, e.reason)
            ) from None

    def call(self, method, path, body=None, headers=None):
        """A JSON call. ``body`` (if not None) is sent as JSON. Returns parsed JSON."""
        data = None
        hdrs = dict(headers or {})
        if body is not None:
            data = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
        resp = self.open(method, path, data, hdrs)
        with resp:
            payload = resp.read()
            ctype = resp.headers.get("Content-Type", "")
        if ctype.startswith("application/json"):
            return json.loads(payload.decode()) if payload else None
        return payload

    def get(self, path):
        return self.call("GET", path)

    def upload(self, path, files, field="file"):
        """POST local ``files`` (paths) as multipart/form-data."""
        boundary = uuid.uuid4().hex
        parts = []
        for name in files:
            with open(name, "rb") as f:
                data = f.read()
            fname = os.path.basename(name).replace('"', "_")
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="%s"; '
                    'filename="%s"\r\nContent-Type: application/octet-stream\r\n\r\n'
                    % (boundary, field, fname)
                ).encode()
                + data
                + b"\r\n"
            )
        raw = b"".join(parts) + ("--%s--\r\n" % boundary).encode()
        ctype = "multipart/form-data; boundary=" + boundary
        resp = self.open("POST", path, raw, {"Content-Type": ctype})
        with resp:
            return json.loads(resp.read().decode())

    def stream(self, path):
        """An open SSE response (iterable over byte lines)."""
        return self.open(
            "GET", path, headers={"Accept": "text/event-stream"}, timeout=STREAM_TIMEOUT
        )

    def latest_event_id(self):
        """The newest buffered bus event id (0 when the buffer is empty)."""
        recent = self.get("/api/events/recent?limit=1")
        if (
            isinstance(recent, list)
            and recent
            and isinstance(recent[-1].get("id"), int)
        ):
            return recent[-1]["id"]
        return 0

    def events(
        self,
        when=None,
        since=None,
        sleep=time.sleep,
        on_disconnect=None,
        on_reconnect=None,
    ):
        """Yield bus events forever, reconnecting with ``since`` = the last id seen.

        Without ``since``, it is seeded from the newest buffered id before the first
        connect, so events during an outage are replayed rather than lost. Named
        ``ping`` events and unparseable data are skipped. 4xx answers (bad ``when``,
        401) raise; network errors and 5xx retry with backoff. ``on_disconnect(reason)``
        is called once per outage and ``on_reconnect()`` when the stream is back."""
        backoff = 1.0
        down = False
        while True:
            reason = "stream ended"
            try:
                if since is None:
                    since = self.latest_event_id()
                query = {"since": since}
                if when:
                    query = {"when": when, "since": since}
                resp = self.stream(
                    "/api/events?"
                    + urllib.parse.urlencode(query, quote_via=urllib.parse.quote)
                )
                if down:
                    down = False
                    if on_reconnect:
                        on_reconnect()
                with resp:
                    for msg in iter_sse(resp):
                        if msg.get("event") == "ping" or "data" not in msg:
                            continue
                        try:
                            ev = json.loads(msg["data"])
                        except ValueError:
                            continue
                        if not isinstance(ev, dict):
                            continue
                        backoff = 1.0
                        if ev.get("type") == "subscriber.dropped":
                            if isinstance(ev.get("last_id"), int):
                                since = ev["last_id"]
                            reason = "dropped as too slow"
                            break
                        if isinstance(ev.get("id"), int):
                            since = ev["id"]
                        yield ev
            except ClientError as e:
                if 400 <= e.status < 500:
                    raise
                reason = e.message
            except (OSError, ValueError, http.client.HTTPException) as e:
                reason = str(e) or type(e).__name__
            if not down:
                down = True
                if on_disconnect:
                    on_disconnect(reason)
            sleep(backoff)
            backoff = min(backoff * 2, 30.0)
