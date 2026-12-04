"""Microsoft 365 unread counters (Microsoft Graph), read-only.

``options.what``:
- ``mail``: unread messages in the Focused Inbox, newest first.
- ``all``: both at once, as ``{teams: {...}, mail: {...}, value, label}`` (``value`` is
  the sum), for one card showing both (e.g. ``kv`` with ``rows``).
- ``teams``: Teams chats with an unread last message, newest first. A chat counts
  when its last message is newer than your read marker, isn't yours, isn't a
  system event, and the chat isn't hidden (what Teams itself shows as bold).
  Graph doesn't expose muted chats, so ``options.ignore`` lists chats to skip by
  name (the topic, or the other members' names for an untitled chat; any case) or
  by chat id.

Returns ``{value, label, count, items}``: ``value``/``label`` suit the ``bignum``
view, and ``items`` (up to ``options.max``) carry enough for a list or template
card later, without touching this plugin:
- mail: ``[{from, address, subject, preview, at, url}]``
- teams: ``[{chat, from, preview, at, url}]`` (``chat`` is the topic, else the
  other members' names)

Auth reuses the o365 CLI's sign-in (github.com/shitchell/o365-cli): the token
file ``options.token_file`` (``~/.config/o365/tokens.json``) and the client id
and tenant in ``options.config_file`` (``~/.config/o365/config``, ``[auth]``).
An expired token (or a 401) is refreshed with the refresh token and written back
in the CLI's format, so the CLI and this plugin stay signed in together. No
deckwall secrets; tokens never appear in errors.
"""

import asyncio
import configparser
import html
import json
import os
import re
import tempfile
import threading
import time
import urllib.parse

from app.sources import SourceError
from app.sources import http as _http

KIND = "m365-unread"

OPTIONS = {
    "what": {"type": "string", "default": "mail", "label": "mail, teams or all"},
    "max": {"type": "number", "default": 5, "label": "Items to include (0-25)"},
    "ignore": {
        "type": "list",
        "default": [],
        "label": "Teams chats to skip (e.g. muted): names or chat ids",
    },
    "token_file": {
        "type": "string",
        "default": "~/.config/o365/tokens.json",
        "label": "o365 CLI token file",
    },
    "config_file": {
        "type": "string",
        "default": "~/.config/o365/config",
        "label": "o365 CLI config (client_id, tenant)",
    },
    "graph_url": {
        "type": "string",
        "default": "https://graph.microsoft.com",
        "label": "Graph base URL",
    },
    "login_url": {
        "type": "string",
        "default": "https://login.microsoftonline.com",
        "label": "Login base URL",
    },
}

SIGN_IN = "run `o365 auth login` on the satellite"
EARLY = 300  # refresh this many seconds before expiry
PREVIEW_CHARS = 200
_lock = threading.Lock()  # one refresh at a time (mail and teams share the file)
_me = {}  # graph_url -> my user id


def _opt(options, name):
    v = options.get(name)
    return OPTIONS[name]["default"] if v in (None, "") else v


def _path(p):
    return os.path.expanduser(str(p))


def _max(options):
    try:
        n = int(_opt(options, "max"))
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number")
    return max(0, min(n, 25))


def _load_tokens(path):
    try:
        with open(path, encoding="utf-8") as f:
            tokens = json.load(f)
    except FileNotFoundError:
        raise SourceError("m365: no token file at %s; %s" % (path, SIGN_IN))
    except ValueError:
        raise SourceError("m365: token file %s is not JSON; %s" % (path, SIGN_IN))
    if not isinstance(tokens, dict) or not tokens.get("access_token"):
        raise SourceError("m365: token file has no access token; %s" % SIGN_IN)
    return tokens


def _save_tokens(path, tokens):
    """Atomically, mode 600, in the o365 CLI's format (with ``_saved_at``)."""
    tokens = dict(tokens, _saved_at=time.time())
    fd, tmp = tempfile.mkstemp(
        prefix=os.path.basename(path) + ".", dir=os.path.dirname(path) or "."
    )
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(tokens, f, indent=2)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
    return tokens


def _expired(tokens):
    try:
        return (
            float(tokens["_saved_at"]) + float(tokens["expires_in"]) - EARLY
            < time.time()
        )
    except (KeyError, TypeError, ValueError):
        return True


def _auth_config(path):
    parser = configparser.ConfigParser()
    if not parser.read(path):
        raise SourceError("m365: no o365 config at %s" % path)
    client_id = parser.get("auth", "client_id", fallback="").strip()
    tenant = parser.get("auth", "tenant", fallback="").strip()
    if not client_id or not tenant:
        raise SourceError("m365: %s needs [auth] client_id and tenant" % path)
    return client_id, tenant


def _refresh_blocking(options, stale_access):
    """Refresh unless another caller already did (the file's token changed)."""
    path = _path(_opt(options, "token_file"))
    with _lock:
        tokens = _load_tokens(path)
        if tokens["access_token"] != stale_access and not _expired(tokens):
            return tokens
        if not tokens.get("refresh_token"):
            raise SourceError("m365: no refresh token; %s" % SIGN_IN)
        client_id, tenant = _auth_config(_path(_opt(options, "config_file")))
        scopes = str(tokens.get("scope") or "").split()
        if "offline_access" not in scopes:
            scopes.append("offline_access")
        body = urllib.parse.urlencode(
            {
                "client_id": client_id,
                "grant_type": "refresh_token",
                "refresh_token": tokens["refresh_token"],
                "scope": " ".join(scopes),
            }
        )
        url = "%s/%s/oauth2/v2.0/token" % (
            str(_opt(options, "login_url")).rstrip("/"),
            tenant,
        )
        try:
            new = _http._blocking(
                "POST",
                url,
                {"Content-Type": "application/x-www-form-urlencoded"},
                body,
                20,
                True,
            )
        except SourceError as e:
            # The error body names the AADSTS code, never the tokens we sent.
            raise SourceError(
                "m365: token refresh failed (%s); %s" % (str(e)[:120], SIGN_IN)
            )
        if not isinstance(new, dict) or not new.get("access_token"):
            raise SourceError(
                "m365: token refresh returned no access token; %s" % SIGN_IN
            )
        merged = dict(tokens)
        merged.update(new)
        return _save_tokens(path, merged)


async def _token(options, stale=None):
    path = _path(_opt(options, "token_file"))
    tokens = _load_tokens(path)
    if stale is None and not _expired(tokens):
        return tokens["access_token"]
    loop = asyncio.get_running_loop()
    tokens = await loop.run_in_executor(
        None, _refresh_blocking, options, stale or tokens["access_token"]
    )
    return tokens["access_token"]


async def _graph(options, path, headers=None):
    """GET a Graph path; on a 401, refresh the token once and retry."""
    url = str(_opt(options, "graph_url")).rstrip("/") + "/v1.0" + path
    access = await _token(options)
    for attempt in (1, 2):
        h = {"Authorization": "Bearer " + access, "Accept": "application/json"}
        h.update(headers or {})
        try:
            return await _http.request(
                {"url": url, "headers": h, "timeout": 20}, strict_json=True
            )
        except SourceError as e:
            if attempt == 1 and str(e).startswith("HTTP 401"):
                access = await _token(options, stale=access)
                continue
            raise SourceError("m365: %s" % str(e)[:200])


def _text(s, limit=PREVIEW_CHARS):
    s = html.unescape(re.sub(r"<[^>]*>", " ", str(s or "")))
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


async def _mail(options, n):
    q = urllib.parse.urlencode(
        {
            # $orderby needs its property first in $filter (a Graph rule)
            "$filter": "receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false"
            " and inferenceClassification eq 'focused'",
            "$orderby": "receivedDateTime desc",
            "$count": "true",
            "$top": str(max(n, 1)),
            "$select": "from,subject,bodyPreview,receivedDateTime,webLink",
        },
        quote_via=urllib.parse.quote,
    )
    data = await _graph(
        options, "/me/mailFolders/inbox/messages?" + q, {"ConsistencyLevel": "eventual"}
    )
    items = []
    for m in (data.get("value") or [])[:n]:
        addr = ((m.get("from") or {}).get("emailAddress")) or {}
        items.append(
            {
                "from": addr.get("name") or addr.get("address") or "",
                "address": addr.get("address") or "",
                "subject": m.get("subject") or "(no subject)",
                "preview": _text(m.get("bodyPreview")),
                "at": m.get("receivedDateTime"),
                "url": m.get("webLink"),
            }
        )
    count = data.get("@odata.count")
    if not isinstance(count, int):
        count = len(data.get("value") or [])
    return {"value": count, "label": "unread", "count": count, "items": items}


async def _me_id(options):
    key = str(_opt(options, "graph_url"))
    if key not in _me:
        _me[key] = (await _graph(options, "/me?$select=id")).get("id")
    return _me[key]


def _ignored(options):
    raw = options.get("ignore")
    if raw in (None, ""):
        return set()
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list) or not all(isinstance(x, str) for x in raw):
        raise SourceError("option 'ignore' must be a list of chat names or ids")
    return {x.strip().casefold() for x in raw if x.strip()}


async def _teams(options, n):
    skip = _ignored(options)
    me = await _me_id(options)
    q = urllib.parse.urlencode(
        {
            "$expand": "members,lastMessagePreview",
            "$orderby": "lastMessagePreview/createdDateTime desc",
            "$top": "50",
        },
        quote_via=urllib.parse.quote,
    )
    data = await _graph(options, "/me/chats?" + q)
    unread = []
    for c in data.get("value") or []:
        last = c.get("lastMessagePreview") or {}
        view = c.get("viewpoint") or {}
        sender = ((last.get("from") or {}).get("user") or {}).get("id")
        if (
            view.get("isHidden")
            or last.get("isDeleted")
            or not last.get("createdDateTime")
        ):
            continue
        if (
            last.get("messageType", "message") != "message"
            or not sender
            or sender == me
        ):
            continue
        if last["createdDateTime"] <= (view.get("lastMessageReadDateTime") or ""):
            continue
        members = c.get("members") or []
        names = {m.get("userId"): m.get("displayName") or "" for m in members}
        others = [names[u] for u in names if u != me and names[u]]
        title = c.get("topic") or ", ".join(others) or "Chat"
        if title.casefold() in skip or str(c.get("id")).casefold() in skip:
            continue
        unread.append(
            {
                "chat": title,
                "from": names.get(sender) or "",
                "preview": _text((last.get("body") or {}).get("content")),
                "at": last["createdDateTime"],
                "url": c.get("webUrl"),
            }
        )
    unread.sort(key=lambda it: it["at"], reverse=True)
    return {
        "value": len(unread),
        "label": "unread chats",
        "count": len(unread),
        "items": unread[:n],
    }


async def fetch(options, ctx):
    what = str(_opt(options, "what")).strip().lower()
    n = _max(options)
    if what == "mail":
        return await _mail(options, n)
    if what == "teams":
        return await _teams(options, n)
    if what == "all":
        teams, mail = await asyncio.gather(_teams(options, n), _mail(options, n))
        total = teams["count"] + mail["count"]
        return {"value": total, "label": "unread", "teams": teams, "mail": mail}
    raise SourceError(
        "option 'what' must be 'mail', 'teams' or 'all', got %r" % (what,)
    )
