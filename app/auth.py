"""Optional PIN, login sessions, API tokens and the satellite node token.

Everything secret lives in the config secrets store under reserved names
(``SECRET_PIN``, ``SECRET_TOKENS``, ``SECRET_NODE_TOKEN``); nothing here is ever put in
settings, logs or API responses.

- The PIN is stored as ``pbkdf2_sha256$<iterations>$<salt hex>$<hash hex>``.
- A session cookie is ``<expiry>.<nonce>.<hmac>``, signed with a random key
  in the reserved secret ``_auth.session_key``, regenerated whenever the PIN changes, so
  a PIN change invalidates every session; logout just clears the cookie in the browser.
- Logins are throttled per client IP: attempts are reserved before hashing, and every
  ``MAX_FAILURES`` wrong PINs lock that IP out for 30 s, 60 s, 120 s... (capped at 15 min);
  only a correct PIN resets the escalation.
- API tokens are random; only their SHA-256 is stored (``[{name, hash}]`` as JSON).
- The node token (what a home node presents to this satellite's ``/run``) is stored as
  given, because a satellite must compare it and the user may need to re-pair.
- Node proof (``POST /api/node/prove``, design 2026-12-15-node-follow): ``node_proof``
  answers a home's nonce with ``prove_mac`` (HMAC-SHA256 keyed by the node token over
  ``PROVE_LABEL|name|address|nonce``), so a home can check a node at a new address
  without sending it the token. ``address`` is the ``host:port`` the request reached
  this node at (its own socket), so a relayed proof doesn't verify for the relay's
  address. A token shorter than ``MIN_PROVE_TOKEN`` is never used (a proof could be
  brute-forced offline). ``begin_prove`` throttles it: ``PROVE_PER_IP`` per client IP
  and ``PROVE_TOTAL`` overall per ``PROVE_WINDOW`` seconds.

``hash_pin``/``check_pin`` are deliberately slow (PBKDF2): call them in an executor.
Reads go through a cache keyed on the secrets file's mtime, so request checks only
``stat`` the file.
"""

import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import secrets as _random
import threading
import time

from app.config import SECRET_NODE_TOKEN, SECRET_PIN, SECRET_TOKENS

PIN_ITERATIONS = 200000
MAX_PIN_LEN = 128
MAX_FAILURES = 5  # wrong PINs (per client IP) before a lockout
LOCKOUT = 30.0  # first lockout, seconds; doubles per lockout until a success
MAX_LOCKOUT = 900.0
MAX_TRACKED = 1024  # client IPs remembered by the login throttle
# Node proof. The label is a wire string: neutral, per the naming rule.
PROVE_LABEL = "node-prove"
MIN_PROVE_TOKEN = 24  # generated tokens are 43 characters
PROVE_WINDOW = 60.0
PROVE_PER_IP = 10  # proofs per client IP per window
PROVE_TOTAL = 600  # proofs per window, all clients together (a cheap HMAC each)
SESSION_KEY = "_auth.session_key"  # reserved secret: HMAC key for session cookies
COOKIE = "session"
log = logging.getLogger(__name__)
_TOKEN_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$")


def hash_pin(pin, iterations=PIN_ITERATIONS):
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, iterations)
    return "pbkdf2_sha256$%d$%s$%s" % (
        iterations,
        binascii.hexlify(salt).decode("ascii"),
        binascii.hexlify(dk).decode("ascii"),
    )


def verify_pin(pin, stored):
    try:
        algo, iters, salt, want = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256", pin.encode("utf-8"), binascii.unhexlify(salt), int(iters)
        )
        return hmac.compare_digest(dk, binascii.unhexlify(want))
    except (AttributeError, ValueError, TypeError, binascii.Error):
        return False


def _eq(a, b):
    """Constant-time string comparison that tolerates non-ASCII input."""
    return hmac.compare_digest(str(a).encode("utf-8"), str(b).encode("utf-8"))


def _sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def prove_mac(token, name, address, nonce):
    """Hex HMAC-SHA256 of ``PROVE_LABEL|name|address|nonce`` keyed by ``token``."""
    msg = "|".join((PROVE_LABEL, name, address, nonce))
    return hmac.new(
        token.encode("utf-8"), msg.encode("utf-8"), hashlib.sha256
    ).hexdigest()


def bearer(req):
    """The token from ``Authorization: Bearer <token>``, or None."""
    value = req.headers.get("authorization", "")
    if value[:7].lower() == "bearer ":
        token = value[7:].strip()
        return token or None
    return None


class Auth:
    def __init__(self, store, iterations=PIN_ITERATIONS, clock=time.time):
        self.store = store
        self.iterations = iterations
        self.clock = clock
        self._path = os.path.join(store.dir, "secrets.json")
        self._lock = threading.Lock()
        self._cache_key = None
        self._cache = {}
        self._logins = {}  # ip -> {"failures", "inflight", "locked_until", "level"}
        self._proves = {}  # ip -> [window start, count]
        self._proves_all = [0.0, 0]

    # --- cached reads ---------------------------------------------------

    def _secrets(self):
        try:
            st = os.stat(self._path)
            key = (st.st_mtime_ns, st.st_size, st.st_ino)
        except OSError:
            key = None
        with self._lock:
            if key != self._cache_key or key is None:
                get = self.store.secrets.get
                self._cache = {
                    "pin": get(SECRET_PIN),
                    "tokens": get(SECRET_TOKENS),
                    "node": get(SECRET_NODE_TOKEN),
                    "session_key": get(SESSION_KEY),
                }
                self._cache_key = key
            return self._cache

    def _invalidate(self):
        with self._lock:
            self._cache_key = None

    def _tokens(self):
        raw = self._secrets()["tokens"]
        try:
            items = json.loads(raw) if raw else []
        except ValueError:
            return []
        return [t for t in items if isinstance(t, dict) and "name" in t and "hash" in t]

    # --- PIN ------------------------------------------------------------

    def pin_set(self):
        return bool(self._secrets()["pin"])

    def set_pin(self, pin):
        """Set (a non-empty string) or clear (None) the PIN. Slow: use an executor."""
        if pin is None:
            for name in (SECRET_PIN, SESSION_KEY):
                try:
                    self.store.secrets.delete(name, reserved=True)
                except KeyError:
                    pass
        else:
            if not isinstance(pin, str) or not pin or len(pin) > MAX_PIN_LEN:
                raise ValueError(
                    "pin must be a non-empty string of at most %d characters"
                    % MAX_PIN_LEN
                )
            self.store.secrets.set(
                SECRET_PIN, hash_pin(pin, self.iterations), reserved=True
            )
            # A new key logs out every existing session.
            self.store.secrets.set(SESSION_KEY, _random.token_hex(32), reserved=True)
        self._invalidate()

    def check_pin(self, pin):
        stored = self._secrets()["pin"]
        return bool(stored) and isinstance(pin, str) and verify_pin(pin, stored)

    def begin_login(self, ip):
        """Reserve a login attempt for ``ip`` before hashing (in-flight attempts count
        against the limit). Returns None to go ahead, else seconds to wait (429)."""
        now = self.clock()
        with self._lock:
            st = self._logins.get(ip)
            if st is None:
                if len(self._logins) >= MAX_TRACKED:
                    idle = [k for k, v in self._logins.items() if not v["inflight"]]
                    for k in idle[: max(1, len(idle) // 2)]:
                        del self._logins[k]
                st = {"failures": 0, "inflight": 0, "locked_until": 0.0, "level": 0}
                self._logins[ip] = st
            if st["locked_until"] > now:
                return st["locked_until"] - now
            if st["failures"] + st["inflight"] >= MAX_FAILURES:
                return 1.0  # attempts still in flight fill the budget
            st["inflight"] += 1
            return None

    def end_login(self, ip, ok):
        """Settle an attempt reserved with ``begin_login``."""
        now = self.clock()
        with self._lock:
            st = self._logins.get(ip)
            if st is None:
                return
            st["inflight"] = max(0, st["inflight"] - 1)
            if ok:
                del self._logins[ip]  # only a success resets the escalation
                return
            st["failures"] += 1
            log.warning("wrong PIN from %s (%d)", ip, st["failures"])
            if st["failures"] >= MAX_FAILURES:
                lockout = min(LOCKOUT * 2 ** st["level"], MAX_LOCKOUT)
                st.update(failures=0, level=st["level"] + 1, locked_until=now + lockout)
                log.warning("login locked for %s for %ds", ip, lockout)

    def begin_prove(self, ip):
        """Count a node-proof request from ``ip``. Returns None to go ahead, else
        seconds until its window (or the overall one) resets (429)."""
        now = self.clock()
        with self._lock:
            total = self._proves_all
            if now - total[0] >= PROVE_WINDOW:
                total[:] = [now, 0]
            st = self._proves.get(ip)
            if st is None or now - st[0] >= PROVE_WINDOW:
                if st is None and len(self._proves) >= MAX_TRACKED:
                    stale = [
                        k for k, v in self._proves.items() if now - v[0] >= PROVE_WINDOW
                    ]
                    for k in stale or list(self._proves)[: MAX_TRACKED // 2]:
                        del self._proves[k]
                st = self._proves[ip] = [now, 0]
            if st[1] >= PROVE_PER_IP:
                return max(0.001, PROVE_WINDOW - (now - st[0]))
            if total[1] >= PROVE_TOTAL:
                return max(0.001, PROVE_WINDOW - (now - total[0]))
            st[1] += 1
            total[1] += 1
            return None

    # --- sessions -------------------------------------------------------

    def _session_key(self):
        key = self._secrets()["session_key"]
        if not key:  # e.g. a PIN set before session keys existed
            key = _random.token_hex(32)
            self.store.secrets.set(SESSION_KEY, key, reserved=True)
            self._invalidate()
        return key.encode("ascii")

    def _sign(self, payload):
        return hmac.new(
            self._session_key(), payload.encode("ascii"), hashlib.sha256
        ).hexdigest()

    def new_session(self, days):
        """A session cookie value valid for ``days`` (requires a PIN)."""
        payload = "%d.%s" % (int(self.clock() + days * 86400), _random.token_hex(8))
        return payload + "." + self._sign(payload)

    def _session_ok(self, value):
        if not value or not self.pin_set():
            return False
        try:
            expiry, nonce, sig = value.split(".")
            payload = "%s.%s" % (expiry, nonce)
            payload.encode("ascii")
            if int(expiry) < self.clock():
                return False
        except (ValueError, UnicodeEncodeError):
            return False
        return _eq(self._sign(payload), sig)

    # --- tokens ---------------------------------------------------------

    def token_names(self):
        return sorted(t["name"] for t in self._tokens())

    def create_token(self, name):
        """A new random token for ``name`` (replacing any old one). Shown once."""
        if not isinstance(name, str) or not _TOKEN_NAME_RE.match(name):
            raise ValueError("token name must match %s" % _TOKEN_NAME_RE.pattern)
        token = _random.token_urlsafe(32)
        items = [t for t in self._tokens() if t["name"] != name]
        items.append({"name": name, "hash": _sha256(token), "created": self.clock()})
        self.store.secrets.set(SECRET_TOKENS, json.dumps(items), reserved=True)
        self._invalidate()
        return token

    def delete_token(self, name):
        items = self._tokens()
        kept = [t for t in items if t["name"] != name]
        if len(kept) == len(items):
            raise KeyError(name)
        self.store.secrets.set(SECRET_TOKENS, json.dumps(kept), reserved=True)
        self._invalidate()

    def _token_ok(self, token):
        if not token:
            return False
        digest = _sha256(token)
        ok = False
        for t in self._tokens():
            ok |= _eq(t["hash"], digest)
        return ok

    # --- node token -----------------------------------------------------

    def node_token_set(self):
        return bool(self._secrets()["node"])

    def set_node_token(self, token=None):
        """Store ``token`` (or a new random one) as this node's token; returns it."""
        if token is None:
            token = _random.token_urlsafe(32)
        if not isinstance(token, str) or len(token) < 8 or len(token) > 256:
            raise ValueError("node token must be a string of 8-256 characters")
        self.store.secrets.set(SECRET_NODE_TOKEN, token, reserved=True)
        self._invalidate()
        return token

    def clear_node_token(self):
        try:
            self.store.secrets.delete(SECRET_NODE_TOKEN, reserved=True)
        except KeyError:
            pass
        self._invalidate()

    def node_proof(self, name, address, nonce):
        """``prove_mac`` with this node's token, or None when no usable token is set
        (none, or shorter than ``MIN_PROVE_TOKEN``). The token never leaves here."""
        token = self._secrets()["node"]
        if not token or len(token) < MIN_PROVE_TOKEN:
            return None
        return prove_mac(token, name, address, nonce)

    def node_authenticated(self, req):
        want = self._secrets()["node"]
        got = bearer(req)
        return bool(want) and bool(got) and _eq(got, want)

    # --- requests -------------------------------------------------------

    def credentialed(self, req):
        """A valid session cookie or API token, PIN or not."""
        return self._session_ok(req.cookies.get(COOKIE)) or self._token_ok(bearer(req))

    def authenticated(self, req):
        """True without a PIN; otherwise a valid session cookie or API token."""
        return not self.pin_set() or self.credentialed(req)
