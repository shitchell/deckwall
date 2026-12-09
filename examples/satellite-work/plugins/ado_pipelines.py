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

Failed and partially succeeded builds also get ``failure`` = ``{stage, tasks, text}`` from
the build's timeline (``_links.timeline.href``): ``tasks`` = up to 5 failed tasks
``{name, messages}`` (error messages, each cut to 300 characters), ``stage`` = the failed
stage (else job) name, ``text`` = a markdown list of the tasks and their first error, for
a card's ``items.detail``. Timelines are fetched concurrently and cached per
``(build id, finishTime)`` (a retried build keeps its id but finishes again); a timeline
error gives ``text`` = ``(details unavailable: ...)`` and is retried on the next fetch.
The PAT is sent only to a timeline on the org URL's own scheme and host.
"""

import asyncio
import base64
from collections import OrderedDict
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
    "max": {
        "type": "number",
        "default": 10,
        "min": 1,
        "max": 100,
        "step": 1,
        "label": "Max builds",
    },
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


FAILED_RESULTS = ("failed", "partiallySucceeded")
MAX_TASKS = 5
MAX_MESSAGE = 300
CACHE_SIZE = 200
_cache = OrderedDict()  # (build id, finishTime) -> failure


def _cut(text):
    text = str(text)
    return text if len(text) <= MAX_MESSAGE else text[:MAX_MESSAGE] + "\u2026"


def _failure(timeline):
    records = timeline.get("records") if isinstance(timeline, dict) else None
    failed = [
        r for r in records or [] if isinstance(r, dict) and r.get("result") == "failed"
    ]
    tasks = [
        {
            "name": r.get("name"),
            "messages": [
                _cut(i.get("message"))
                for i in r.get("issues") or []
                if isinstance(i, dict) and i.get("type") == "error"
            ],
        }
        for r in failed
        if r.get("type") == "Task"
    ][:MAX_TASKS]
    stage = None
    for kind in ("Stage", "Job"):
        stage = next((r.get("name") for r in failed if r.get("type") == kind), None)
        if stage is not None:
            break
    lines = [
        (
            "- **%s**: %s" % (t["name"], t["messages"][0])
            if t["messages"]
            else "- **%s**" % t["name"]
        )
        for t in tasks
    ]
    text = "\n".join(lines) or "(no failed tasks reported)"
    return {"stage": stage, "tasks": tasks, "text": text}


def _unavailable(why):
    return {"stage": None, "tasks": [], "text": "(details unavailable: %s)" % why}


def _origin(url):
    parts = urllib.parse.urlsplit(str(url))
    return parts.scheme.lower(), parts.netloc.lower()


async def _failure_of(build, headers, ctx, org):
    key = (build.get("id"), build.get("finishTime"))
    if key in _cache:
        return _cache[key]
    href = ((build.get("_links") or {}).get("timeline") or {}).get("href")
    # The URL comes from ADO's response; send the PAT only to the org's scheme+host.
    if _origin(href) != _origin(org):
        return _unavailable("the timeline is not on the ADO host")
    try:
        timeline = await ctx.http_json(href, headers=headers)
    except SourceError as e:
        return _unavailable(BAD_PAT_HINT if str(e) == "invalid JSON response" else e)
    failure = _failure(timeline)
    _cache[key] = failure
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)
    return failure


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
    headers = {"Authorization": "Basic " + auth, "Accept": "application/json"}
    try:
        data = await ctx.http_json(url, headers=headers)
    except SourceError as e:
        msg = BAD_PAT_HINT if str(e) == "invalid JSON response" else str(e)
        raise SourceError("ado builds: %s" % msg) from None
    value = data.get("value") if isinstance(data, dict) else None
    if not isinstance(value, list):
        raise SourceError("ado builds: response has no 'value' list")
    out, failed = [], []
    for b in value:
        branch = b.get("sourceBranch") or ""
        if branch.startswith("refs/heads/"):
            branch = branch[len("refs/heads/") :]
        row = {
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
        timeline = ((b.get("_links") or {}).get("timeline") or {}).get("href")
        if b.get("result") in FAILED_RESULTS and timeline:
            failed.append((row, b))
        out.append(row)
    failures = await asyncio.gather(
        *(_failure_of(b, headers, ctx, org) for _, b in failed)
    )
    for (row, _), failure in zip(failed, failures):
        row["failure"] = failure
    return out
