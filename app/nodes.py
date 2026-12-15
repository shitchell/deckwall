"""Satellites: pairing, UDP discovery, online tracking and remote source runs.

- **Pairing** stores ``settings.nodes.<name> = {"url": ...}`` and the node's token in the
  reserved secret ``node_token_secret(name)``. Tokens never reach settings or responses.
- **Discovery**: every ``settings.discovery.every`` this node broadcasts
  ``{"app": DISCOVERY_TAG, "v": 1, "name", "role", "port"}`` to UDP
  ``settings.discovery.port`` and listens on the same port (``SO_REUSEADDR`` and
  ``SO_REUSEPORT``, so several nodes on one host all hear broadcasts). Heard nodes are
  listed under ``discovered``; a heard *paired* node counts as seen.
- **Online state**: a paired node is online after a successful ``run_remote`` or an
  announcement, and offline after a connection failure or ``offline_after`` seconds of
  silence. Transitions emit ``node.online`` / ``node.offline``.
- ``run_remote(node, src_id)`` POSTs ``/api/sources/<id>/run`` with ``Authorization:
  Bearer <token>`` (urllib in the executor) and returns the remote value. Responses are
  capped at ``MAX_RESPONSE_BYTES`` (shared with ``app.sources.http``).
- ``action_remote(node, src_id, name, args, item)`` POSTs
  ``/api/sources/<id>/actions/<name>`` the same way and returns the action's result.
- ``plugins_remote(node)`` GETs the node's ``/api/plugins`` (short timeout, cached for
  ``PLUGINS_TTL``, a failure for ``PLUGINS_FAIL_TTL``), so the settings page can show a
  satellite plugin's options. File paths are dropped; option types are normalised.
- Todo (plan 2026-12-09-todo): ``todo_read(node, names)`` POSTs ``/api/todo/read``,
  ``todo_act(node, name, op, args)`` POSTs ``/api/todo/providers/<name>/<op>`` and
  ``todo_providers(node)`` GETs ``/api/todo/providers`` (cached as ``plugins_remote``).
  A node that can't be reached raises ``NodeUnreachable`` (a ``SourceError``); an older
  node without these routes raises "node <n> doesn't support todo (update it)".
- **Following a node** (design 2026-12-15-node-follow): a discovery packet from a paired
  node at an address other than its stored URL's ``host:port`` never marks it online
  (online comes from its stored URL only). It may start ``follow``: with
  ``settings.discovery.follow`` "unreachable" (default) only when a fresh
  ``GET /api/health`` of the stored URL fails (or answers as another node); "always"
  skips that check; "off" never follows. The home POSTs a random nonce to the announced
  address's ``/api/node/prove`` (no token sent) and checks the answer with its stored
  token (``app.auth.prove_mac``, bound to the announced ``host:port``). On a good proof
  the stored URL changes (as pairing writes it, token kept), the node is marked online
  and ``node.moved`` ``{name, from, to}`` is emitted. One attempt per node at a time;
  after a failure the announcing host waits ``FOLLOW_BACKOFF`` seconds, doubling up to
  ``FOLLOW_MAX_BACKOFF`` (a 429/5xx "busy" answer: a fixed ``FOLLOW_BACKOFF`` or its
  ``Retry-After``); a failed attempt moves straight on to the newest other address the
  node was heard from. A node stored with an https URL is never followed. A node
  without the route (404) is never switched; that is logged once per node.
- ``forward(node, method, path, body)`` sends any request to the node with its token
  and returns ``(status, body)`` with the token scrubbed: the home's proxy to a
  satellite's config (``app/node_config.py``).

Store and secrets reads/writes are blocking: ``pair``/``unpair``/``status`` belong in an
executor when called from the loop. ``start``/``stop``/``run_remote``/``action_remote`` are async.
"""

import asyncio
import concurrent.futures
import copy
import hmac
import ipaddress
import json
import logging
import secrets as _random
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from app.auth import prove_mac
from app.config import check_id, node_token_secret, parse_duration
from app.plugins import normalize_options
from app.sources import Redactor, SourceError
from app.sources.http import ERROR_BODY_CHARS, MAX_RESPONSE_BYTES

log = logging.getLogger(__name__)

# The one wire identifier allowed to carry the product name: discovery must not
# collide with other apps' broadcasts on the same port.
DISCOVERY_TAG = "deckwall-node"
DISCOVERY_VERSION = 1
RUN_TIMEOUT = 60.0  # the scheduler applies the source's own (shorter) timeout
MIN_OFFLINE_AFTER = 30.0
MAX_DISCOVERED = 64  # discovered nodes remembered (oldest dropped first)
RUN_WORKERS = 4  # threads for remote runs
PLUGINS_TIMEOUT = 3.0  # listing a satellite's plugins (the settings page waits on it)
PLUGINS_TTL = 30.0  # seconds a satellite's plugin list is reused
PLUGINS_FAIL_TTL = 10.0  # seconds a failed listing is reused (an offline node)
# A todo read, per node: below a todo source's 20 s timeout, so the other providers'
# items (and an offline node's last good ones) still come back.
TODO_TIMEOUT = 8.0
TODO_ACT_TIMEOUT = 20.0  # a todo toggle/add/remove on a node
# httpd.Router's own errors: the route doesn't exist there (an older version).
ROUTER_MISS = ("not found", "method not allowed")
TODO_UNSUPPORTED = "node %s doesn't support todo (update it)"
PROVE_PATH = "/api/node/prove"
PROVE_TIMEOUT = 3.0  # a health check of the stored URL, or a proof, at most
FOLLOW_BACKOFF = 30.0  # seconds a host waits after a failed follow attempt; doubles
FOLLOW_MAX_BACKOFF = 900.0
MAX_FOLLOW_TRACKED = 256  # (node, host) backoffs remembered
FOLLOW_MODES = ("unreachable", "always", "off")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Node calls carry the node token: a 3xx is never followed (it would send the
    token, and the request, to wherever the node points), it comes back as an error."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def node_urlopen(req, timeout):
    """``urlopen`` for requests to a node: no redirects (see ``_NoRedirect``)."""
    return _opener.open(req, timeout=timeout)


class NodeUnreachable(SourceError):
    """The node couldn't be reached (down, timed out): it is offline."""


class NodeNotPaired(SourceError):
    """No node of that name is paired with this one."""


def node_address(host, port):
    """Canonical ``host:port`` (IPv4-mapped IPv6 as IPv4, IPv6 in brackets, names
    lower-cased): what a node proof is bound to."""
    host = str(host).strip().lower()
    try:
        ip = ipaddress.ip_address(host.strip("[]").split("%", 1)[0])
    except ValueError:
        return "%s:%d" % (host.rstrip("."), int(port))
    ip = getattr(ip, "ipv4_mapped", None) or ip
    if ip.version == 6:
        return "[%s]:%d" % (ip, int(port))
    return "%s:%d" % (ip, int(port))


def _url_address(url):
    """``node_address`` of an http(s) URL, or None."""
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except (ValueError, TypeError):
        return None
    if not parts.hostname:
        return None
    return node_address(parts.hostname, port)


def _local_hostname():
    return socket.gethostname().split(".")[0].lower() or "node"


def _error_message(body):
    try:
        obj = json.loads(body.decode("utf-8", "replace"))
        if isinstance(obj, dict) and isinstance(obj.get("error"), str):
            return obj["error"]
    except ValueError:
        pass
    return body[:ERROR_BODY_CHARS].decode("utf-8", "replace")


class _Protocol(asyncio.DatagramProtocol):
    def __init__(self, nodes):
        self.nodes = nodes

    def datagram_received(self, data, addr):
        try:
            self.nodes.on_packet(data, addr)
        except Exception:
            log.exception("bad discovery packet from %s", addr[0])

    def error_received(self, exc):
        log.debug("discovery socket error: %s", exc)


class Nodes:
    def __init__(
        self, store, bus, role, port, clock=time.time, targets=None, settings=None
    ):
        """``targets``: where announcements go (default: broadcast on the discovery
        port). ``settings``: a callable returning effective settings (default
        ``store.settings``); the server passes a cached reader, so UDP packets don't
        each re-read the settings file."""
        self.store = store
        self._read_settings = settings or store.settings
        # Remote runs block on the network: keep them off the shared default pool.
        self._pool = concurrent.futures.ThreadPoolExecutor(
            RUN_WORKERS, thread_name_prefix="nodes"
        )
        self.bus = bus
        self.role = role
        self.port = port
        self.clock = clock
        self.targets = targets
        self._lock = threading.Lock()
        self._seen = {}  # paired name -> last seen epoch
        self._online = {}  # paired name -> bool
        self._discovered = {}  # (name, host, port) -> entry
        self._transport = None
        self._task = None
        self._send_warned = False
        self._plugins = {}  # paired name -> (expires, plugins list or SourceError)
        self._plugins_inflight = {}  # paired name -> the Task listing its plugins now
        self._todo_providers = {}  # as _plugins, for GET /api/todo/providers
        self._todo_inflight = {}
        self._follow_inflight = set()  # paired names being followed now
        self._follow_backoff = {}  # (name, host) -> {"until", "wait"}
        self._follow_tasks = set()
        self._needs_update_logged = set()

    # --- identity / settings -------------------------------------------

    def _settings(self):
        return self._read_settings()

    def name(self, settings=None):
        settings = settings or self._settings()
        return (settings.get("node") or {}).get("name") or _local_hostname()

    def _discovery(self, settings=None):
        settings = settings or self._settings()
        d = settings.get("discovery") or {}
        try:
            every = parse_duration(d.get("every", "10s"))
        except ValueError:
            every = 10.0
        return bool(d.get("enabled", True)), int(d.get("port", 8089)), max(every, 0.05)

    def offline_after(self, settings=None):
        return max(MIN_OFFLINE_AFTER, 3 * self._discovery(settings)[2])

    def paired(self, settings=None):
        settings = settings or self._settings()
        nodes = settings.get("nodes") or {}
        return {n: v for n, v in nodes.items() if isinstance(v, dict) and v.get("url")}

    # --- pairing (blocking) --------------------------------------------

    def pair(self, name, url, token):
        try:
            check_id(name)
        except ValueError:
            raise ValueError("node name must match ^[a-z0-9][a-z0-9_-]{0,63}$")
        parts = urllib.parse.urlsplit(url) if isinstance(url, str) else None
        if parts is None or parts.scheme not in ("http", "https") or not parts.netloc:
            raise ValueError("url must be an http(s) URL")
        if not isinstance(token, str) or not token:
            raise ValueError("token must be a non-empty string")
        self.store.secrets.set(node_token_secret(name), token, reserved=True)
        self._set_url(name, url.rstrip("/"))
        return {"name": name, "url": url.rstrip("/")}

    def _set_url(self, name, url):
        """Store paired ``name``'s URL (its token is untouched): pairing and following
        both write it here."""
        self.store.patch_settings({"nodes": {name: {"url": url}}})
        with self._lock:
            self._plugins.pop(name, None)
            self._todo_providers.pop(name, None)

    def unpair(self, name):
        if name not in self.paired():
            raise KeyError(name)
        self.store.patch_settings({"nodes": {name: None}})
        try:
            self.store.secrets.delete(node_token_secret(name), reserved=True)
        except KeyError:
            pass
        with self._lock:
            self._seen.pop(name, None)
            self._online.pop(name, None)
            self._plugins.pop(name, None)

    # --- status ---------------------------------------------------------

    def status(self):
        """``{paired: [{name, url, online, last_seen}], discovered: [...]}``."""
        settings = self._settings()
        paired = self.paired(settings)
        cutoff = self.clock() - self.offline_after(settings)
        with self._lock:
            out = [
                {
                    "name": n,
                    "url": paired[n]["url"],
                    "online": bool(self._online.get(n)),
                    "last_seen": self._seen.get(n),
                }
                for n in sorted(paired)
            ]
            disc = [
                dict(e, paired=e["name"] in paired)
                for e in self._discovered.values()
                if e["last_seen"] >= cutoff
            ]
        disc.sort(key=lambda e: (e["name"], e["host"], e["port"]))
        return {"paired": out, "discovered": disc}

    def online_map(self):
        """``{name: bool}`` for paired nodes seen this run (for ``when`` contexts)."""
        with self._lock:
            return dict(self._online)

    def mark_seen(self, name):
        with self._lock:
            self._seen[name] = self.clock()
            came_online = not self._online.get(name)
            self._online[name] = True
        if came_online:
            self.bus.emit("node.online", node=name)

    def mark_failed(self, name):
        with self._lock:
            went_offline = self._online.get(name, False)
            self._online[name] = False
        if went_offline:
            self.bus.emit("node.offline", node=name)

    def check(self):
        """Mark silent paired nodes offline; forget stale discoveries."""
        settings = self._settings()
        cutoff = self.clock() - self.offline_after(settings)
        paired = self.paired(settings)
        with self._lock:
            stale = [
                n
                for n, on in self._online.items()
                if on and (n not in paired or self._seen.get(n, 0) < cutoff)
            ]
            for key in [
                k for k, e in self._discovered.items() if e["last_seen"] < cutoff
            ]:
                del self._discovered[key]
        for n in stale:
            self.mark_failed(n)

    # --- discovery ------------------------------------------------------

    def packet(self, settings=None):
        settings = settings or self._settings()
        return {
            "app": DISCOVERY_TAG,
            "v": DISCOVERY_VERSION,
            "name": self.name(settings),
            "role": self.role,
            "port": self.port,
        }

    def on_packet(self, data, addr):
        try:
            msg = json.loads(data.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return
        if not isinstance(msg, dict) or msg.get("app") != DISCOVERY_TAG:
            return
        name, port = msg.get("name"), msg.get("port")
        if not isinstance(name, str) or not isinstance(port, int):
            return
        settings = self._settings()
        if name == self.name(settings) and port == self.port:
            return  # our own announcement
        host = addr[0]
        entry = {
            "name": name,
            "role": msg.get("role") if isinstance(msg.get("role"), str) else None,
            "host": host,
            "port": port,
            "url": "http://%s:%d" % (host, port),
            "last_seen": self.clock(),
        }
        with self._lock:
            self._discovered[(name, host, port)] = entry
            while len(self._discovered) > MAX_DISCOVERED:
                oldest = min(
                    self._discovered, key=lambda k: self._discovered[k]["last_seen"]
                )
                del self._discovered[oldest]
        info = self.paired(settings).get(name)
        if info is None:
            return
        if _url_address(info["url"]) == node_address(host, port):
            self.mark_seen(name)
        else:
            self._maybe_follow(name, host, port, settings)

    # --- following a paired node to a new address --------------------------

    def _follow_mode(self, settings):
        mode = (settings.get("discovery") or {}).get("follow", "unreachable")
        return mode if mode in FOLLOW_MODES else "unreachable"

    def _maybe_follow(self, name, host, port, settings):
        """From ``on_packet`` (on the loop): start ``follow`` unless it is off, the
        node is being followed already or ``host`` is backing off."""
        if self._follow_mode(settings) == "off":
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        with self._lock:
            if name in self._follow_inflight:
                return
            st = self._follow_backoff.get((name, host))
            if st is not None and st["until"] > self.clock():
                return
        task = loop.create_task(self.follow(name, host, port))
        self._follow_tasks.add(task)
        task.add_done_callback(self._follow_tasks.discard)

    def _back_off(self, key, wait=None):
        """Make ``key`` = (name, host) wait: ``wait`` seconds, else double its last
        wait (from ``FOLLOW_BACKOFF``, capped at ``FOLLOW_MAX_BACKOFF``)."""
        now = self.clock()
        with self._lock:
            st = self._follow_backoff.pop(key, None)
            if wait is None:
                wait = FOLLOW_BACKOFF if st is None else st["wait"] * 2
            wait = min(wait, FOLLOW_MAX_BACKOFF)
            if len(self._follow_backoff) >= MAX_FOLLOW_TRACKED:
                for k in [
                    k for k, v in self._follow_backoff.items() if v["until"] <= now
                ]:
                    del self._follow_backoff[k]
                while len(self._follow_backoff) >= MAX_FOLLOW_TRACKED:
                    del self._follow_backoff[next(iter(self._follow_backoff))]
            self._follow_backoff[key] = {"until": now + wait, "wait": wait}

    def _health_blocking(self, name, url):
        """True when ``url`` answers ``GET /api/health`` as node ``name``. No token
        is sent (health is open)."""
        req = urllib.request.Request(
            url.rstrip("/") + "/api/health",
            headers={"Accept": "application/json"},
            method="GET",
        )
        try:
            with node_urlopen(req, PROVE_TIMEOUT) as resp:
                body = json.loads(resp.read(65536).decode("utf-8"))
        except (urllib.error.URLError, OSError, ValueError, UnicodeDecodeError):
            return False
        return isinstance(body, dict) and body.get("node") == name

    def _prove_blocking(self, name, host, port, token):
        """Ask ``host:port`` to prove it is node ``name`` (it must hold ``token``).
        Returns ``(outcome, retry_after)``: ``"ok"``, ``"refused"`` (a wrong or invalid
        answer), ``"no-token"`` (403: it has no usable node token), ``"unsupported"``
        (no such route: an older version), ``"busy"`` (429 or 5xx; ``retry_after`` is
        its ``Retry-After`` seconds, or None) or ``"down"``. The token is never sent."""
        address = node_address(host, port)
        nonce = _random.token_hex(32)
        url = "http://%s%s" % (address, PROVE_PATH)
        req = urllib.request.Request(
            url,
            data=json.dumps({"nonce": nonce}).encode("utf-8"),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with node_urlopen(req, PROVE_TIMEOUT) as resp:
                raw = resp.read(4097)
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                try:
                    retry = float(e.headers.get("Retry-After") or "")
                except (TypeError, ValueError):
                    retry = None
                return "busy", retry
            if e.code == 403:
                return "no-token", None
            if e.code in (404, 405) and _error_message(e.read(4096)) in ROUTER_MISS:
                return "unsupported", None
            return "refused", None
        except (urllib.error.URLError, OSError, ValueError):
            return "down", None
        try:
            obj = json.loads(raw.decode("utf-8")) if len(raw) <= 4096 else None
        except (ValueError, UnicodeDecodeError):
            obj = None
        if not isinstance(obj, dict) or obj.get("node") != name:
            return "refused", None
        mac = obj.get("mac")
        if not isinstance(mac, str):
            return "refused", None
        want = prove_mac(token, name, address, nonce)
        if not hmac.compare_digest(
            want.encode("ascii"), mac.encode("utf-8", "replace")
        ):
            return "refused", None
        return "ok", None

    def _move_blocking(self, name, old, new):
        """Store ``new`` as ``name``'s URL if it is still paired at ``old``."""
        info = self.paired().get(name)
        if info is None or info["url"] != old:
            return False
        self._set_url(name, new)
        return True

    async def follow(self, name, host, port):
        """Follow paired ``name`` to ``http://host:port`` if its stored URL fails
        (see the module notes). Returns what happened: ``"moved"``, ``"reachable"``
        (the stored URL answers), ``"refused"``, ``"no-token"``, ``"unsupported"``,
        ``"busy"``, ``"down"`` or ``"skipped"`` (not paired, no token, an https
        stored URL, the same URL, or being followed).

        An attempt that fails frees the node's slot for the newest other address it
        was heard from that isn't backing off (``_follow_next``), so announcements
        from changing fake addresses can't keep the real one waiting."""
        with self._lock:
            if name in self._follow_inflight:
                return "skipped"
            self._follow_inflight.add(name)
        try:
            outcome = await self._follow(name, host, port)
        finally:
            with self._lock:
                self._follow_inflight.discard(name)
        if outcome in ("refused", "no-token", "unsupported", "busy", "down"):
            self._follow_next(name)
        return outcome

    def _follow_next(self, name):
        """Start ``follow`` for the newest fresh discovery of ``name`` at an address
        other than its stored one whose host isn't backing off (on the loop)."""
        settings = self._settings()
        info = self.paired(settings).get(name)
        if info is None:
            return
        stored = _url_address(info["url"])
        cutoff = self.clock() - self.offline_after(settings)
        now = self.clock()
        with self._lock:
            heard = sorted(
                (
                    e
                    for e in self._discovered.values()
                    if e["name"] == name and e["last_seen"] >= cutoff
                ),
                key=lambda e: e["last_seen"],
                reverse=True,
            )
            for e in heard:
                st = self._follow_backoff.get((name, e["host"]))
                if st is not None and st["until"] > now:
                    continue
                if node_address(e["host"], e["port"]) == stored:
                    continue
                break
            else:
                return
        self._maybe_follow(name, e["host"], e["port"], settings)

    async def _follow(self, name, host, port):
        loop = asyncio.get_running_loop()
        settings = await loop.run_in_executor(None, self._settings)
        info = self.paired(settings).get(name)
        address = node_address(host, port)
        if info is None or _url_address(info["url"]) == address:
            return "skipped"
        if urllib.parse.urlsplit(info["url"]).scheme != "http":
            return "skipped"  # following would downgrade https to http://<ip>
        old, new = info["url"], "http://" + address
        token = await loop.run_in_executor(
            None, self.store.secrets.get, node_token_secret(name)
        )
        if not token:
            return "skipped"
        key = (name, host)

        async def blocking(fn, *args):
            call = loop.run_in_executor(self._pool, fn, *args)
            try:
                return await asyncio.wait_for(call, PROVE_TIMEOUT + 1)
            except asyncio.TimeoutError:
                return None

        if self._follow_mode(settings) == "unreachable":
            if await blocking(self._health_blocking, name, old):
                self._back_off(key, FOLLOW_BACKOFF)
                return "reachable"
        outcome, retry = await blocking(
            self._prove_blocking, name, host, port, token
        ) or ("down", None)
        if outcome == "ok":
            if not await loop.run_in_executor(
                None, self._move_blocking, name, old, new
            ):
                return "skipped"
            with self._lock:
                self._follow_backoff = {
                    k: v for k, v in self._follow_backoff.items() if k[0] != name
                }
            self.mark_seen(name)
            self.bus.emit("node.moved", **{"name": name, "from": old, "to": new})
            log.info("node %s moved: %s -> %s (proved)", name, old, new)
            return "moved"
        if outcome == "unsupported":
            self._back_off(key, FOLLOW_MAX_BACKOFF)
            if name not in self._needs_update_logged:
                self._needs_update_logged.add(name)
                log.warning(
                    "node %s announced from %s but can't prove itself there "
                    "(it needs updating); re-pair it by hand",
                    name,
                    new,
                )
            return outcome
        if outcome == "busy":
            # Throttled or failing (perhaps flooded by someone else): try again soon,
            # without escalating, as the node asks.
            self._back_off(key, max(FOLLOW_BACKOFF, retry or 0))
        else:
            self._back_off(key)
        # Each host is tried at most once per backoff: this log is bounded.
        log.warning(
            "node %s announced from %s, but %s; its stored URL %s is kept",
            name,
            new,
            {
                "refused": "the proof was wrong",
                "no-token": "it has no usable node token (the node needs a longer "
                "token: set one there and re-pair)",
                "busy": "it is busy (throttled or failing); trying again later",
            }.get(outcome, "it didn't answer"),
            old,
        )
        return outcome

    async def start(self, host="0.0.0.0"):
        """Start announcing/listening (if discovery is enabled) and online checks.
        Discovery binds to ``host`` unless it is the wildcard."""
        loop = asyncio.get_running_loop()
        settings = await loop.run_in_executor(None, self._settings)
        enabled, port, _every = self._discovery(settings)
        if enabled:
            try:
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                if hasattr(socket, "SO_REUSEPORT"):
                    try:
                        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
                    except OSError:
                        pass
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                sock.bind(("" if host in ("", "0.0.0.0", "::") else host, port))
                sock.setblocking(False)
                self._transport, _ = await loop.create_datagram_endpoint(
                    lambda: _Protocol(self), sock=sock
                )
            except OSError as e:
                log.warning("discovery disabled: cannot use UDP port %d: %s", port, e)
                self._transport = None
        self._task = loop.create_task(self._periodic())

    async def stop(self):
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        if self._transport is not None:
            self._transport.close()
            self._transport = None
        self._pool.shutdown(wait=False)

    def _announce(self, settings):
        if self._transport is None:
            return
        _enabled, port, _every = self._discovery(settings)
        data = json.dumps(self.packet(settings)).encode("utf-8")
        for target in self.targets or [("<broadcast>", port)]:
            try:
                self._transport.sendto(data, target)
            except OSError as e:
                if not self._send_warned:
                    self._send_warned = True
                    log.warning("discovery announce to %s failed: %s", target, e)

    async def _periodic(self):
        loop = asyncio.get_running_loop()
        while True:
            every = 10.0
            try:
                settings = await loop.run_in_executor(None, self._settings)
                every = self._discovery(settings)[2]
                self._announce(settings)
                await loop.run_in_executor(None, self.check)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("node discovery iteration failed")
            await asyncio.sleep(every)

    # --- remote runs ----------------------------------------------------

    def _post_blocking(self, node, path, payload, timeout=RUN_TIMEOUT):
        """POST JSON ``payload`` to ``path`` on paired ``node`` with its token.

        Returns ``(kind, result)``: ``("ok", decoded body)``, ``("http", (status,
        message))`` or ``("down", message)``. Blocking; run it in ``self._pool``."""
        info = self.paired().get(node)
        if info is None:
            raise NodeNotPaired("unknown node %r (not paired)" % node)
        token = self.store.secrets.get(node_token_secret(node))
        url = info["url"].rstrip("/") + path
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with node_urlopen(req, timeout) as resp:
                body = resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as e:
            return "http", (e.code, _error_message(e.read(4096)))
        except (urllib.error.URLError, OSError, ValueError) as e:
            reason = getattr(e, "reason", e)
            return "down", "node %s unreachable: %s" % (node, reason)
        if len(body) > MAX_RESPONSE_BYTES:
            return "http", (200, "node %s: response too large" % node)
        try:
            return "ok", json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return "http", (200, "node %s sent an invalid response" % node)

    async def _post(self, node, path, payload, timeout=RUN_TIMEOUT, http_error=None):
        """``_post_blocking`` in the pool, with online tracking and error mapping;
        returns the decoded body, which must be an object. ``timeout`` is the socket
        timeout and the total deadline; ``http_error(status, message)`` may return the
        ``SourceError`` for an HTTP error (None: the default message)."""
        loop = asyncio.get_running_loop()
        call = loop.run_in_executor(
            self._pool, self._post_blocking, node, path, payload, timeout
        )
        try:
            kind, result = await asyncio.wait_for(call, timeout)
        except asyncio.TimeoutError:
            kind, result = "down", "node %s unreachable: timed out after %gs" % (
                node,
                timeout,
            )
        if kind == "down":
            self.mark_failed(node)
            raise NodeUnreachable(result)
        self.mark_seen(node)
        if kind == "http":
            status, message = result
            err = http_error(status, message) if http_error else None
            raise err or SourceError("node %s: HTTP %d: %s" % (node, status, message))
        if not isinstance(result, dict):
            raise SourceError("node %s sent an invalid response" % node)
        return result

    @staticmethod
    def _source_path(src_id, *rest):
        parts = (src_id,) + rest
        return "/api/sources/" + "/".join(urllib.parse.quote(p, safe="") for p in parts)

    async def run_remote(self, node, src_id, options=None):
        """Run source ``src_id`` on paired node ``node``; returns its value.

        ``options`` (a plugin source's own options on this node) are merged over the
        node's saved ones for this run, so e.g. a JQL can be edited here."""
        path = self._source_path(src_id, "run")
        result = await self._post(node, path, {"options": options} if options else {})
        if result.get("state") == "error":
            raise SourceError("node %s: %s" % (node, result.get("error")))
        return result.get("value")

    async def action_remote(self, node, src_id, name, args=None, item=None):
        """Run action ``name`` of source ``src_id`` on paired node ``node`` (where
        the credentials and plugin live); returns the action's ``result``."""
        path = self._source_path(src_id, "actions", name)
        result = await self._post(node, path, {"args": args or {}, "item": item})
        return result.get("result")

    async def test_remote(self, node, src_id, draft):
        """Dry-run source ``draft`` on paired node ``node`` (``POST
        /api/sources/{id}/test`` there): its ``{raw, picked, error, ms, truncated}``,
        scrubbed of that node's secrets by the node. The draft runs as sent, with the
        node's own secrets and plugins; its ``node`` key is dropped so it runs there."""
        body = {k: v for k, v in draft.items() if k != "node"}
        return await self._post(node, self._source_path(src_id, "test"), body)

    async def test_remote_saved(self, node, src_id, options=None):
        """Dry-run the saved source ``src_id`` on paired node ``node`` as a real run
        does (``run_remote``): that node's copy, with ``options`` (a plugin source's
        options on this node) merged over its own."""
        body = {"options": options} if options else {}
        return await self._post(node, self._source_path(src_id, "test"), body)

    def _get_plugins_blocking(self, node):
        """GET ``/api/plugins`` on ``node``: ``(kind, result)`` as ``_post_blocking``."""
        return self._get_blocking(node, "/api/plugins")

    def _get_blocking(self, node, path):
        """GET ``path`` on ``node`` (``PLUGINS_TIMEOUT``): ``(kind, result)``."""
        info = self.paired().get(node)
        if info is None:
            raise NodeNotPaired("unknown node %r (not paired)" % node)
        token = self.store.secrets.get(node_token_secret(node))
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(
            info["url"].rstrip("/") + path, headers=headers, method="GET"
        )
        try:
            with node_urlopen(req, PLUGINS_TIMEOUT) as resp:
                body = resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as e:
            return "http", (e.code, _error_message(e.read(4096)))
        except (urllib.error.URLError, OSError, ValueError) as e:
            reason = getattr(e, "reason", e)
            return "down", "node %s unreachable: %s" % (node, reason)
        if len(body) > MAX_RESPONSE_BYTES:
            return "http", (200, "node %s: response too large" % node)
        try:
            return "ok", json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return "http", (200, "node %s sent an invalid response" % node)

    async def plugins_remote(self, node):
        """The plugins of paired node ``node``, as ``GET /api/plugins`` lists them
        there (without ``file``). Cached; concurrent calls share one request, which has
        a total deadline of ``PLUGINS_TIMEOUT``. Raises ``SourceError`` when it can't
        list them.
        """
        return await self._cached(
            self._plugins, self._plugins_inflight, node, self._fetch_plugins
        )

    async def _cached(self, cache, inflight, node, fetch):
        """``fetch(node)``'s result from ``cache`` (``{node: (expires, value or
        SourceError)}``, filled by ``fetch``), sharing one in-flight Task per node."""
        with self._lock:
            hit = cache.get(node)
        if hit is not None and hit[0] > self.clock():
            if isinstance(hit[1], SourceError):
                raise hit[1]
            return copy.deepcopy(hit[1])
        loop = asyncio.get_running_loop()
        task = inflight.get(node)
        if task is None or task.done() or task.get_loop() is not loop:
            task = loop.create_task(fetch(node))
            inflight[node] = task

            def forget(t, node=node):
                if inflight.get(node) is t:
                    del inflight[node]

            task.add_done_callback(forget)
        return copy.deepcopy(await asyncio.shield(task))

    async def _get(self, node, blocking):
        """``blocking(node)`` in the pool with a total deadline of
        ``PLUGINS_TIMEOUT`` and online tracking: ``(kind, result)``; ``kind`` "down"
        comes with a ``NodeUnreachable`` message."""
        loop = asyncio.get_running_loop()
        try:
            kind, result = await asyncio.wait_for(
                loop.run_in_executor(self._pool, blocking, node),
                PLUGINS_TIMEOUT,
            )
        except asyncio.TimeoutError:
            kind, result = "down", "node %s unreachable: timed out after %gs" % (
                node,
                PLUGINS_TIMEOUT,
            )
        if kind == "down":
            self.mark_failed(node)
        else:
            self.mark_seen(node)
        return kind, result

    async def _fetch_plugins(self, node):
        # (a SourceError from _get means not paired: nothing to cache)
        kind, result = await self._get(node, self._get_plugins_blocking)
        out = None
        if kind == "down":
            err = NodeUnreachable(result)
        else:
            if kind == "http":
                err = SourceError("node %s: HTTP %d: %s" % ((node,) + tuple(result)))
            elif not isinstance(result, list):
                err = SourceError("node %s sent an invalid plugin list" % node)
            else:
                err = None
                out = [
                    {
                        "kind": p.get("kind"),
                        "options": normalize_options(
                            p["options"] if isinstance(p.get("options"), dict) else {}
                        ),
                        "actions": p.get("actions") or [],
                        "error": p.get("error"),
                    }
                    for p in result
                    if isinstance(p, dict)
                ]
        now = self.clock()
        with self._lock:
            if err is not None:
                self._plugins[node] = (now + PLUGINS_FAIL_TTL, err)
            else:
                self._plugins[node] = (now + PLUGINS_TTL, out)
        if err is not None:
            raise err
        return out

    # --- todo providers on a node ----------------------------------------

    @staticmethod
    def _todo_http_error(node):
        def mapped(status, message):
            if status in (404, 405) and message in ROUTER_MISS:
                return SourceError(TODO_UNSUPPORTED % node)
            if status in (400, 404):  # the node's own refusal, safe to show
                return SourceError("%s: %s" % (node, message))
            return None

        return mapped

    async def todo_read(self, node, names):
        """Read providers ``names`` on ``node``: ``{name: {state, error, items,
        can_add, can_remove}}`` as that node's ``POST /api/todo/read`` gives it."""
        result = await self._post(
            node,
            "/api/todo/read",
            {"providers": list(names)},
            timeout=TODO_TIMEOUT,
            http_error=self._todo_http_error(node),
        )
        providers = result.get("providers")
        if not isinstance(providers, dict):
            raise SourceError("node %s sent an invalid todo list" % node)
        return providers

    async def todo_act(self, node, name, op, args):
        """Run ``op`` (toggle/add/remove) on provider ``name`` of ``node``; returns
        the operation's ``result``."""
        path = "/api/todo/providers/%s/%s" % (
            urllib.parse.quote(name, safe=""),
            urllib.parse.quote(op, safe=""),
        )
        result = await self._post(
            node,
            path,
            {"args": args or {}},
            timeout=TODO_ACT_TIMEOUT,
            http_error=self._todo_http_error(node),
        )
        return result.get("result")

    async def todo_providers(self, node):
        """``node``'s todo providers as its ``GET /api/todo/providers`` lists them
        (``[{name, kind, can_add, can_remove, can_archive, error}]``). Cached as
        ``plugins_remote``."""
        return await self._cached(
            self._todo_providers, self._todo_inflight, node, self._fetch_todo
        )

    async def _fetch_todo(self, node):
        blocking = lambda n: self._get_blocking(n, "/api/todo/providers")
        kind, result = await self._get(node, blocking)
        out = None
        if kind == "down":
            err = NodeUnreachable(result)
        elif kind == "http":
            err = self._todo_http_error(node)(*result) or SourceError(
                "node %s: HTTP %d: %s" % ((node,) + tuple(result))
            )
        else:
            listed = result.get("providers") if isinstance(result, dict) else None
            if not isinstance(listed, list):
                err = SourceError("node %s sent an invalid todo provider list" % node)
            else:
                err = None
                out = [p for p in listed if isinstance(p, dict)]
        now = self.clock()
        with self._lock:
            if err is not None:
                self._todo_providers[node] = (now + PLUGINS_FAIL_TTL, err)
            else:
                self._todo_providers[node] = (now + PLUGINS_TTL, out)
        if err is not None:
            raise err
        return out

    async def open_remote(self, node, url):
        """Ask paired node ``node`` to open ``url`` in its desktop browser."""
        await self._post(node, "/api/open", {"url": url})

    # --- config proxy (the home's settings page editing a satellite) -----

    def _forward_blocking(self, node, method, path, body, timeout):
        """``method`` ``path`` on paired ``node`` with its token and the raw JSON
        ``body`` (bytes or None). Returns ``(status, obj, token)``: ``status`` 0 when
        the node can't be reached (``obj = {"error": reason}``), else its HTTP status
        and decoded JSON body (``None`` when it isn't JSON). Blocking."""
        info = self.paired().get(node)
        if info is None:
            raise KeyError(node)
        token = self.store.secrets.get(node_token_secret(node))
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        if body is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            info["url"].rstrip("/") + path, data=body, headers=headers, method=method
        )
        try:
            with node_urlopen(req, timeout) as resp:
                status, raw = resp.status, resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as e:
            if 300 <= e.code < 400:
                msg = "node %s answered with a redirect (HTTP %d), not followed"
                return 502, {"error": msg % (node, e.code)}, token
            status, raw = e.code, e.read(1 << 20)
        except (urllib.error.URLError, OSError, ValueError) as e:
            reason = getattr(e, "reason", None) or e
            return 0, {"error": "node %s unreachable: %s" % (node, reason)}, token
        if len(raw) > MAX_RESPONSE_BYTES:
            return status, {"error": "node %s: response too large" % node}, token
        try:
            obj = json.loads(raw.decode("utf-8")) if raw else None
        except (ValueError, UnicodeDecodeError, RecursionError):
            obj = None  # not JSON (or nested too deep to use): an invalid response
        return status, obj, token

    async def forward(self, node, method, path, body=None, timeout=10.0):
        """Send ``method`` ``path`` (``/api/...``) to paired ``node`` as the home does
        for runs (its stored URL and token only), tracking online state. Returns
        ``(status, obj)`` as ``_forward_blocking``, with this node's token for it
        scrubbed from ``obj``. Raises ``KeyError`` for a node that isn't paired."""
        loop = asyncio.get_running_loop()
        status, obj, token = await loop.run_in_executor(
            self._pool, self._forward_blocking, node, method, path, body, timeout
        )
        if status == 0:
            self.mark_failed(node)
        else:
            self.mark_seen(node)
        if token:
            # The token as sent, URL-quoted and base64 (Redactor's forms), plus its
            # upper- and lower-case and hex spellings. Other transforms (e.g. hex of
            # upper case, reversed) are not scrubbed: a satellite only echoes a
            # transformed token if someone who can already write its config made it
            # do so, and that writer has the satellite's own access anyway.
            forms = {
                "t": token,
                "u": token.upper(),
                "l": token.lower(),
                "x": token.encode("utf-8").hex(),
            }
            red = Redactor(forms.get)
            for k in forms:
                red(k)
            try:
                obj = red.scrub(obj)
            except RecursionError:
                return 502, {"error": "node %s sent an invalid response" % node}
        return status, obj
