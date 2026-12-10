"""Server wiring: one ``App`` owns the store, bus, albums, plugins, sources, scheduler,
screen, auth, nodes and webhooks, and serves the API (``app.api``) plus the UI.

``build(data_dir, port, role)`` constructs everything (synchronously, creating missing
data dirs and the reserved ``claude`` objects on a home node); ``await app.start(host)``
binds and starts the background work; ``await app.stop()`` undoes it. ``serve()`` runs
one until SIGINT/SIGTERM, logging to ``DIR/logs/server.log`` (rotating, 1 MB x 3) and
stderr.
"""

import asyncio
import copy
import functools
import hashlib
import json
import logging
import logging.handlers
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser

from app import VERSION, api, units
from app.albums import Albums
from app.auth import Auth
from app.config import parse_duration, Store
from app.events import Bus
from app.httpd import Router, Server
from app.nodes import Nodes
from app.plugins import PluginManager
from app.scheduler import Scheduler
from app.screen import CLAUDE, Screen
from app.sources import SourceContext, run_source
from app.todo.service import TodoService
from app.updater import Updater
from app.webhooks import Webhooks

log = logging.getLogger(__name__)

UI_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ui")


def open_command_argv(cmd, url):
    """The argv for ``settings.open.command`` and ``url``, or None when no command is
    set. Each ``"{url}"`` is replaced by the URL; with none, the URL is appended.
    Raises OSError when the setting is not a list of strings."""
    if not cmd:
        return None
    if not isinstance(cmd, list) or not all(isinstance(a, str) for a in cmd):
        raise OSError("settings.open.command must be a list of strings")
    argv = [a.replace("{url}", url) for a in cmd]
    if not any("{url}" in a for a in cmd):
        argv.append(url)
    return argv


OPEN_TIMEOUT = 15  # seconds an open.command may take before it counts as failed


def open_url(url, settings):
    """Open ``url`` in this machine's desktop browser (``POST /api/open``): through
    ``settings.open.command`` when set (never a shell), else ``webbrowser.open``.
    Blocking (it waits for the command, and webbrowser can wait on the browser); run
    it in the executor. The command must detach any long-running child itself; its
    exit status and stderr decide success. Raises ValueError for a URL that can't be
    passed safely (whitespace, controls, quotes, backticks) and OSError when nothing
    could be opened (the message is the command's last stderr line when it has one)."""
    if not api.url_passable(url):
        raise ValueError(api.UNSAFE_URL)
    argv = open_command_argv((settings.get("open") or {}).get("command"), url)
    if argv is not None:
        try:
            done = subprocess.run(
                argv,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=OPEN_TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            raise OSError("timed out after %ds" % OPEN_TIMEOUT)
        if done.returncode != 0:
            raise OSError(command_failure(done.returncode, done.stderr))
        return
    try:
        opened = webbrowser.open(url)
    except webbrowser.Error as e:
        raise OSError(str(e))
    if not opened:
        raise OSError("no usable browser (see settings.open.command)")


def command_failure(returncode, stderr, limit=200):
    """The message for a failed command: its last non-empty stderr line (trimmed to
    ``limit`` characters), else ``exit status N``."""
    text = (stderr or b"").decode("utf-8", "replace")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if not lines:
        return "exit status %d" % returncode
    last = lines[-1]
    return last if len(last) <= limit else last[: limit - 1] + "\u2026"


def ui_revision(root=UI_DIR):
    """A short fingerprint of the UI files (paths and contents). /api/live sends it in
    every snapshot, and a page that sees it change reloads, so a deploy's new UI code
    reaches every screen once it reconnects."""
    h = hashlib.sha1()
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames):
            path = os.path.join(dirpath, name)
            h.update(os.path.relpath(path, root).encode("utf-8") + b"\0")
            try:
                with open(path, "rb") as f:
                    h.update(f.read())
            except OSError:
                pass
    return h.hexdigest()[:12]


CLIENT_TTL = 60.0  # a client that has not reported for this long no longer counts
HOUSEKEEPING_EVERY = 15.0  # seconds between client-expiry checks
PLUGIN_POLL_EVERY = 2.0
ROLES = ("home", "satellite")
LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"

# Fields a client may report via POST /api/client/state, with their accepted types.
MAX_ID_LEN = 64  # card / source / dashboard ids
MAX_VISIBLE = 200
MAX_CLIENTS = 64  # tracked UI clients (oldest report dropped first)
MAX_ITEM_JSON = 2048  # bytes of JSON a card.tap item may carry
MAX_CONNECTIONS = 64  # concurrent HTTP connections; more get a 503


def _short_str(v, limit=MAX_ID_LEN):
    return isinstance(v, str) and len(v) <= limit


def _number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


# Fields a client may report via POST /api/client/state (unauthenticated on a home
# node, so validated strictly): name -> check(value) for non-null values.
CLIENT_FIELDS = {
    "orientation": lambda v: v in ("landscape", "portrait"),
    "screen_on": lambda v: isinstance(v, bool),
    "battery": lambda v: _number(v) and 0 <= v <= 100,
    "charging": lambda v: isinstance(v, bool),
    "online": lambda v: isinstance(v, bool),
    "dashboard": _short_str,
    "visible_cards": lambda v: isinstance(v, list)
    and len(v) <= MAX_VISIBLE
    and all(_short_str(x) for x in v),
    "client": lambda v: _short_str(v, 128),
}


# The built-in card sheet (long-press, then ⋯), seeded as menus/card.
CARD_MENU = {
    "id": "card",
    "title": "{{card.title}}",
    "items": [
        {"label": "Refresh", "when": "source.id", "do": "refresh"},
        {"label": "Unfocus", "when": "card.focused", "do": "unfocus"},
        {"label": "Focus", "when": "!card.focused", "do": "focus"},
        {"label": "Hide until tomorrow", "do": "hide-until-tomorrow"},
        {"label": "Edit card", "do": {"open": "/settings#cards/{{card.id|urlencode}}"}},
        {"label": "Menu\u2026", "do": {"menu": "global"}},
    ],
}


def clean_client_event(data):
    """Validate a POST /api/client/event body; returns the card.tap event data."""
    unknown = sorted(set(data) - {"type", "card", "dashboard", "item"})
    if unknown:
        raise ValueError("unknown keys: %s" % ", ".join(unknown))
    if data.get("type") != "card.tap":
        raise ValueError("only card.tap events are accepted")
    if not _short_str(data.get("card")) or not data["card"]:
        raise ValueError("card must be a card id")
    dash = data.get("dashboard")
    if dash is not None and not _short_str(dash):
        raise ValueError("dashboard must be a dashboard id or null")
    item = data.get("item")
    try:
        size = len(json.dumps(item))
    except (TypeError, ValueError):
        raise ValueError("item must be JSON")
    if size > MAX_ITEM_JSON:
        raise ValueError("item is too large")
    return {"card": data["card"], "dashboard": dash, "item": item}


class Clients:
    """The latest report of each connected UI client, expiring after ``ttl`` seconds."""

    def __init__(self, ttl=CLIENT_TTL, clock=time.monotonic):
        self.ttl = ttl
        self.clock = clock
        self._clients = {}  # key -> (seen, report)
        self._latest = None

    clean_event = staticmethod(clean_client_event)

    @staticmethod
    def clean(report):
        """Validate a client report strictly (ValueError when bad). Returns the report
        without ``client``, with every known field present (null when not given)."""
        unknown = sorted(set(report) - set(CLIENT_FIELDS))
        if unknown:
            raise ValueError("unknown keys: %s" % ", ".join(unknown))
        out = {}
        for k, check in CLIENT_FIELDS.items():
            v = report.get(k)
            if v is not None and not check(v):
                raise ValueError("invalid %s" % k)
            out[k] = v
        out.pop("client")
        out["visible_cards"] = out["visible_cards"] or []
        return out

    def report(self, key, report):
        """Record a report; True when it differs from that client's previous one."""
        prev = self._clients.pop(key, None)
        while len(self._clients) >= MAX_CLIENTS:
            oldest = min(self._clients, key=lambda k: self._clients[k][0])
            del self._clients[oldest]
        self._clients[key] = (self.clock(), report)
        self._latest = key
        return prev is None or prev[1] != report

    def prune(self):
        """Drop expired clients; True when any was dropped."""
        cutoff = self.clock() - self.ttl
        stale = [k for k, (seen, _) in self._clients.items() if seen < cutoff]
        for k in stale:
            del self._clients[k]
        return bool(stale)

    def latest(self):
        """The most recent live report ({} when none)."""
        entry = self._clients.get(self._latest)
        return dict(entry[1]) if entry else {}

    def connected(self):
        """True while any client report is live (not yet pruned)."""
        return bool(self._clients)

    def visible(self):
        ids = set()
        for _seen, rep in list(self._clients.values()):
            ids.update(rep.get("visible_cards") or [])
        return ids


class App:
    def __init__(self, data_dir, port=None, role=None):
        self.data_dir = os.path.abspath(data_dir)
        self.started = time.time()
        self.loop = None
        self.sse_ping = 15.0  # seconds between named `ping` events on SSE streams
        self.open_url = open_url  # POST /api/open; tests replace it
        for sub in ("config", "plugins", "logs"):
            os.makedirs(os.path.join(self.data_dir, sub), exist_ok=True)
        self.log_path = os.path.join(self.data_dir, "logs", "server.log")

        self.store = Store(self.data_dir)
        self._settings_lock = threading.Lock()
        self._settings_key = None
        self._settings_cache = None
        settings = self.settings()
        self.role = role or (settings.get("node") or {}).get("role") or "home"
        if self.role not in ROLES:
            raise ValueError("role must be one of %s" % ", ".join(ROLES))
        self.port = port if port is not None else settings["server"]["port"]
        self.max_body = int(settings["server"].get("maxBodyMB", 64) * 1024 * 1024)

        self.bus = Bus(seq_path=os.path.join(self.data_dir, "config", ".event-seq"))
        albums_conf = settings.get("albums") or {}
        albums_root = albums_conf.get("root") or os.path.join(self.data_dir, "albums")
        cache_dir = albums_conf.get("cache") or os.path.join(self.data_dir, "cache")
        os.makedirs(albums_root, exist_ok=True)
        self.albums = Albums(albums_root, cache_dir, self.settings, self.bus.emit)
        self.plugins = PluginManager(
            os.path.join(self.data_dir, "plugins"), logging.getLogger("app.plugins")
        )
        self.source_ctx = SourceContext(
            store=self.store,
            emit=self.bus.emit,
            albums=self.albums,
            plugins=self.plugins,
            data_dir=self.data_dir,
            settings=self.settings,
        )
        self.auth = Auth(self.store)
        # A satellite always needs a node token; make one on first start. serve()
        # prints it once to stderr (never to the log file).
        self.generated_node_token = None
        if self.role == "satellite" and not self.auth.node_token_set():
            self.generated_node_token = self.auth.set_node_token()
        self.clients = Clients()
        self.nodes = Nodes(
            self.store, self.bus, self.role, self.port, settings=self.settings
        )
        self.todo = TodoService(
            self.settings, self.plugins, self.source_ctx, nodes=self.nodes
        )
        self.source_ctx.todo = self.todo
        self.screen = None
        self.scheduler = Scheduler(
            self.store,
            lambda src: run_source(src, self.source_ctx),
            self.bus,
            self.context,
            remote_runner=self.nodes.run_remote,
            settings_getter=self.settings,
        )
        self.screen = Screen(self.bus, self.store, self.context, settings=self.settings)
        self.screen.on_change(lambda _state: self.scheduler.context_changed())
        self.webhooks = Webhooks(self.store, self.bus)
        # Self-update (app/updater.py); request_exit restarts into the new code.
        self.exit_code = 0
        self._exit = None
        self.updater = Updater(
            self.data_dir, self.settings, request_exit=self.request_exit
        )
        self.store.on_change(self._on_config_change)
        if self.role == "home":
            self._ensure_reserved()

        self.router = api.build_router(self)
        if self.role == "home":
            self.router.mount_static("/ui/", UI_DIR)
            self.ui_rev = ui_revision(UI_DIR)
        self.http = Server(
            self.router, max_body=self.max_body, max_connections=MAX_CONNECTIONS
        )
        self._tasks = []
        self._log_handler = None
        self._in_use_pending = False

    # --- context --------------------------------------------------------

    def settings(self):
        """Effective settings, re-read only when settings.json changes (stat check).
        Thread-safe; returns a copy."""
        path = os.path.join(self.store.dir, "settings.json")
        try:
            st = os.stat(path)
            key = (st.st_mtime_ns, st.st_size, st.st_ino)
        except OSError:
            key = None
        with self._settings_lock:
            if self._settings_cache is None or key != self._settings_key:
                self._settings_cache = self.store.settings()
                self._settings_key = key
                units.set_system(self._settings_cache)  # templates' clock/units
            return copy.deepcopy(self._settings_cache)

    def context(self):
        """The server-side ``when`` context (mirrors the UI's store.context())."""
        c = self.clients.latest()
        t = time.localtime()
        screen = self.screen.state() if self.screen is not None else {}
        screen["on"] = c.get("screen_on") if c.get("screen_on") is not None else True
        return {
            "orientation": c.get("orientation") or "landscape",
            "screen": screen,
            "battery": c.get("battery"),
            "charging": c.get("charging"),
            "online": c.get("online") if c.get("online") is not None else True,
            "time": {
                "hour": t.tm_hour,
                "minute": t.tm_min,
                "weekday": t.tm_wday < 5,
                "dow": (t.tm_wday + 1) % 7,  # Sunday = 0, as in JS
                "date": time.strftime("%Y-%m-%d", t),
            },
            "dashboard": {"id": screen.get("dashboard")},
            "settings": units.system(),  # clock/units, as the UI's context() has them
            "ui": {},
            "node": {n: {"online": on} for n, on in self.nodes.online_map().items()},
        }

    def in_use_sources(self):
        """Source ids the live clients show (blocking: reads cards). Entries in
        ``visible_cards`` may be source ids or card ids (mapped to their source).

        While any client is connected this also adds the source of every card
        with ``cues`` (an off-screen card must still change to cue) and,
        recursively, the inputs of every in-use ``merge`` source (plan
        2026-12-06, change 3)."""
        out = set()
        visible = self.clients.visible()
        for id in visible:
            try:
                if self.store.get("sources", id) is not None:
                    out.add(id)
                    continue
                card = self.store.get("cards", id)
            except (ValueError, KeyError):
                continue
            if isinstance(card, dict) and isinstance(card.get("source"), str):
                out.add(card["source"])
        if not self.clients.connected():
            return out
        for card in self._config_objs("cards"):
            if card.get("cues") and isinstance(card.get("source"), str):
                out.add(card["source"])
        sources = {s.get("id"): s for s in self._config_objs("sources")}
        todo = list(out)
        while todo:  # each id is expanded once, so cycles terminate
            src = sources.get(todo.pop())
            if not (isinstance(src, dict) and src.get("kind") == "merge"):
                continue
            for inp in src.get("inputs") or []:
                sid = inp.get("source") if isinstance(inp, dict) else None
                if isinstance(sid, str) and sid not in out:
                    out.add(sid)
                    todo.append(sid)
        return out

    def _config_objs(self, kind):
        """Every readable object of one config kind (blocking; skips bad files)."""
        out = []
        for id in self.store._files(kind):
            try:
                obj = self.store.get(kind, id)
            except ValueError:
                continue
            if isinstance(obj, dict):
                out.append(dict(obj, id=obj.get("id", id)))
        return out

    async def update_in_use(self):
        ids = await self.run(self.in_use_sources)
        self.scheduler.set_in_use(ids)
        return ids

    async def run(self, fn, *args, **kwargs):
        """Run blocking ``fn`` in the default executor."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, functools.partial(fn, *args, **kwargs))

    # --- first run ------------------------------------------------------

    def _ensure_reserved(self):
        reserved = (
            ("sources", {"id": CLAUDE, "kind": "static", "value": None}),
            ("cards", {"id": CLAUDE, "view": "claude", "source": CLAUDE}),
            (
                "dashboards",
                {
                    "id": CLAUDE,
                    "cards": [CLAUDE],
                    "bare": True,
                    # One full-screen cell; autoflow would give it a single grid slot.
                    "layouts": {
                        o: {"grid": [1, 1], "place": {CLAUDE: [0, 0, 1, 1]}}
                        for o in ("landscape", "portrait")
                    },
                },
            ),
        )
        # Not reserved (may be edited or deleted), but seeded the same way: the
        # built-in card sheet (long-press) is this menu. A missing one comes back
        # on the next start; an existing one is never overwritten.
        seeded = (("menus", CARD_MENU),)
        # Seeded as plain files, not via store.put: a first run should not leave
        # undo entries whose undo would delete the reserved objects.
        for kind, obj in reserved + seeded:
            path = os.path.join(self.store.dir, kind, obj["id"] + ".json")
            if os.path.exists(path):
                continue
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = path + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write(json.dumps(obj, indent=2) + "\n")
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, path)
                dfd = os.open(os.path.dirname(path), os.O_RDONLY)
                try:
                    os.fsync(dfd)
                finally:
                    os.close(dfd)
            except OSError:
                log.exception("cannot seed %s/%s", kind, obj["id"])

    # --- config changes -------------------------------------------------

    def _on_config_change(self, kind, id, op):
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._config_changed, kind, id, op)
        except RuntimeError:
            pass  # loop shutting down

    def _config_changed(self, kind, id, op):
        # §1.5 says `id`, but the bus reserves it (the event id): use config_id.
        self.bus.emit("config.changed", kind=kind, config_id=id, op=op)
        if kind == "webhooks":
            self.loop.create_task(self.webhooks.reload(id))
        if kind in ("settings", "dashboards"):
            self.screen.evaluate()
        if kind == "settings":
            self.scheduler.context_changed()
        if kind in ("sources", "cards") and not self._in_use_pending:
            # A new merge input or cue card changes what is in use. Coalesced:
            # a burst of changes (restore, undo) gives one update.
            self._in_use_pending = True
            self.loop.create_task(self._update_in_use_soon())

    async def _update_in_use_soon(self):
        try:
            await asyncio.sleep(0)  # let the rest of a burst queue up first
            self._in_use_pending = False
            await self.update_in_use()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("in-use update after a config change failed")

    # --- lifecycle ------------------------------------------------------

    def _attach_log(self):
        handler = logging.handlers.RotatingFileHandler(
            self.log_path, maxBytes=1024 * 1024, backupCount=3, encoding="utf-8"
        )
        handler.setFormatter(logging.Formatter(LOG_FORMAT))
        root = logging.getLogger("app")
        root.addHandler(handler)
        if root.level == logging.NOTSET or root.level > logging.INFO:
            root.setLevel(logging.INFO)
        self._log_handler = handler

    async def start(self, host="0.0.0.0"):
        self.loop = asyncio.get_running_loop()
        self._attach_log()
        await self.run(self.plugins.load_all)
        self.scheduler.start()
        self.screen.start()
        await self.nodes.start(host)
        await self.webhooks.start()
        await self.run(self.albums.scan)  # baseline for album.added/removed
        self._tasks = [
            self.loop.create_task(self._every(HOUSEKEEPING_EVERY, self._housekeeping)),
            self.loop.create_task(self._every(PLUGIN_POLL_EVERY, self._poll_plugins)),
            self.loop.create_task(self._every(self._scan_every, self._scan_albums)),
            self.loop.create_task(self.updater.run(self.run)),
        ]
        self.port = await self.http.start(host, self.port)
        log.info(
            "server %s listening on %s:%d (role %s, data %s)",
            VERSION,
            host,
            self.port,
            self.role,
            self.data_dir,
        )
        return self.port

    async def stop(self):
        await self.http.close()
        for t in self._tasks:
            t.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []
        await self.webhooks.stop()
        await self.nodes.stop()
        await self.screen.stop()
        await self.scheduler.stop()
        self.loop = None
        if self._log_handler is not None:
            logging.getLogger("app").removeHandler(self._log_handler)
            self._log_handler.close()
            self._log_handler = None

    def request_exit(self, code):
        """Stop ``serve()`` with exit status ``code`` (thread-safe). The supervisor
        (systemd, the boot script) restarts the server, e.g. after a self-update."""
        self.exit_code = code
        loop, stop = self.loop, self._exit
        if loop is not None and stop is not None and not loop.is_closed():
            loop.call_soon_threadsafe(stop.set)

    def _scan_every(self):
        conf = self.settings().get("albums") or {}
        try:
            return max(parse_duration(conf.get("scanEvery", "60s")), 1.0)
        except ValueError:
            return 60.0

    async def _every(self, every, fn):
        while True:
            seconds = every
            if callable(every):
                try:
                    seconds = await self.run(every)
                except Exception:
                    seconds = 60.0
            await asyncio.sleep(seconds)
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("background task %s failed", fn.__name__)

    async def _housekeeping(self):
        if self.clients.prune():
            await self.update_in_use()
            self.screen.evaluate()
            self.scheduler.context_changed()

    async def _poll_plugins(self):
        await self.run(self.plugins.poll)

    async def _scan_albums(self):
        await self.run(self.albums.scan)


def build(data_dir, port=None, role=None):
    """Construct (but do not start) a server for ``data_dir``."""
    return App(data_dir, port=port, role=role)


def serve(data_dir, port=None, role=None, host="0.0.0.0"):
    """Run a server until SIGINT/SIGTERM. Returns an exit code."""
    stderr = logging.StreamHandler()
    stderr.setFormatter(logging.Formatter(LOG_FORMAT))
    logging.getLogger("app").addHandler(stderr)
    logging.getLogger("app").setLevel(logging.INFO)

    async def main():
        app = build(data_dir, port=port, role=role)
        await app.start(host)
        if app.generated_node_token:
            shown = host if host not in ("", "0.0.0.0", "::") else socket.gethostname()
            sys.stderr.write(
                "\nThis satellite's node token was generated (shown once, not logged).\n"
                "Pair with: deckwall nodes pair %s http://%s:%d %s\n\n"
                % (app.nodes.name(), shown, app.port, app.generated_node_token)
            )
            sys.stderr.flush()
        stop = asyncio.Event()
        app._exit = stop
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop.set)
            except (NotImplementedError, RuntimeError):
                pass
        await stop.wait()
        code = app.exit_code
        log.info("shutting down" + (" (exit %d: restart)" % code if code else ""))
        await app.stop()
        if not code:
            app.updater.on_clean_stop()
        return code

    return asyncio.run(main())
