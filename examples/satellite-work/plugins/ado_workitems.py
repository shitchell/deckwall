"""Azure DevOps work items from a WIQL query, read-only.

Secrets: ``ado_org_url`` (e.g. https://dev.azure.com/acme), ``ado_project``,
``ado_pat`` (a personal access token with Work Items: Read; basic auth with an
empty user). ``options.project`` overrides the project.

Two calls: ``POST {org}/{project}/_apis/wit/wiql`` for the ids, then
``GET {org}/_apis/wit/workitems?ids=...`` for their fields. Returns
``[{id, title, state, type, url}]`` in the query's order. The default WIQL
is org-wide (not limited to the project), so each link uses the item's own
``System.TeamProject``.
"""

import base64
import urllib.parse

from app.sources import SourceError
from app.sources import http

KIND = "ado-workitems"

API = "api-version=7.0"
DEFAULT_WIQL = (
    "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND "
    "[System.State] NOT IN ('Closed','Done','Removed') ORDER BY [System.ChangedDate] DESC"
)
FIELDS = "System.Title,System.State,System.WorkItemType,System.TeamProject"
BAD_PAT_HINT = (
    "invalid JSON response (ADO answers with an HTML sign-in page when the PAT "
    "is missing, expired or lacks the scope)"
)

OPTIONS = {
    "wiql": {"type": "string", "default": DEFAULT_WIQL, "label": "WIQL query"},
    "project": {
        "type": "string",
        "default": "",
        "label": "Project (default: secret ado_project)",
    },
    "max": {
        "type": "number",
        "default": 20,
        "min": 1,
        "max": 200,
        "step": 1,
        "label": "Max items",
    },
}


def _secret(ctx, name):
    value = ctx.secrets(name)
    if value is None or str(value).strip() == "":
        raise SourceError("ado: missing secret %r" % name)
    return str(value).strip()


def _max(options, default, top):
    value = options.get("max")
    try:
        n = int(default if value in (None, "") else value)
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number, got %r" % (value,))
    return max(1, min(n, top))


def _error(what, e):
    msg = str(e)
    if msg == "invalid JSON response":
        msg = BAD_PAT_HINT
    return SourceError("ado %s: %s" % (what, msg))


async def fetch(options, ctx):
    org = _secret(ctx, "ado_org_url").rstrip("/")
    project = str(options.get("project") or "").strip() or _secret(ctx, "ado_project")
    pat = _secret(ctx, "ado_pat")
    top = _max(options, OPTIONS["max"]["default"], 200)
    auth = base64.b64encode((":" + pat).encode("utf-8")).decode()
    headers = {"Authorization": "Basic " + auth, "Accept": "application/json"}
    proj = urllib.parse.quote(project, safe="")
    try:
        found = await http.request(
            {
                "method": "POST",
                "url": "%s/%s/_apis/wit/wiql?%s&$top=%d" % (org, proj, API, top),
                "headers": headers,
                "body": {"query": options.get("wiql") or DEFAULT_WIQL},
                "timeout": 10,
            },
            strict_json=True,
        )
    except SourceError as e:
        raise _error("wiql", e) from None
    refs = found.get("workItems") if isinstance(found, dict) else None
    if not isinstance(refs, list):
        raise SourceError("ado wiql: response has no 'workItems' list")
    ids = [r.get("id") for r in refs if isinstance(r, dict)][:top]
    if not ids:
        return []
    url = "%s/_apis/wit/workitems?ids=%s&fields=%s&%s" % (
        org,
        ",".join(str(i) for i in ids),
        FIELDS,
        API,
    )
    try:
        data = await ctx.http_json(url, headers=headers)
    except SourceError as e:
        raise _error("workitems", e) from None
    value = data.get("value") if isinstance(data, dict) else None
    if not isinstance(value, list):
        raise SourceError("ado workitems: response has no 'value' list")
    by_id = {w.get("id"): w.get("fields") or {} for w in value if isinstance(w, dict)}
    out = []
    for i in ids:  # keep the WIQL order; the batch GET doesn't
        if i not in by_id:
            continue
        f = by_id[i]
        # WIQL is org-wide unless it filters on @project, so link each item via its
        # own project (falling back to the query's).
        own = f.get("System.TeamProject")
        item_proj = urllib.parse.quote(own, safe="") if own else proj
        out.append(
            {
                "id": i,
                "title": f.get("System.Title"),
                "state": f.get("System.State"),
                "type": f.get("System.WorkItemType"),
                "url": "%s/%s/_workitems/edit/%s" % (org, item_proj, i),
            }
        )
    return out
