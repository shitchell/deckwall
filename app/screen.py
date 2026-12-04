"""Screen state: the effective dashboard, focus, toasts, shows and the claude card (§1.8).

``state()`` is always a fresh snapshot::

    {"dashboard", "manual", "focus", "show", "toast", "claude"}

- ``dashboard``: a canvas show forces ``"claude"``; otherwise a manual choice while its
  hold (``settings.screen.manualHold``) lasts; otherwise ``rules.resolve_value(
  settings.dashboard, ctx)``.
- ``show``: the active overlay ``{id, view, title?, data?, md?, html?, options?, pin,
  at, expires}`` (epoch seconds; null when pinned). A *canvas* show is not an overlay: it
  goes onto the claude card and switches to the ``claude`` dashboard, so ``show`` stays
  null while it is active.
- ``toast``: ``{id, text, expires}`` or null.
- ``claude``: the reserved claude card's payload ``{view, title?, data?, md?, html?,
  options?, at}`` or null.

Every change emits ``screen.changed`` with the full state and calls ``on_change``
listeners. All methods run on the event-loop thread. Deadlines (show expiry, toast
expiry, the end of a manual hold) are applied by ``tick()``, which a running loop
schedules automatically; ``start()`` also re-evaluates rules every ``EVERY`` seconds.
"""

import asyncio
import copy
import logging
import time
import uuid

from app import rules
from app.config import DEFAULT_SETTINGS, parse_duration

log = logging.getLogger(__name__)

EVERY = 15.0  # seconds between rule re-evaluations
TOAST_TTL = 5.0
CLAUDE = "claude"  # the reserved card / dashboard / source id
_UNSET = object()
_PAYLOAD_KEYS = ("title", "view", "data", "md", "html", "options")
_SHOW_KEYS = _PAYLOAD_KEYS + ("ttl", "pin", "canvas")


def _payload(obj, allowed):
    """Validate and normalise a show / claude-card payload (ValueError when bad)."""
    if not isinstance(obj, dict):
        raise ValueError("payload must be an object")
    unknown = sorted(k for k in obj if k not in allowed)
    if unknown:
        raise ValueError("unknown payload keys: %s" % ", ".join(unknown))
    for key in ("title", "view", "md", "html"):
        if obj.get(key) is not None and not isinstance(obj[key], str):
            raise ValueError("%s must be a string" % key)
    if obj.get("options") is not None and not isinstance(obj["options"], dict):
        raise ValueError("options must be an object")
    for key in ("pin", "canvas"):
        if key in obj and not isinstance(obj[key], bool):
            raise ValueError("%s must be a boolean" % key)
    out = {k: copy.deepcopy(obj[k]) for k in _PAYLOAD_KEYS if obj.get(k) is not None}
    if "view" not in out:
        if "md" in out:
            out["view"] = "markdown"
        elif "html" in out:
            out["view"] = "html"
        else:
            out["view"] = "text"
    return out


class Screen:
    def __init__(self, bus, store, ctx_provider, clock=time.time, settings=None):
        """``settings``: a callable returning effective settings (default
        ``store.settings``); the server passes a cached reader."""
        self.bus = bus
        self.store = store
        self._read_settings = settings or store.settings
        self.ctx_provider = ctx_provider
        self.clock = clock
        self._manual = None  # (dashboard, until)
        self._focus = None
        self._toast = None
        self._show = None  # the active show entry (overlay or canvas)
        self._claude = None
        self._claude_before = _UNSET  # claude payload to restore after a canvas show
        self._history = []
        self._dashboard = None
        self._listeners = []
        self._timer = None
        self._task = None
        self._toast_seq = 0
        self._dashboard = self._resolve()

    # --- reading --------------------------------------------------------

    def state(self):
        show = self._show if self._show and not self._show.get("canvas") else None
        return copy.deepcopy(
            {
                "dashboard": self._dashboard,
                "manual": self._manual is not None,
                "focus": self._focus,
                "show": show,
                "toast": self._toast,
                "claude": self._claude,
            }
        )

    def history(self):
        """Recent shows, newest first (``reason``/``dismissed_at`` once dismissed)."""
        return copy.deepcopy(self._history)

    def on_change(self, cb):
        """``cb(state)`` after every change (on the loop thread)."""
        self._listeners.append(cb)

    # --- lifecycle ------------------------------------------------------

    def start(self):
        """Begin periodic re-evaluation. Call on the event loop."""
        self._task = asyncio.get_running_loop().create_task(self._periodic())

    async def stop(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _periodic(self):
        while True:
            await asyncio.sleep(EVERY)
            try:
                self.tick()
            except Exception:
                log.exception("screen re-evaluation failed")

    # --- evaluation -----------------------------------------------------

    def _settings(self):
        try:
            return self._read_settings()
        except Exception:
            log.exception("cannot read settings; using defaults")
            return copy.deepcopy(DEFAULT_SETTINGS)

    def _duration(self, value, fallback):
        try:
            return parse_duration(value)
        except ValueError:
            log.warning("invalid duration %r; using %r", value, fallback)
            return parse_duration(fallback)

    def _resolve(self):
        if self._show and self._show.get("canvas"):
            return CLAUDE
        if self._manual is not None:
            return self._manual[0]
        try:
            ctx = self.ctx_provider() if self.ctx_provider else {}
        except Exception:
            log.exception("context provider failed")
            ctx = {}
        value = rules.resolve_value(self._settings().get("dashboard"), ctx or {})
        return value if isinstance(value, str) and value else "main"

    def _expire(self):
        now = self.clock()
        if self._manual is not None and self._manual[1] <= now:
            self._manual = None
        if self._toast is not None and self._toast["expires"] <= now:
            self._toast = None
        show = self._show
        if show is not None and show["expires"] is not None and show["expires"] <= now:
            self._end_show("timeout")

    def _update(self, before):
        """Recompute the dashboard; emit and notify if the state changed."""
        dashboard = self._resolve()
        if dashboard != self._dashboard:
            self._dashboard = dashboard
            self._focus = None
        self._reschedule()
        after = self.state()
        if after == before:
            return False
        self.bus.emit("screen.changed", screen=after)
        for cb in list(self._listeners):
            try:
                cb(copy.deepcopy(after))
            except Exception:
                log.exception("screen on_change listener failed")
        return True

    def evaluate(self):
        """Re-resolve rules and deadlines. True when the state changed."""
        before = self.state()
        self._expire()
        return self._update(before)

    tick = evaluate

    def _reschedule(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        deadlines = []
        if self._manual is not None:
            deadlines.append(self._manual[1])
        if self._toast is not None:
            deadlines.append(self._toast["expires"])
        if self._show is not None and self._show["expires"] is not None:
            deadlines.append(self._show["expires"])
        if not deadlines:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return  # no loop (sync callers/tests): tick() applies deadlines
        delay = max(0.0, min(deadlines) - self.clock()) + 0.01
        self._timer = loop.call_later(delay, self._on_timer)

    def _on_timer(self):
        self._timer = None
        try:
            self.tick()
        except Exception:
            log.exception("screen timer failed")

    # --- control --------------------------------------------------------

    def set(self, dashboard=_UNSET, focus=_UNSET, toast=_UNSET):
        """Change what is on screen. ``dashboard="auto"`` ends a manual hold."""
        if dashboard is not _UNSET and not (isinstance(dashboard, str) and dashboard):
            raise ValueError("dashboard must be a non-empty string")
        if focus is not _UNSET and focus is not None and not isinstance(focus, str):
            raise ValueError("focus must be a card id or null")
        if toast is not _UNSET and toast is not None:
            if isinstance(toast, str):
                toast = {"text": toast}
            if not isinstance(toast, dict) or not isinstance(toast.get("text"), str):
                raise ValueError("toast must be a string or {text, ttl?}")
            ttl = toast.get("ttl")
            ttl = TOAST_TTL if ttl is None else parse_duration(ttl)
        before = self.state()
        self._expire()
        if dashboard is not _UNSET:
            if self._show is not None and self._show.get("canvas"):
                self._end_show("replaced")  # an explicit choice ends a canvas show
            if dashboard == "auto":
                self._manual = None
            else:
                hold = self._settings().get("screen", {}).get("manualHold", "30m")
                until = self.clock() + self._duration(hold, "30m")
                self._manual = (dashboard, until)
                if dashboard != self._dashboard:
                    self._dashboard = dashboard
                    self._focus = None
        if focus is not _UNSET:
            self._focus = focus
        if toast is not _UNSET:
            if toast is None:
                self._toast = None
            else:
                self._toast_seq += 1
                self._toast = {
                    "id": self._toast_seq,
                    "text": toast["text"],
                    "expires": self.clock() + ttl,
                }
        self._update(before)
        return self.state()

    def show(self, payload):
        """Show ``payload`` (§1.8) now, replacing any active show. Returns its id."""
        entry = _payload(payload, _SHOW_KEYS)
        pin = bool(payload.get("pin"))
        canvas = bool(payload.get("canvas"))
        settings = self._settings().get("show", {})
        if payload.get("ttl") is not None:
            ttl = parse_duration(payload["ttl"])
        else:
            ttl = self._duration(settings.get("defaultTtl", "15m"), "15m")
        now = self.clock()
        entry.update(
            id=uuid.uuid4().hex[:12],
            pin=pin,
            canvas=canvas,
            at=now,
            expires=None if pin else now + ttl,
        )
        before = self.state()
        self._expire()
        if self._show is not None:
            self._end_show("replaced")
        self._show = entry
        if canvas:
            if self._claude_before is _UNSET:
                self._claude_before = self._claude
            self._claude = self._claude_payload(entry)
        self._history.insert(0, copy.deepcopy(entry))
        limit = settings.get("history", 20)
        del self._history[max(int(limit) if isinstance(limit, int) else 20, 1) :]
        self._update(before)
        return entry["id"]

    def _claude_payload(self, entry):
        out = {k: copy.deepcopy(entry[k]) for k in _PAYLOAD_KEYS if k in entry}
        out["at"] = entry.get("at", self.clock())
        return out

    def _end_show(self, reason):
        show, self._show = self._show, None
        if show.get("canvas"):
            restore = self._claude_before
            self._claude_before = _UNSET
            # Only restore when nobody replaced the claude card meanwhile.
            if restore is not _UNSET and self._claude == self._claude_payload(show):
                self._claude = restore
        for h in self._history:
            if h["id"] == show["id"]:
                h.update(reason=reason, dismissed_at=self.clock())
        self.bus.emit("show.dismissed", show_id=show["id"], reason=reason)

    def dismiss(self, id=None, reason="api"):
        """End the active show (only if it is ``id``, when given). True if one ended."""
        before = self.state()
        self._expire()
        if self._show is None or (id is not None and self._show["id"] != id):
            self._update(before)
            return False
        self._end_show(reason)
        self._update(before)
        return True

    def set_claude_card(self, payload):
        """Set (a show payload minus ttl/pin) or clear (None) the claude card."""
        before = self.state()
        if payload is None:
            self._claude = None
        else:
            self._claude = self._claude_payload(_payload(payload, _PAYLOAD_KEYS))
        self._claude_before = _UNSET
        self._update(before)
        return self.state()
