"""Work-satellite plugins (Jira, ADO work items, ADO pipelines) against local stubs.

The stubs mimic the response shapes of the real APIs:
- Jira Cloud ``GET /rest/api/3/search/jql``
- ADO ``POST {project}/_apis/wit/wiql`` + ``GET _apis/wit/workitems``
- Jira Cloud ``GET``/``POST /rest/api/3/issue/{key}/transitions``
- ADO ``GET {project}/_apis/build/builds`` + ``GET .../builds/{id}/timeline``
"""

import asyncio
import base64
import json
import logging
import os
import shutil
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app.config import Store, settings_warnings, validate
from app.plugins import PluginManager
from app.sources import SourceContext, SourceError, run_source

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXAMPLE = os.path.join(REPO, "examples", "satellite-work")
PLUGINS = os.path.join(EXAMPLE, "plugins")

JIRA_TOKEN = "jira-FAKE-token-123"
ADO_PAT = "ado-FAKE-pat-456"
DEFAULT_JQL = (
    "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"
)
DEFAULT_WIQL = (
    "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND "
    "[System.State] NOT IN ('Closed','Done','Removed') ORDER BY [System.ChangedDate] DESC"
)


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def basic(user, password):
    raw = ("%s:%s" % (user, password)).encode()
    return "Basic " + base64.b64encode(raw).decode()


JIRA_ISSUES = {
    "issues": [
        {
            "id": "10001",
            "key": "OPS-12",
            "self": "https://x/rest/api/3/issue/10001",
            "fields": {
                "summary": "Fix the thing",
                "status": {
                    "name": "In Progress",
                    "statusCategory": {
                        "self": "https://x/rest/api/3/statuscategory/4",
                        "id": 4,
                        "key": "indeterminate",
                        "colorName": "yellow",
                        "name": "In Progress",
                    },
                },
                "updated": "2026-12-06T10:15:30.123-0500",
                "assignee": {"displayName": "Guy Hitchell", "accountId": "abc"},
                "priority": {"name": "High", "id": "2"},
                "labels": ["infra"],
            },
        },
        {
            "id": "10002",
            "key": "OPS-7",
            "fields": {
                "summary": "Unassigned, no priority",
                "status": {"name": "To Do"},
                "assignee": None,
                "priority": None,
            },
        },
    ],
    "nextPageToken": "tok",
    "isLast": False,
}

JIRA_TRANSITIONS = {
    "expand": "transitions",
    "transitions": [
        {
            "id": "21",
            "name": "In Progress",
            "hasScreen": False,
            "isAvailable": True,
            "to": {
                "id": "3",
                "name": "In Progress",
                "statusCategory": {"key": "indeterminate"},
            },
        },
        {
            "id": "31",
            "name": "Done",
            "to": {"id": "10001", "name": "Done", "statusCategory": {"key": "done"}},
        },
        {"id": "41", "name": "Odd one, no target"},
    ],
}

ADO_TIMELINE = {
    "id": "t-1",
    "records": [
        {"type": "Stage", "name": "Build", "result": "failed"},
        {"type": "Phase", "name": "Build", "result": "failed"},
        {"type": "Job", "name": "Linux", "result": "failed"},
        {"type": "Task", "name": "Checkout", "result": "succeeded", "issues": None},
        {
            "type": "Task",
            "name": "Run tests",
            "result": "failed",
            "issues": [
                {"type": "warning", "message": "deprecated thing"},
                {"type": "error", "message": "3 tests failed"},
                {"type": "error", "message": "x" * 400},
            ],
        },
        {"type": "Task", "name": "Publish", "result": "failed", "issues": []},
        {"type": "Stage", "name": "Deploy", "result": "skipped"},
    ],
}

ADO_ITEMS = {
    5: {
        "System.Title": "Login page",
        "System.State": "Active",
        "System.WorkItemType": "Bug",
        "System.TeamProject": "My Project",
    },
    9: {
        "System.Title": "Epic thing",
        "System.State": "New",
        "System.WorkItemType": "Epic",
        # WIQL is org-wide unless it filters on @project (seen on the real API,
        # 2026-12-04): an item can live in another project than the URL's.
        "System.TeamProject": "Other Proj",
    },
}

ADO_BUILDS = {
    "count": 2,
    "value": [
        {
            "id": 301,
            "buildNumber": "20261203.1",
            "status": "completed",
            "result": "succeeded",
            "definition": {"id": 4, "name": "web-ci"},
            "sourceBranch": "refs/heads/main",
            "reason": "individualCI",
            "queueTime": "2026-12-03T09:50:00.1234567Z",
            "startTime": "2026-12-03T09:51:00.1234567Z",
            "finishTime": "2026-12-03T10:00:00.123Z",
            "requestedFor": {
                "displayName": "Guy Hitchell",
                "uniqueName": "guy@example.com",
                "imageUrl": "https://dev.azure.com/org/_apis/GraphProfile/MemberAvatars/aad.Z3V5",
            },
            "_links": {
                "web": {
                    "href": "https://dev.azure.com/org/proj/_build/results?buildId=301"
                }
            },
        },
        {
            "id": 302,
            "buildNumber": "20261203.2",
            "status": "inProgress",
            "definition": {"id": 5, "name": "api-ci"},
            "sourceBranch": "refs/pull/17/merge",
            "reason": "schedule",
            "queueTime": "2026-12-03T11:00:00.1234567Z",
            "startTime": "2026-12-03T11:00:30.1234567Z",
            "finishTime": None,
            # scheduled builds are "requested for" ADO's own service identity
            "requestedFor": {
                "displayName": "Microsoft.VisualStudio.Services.TFS",
                "uniqueName": "00000002-0000-8888-8000-000000000000",
                "imageUrl": "https://dev.azure.com/org/_apis/GraphProfile/MemberAvatars/s2s.MDAw",
            },
            "_links": {
                "web": {
                    "href": "https://dev.azure.com/org/proj/_build/results?buildId=302"
                }
            },
        },
    ],
}


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _record(self, body=None):
        u = urllib.parse.urlsplit(self.path)
        req = {
            "method": self.command,
            "path": u.path,
            "query": dict(urllib.parse.parse_qsl(u.query)),
            "auth": self.headers.get("Authorization"),
            "body": body,
        }
        self.server.requests.append(req)
        return req

    def do_GET(self):
        req = self._record()
        p, q = req["path"], req["query"]
        mode = self.server.mode
        if p == "/jira/rest/api/3/issue/OPS-12/transitions":
            if mode == "401":
                return self._send(401, {"errorMessages": ["Unauthorized"]})
            return self._send(200, JIRA_TRANSITIONS)
        if p.endswith("/timeline"):
            if mode == "timeline500":
                return self._send(500, {"message": "boom"})
            return self._send(200, ADO_TIMELINE)
        if p == "/jira/rest/api/3/search/jql":
            if mode == "401":
                return self._send(401, {"errorMessages": ["Unauthorized"]})
            return self._send(200, JIRA_ISSUES)
        if p == "/org/_apis/wit/workitems":
            ids = [int(i) for i in q["ids"].split(",")]
            # the real API returns the items in id order, not WIQL order
            # like the real API: only the requested fields come back
            wanted = q.get("fields", "").split(",")
            value = [
                {
                    "id": i,
                    "rev": 1,
                    "fields": {k: v for k, v in ADO_ITEMS[i].items() if k in wanted},
                    "url": "https://dev.azure.com/org/_apis/wit/workItems/%d" % i,
                }
                for i in sorted(ids)
                if i in ADO_ITEMS
            ]
            return self._send(200, {"count": len(value), "value": value})
        if p.endswith("/_apis/build/builds"):
            if mode == "203":
                return self._send(203, b"<html>Sign in</html>", "text/html")
            return self._send(200, ADO_BUILDS)
        self._send(404, {"message": "no route %s" % p})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"null")
        req = self._record(body)
        if req["path"] == "/jira/rest/api/3/search/approximate-count":
            return self._send(200, {"count": 74})
        if req["path"] == "/jira/rest/api/3/issue/OPS-12/transitions":
            if self.server.mode == "401":
                return self._send(401, {"errorMessages": ["Unauthorized"]})
            # like Jira: 204, no body, no Content-Type
            self.send_response(204)
            self.end_headers()
            return
        if req["path"].endswith("/_apis/wit/wiql"):
            if self.server.mode == "empty":
                items = []
            else:
                items = [{"id": 9, "url": "x"}, {"id": 5, "url": "y"}]
            return self._send(
                200,
                {
                    "queryType": "flat",
                    "asOf": "2026-12-03T10:00:00Z",
                    "columns": [{"referenceName": "System.Id"}],
                    "workItems": items,
                },
            )
        self._send(404, {"message": "no route"})


class _Base(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.server.requests = []
        self.server.mode = "ok"
        threading.Thread(
            target=self.server.serve_forever, args=(0.05,), daemon=True
        ).start()
        root = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.secrets = {
            "jira_url": root + "/jira/",
            "jira_email": "me@example.com",
            "jira_token": JIRA_TOKEN,
            "ado_org_url": root + "/org/",
            "ado_project": "My Project",
            "ado_pat": ADO_PAT,
        }
        self.root = root
        self.dir = tempfile.mkdtemp()
        for name in os.listdir(PLUGINS):
            if name.endswith(".py"):
                shutil.copy(os.path.join(PLUGINS, name), self.dir)
        self.pm = PluginManager(self.dir, logging.getLogger("test.work"))
        self.pm.load_all()
        self.ctx = SourceContext(
            secrets=self.secrets.get, plugins=self.pm, data_dir=self.dir
        )

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def fetch(self, kind, options=None):
        src = {"id": "s", "kind": "plugin", "plugin": kind, "options": options or {}}
        return run(run_source(src, self.ctx))

    def fetch_error(self, kind, options=None):
        # call the plugin directly: no central redaction, so the plugin's own
        # message must already be token-free
        mod = self.pm.get(kind)
        with self.assertRaises(SourceError) as cm:
            run(mod.fetch(options or {}, self.ctx))
        msg = str(cm.exception)
        for secret in (JIRA_TOKEN, ADO_PAT):
            self.assertNotIn(secret, msg)
        return msg

    def action(self, kind, name, args, options=None):
        fn = self.pm.get(kind).ACTIONS[name]
        return run(fn(options or {}, args, self.ctx))

    def action_error(self, kind, name, args):
        with self.assertRaises(SourceError) as cm:
            self.action(kind, name, args)
        msg = str(cm.exception)
        for secret in (JIRA_TOKEN, ADO_PAT):
            self.assertNotIn(secret, msg)
        return msg


class LoadTest(_Base):
    def test_all_work_plugins_load(self):
        self.assertEqual(
            sorted((e["kind"], e["error"]) for e in self.pm.list()),
            [
                ("ado-pipelines", None),
                ("ado-workitems", None),
                ("claude-sessions", None),
                ("jira-search", None),
                ("m365-unread", None),
            ],
        )


class JiraTest(_Base):
    def test_default_search_maps_issues(self):
        out = self.fetch("jira-search")
        jira = self.root + "/jira"
        self.assertEqual(
            out,
            [
                {
                    "key": "OPS-12",
                    "title": "Fix the thing",
                    "status": "In Progress",
                    "assignee": "Guy Hitchell",
                    "url": jira + "/browse/OPS-12",
                    "priority": "High",
                    "category": "indeterminate",
                    "category_name": "In Progress",
                    "updated": "2026-12-06T10:15:30.123-05:00",
                },
                {
                    "key": "OPS-7",
                    "title": "Unassigned, no priority",
                    "status": "To Do",
                    "assignee": None,
                    "url": jira + "/browse/OPS-7",
                    "priority": None,
                    "category": None,
                    "category_name": None,
                    "updated": None,
                },
            ],
        )
        (req,) = self.server.requests
        self.assertEqual(req["method"], "GET")
        self.assertEqual(req["path"], "/jira/rest/api/3/search/jql")
        self.assertEqual(
            req["query"],
            {
                "jql": DEFAULT_JQL,
                "fields": "summary,status,assignee,priority,updated",
                "maxResults": "20",
            },
        )
        self.assertEqual(req["auth"], basic("me@example.com", JIRA_TOKEN))

    def test_total_option_wraps_items_with_the_full_count(self):
        out = self.fetch("jira-search", {"total": True, "jql": "project = OPS"})
        self.assertEqual(out["total"], 74)
        self.assertEqual([i["key"] for i in out["items"]], ["OPS-12", "OPS-7"])
        count = [r for r in self.server.requests if r["method"] == "POST"]
        self.assertEqual(len(count), 1)
        self.assertEqual(count[0]["path"], "/jira/rest/api/3/search/approximate-count")
        self.assertEqual(count[0]["body"], {"jql": "project = OPS"})
        self.assertEqual(count[0]["auth"], basic("me@example.com", JIRA_TOKEN))

    def test_options_override_jql_max_and_add_fields(self):
        out = self.fetch(
            "jira-search", {"jql": "project = OPS", "max": 5, "fields": "labels"}
        )
        (req,) = self.server.requests
        self.assertEqual(req["query"]["jql"], "project = OPS")
        self.assertEqual(req["query"]["maxResults"], "5")
        self.assertEqual(
            req["query"]["fields"], "summary,status,assignee,priority,updated,labels"
        )
        self.assertEqual(out[0]["fields"], {"labels": ["infra"]})
        self.assertEqual(out[1]["fields"], {"labels": None})

    def test_iso_offset_gets_a_colon(self):
        iso = self.pm.get("jira-search").iso_offset
        cases = [
            ("2026-12-06T10:15:30.123-0500", "2026-12-06T10:15:30.123-05:00"),
            ("2026-12-06T10:15:30.123+0530", "2026-12-06T10:15:30.123+05:30"),
            ("2026-12-06T10:15:30+0000", "2026-12-06T10:15:30+00:00"),
            ("2026-12-06T10:15:30.123-05:00", "2026-12-06T10:15:30.123-05:00"),
            ("2026-12-06T10:15:30.123Z", "2026-12-06T10:15:30.123Z"),
            ("garbage", "garbage"),
            ("", None),
            (None, None),
            (1733500000, None),
        ]
        for raw, want in cases:
            self.assertEqual(iso(raw), want, raw)

    def test_bad_max(self):
        msg = self.fetch_error("jira-search", {"max": "lots"})
        self.assertIn("max", msg)

    def test_missing_secret_names_it(self):
        del self.secrets["jira_token"]
        msg = self.fetch_error("jira-search")
        self.assertIn("jira_token", msg)
        self.assertEqual(self.server.requests, [])

    def test_http_error_is_clear_and_token_free(self):
        self.server.mode = "401"
        msg = self.fetch_error("jira-search")
        self.assertIn("jira", msg.lower())
        self.assertIn("HTTP 401", msg)


class JiraTransitionsTest(_Base):
    def test_transitions_lists_id_name_and_target(self):
        out = self.action("jira-search", "transitions", {"key": "OPS-12"})
        self.assertEqual(
            out,
            [
                {"id": "21", "name": "In Progress", "to": "In Progress"},
                {"id": "31", "name": "Done", "to": "Done"},
                {"id": "41", "name": "Odd one, no target", "to": None},
            ],
        )
        (req,) = self.server.requests
        self.assertEqual(req["method"], "GET")
        self.assertEqual(req["path"], "/jira/rest/api/3/issue/OPS-12/transitions")
        self.assertEqual(req["auth"], basic("me@example.com", JIRA_TOKEN))

    def test_transition_posts_the_id_and_takes_204(self):
        out = self.action("jira-search", "transition", {"key": "OPS-12", "id": "21"})
        self.assertEqual(out, {"key": "OPS-12", "id": "21"})
        (req,) = self.server.requests
        self.assertEqual(req["method"], "POST")
        self.assertEqual(req["path"], "/jira/rest/api/3/issue/OPS-12/transitions")
        self.assertEqual(req["body"], {"transition": {"id": "21"}})
        self.assertEqual(req["auth"], basic("me@example.com", JIRA_TOKEN))

    def test_transition_accepts_an_int_id(self):
        out = self.action("jira-search", "transition", {"key": "OPS-12", "id": 31})
        self.assertEqual(out, {"key": "OPS-12", "id": "31"})
        self.assertEqual(self.server.requests[0]["body"], {"transition": {"id": "31"}})

    def test_bad_key(self):
        bad = ({}, {"key": "ops-12"}, {"key": "OPS-12/../x"}, {"key": 12})
        bad += ({"key": "OPS-12\n"}, {"key": "OPS-\u0661\u0662"})
        for args in bad:
            for name in ("transitions", "transition"):
                msg = self.action_error("jira-search", name, dict(args, id="21"))
                self.assertIn("bad issue key", msg)
        self.assertEqual(self.server.requests, [])

    def test_bad_id(self):
        for tid in (
            None,
            "",
            "21; drop",
            "abc",
            True,
            2.5,
            "21\n",
            "\u0662\u0661",
            "\u00b2",
        ):
            msg = self.action_error(
                "jira-search", "transition", {"key": "OPS-12", "id": tid}
            )
            self.assertIn("bad transition id", msg)
        self.assertEqual(self.server.requests, [])

    def test_http_errors_are_clear_and_token_free(self):
        self.server.mode = "401"
        msg = self.action_error("jira-search", "transitions", {"key": "OPS-12"})
        self.assertIn("jira transitions", msg)
        self.assertIn("HTTP 401", msg)
        msg = self.action_error(
            "jira-search", "transition", {"key": "OPS-12", "id": "21"}
        )
        self.assertIn("jira transition", msg)
        self.assertIn("HTTP 401", msg)

    def test_missing_secret_names_it(self):
        del self.secrets["jira_token"]
        msg = self.action_error("jira-search", "transitions", {"key": "OPS-12"})
        self.assertIn("jira_token", msg)


class AdoWorkItemsTest(_Base):
    def test_default_wiql_then_batch_get_keeps_wiql_order(self):
        out = self.fetch("ado-workitems")
        org = self.root + "/org"
        self.assertEqual(
            out,
            [
                {
                    "id": 9,
                    "title": "Epic thing",
                    "state": "New",
                    "type": "Epic",
                    "url": org + "/Other%20Proj/_workitems/edit/9",
                },
                {
                    "id": 5,
                    "title": "Login page",
                    "state": "Active",
                    "type": "Bug",
                    "url": org + "/My%20Project/_workitems/edit/5",
                },
            ],
        )
        wiql, items = self.server.requests
        self.assertEqual(wiql["method"], "POST")
        self.assertEqual(wiql["path"], "/org/My%20Project/_apis/wit/wiql")
        self.assertEqual(wiql["query"], {"api-version": "7.0", "$top": "20"})
        self.assertEqual(wiql["body"], {"query": DEFAULT_WIQL})
        self.assertEqual(wiql["auth"], basic("", ADO_PAT))
        self.assertEqual(items["method"], "GET")
        self.assertEqual(items["path"], "/org/_apis/wit/workitems")
        self.assertEqual(
            items["query"],
            {
                "ids": "9,5",
                "fields": "System.Title,System.State,System.WorkItemType,"
                "System.TeamProject",
                "api-version": "7.0",
            },
        )
        self.assertEqual(items["auth"], basic("", ADO_PAT))

    def test_options_override_project_wiql_and_max(self):
        self.fetch(
            "ado-workitems",
            {"project": "Other", "wiql": "SELECT [System.Id] FROM WorkItems", "max": 1},
        )
        wiql, items = self.server.requests
        self.assertEqual(wiql["path"], "/org/Other/_apis/wit/wiql")
        self.assertEqual(wiql["query"]["$top"], "1")
        self.assertEqual(wiql["body"], {"query": "SELECT [System.Id] FROM WorkItems"})
        # $top is a server-side hint; the plugin also trims to max itself
        self.assertEqual(items["query"]["ids"], "9")

    def test_link_uses_each_items_own_project(self):
        # Regression (first real run): the default WIQL isn't scoped to a project,
        # so items from other projects came back with links into ado_project.
        out = self.fetch("ado-workitems")
        org = self.root + "/org"
        self.assertEqual(out[0]["url"], org + "/Other%20Proj/_workitems/edit/9")
        self.assertEqual(out[1]["url"], org + "/My%20Project/_workitems/edit/5")

    def test_link_falls_back_to_the_query_project(self):
        del ADO_ITEMS[5]["System.TeamProject"]
        try:
            out = self.fetch("ado-workitems")
        finally:
            ADO_ITEMS[5]["System.TeamProject"] = "My Project"
        self.assertEqual(
            out[1]["url"], self.root + "/org/My%20Project/_workitems/edit/5"
        )

    def test_no_matches_skips_second_call(self):
        self.server.mode = "empty"
        self.assertEqual(self.fetch("ado-workitems"), [])
        self.assertEqual(len(self.server.requests), 1)

    def test_missing_secret_names_it(self):
        del self.secrets["ado_pat"]
        self.assertIn("ado_pat", self.fetch_error("ado-workitems"))


class AdoPipelinesTest(_Base):
    def test_latest_builds(self):
        out = self.fetch("ado-pipelines")
        self.assertEqual(
            out,
            [
                {
                    "id": 301,
                    "pipeline": "web-ci",
                    "result": "succeeded",
                    "status": "completed",
                    "branch": "main",
                    "finished": "2026-12-03T10:00:00.123Z",
                    "url": "https://dev.azure.com/org/proj/_build/results?buildId=301",
                    "state": "succeeded",
                    "when": "2026-12-03T10:00:00.123Z",
                    "reason": "individualCI",
                    "who": {
                        "name": "Guy Hitchell",
                        "image": "https://dev.azure.com/org/_apis/GraphProfile/MemberAvatars/aad.Z3V5",
                    },
                },
                {
                    "id": 302,
                    "pipeline": "api-ci",
                    "result": None,
                    "status": "inProgress",
                    "branch": "refs/pull/17/merge",
                    "finished": None,
                    "url": "https://dev.azure.com/org/proj/_build/results?buildId=302",
                    "state": "inProgress",
                    "when": "2026-12-03T11:00:30.1234567Z",
                    "reason": "schedule",
                    "who": {"name": "Scheduled", "initials": "\u23f1"},
                },
            ],
        )
        (req,) = self.server.requests
        self.assertEqual(req["path"], "/org/My%20Project/_apis/build/builds")
        self.assertEqual(req["query"], {"$top": "10", "api-version": "7.0"})
        self.assertEqual(req["auth"], basic("", ADO_PAT))

    def test_who_and_when_fallbacks(self):
        from copy import deepcopy

        b = deepcopy(ADO_BUILDS["value"][1])
        # a service-identity build that is not scheduled; queued, not started
        b.update(reason="manual", startTime=None)
        ADO_BUILDS["value"].append(b)
        try:
            out = self.fetch("ado-pipelines")[-1]
        finally:
            ADO_BUILDS["value"].pop()
        self.assertEqual(out["who"], {"name": "Azure DevOps", "initials": "\u2699"})
        self.assertEqual(out["when"], "2026-12-03T11:00:00.1234567Z")

    def test_options_override_project_and_max(self):
        self.fetch("ado-pipelines", {"project": "P2", "max": 3})
        (req,) = self.server.requests
        self.assertEqual(req["path"], "/org/P2/_apis/build/builds")
        self.assertEqual(req["query"]["$top"], "3")

    def test_html_sign_in_page_explains_bad_pat(self):
        self.server.mode = "203"
        msg = self.fetch_error("ado-pipelines")
        self.assertIn("PAT", msg)

    def test_missing_project(self):
        del self.secrets["ado_project"]
        self.assertIn("ado_project", self.fetch_error("ado-pipelines"))


class AdoFailureTest(_Base):
    def setUp(self):
        super().setUp()
        # _Base loads a fresh copy of each plugin per test, so the timeline cache
        # starts empty; clear it anyway in case that ever changes.
        self.pm.get("ado-pipelines")._cache.clear()
        from copy import deepcopy

        b = deepcopy(ADO_BUILDS["value"][0])
        b.update(id=303, result="failed")
        b["_links"]["timeline"] = {
            "href": self.root
            + "/org/proj-guid/_apis/build/builds/303/Timeline/timeline"
        }
        ADO_BUILDS["value"].append(b)
        self.addCleanup(ADO_BUILDS["value"].pop)

    def timeline_requests(self):
        return [r for r in self.server.requests if r["path"].endswith("/timeline")]

    def test_timeline_on_another_host_gets_no_pat(self):
        # The timeline URL comes from ADO's response; the PAT only goes to the org's host.
        ADO_BUILDS["value"][-1]["_links"]["timeline"][
            "href"
        ] = "http://elsewhere.invalid/timeline"
        out = self.fetch("ado-pipelines")
        self.assertIn("not on the ADO host", out[2]["failure"]["text"])
        self.assertEqual(self.timeline_requests(), [])

    def test_failed_build_gets_failure_from_its_timeline(self):
        out = self.fetch("ado-pipelines")
        self.assertNotIn("failure", out[0])  # succeeded
        self.assertNotIn("failure", out[1])  # in progress
        cut = "x" * 300 + "\u2026"
        self.assertEqual(
            out[2]["failure"],
            {
                "stage": "Build",
                "tasks": [
                    {"name": "Run tests", "messages": ["3 tests failed", cut]},
                    {"name": "Publish", "messages": []},
                ],
                "text": "- **Run tests**: 3 tests failed\n- **Publish**",
            },
        )
        (req,) = self.timeline_requests()
        self.assertEqual(req["auth"], basic("", ADO_PAT))

    def test_partially_succeeded_counts_too(self):
        ADO_BUILDS["value"][-1]["result"] = "partiallySucceeded"
        out = self.fetch("ado-pipelines")
        self.assertEqual(out[2]["failure"]["stage"], "Build")

    def test_stage_falls_back_to_job_then_none(self):
        stage = ADO_TIMELINE["records"].pop(0)
        self.addCleanup(ADO_TIMELINE["records"].insert, 0, stage)
        self.assertEqual(self.fetch("ado-pipelines")[2]["failure"]["stage"], "Linux")

    def test_no_failed_tasks(self):
        saved = ADO_TIMELINE["records"]
        ADO_TIMELINE["records"] = [{"type": "Job", "name": "J", "result": "failed"}]
        self.addCleanup(ADO_TIMELINE.__setitem__, "records", saved)
        failure = self.fetch("ado-pipelines")[2]["failure"]
        self.assertEqual(
            failure,
            {"stage": "J", "tasks": [], "text": "(no failed tasks reported)"},
        )

    def test_at_most_five_tasks(self):
        saved = ADO_TIMELINE["records"]
        ADO_TIMELINE["records"] = [
            {"type": "Task", "name": "t%d" % i, "result": "failed"} for i in range(8)
        ]
        self.addCleanup(ADO_TIMELINE.__setitem__, "records", saved)
        failure = self.fetch("ado-pipelines")[2]["failure"]
        self.assertEqual(
            [t["name"] for t in failure["tasks"]], ["t0", "t1", "t2", "t3", "t4"]
        )
        self.assertIsNone(failure["stage"])

    def test_second_fetch_uses_the_cache(self):
        first = self.fetch("ado-pipelines")
        second = self.fetch("ado-pipelines")
        self.assertEqual(first[2]["failure"], second[2]["failure"])
        self.assertEqual(len(self.timeline_requests()), 1)

    def test_timeline_error_is_reported_and_retried(self):
        self.server.mode = "timeline500"
        failure = self.fetch("ado-pipelines")[2]["failure"]
        self.assertEqual(failure["stage"], None)
        self.assertEqual(failure["tasks"], [])
        self.assertTrue(failure["text"].startswith("(details unavailable: HTTP 500"))
        self.assertNotIn(ADO_PAT, failure["text"])
        self.server.mode = "ok"
        self.assertEqual(self.fetch("ado-pipelines")[2]["failure"]["stage"], "Build")
        self.assertEqual(len(self.timeline_requests()), 2)

    def test_retried_build_with_a_new_finish_time_is_refetched(self):
        # A retried build keeps its id; the cache is keyed on (id, finishTime).
        self.fetch("ado-pipelines")
        self.fetch("ado-pipelines")
        self.assertEqual(len(self.timeline_requests()), 1)
        ADO_BUILDS["value"][-1]["finishTime"] = "2026-12-04T09:00:00Z"
        self.fetch("ado-pipelines")
        self.assertEqual(len(self.timeline_requests()), 2)

    def test_timeline_with_another_scheme_on_the_same_host_gets_no_pat(self):
        mod = self.pm.get("ado-pipelines")
        host = self.root.split("://", 1)[1]
        build = {
            "id": 9,
            "finishTime": "t",
            "_links": {"timeline": {"href": "http://%s/org/timeline" % host}},
        }
        out = run(mod._failure_of(build, {}, self.ctx, "https://%s/org" % host))
        self.assertIn("not on the ADO host", out["text"])
        self.assertEqual(self.timeline_requests(), [])

    def test_failures_are_fetched_concurrently(self):
        from copy import deepcopy

        b = deepcopy(ADO_BUILDS["value"][-1])
        b["id"] = 304
        ADO_BUILDS["value"].append(b)
        self.addCleanup(ADO_BUILDS["value"].pop)
        mod = self.pm.get("ado-pipelines")
        active = {"now": 0, "peak": 0}
        real = mod._failure_of

        async def tracked(*a):
            active["now"] += 1
            active["peak"] = max(active["peak"], active["now"])
            await asyncio.sleep(0.05)
            try:
                return await real(*a)
            finally:
                active["now"] -= 1

        mod._failure_of = tracked
        out = self.fetch("ado-pipelines")
        self.assertEqual(active["peak"], 2)
        self.assertEqual(out[2]["failure"], out[3]["failure"])

    def test_cache_is_capped(self):
        mod = self.pm.get("ado-pipelines")
        for i in range(mod.CACHE_SIZE):
            mod._cache[(-i - 1, None)] = {"stage": "old"}
        self.fetch("ado-pipelines")
        self.assertEqual(len(mod._cache), mod.CACHE_SIZE)
        self.assertNotIn((-1, None), mod._cache)  # the oldest went
        finished = ADO_BUILDS["value"][-1]["finishTime"]
        self.assertIn((303, finished), mod._cache)

    def test_failed_build_without_timeline_link_has_no_failure(self):
        del ADO_BUILDS["value"][-1]["_links"]["timeline"]
        out = self.fetch("ado-pipelines")
        self.assertNotIn("failure", out[2])
        self.assertEqual(self.timeline_requests(), [])


class ExampleConfigTest(unittest.TestCase):
    def setUp(self):
        self.store = Store(EXAMPLE)

    def test_config_loads_cleanly(self):
        self.assertEqual(self.store.problems(), [])
        raw = self.store.raw_settings()
        self.assertEqual(raw["node"], {"role": "satellite", "name": "libre"})
        self.assertEqual(settings_warnings(raw), [])

    def test_sources_use_the_plugins_and_hold_no_secrets(self):
        sources = self.store.all()["sources"]
        self.assertEqual(
            sorted((s["id"], s["plugin"]) for s in sources.values()),
            [
                ("ado-builds", "ado-pipelines"),
                ("ado-items", "ado-workitems"),
                ("calendar", "m365-unread"),
                ("jira-mine", "jira-search"),
                ("m365", "m365-unread"),
            ],
        )
        for s in sources.values():
            self.assertEqual(validate("sources", s), [])
        self.assertFalse(
            os.path.exists(os.path.join(EXAMPLE, "config", "secrets.json"))
        )


if __name__ == "__main__":
    unittest.main()
