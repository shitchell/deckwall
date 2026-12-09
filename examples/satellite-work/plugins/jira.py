"""Jira Cloud issue search (``GET /rest/api/3/search/jql``), plus transition actions.

Secrets: ``jira_url`` (e.g. https://acme.atlassian.net), ``jira_email``,
``jira_token`` (an Atlassian API token; basic auth ``email:token``).

Returns ``[{key, title, status, assignee, url, priority, category, category_name,
updated}]``: ``category`` is the status category key (``new``, ``indeterminate`` or
``done``), ``category_name`` its name ("To Do", "In Progress", "Done"), and ``updated``
the last update as ISO-8601 with a ``±hh:mm`` offset (Jira sends ``-0500``, which
browsers don't all parse). Extra Jira field
ids in ``options.fields`` are requested too and returned raw per issue under
``fields``. With ``options.total``, returns ``{items: [...], total}`` instead, where
``total`` is every match (``POST /rest/api/3/search/approximate-count``), not just
the ``max`` fetched; ``list`` and ``table`` cards take that shape too.

Actions (declare them in the source's ``actions``, on the satellite and the home copy):
- ``transitions`` ``{key}``: ``[{id, name, to}]``, the transitions the issue can take now
  (``GET /rest/api/3/issue/{key}/transitions``).
- ``transition`` ``{key, id}``: moves the issue (``POST`` to the same path); returns
  ``{key, id}``.
"""

import base64
import re
import urllib.parse

from app.sources import SourceError
from app.sources import http as _http

KIND = "jira-search"

DEFAULT_JQL = (
    "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"
)
BASE_FIELDS = ["summary", "status", "assignee", "priority", "updated"]

OPTIONS = {
    "jql": {"type": "string", "default": DEFAULT_JQL, "label": "JQL"},
    "max": {
        "type": "number",
        "default": 20,
        "min": 1,
        "max": 100,
        "step": 1,
        "label": "Max issues",
    },
    "total": {
        "type": "bool",
        "default": False,
        "label": "Return {items, total} with the full match count",
    },
    "fields": {
        "type": "string",
        "default": "",
        "label": "Extra field ids (comma-separated), returned under 'fields'",
    },
}


def _secret(ctx, name):
    value = ctx.secrets(name)
    if value is None or str(value).strip() == "":
        raise SourceError("jira: missing secret %r" % name)
    return str(value).strip()


def _auth(ctx):
    """``(base_url, headers)`` with basic auth from the secrets."""
    base = _secret(ctx, "jira_url").rstrip("/")
    email = _secret(ctx, "jira_email")
    token = _secret(ctx, "jira_token")
    auth = base64.b64encode(("%s:%s" % (email, token)).encode("utf-8")).decode()
    return base, {"Authorization": "Basic " + auth, "Accept": "application/json"}


def _max(options, default, top):
    value = options.get("max")
    try:
        n = int(default if value in (None, "") else value)
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number, got %r" % (value,))
    return max(1, min(n, top))


def _name(obj, key):
    return obj.get(key) if isinstance(obj, dict) else None


# A trailing "+hhmm" / "-hhmm" offset (Jira's), to be given its colon.
_OFFSET_RE = re.compile(r"([+-])(\d{2})(\d{2})$")


def iso_offset(value):
    """Jira's ``2026-12-06T10:15:30.123-0500`` as ``...-05:00`` (ISO-8601 with a
    colon, which ``Date.parse`` and deckwall's time sort need). Strings already in
    that form (or ending in ``Z``, or unrecognised) pass through; empty or
    non-string values become ``None``."""
    if not isinstance(value, str) or not value:
        return None
    if "T" not in value:
        return value
    return _OFFSET_RE.sub(r"\1\2:\3", value)


async def fetch(options, ctx):
    base, headers = _auth(ctx)
    extra = [f.strip() for f in str(options.get("fields") or "").split(",")]
    extra = [f for f in extra if f and f not in BASE_FIELDS]
    jql = options.get("jql") or DEFAULT_JQL
    query = urllib.parse.urlencode(
        {
            "jql": jql,
            "fields": ",".join(BASE_FIELDS + extra),
            "maxResults": _max(options, OPTIONS["max"]["default"], 100),
        }
    )
    try:
        data = await ctx.http_json(
            base + "/rest/api/3/search/jql?" + query, headers=headers
        )
    except SourceError as e:
        raise SourceError("jira search: %s" % e) from None
    issues = data.get("issues") if isinstance(data, dict) else None
    if not isinstance(issues, list):
        raise SourceError("jira search: response has no 'issues' list")
    out = []
    for issue in issues:
        fields = issue.get("fields") or {}
        category = _name(fields.get("status"), "statusCategory")
        item = {
            "key": issue.get("key"),
            "title": fields.get("summary"),
            "status": _name(fields.get("status"), "name"),
            "assignee": _name(fields.get("assignee"), "displayName"),
            "url": "%s/browse/%s" % (base, issue.get("key")),
            "priority": _name(fields.get("priority"), "name"),
            "category": _name(category, "key"),
            "category_name": _name(category, "name"),
            "updated": iso_offset(fields.get("updated")),
        }
        if extra:
            item["fields"] = {f: fields.get(f) for f in extra}
        out.append(item)
    if not options.get("total"):
        return out
    try:
        counted = await _http.request(
            {
                "method": "POST",
                "url": base + "/rest/api/3/search/approximate-count",
                "headers": dict(headers, **{"Content-Type": "application/json"}),
                "body": {"jql": jql},
            },
            strict_json=True,
        )
    except SourceError as e:
        raise SourceError("jira count: %s" % e) from None
    total = counted.get("count") if isinstance(counted, dict) else None
    return {"items": out, "total": total if isinstance(total, int) else len(out)}


KEY_RE = re.compile(r"[A-Z][A-Z0-9_]*-[0-9]+")  # used with fullmatch: no "\n" tail
ID_RE = re.compile(r"[0-9]+")  # ASCII digits only (str.isdigit takes "²", "١")


def _key(args):
    key = (args or {}).get("key")
    if not isinstance(key, str) or not KEY_RE.fullmatch(key):
        raise SourceError("jira: bad issue key %r" % (key,))
    return key


async def transitions(options, args, ctx):
    key = _key(args)
    base, headers = _auth(ctx)
    url = "%s/rest/api/3/issue/%s/transitions" % (base, key)
    try:
        data = await ctx.http_json(url, headers=headers)
    except SourceError as e:
        raise SourceError("jira transitions: %s" % e) from None
    items = data.get("transitions") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise SourceError("jira transitions: response has no 'transitions' list")
    return [
        {"id": t.get("id"), "name": t.get("name"), "to": _name(t.get("to"), "name")}
        for t in items
        if isinstance(t, dict)
    ]


async def transition(options, args, ctx):
    key = _key(args)
    tid = (args or {}).get("id")
    if isinstance(tid, int) and not isinstance(tid, bool):
        tid = str(tid)
    if not isinstance(tid, str) or not ID_RE.fullmatch(tid):
        raise SourceError("jira: bad transition id %r" % (tid,))
    base, headers = _auth(ctx)
    try:
        await _http.request(
            {
                "method": "POST",
                "url": "%s/rest/api/3/issue/%s/transitions" % (base, key),
                "headers": dict(headers, **{"Content-Type": "application/json"}),
                "body": {"transition": {"id": tid}},
            },
            strict_json=False,
        )
    except SourceError as e:
        # Jira answers 204 with no body; any 2xx body that isn't JSON still means done.
        if str(e) != "invalid JSON response":
            raise SourceError("jira transition: %s" % e) from None
    return {"key": key, "id": tid}


ACTIONS = {"transitions": transitions, "transition": transition}
