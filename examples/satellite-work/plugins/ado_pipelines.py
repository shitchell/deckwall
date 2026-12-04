"""Azure DevOps: the latest N builds of a project, read-only.

Secrets: ``ado_org_url`` (e.g. https://dev.azure.com/acme), ``ado_project``,
``ado_pat`` (a personal access token with Build: Read; basic auth with an
empty user). ``options.project`` overrides the project.

``GET {org}/{project}/_apis/build/builds?$top=N``. Returns
``[{id, pipeline, result, status, branch, finished, url, state, when, reason, who}]``,
newest first. ``result`` is null while a build runs; ``branch`` drops ``refs/heads/``.

For the table view's typed columns:
- ``state``: ``result``, else ``status`` (``inProgress``, ``notStarted``) -> ``status``
- ``when``: finish, else start, else queue time -> ``ago``
- ``who``: ``{name, image}`` of the person it ran for -> ``avatar``. ADO's avatar URLs
  need no auth (checked 2026-12-04), so the tablet loads them directly. Builds run for
  ADO's own service identity (schedules, mostly) get a glyph instead of its stock image.
"""

import base64
import urllib.parse

from app.sources import SourceError

KIND = "ado-pipelines"

BAD_PAT_HINT = (
    "invalid JSON response (ADO answers with an HTML sign-in page when the PAT "
    "is missing, expired or lacks the scope)"
)

OPTIONS = {
    "project": {
        "type": "string",
        "default": "",
        "label": "Project (default: secret ado_project)",
    },
    "max": {"type": "number", "default": 10, "label": "Max builds (1-100)"},
}


def _secret(ctx, name):
    value = ctx.secrets(name)
    if value is None or str(value).strip() == "":
        raise SourceError("ado: missing secret %r" % name)
    return str(value).strip()


SERVICE_PREFIX = "Microsoft.VisualStudio.Services."
SCHEDULED = {"name": "Scheduled", "initials": "\u23f1"}  # stopwatch
SYSTEM = {"name": "Azure DevOps", "initials": "\u2699"}  # gear


def _who(build):
    person = build.get("requestedFor") or build.get("requestedBy") or {}
    name = person.get("displayName") or ""
    if not name or name.startswith(SERVICE_PREFIX):
        return dict(SCHEDULED if build.get("reason") == "schedule" else SYSTEM)
    return {"name": name, "image": person.get("imageUrl")}


def _max(options, default, top):
    value = options.get("max")
    try:
        n = int(default if value in (None, "") else value)
    except (TypeError, ValueError):
        raise SourceError("option 'max' must be a whole number, got %r" % (value,))
    return max(1, min(n, top))


async def fetch(options, ctx):
    org = _secret(ctx, "ado_org_url").rstrip("/")
    project = str(options.get("project") or "").strip() or _secret(ctx, "ado_project")
    pat = _secret(ctx, "ado_pat")
    top = _max(options, OPTIONS["max"]["default"], 100)
    auth = base64.b64encode((":" + pat).encode("utf-8")).decode()
    url = "%s/%s/_apis/build/builds?$top=%d&api-version=7.0" % (
        org,
        urllib.parse.quote(project, safe=""),
        top,
    )
    try:
        data = await ctx.http_json(
            url,
            headers={"Authorization": "Basic " + auth, "Accept": "application/json"},
        )
    except SourceError as e:
        msg = BAD_PAT_HINT if str(e) == "invalid JSON response" else str(e)
        raise SourceError("ado builds: %s" % msg) from None
    value = data.get("value") if isinstance(data, dict) else None
    if not isinstance(value, list):
        raise SourceError("ado builds: response has no 'value' list")
    out = []
    for b in value:
        branch = b.get("sourceBranch") or ""
        if branch.startswith("refs/heads/"):
            branch = branch[len("refs/heads/") :]
        out.append(
            {
                "id": b.get("id"),
                "pipeline": (b.get("definition") or {}).get("name"),
                "result": b.get("result"),
                "status": b.get("status"),
                "branch": branch or None,
                "finished": b.get("finishTime"),
                "url": ((b.get("_links") or {}).get("web") or {}).get("href"),
                "state": b.get("result") or b.get("status"),
                "when": b.get("finishTime") or b.get("startTime") or b.get("queueTime"),
                "reason": b.get("reason"),
                "who": _who(b),
            }
        )
    return out
