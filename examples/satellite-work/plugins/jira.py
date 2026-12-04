"""Jira Cloud issue search (``GET /rest/api/3/search/jql``), read-only.

Secrets: ``jira_url`` (e.g. https://acme.atlassian.net), ``jira_email``,
``jira_token`` (an Atlassian API token; basic auth ``email:token``).

Returns ``[{key, title, status, assignee, url, priority}]``. Extra Jira field
ids in ``options.fields`` are requested too and returned raw per issue under
``fields``. With ``options.total``, returns ``{items: [...], total}`` instead, where
``total`` is every match (``POST /rest/api/3/search/approximate-count``), not just
the ``max`` fetched; ``list`` and ``table`` cards take that shape too.
"""

import base64
import urllib.parse

from app.sources import SourceError
from app.sources import http as _http

KIND = "jira-search"

DEFAULT_JQL = (
    "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"
)
BASE_FIELDS = ["summary", "status", "assignee", "priority"]

OPTIONS = {
    "jql": {"type": "string", "default": DEFAULT_JQL, "label": "JQL"},
    "max": {"type": "number", "default": 20, "label": "Max issues (1-100)"},
    "total": {
        "type": "boolean",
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


def _max(options, default, top):
    value = options.get("max")
    try:
        n = int(default if value in (None, "") else value)
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number, got %r" % (value,))
    return max(1, min(n, top))


def _name(obj, key):
    return obj.get(key) if isinstance(obj, dict) else None


async def fetch(options, ctx):
    base = _secret(ctx, "jira_url").rstrip("/")
    email = _secret(ctx, "jira_email")
    token = _secret(ctx, "jira_token")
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
    auth = base64.b64encode(("%s:%s" % (email, token)).encode("utf-8")).decode()
    headers = {"Authorization": "Basic " + auth, "Accept": "application/json"}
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
        item = {
            "key": issue.get("key"),
            "title": fields.get("summary"),
            "status": _name(fields.get("status"), "name"),
            "assignee": _name(fields.get("assignee"), "displayName"),
            "url": "%s/browse/%s" % (base, issue.get("key")),
            "priority": _name(fields.get("priority"), "name"),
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
