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

``what: calendar`` lists your Outlook meetings (``GET /me/calendarView``, times in UTC
through ``Prefer: outlook.timezone="UTC"``, shown in the satellite's local zone):
- ``range``: ``day`` (default; today 00:00 to 24:00), ``week`` (Monday 00:00 to the next
  Monday) or ``month`` (the 1st 00:00 to the next month's 1st), around today;
- ``past``: ``hide`` (default) drops meetings that have ended (``end <= now``; one in
  progress stays); ``show`` keeps every meeting in the range;
- ``declined`` (default false) keeps meetings you declined; cancelled ones always go;
- ``max`` caps the meetings listed (default 200 here, up to 500), not the count.

It returns ``{value, label, range, today, start, end, count, items, days}``:
``value``/``count`` the number of meetings (left, with ``past: hide``), ``label`` e.g.
``meetings left today``; ``start``/``end`` the range, ISO-8601 with the local offset;
``items`` the meetings in start order, each once:
``{id, subject, start, end, all_day, time, location, online, join_url, url, url_label,
where, organizer, attendees, attendees_text, notes, show_as, now, state, past}``
(``time`` ``09:30–10:00``, ``23:30–00:30`` across midnight (no weekday), ``all day``; ``now`` true
while it runs; ``state`` ``now``/``upcoming``/``past``; ``past`` only with ``past: show``;
``url`` the Teams join link, else the Outlook link, and ``url_label`` ``Join`` or ``Open in
Outlook``; ``where`` the location and/or ``online``, joined by `` ∙ ``; ``organizer``
``{name, email}``; ``attendees`` ``[{name, email, type, response}]`` without the organizer,
required first, then optional, then resources, each by name (``response`` ``accepted``,
``tentative``, ``declined``, ``none``); ``attendees_text`` one line per person,
``Rosalind Franklin (accepted)``, ``(no response)``, ``(tentative, optional)``,
``Room 1 (resource)``; ``notes`` the body as plain text, line by line, blank-line runs
collapsed, cut at Outlook's Teams join block and at 1500 characters).
``days`` one entry per day of the range, empty days too:
``{date: "2026-12-08", label: "Tue 8 Dec", count, items}``, a meeting listed on every day
it covers. ``previews: false`` leaves ``notes`` out and doesn't fetch bodies at all.
Needs ``Calendars.Read``.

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
import datetime as dt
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
    "what": {
        "type": "select",
        "default": "mail",
        "label": "What",
        "options": [
            {"value": "mail", "label": "Mail"},
            {"value": "teams", "label": "Teams"},
            {"value": "all", "label": "Mail and Teams"},
            {"value": "calendar", "label": "Calendar"},
        ],
    },
    # No single default: unset means 5 for mail/teams and 200 for the calendar (see
    # _max and _cal_max), so the form shows that as a placeholder, not a value.
    "max": {
        "type": "number",
        "min": 0,
        "max": 500,
        "step": 1,
        "label": "Items to include",
        "placeholder": "5 (calendar: 200)",
        "help": "Mail and Teams: 0-25, default 5. Calendar: 0-500, default 200.",
    },
    "range": {
        "type": "select",
        "default": "day",
        "label": "Calendar range",
        "options": [
            {"value": "day", "label": "Day"},
            {"value": "week", "label": "Week (Mon-Sun)"},
            {"value": "month", "label": "Month"},
        ],
    },
    "past": {
        "type": "select",
        "default": "hide",
        "label": "Calendar: meetings that have ended",
        "options": [
            {"value": "hide", "label": "Hide"},
            {"value": "show", "label": "Show"},
        ],
    },
    "declined": {
        "type": "bool",
        "default": False,
        "label": "Calendar: include meetings you declined",
    },
    "ignore": {
        "type": "list",
        "default": [],
        "label": "Teams chats to skip (e.g. muted): names or chat ids",
    },
    "previews": {
        "type": "bool",
        "default": True,
        "label": "Include message previews (text) and meeting notes; they go to every polling node",
    },
    "token_file": {
        "type": "string",
        "default": "~/.config/o365/tokens.json",
        "label": "o365 CLI token file",
        "level": "advanced",
    },
    "config_file": {
        "type": "string",
        "default": "~/.config/o365/config",
        "label": "o365 CLI config (client_id, tenant)",
        "level": "advanced",
    },
    "graph_url": {
        "type": "string",
        "default": "https://graph.microsoft.com",
        "label": "Graph base URL",
        "level": "advanced",
    },
    "login_url": {
        "type": "string",
        "default": "https://login.microsoftonline.com",
        "label": "Login base URL",
        "level": "advanced",
    },
}

MAIL_DEFAULT_MAX = (
    5  # items when `max` is unset (mail and teams; calendar: CAL_DEFAULT_MAX)
)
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


def _max_int(options):
    v = options.get("max")
    try:
        return int(MAIL_DEFAULT_MAX if v in (None, "") else v)
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number")


def _max(options):
    return max(0, min(_max_int(options), 25))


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
    root = str(_opt(options, "graph_url")).rstrip("/") + "/v1.0"
    if path.startswith("/"):
        url = root + path
    elif path.startswith(root + "/"):
        url = path  # an @odata.nextLink
    else:
        # never send the token anywhere but Graph
        raise SourceError("m365: refusing a nextLink outside %s" % root)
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
    decoded, script/style content dropped, an ``<emoji alt=…>`` (Teams) as its alt.

    With ``lines``, block tags end a line instead (one break however many block tags
    meet), each ``<br>`` is a line break, and whitespace in the source (its own newlines
    too) collapses to spaces: what the page shows, line by line (meeting notes)."""

    BREAKS = {"br", "p", "div", "li", "tr", "td", "th", "h1", "h2", "h3", "blockquote"}
    SKIP = {"script", "style", "head", "title"}

    def __init__(self, lines=False):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.skipping = 0
        self.lines = lines

    def _break(self, tag):
        if not self.lines:
            self.out.append(" ")
        elif tag == "br" or not "".join(self.out).rstrip(" ").endswith("\n"):
            self.out.append("\n")

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skipping += 1
        elif tag in self.BREAKS:
            self._break(tag)
        elif tag == "emoji":
            self.out.append(dict(attrs).get("alt") or "")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag in self.BREAKS and tag != "br":
            self._break(tag)

    def handle_data(self, data):
        if not self.skipping:
            self.out.append(re.sub(r"\s+", " ", data) if self.lines else data)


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


# ---------------------------------------------------------------- calendar

CAL_MAX = 500
CAL_DEFAULT_MAX = 200
CAL_PAGE = 100  # $top per calendarView page
CAL_PAGES = 10  # nextLinks followed at most
RANGES = ("day", "week", "month")
CAL_SELECT = (
    "id,subject,start,end,isAllDay,location,isOnlineMeeting,onlineMeeting,webLink,"
    "organizer,showAs,responseStatus,isCancelled,attendees"
)
NOTES_CHARS = 1500
# Outlook puts the Teams join block after a line of underscores; the notes stop there.
TEAMS_RULE = re.compile(r"_{10,}")
RESPONSES = {"tentativelyAccepted": "tentative", "notResponded": "none"}
ATTENDEE_ORDER = {"required": 0, "optional": 1, "resource": 2}
WEEKDAYS = tuple("Mon Tue Wed Thu Fri Sat Sun".split())
MONTHS = tuple("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split())
GRAPH_TIME_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?")
# Tests set these on the loaded module: a fixed tzinfo, and a fixed aware "now". None:
# the system's local zone (``astimezone()`` with no argument; no zoneinfo in 3.8) and
# the clock.
_TZ = None
_NOW = None


def _now():
    return (_NOW or dt.datetime.now(dt.timezone.utc)).astimezone(_TZ)


def _midnight(day):
    """Local 00:00 of a date, with that day's own offset (DST included)."""
    naive = dt.datetime(day.year, day.month, day.day)
    return naive.replace(tzinfo=_TZ) if _TZ is not None else naive.astimezone()


def _range(name, today):
    """-> (first day, day after the last) of the range around ``today``."""
    if name == "day":
        return today, today + dt.timedelta(days=1)
    if name == "week":
        monday = today - dt.timedelta(days=today.weekday())
        return monday, monday + dt.timedelta(days=7)
    first = today.replace(day=1)
    nxt = (first + dt.timedelta(days=32)).replace(day=1)
    return first, nxt


def _choice(options, name, allowed):
    v = str(_opt(options, name)).strip().lower()
    if v not in allowed:
        raise SourceError(
            "option %r must be %s, got %r"
            % (name, " or ".join(repr(a) for a in allowed), v)
        )
    return v


def _flag(options, name):
    v = options.get(name)
    if isinstance(v, str):
        return v.strip().lower() in ("true", "yes", "on", "1")
    return OPTIONS[name]["default"] if v is None else bool(v)


def _cal_max(options):
    if options.get("max") in (None, ""):
        return CAL_DEFAULT_MAX
    return max(0, min(_max_int(options), CAL_MAX))


def _graph_time(t, all_day):
    """A Graph ``{dateTime, timeZone}`` -> an aware local datetime, or None. Timed
    events are UTC (the Prefer header); an all-day one is a floating midnight, read as
    that local date's 00:00."""
    raw = t.get("dateTime") if isinstance(t, dict) else None
    m = GRAPH_TIME_RE.match(raw) if isinstance(raw, str) else None
    if not m:
        return None
    y, mo, d, hh, mm, ss = (int(x or 0) for x in m.groups())
    if all_day:
        return _midnight(dt.date(y, mo, d))
    utc = dt.datetime(y, mo, d, hh, mm, ss, tzinfo=dt.timezone.utc)
    return utc.astimezone(_TZ)


def _iso_local(t):
    return t.isoformat(timespec="seconds")


def _hm(t):
    return "%02d:%02d" % (t.hour, t.minute)


def _time_text(start, end, all_day):
    if all_day:
        return "all day"
    if end.date() == start.date():
        return "%s–%s" % (_hm(start), _hm(end))
    if end == _midnight(start.date() + dt.timedelta(days=1)):
        return "%s–24:00" % _hm(start)
    # Across midnight the end shows no weekday: 22:30–01:00 can only mean the next day,
    # and the card is short of space (Shaun, 2026-12-08).
    return "%s–%s" % (_hm(start), _hm(end))


def _day_label(day):
    return "%s %d %s" % (WEEKDAYS[day.weekday()], day.day, MONTHS[day.month - 1])


def _overlaps(start, end, lo, hi):
    """[start, end) meets [lo, hi); a zero-length event counts where it starts."""
    if end <= start:
        return lo <= start < hi
    return start < hi and end > lo


async def _calendar_view(options, lo, hi, notes):
    q = urllib.parse.urlencode(
        {
            "startDateTime": lo.astimezone(dt.timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            ),
            "endDateTime": hi.astimezone(dt.timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            ),
            "$select": CAL_SELECT + (",body" if notes else ""),
            "$orderby": "start/dateTime",
            "$top": str(CAL_PAGE),
        },
        quote_via=urllib.parse.quote,
    )
    headers = {"Prefer": 'outlook.timezone="UTC"'}
    path, out = "/me/calendarView?" + q, []
    for _ in range(CAL_PAGES):
        data = await _graph(options, path, headers)
        out.extend(e for e in (data.get("value") or []) if isinstance(e, dict))
        path = data.get("@odata.nextLink")
        if not isinstance(path, str) or not path:
            break
    return out


def _notes(body):
    """A meeting body -> plain text, line by line: HTML stripped (``_Plain``), each line
    trimmed, runs of blank lines down to one, cut at Outlook's Teams join block, then at
    ``NOTES_CHARS`` with "…"; "" when there is nothing."""
    body = body if isinstance(body, dict) else {}
    raw = str(body.get("content") or "")
    if str(body.get("contentType") or "").lower() == "html":
        p = _Plain(lines=True)
        p.feed(raw)
        p.close()
        raw = "".join(p.out)
    out = []
    for line in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = re.sub(r"\s+", " ", line).strip()
        if TEAMS_RULE.fullmatch(line):
            break
        if line or (out and out[-1]):
            out.append(line)
    text = "\n".join(out).strip()
    return text if len(text) <= NOTES_CHARS else text[: NOTES_CHARS - 1] + "…"


def _person(p):
    addr = (p.get("emailAddress") if isinstance(p, dict) else None) or {}
    return str(addr.get("name") or ""), str(addr.get("address") or "")


def _attendees(e, organizer_email):
    """Graph's attendees -> ``[{name, email, type, response}]``, the organizer left out,
    required first, then optional, then resources (rooms), each by name."""
    out = []
    raw = e.get("attendees")
    for a in raw if isinstance(raw, list) else []:
        if not isinstance(a, dict):
            continue
        name, email = _person(a)
        response = str(((a.get("status") or {}).get("response")) or "none")
        if response == "organizer" or (
            email and email.casefold() == organizer_email.casefold()
        ):
            continue
        out.append(
            {
                "name": name,
                "email": email,
                "type": str(a.get("type") or "required"),
                "response": RESPONSES.get(response, response),
            }
        )
    out.sort(
        key=lambda a: (
            ATTENDEE_ORDER.get(a["type"], 3),
            (a["name"] or a["email"]).casefold(),
        )
    )
    return out


def _attendee_line(a):
    if a["type"] == "resource":
        note = "resource"
    else:
        note = "no response" if a["response"] == "none" else a["response"]
        if a["type"] == "optional":
            note += ", optional"
    return "%s (%s)" % (a["name"] or a["email"], note)


def _event(e, now, show_past, notes):
    all_day = bool(e.get("isAllDay"))
    start = _graph_time(e.get("start"), all_day)
    end = _graph_time(e.get("end"), all_day)
    if start is None:
        return None
    if end is None or end < start:
        end = start
    join = (e.get("onlineMeeting") or {}).get("joinUrl") or None
    org_name, org_email = _person(e.get("organizer"))
    location = (e.get("location") or {}).get("displayName") or ""
    online = bool(e.get("isOnlineMeeting") or join)
    people = _attendees(e, org_email)
    running = start <= now < end
    ended = end <= now
    out = {
        "id": e.get("id"),
        "subject": e.get("subject") or "(no subject)",
        "start": _iso_local(start),
        "end": _iso_local(end),
        "all_day": all_day,
        "time": _time_text(start, end, all_day),
        "location": location,
        "online": online,
        "join_url": join,
        "url": join or e.get("webLink") or None,
        "url_label": "Join" if join else "Open in Outlook",
        "where": " ∙ ".join(x for x in (location, "online" if online else "") if x),
        "organizer": {"name": org_name or org_email, "email": org_email},
        "attendees": people,
        "attendees_text": "\n".join(_attendee_line(a) for a in people),
        "show_as": e.get("showAs") or "",
        "now": running,
        "state": "now" if running else "past" if ended else "upcoming",
    }
    if notes:
        out["notes"] = _notes(e.get("body"))
    if show_past:
        out["past"] = ended
    return out, start, end


async def _calendar(options):
    span = _choice(options, "range", RANGES)
    show_past = _choice(options, "past", ("hide", "show")) == "show"
    declined = _flag(options, "declined")
    n = _cal_max(options)
    notes = _previews(options)
    now = _now()
    first, after = _range(span, now.date())
    lo, hi = _midnight(first), _midnight(after)
    kept, seen = [], set()
    for e in await _calendar_view(options, lo, hi, notes):
        if e.get("isCancelled"):
            continue
        if (
            not declined
            and (e.get("responseStatus") or {}).get("response") == "declined"
        ):
            continue
        one = _event(e, now, show_past, notes)
        if one is None or not _overlaps(one[1], one[2], lo, hi):
            continue
        if not show_past and one[0]["state"] == "past":
            continue
        key = one[0]["id"] or id(e)
        if key in seen:
            continue
        seen.add(key)
        kept.append(one)
    kept.sort(key=lambda x: (x[1], x[2], x[0]["subject"]))
    count = len(kept)
    kept = kept[:n]
    days, day = [], first
    while day < after:
        d_lo, d_hi = _midnight(day), _midnight(day + dt.timedelta(days=1))
        items = [ev for ev, s, e in kept if _overlaps(s, e, d_lo, d_hi)]
        days.append(
            {
                "date": day.isoformat(),
                "label": _day_label(day),
                "count": len(items),
                "items": items,
            }
        )
        day += dt.timedelta(days=1)
    period = {"day": "today", "week": "this week", "month": "this month"}[span]
    return {
        "value": count,
        "label": ("meetings %s" if show_past else "meetings left %s") % period,
        "range": span,
        "today": now.date().isoformat(),
        "start": _iso_local(lo),
        "end": _iso_local(hi),
        "count": count,
        "items": [ev for ev, _, _ in kept],
        "days": days,
    }


async def fetch(options, ctx):
    what = str(_opt(options, "what")).strip().lower()
    if what == "calendar":
        return await _calendar(options)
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
        "option 'what' must be 'mail', 'teams', 'all' or 'calendar', got %r" % (what,)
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
