"""Microsoft 365 unread counters (Microsoft Graph), plus a mark-read action.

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

Every shape also carries ``sources``, the generic unread shape (docs/satellites.md,
"The ``sources`` convention"): one entry per channel, so a card can show any number of
channels without naming them (Teams first, then mail):
``[{id, label, icon, count, items: [{id, at, from, context, kind, text, url}]}]``
- Teams: ``{id: "teams", label: "Chats", icon: "chat"}``; ``context`` is the chat's
  topic, else the other members' names, and empty for a 1:1 chat (whose sender is its
  context); ``kind`` is Graph's ``chatType`` (``oneOnOne``, ``group``, ``meeting``),
  else ``chat``. One item per unread chat, about its last message.
- mail: ``{id: "mail", label: "Emails", icon: "mail"}``; ``context`` is the subject,
  ``kind`` ``email``.
- ``at`` is ISO-8601 in UTC with ``Z``; ``text`` a plain-text preview (HTML stripped,
  up to 200 characters); ``url`` the Teams/Outlook web link, or null.

Actions (declare them in the source's ``actions``, on the satellite and the home copy):
- ``mark-read`` ``{id, kind}`` (a ``sources`` item's own ``id`` and ``kind``): marks it
  read. ``email``: ``PATCH /me/messages/{id}`` ``{"isRead": true}``; a chat kind
  (``oneOnOne``, ``group``, ``meeting``, ``chat``): ``POST /chats/{id}/markChatReadForUser``
  for the signed-in user, in the config's tenant (``GET /organization`` when that isn't a
  GUID). Needs ``Mail.ReadWrite`` and ``Chat.ReadWrite``. Returns ``{id, kind, read: true}``.
  The id must look like Graph's (a chat id ``19:…@…``; a message id URL-safe base64),
  else the action fails without calling Graph.

``options.previews: false`` leaves the message text out (``text`` and the old
``preview``): previews go to every node that polls this source.

Auth reuses the o365 CLI's sign-in (github.com/shitchell/o365-cli): the token
file ``options.token_file`` (``~/.config/o365/tokens.json``) and the client id
and tenant in ``options.config_file`` (``~/.config/o365/config``, ``[auth]``).
An expired token (or a 401) is refreshed with the refresh token and written back
in the CLI's format, so the CLI and this plugin stay signed in together. No
deckwall secrets; tokens never appear in errors.
"""

import asyncio
import configparser
import json
import os
import re
import tempfile
import threading
import time
import urllib.parse
from html.parser import HTMLParser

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
    "previews": {
        "type": "bool",
        "default": True,
        "label": "Include message previews (text); they go to every polling node",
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
CHAT_KINDS = ("oneOnOne", "group", "meeting")  # Graph chatType values passed through
_lock = threading.Lock()  # one refresh at a time (mail and teams share the file)
_me = {}  # graph_url -> my user id
_tenant = {}  # graph_url -> the tenant id, when the config's tenant isn't a GUID
GUID_RE = re.compile(r"[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")
# Ids as Graph hands them out (used with fullmatch). A chat id is "19:<id>@<domain>"
# (e.g. "19:<a>_<b>@unq.gbl.spaces" for 1:1 chats, "19:meeting_<x>@thread.v2"); a
# message id is URL-safe base64 ("AAMkAG...AAA=", with "-" and "_").
CHAT_ID_RE = re.compile(r"[0-9]+:[A-Za-z0-9._-]+@[A-Za-z0-9.-]+")
MESSAGE_ID_RE = re.compile(r"[A-Za-z0-9_=-]+")
MAX_ID = 512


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


async def _graph(options, path, headers=None, method="GET", body=None):
    """Call a Graph path (GET by default); on a 401, refresh the token once and retry.

    A write (``body`` given) may answer 204 with no body, so its result is the parsed
    JSON when there is some, else ``None``."""
    url = str(_opt(options, "graph_url")).rstrip("/") + "/v1.0" + path
    access = await _token(options)
    write = body is not None
    for attempt in (1, 2):
        h = {"Authorization": "Bearer " + access, "Accept": "application/json"}
        h.update(headers or {})
        spec = {"method": method, "url": url, "headers": h, "timeout": 20}
        if write:
            spec["body"] = body  # a dict: sent as JSON
        try:
            out = await _http.request(spec, strict_json=not write)
        except SourceError as e:
            if attempt == 1 and str(e).startswith("HTTP 401"):
                access = await _token(options, stale=access)
                continue
            if write and str(e) == "invalid JSON response":
                return None  # an empty (or non-JSON) 2xx answer: done
            raise SourceError("m365: %s" % str(e)[:200])
        return out if not write or isinstance(out, (dict, list)) else None


class _Plain(HTMLParser):
    """HTML -> its text: tags dropped (block tags and ``<br>`` become spaces), entities
    decoded, script/style content dropped, an ``<emoji alt=…>`` (Teams) as its alt."""

    BREAKS = {"br", "p", "div", "li", "tr", "td", "th", "h1", "h2", "h3", "blockquote"}
    SKIP = {"script", "style"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.skipping = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skipping += 1
        elif tag in self.BREAKS:
            self.out.append(" ")
        elif tag == "emoji":
            self.out.append(dict(attrs).get("alt") or "")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag in self.BREAKS:
            self.out.append(" ")

    def handle_data(self, data):
        if not self.skipping:
            self.out.append(data)


def _text(s, html_body=False, limit=PREVIEW_CHARS):
    """A plain-text preview: HTML stripped when ``html_body``, whitespace collapsed,
    cut to ``limit`` characters with an ellipsis."""
    s = str(s or "")
    if html_body:
        p = _Plain()
        p.feed(s)
        p.close()
        s = "".join(p.out)
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


_OFFSET = re.compile(r"(?:[Zz]|[+-]\d{2}:?\d{2})$")


def _iso(v):
    """Graph's times are UTC; one without an offset gets ``Z``, so it is never read as
    local (the ``ago`` column and ``as: "time"`` sorting require an offset)."""
    if not isinstance(v, str) or not v:
        return None
    return v if _OFFSET.search(v) else v + "Z"


def _previews(options):
    v = options.get("previews")
    if isinstance(v, str):
        return v.strip().lower() not in ("false", "no", "off", "0", "")
    return OPTIONS["previews"]["default"] if v is None else bool(v)


def _source(sid, label, icon, count, items):
    return {"id": sid, "label": label, "icon": icon, "count": count, "items": items}


async def _mail(options, n):
    q = urllib.parse.urlencode(
        {
            # $orderby needs its property first in $filter (a Graph rule)
            "$filter": "receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false"
            " and inferenceClassification eq 'focused'",
            "$orderby": "receivedDateTime desc",
            "$count": "true",
            "$top": str(max(n, 1)),
            "$select": "id,from,subject,bodyPreview,receivedDateTime,webLink",
        },
        quote_via=urllib.parse.quote,
    )
    data = await _graph(
        options, "/me/mailFolders/inbox/messages?" + q, {"ConsistencyLevel": "eventual"}
    )
    previews = _previews(options)
    items, generic = [], []
    for m in (data.get("value") or [])[:n]:
        addr = ((m.get("from") or {}).get("emailAddress")) or {}
        sender = addr.get("name") or addr.get("address") or ""
        subject = m.get("subject") or "(no subject)"
        text = _text(m.get("bodyPreview"))  # Graph's bodyPreview is plain text
        item = {
            "from": sender,
            "address": addr.get("address") or "",
            "subject": subject,
            "at": m.get("receivedDateTime"),
            "url": m.get("webLink"),
        }
        one = {
            "id": m.get("id"),
            "at": _iso(m.get("receivedDateTime")),
            "from": sender,
            "context": subject,
            "kind": "email",
            "url": m.get("webLink") or None,
        }
        if previews:
            item["preview"] = text
            one["text"] = text
        items.append(item)
        generic.append(one)
    count = data.get("@odata.count")
    if not isinstance(count, int):
        count = len(data.get("value") or [])
    return {
        "value": count,
        "label": "unread",
        "count": count,
        "items": items,
        "source": _source("mail", "Emails", "mail", count, generic),
    }


async def _me_id(options):
    key = str(_opt(options, "graph_url"))
    if key not in _me:
        _me[key] = (await _graph(options, "/me?$select=id")).get("id")
    return _me[key]


async def _tenant_id(options):
    """The tenant's GUID: the o365 config's ``[auth] tenant`` when it is one, else
    ``GET /organization`` (the tenant may be a domain or ``organizations``), cached."""
    _, tenant = _auth_config(_path(_opt(options, "config_file")))
    if GUID_RE.fullmatch(tenant):
        return tenant
    key = str(_opt(options, "graph_url"))
    if key not in _tenant:
        orgs = (await _graph(options, "/organization?$select=id")).get("value") or []
        tid = orgs[0].get("id") if orgs and isinstance(orgs[0], dict) else None
        if not isinstance(tid, str) or not GUID_RE.fullmatch(tid):
            raise SourceError("m365 mark-read: Graph returned no tenant id")
        _tenant[key] = tid
    return _tenant[key]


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
    previews = _previews(options)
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
        kind = c.get("chatType")
        kind = kind if kind in CHAT_KINDS else "chat"
        body = last.get("body") or {}
        sender_name = (
            names.get(sender)
            or ((last.get("from") or {}).get("user") or {}).get("displayName")
            or ""
        )
        text = _text(body.get("content"), html_body=body.get("contentType") != "text")
        item = {
            "chat": title,
            "from": sender_name,
            "at": last["createdDateTime"],
            "url": c.get("webUrl"),
        }
        one = {
            "id": c.get("id"),
            "at": _iso(last["createdDateTime"]),
            "from": sender_name,
            "context": (
                "" if kind == "oneOnOne" else c.get("topic") or ", ".join(others)
            ),
            "kind": kind,
            "url": c.get("webUrl") or None,
        }
        if previews:
            item["preview"] = text
            one["text"] = text
        unread.append((item, one))
    unread.sort(key=lambda pair: pair[0]["at"], reverse=True)
    return {
        "value": len(unread),
        "label": "unread chats",
        "count": len(unread),
        "items": [item for item, _ in unread[:n]],
        "source": _source(
            "teams", "Chats", "chat", len(unread), [one for _, one in unread[:n]]
        ),
    }


async def fetch(options, ctx):
    what = str(_opt(options, "what")).strip().lower()
    n = _max(options)
    if what in ("mail", "teams"):
        out = await (_mail(options, n) if what == "mail" else _teams(options, n))
        out["sources"] = [out.pop("source")]
        return out
    if what == "all":
        teams, mail = await asyncio.gather(_teams(options, n), _mail(options, n))
        total = teams["count"] + mail["count"]
        sources = [teams.pop("source"), mail.pop("source")]
        return {
            "value": total,
            "label": "unread",
            "teams": teams,
            "mail": mail,
            "sources": sources,
        }
    raise SourceError(
        "option 'what' must be 'mail', 'teams' or 'all', got %r" % (what,)
    )


def _mark_args(args):
    args = args if isinstance(args, dict) else {}
    kind = args.get("kind")
    if not isinstance(kind, str) or kind not in CHAT_KINDS + ("chat", "email"):
        raise SourceError("m365 mark-read: bad kind %r" % (kind,))
    item_id = args.get("id")
    pattern = MESSAGE_ID_RE if kind == "email" else CHAT_ID_RE
    if (
        not isinstance(item_id, str)
        or len(item_id) > MAX_ID
        or not pattern.fullmatch(item_id)
    ):
        shown = item_id[:40] if isinstance(item_id, str) else item_id
        raise SourceError("m365 mark-read: bad %s id %r" % (kind, shown))
    return item_id, kind


async def mark_read(options, args, ctx):
    """Mark one ``sources`` item read: an email (``PATCH /me/messages/{id}``) or a
    Teams chat (``POST /chats/{id}/markChatReadForUser``)."""
    item_id, kind = _mark_args(args)
    quoted = urllib.parse.quote(item_id, safe="")
    try:
        if kind == "email":
            await _graph(
                options, "/me/messages/" + quoted, method="PATCH", body={"isRead": True}
            )
        else:
            me = await _me_id(options)
            tenant = await _tenant_id(options)
            await _graph(
                options,
                "/chats/%s/markChatReadForUser" % quoted,
                method="POST",
                body={"user": {"id": me, "tenantId": tenant}},
            )
    except SourceError as e:
        msg = str(e)
        if msg.startswith("m365 mark-read"):
            raise
        if msg.startswith("m365: "):
            msg = msg[len("m365: ") :]
        raise SourceError("m365 mark-read: %s" % msg) from None
    return {"id": item_id, "kind": kind, "read": True}


ACTIONS = {"mark-read": mark_read}
