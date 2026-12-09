"""The ``m365-unread`` plugin (Outlook focused unread, Teams unread chats) against
local stubs of Microsoft Graph and the Entra ID token endpoint.

It reuses the o365 CLI's sign-in: ``tokens.json`` (access/refresh token,
``_saved_at``, ``expires_in``, ``scope``) and ``config`` (``[auth] client_id,
tenant``), refreshing and writing the token file back when it expires.
"""

import asyncio
import datetime as dt
import json
import logging
import os
import shutil
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app.plugins import PluginManager
from app.sources import SourceContext, SourceError, run_source

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLUGINS = os.path.join(REPO, "examples", "satellite-work", "plugins")

OLD_ACCESS = "access-OLD-aaaa"
NEW_ACCESS = "access-NEW-bbbb"
OLD_REFRESH = "refresh-OLD-cccc"
NEW_REFRESH = "refresh-NEW-dddd"
ME = "user-me"
ORG_TENANT = "0f6d1c2b-3a4e-4b5c-8d9e-112233445566"  # GET /organization's id
GUID_TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"  # a GUID [auth] tenant
CHAT_ID = "19:3f2a_b7c1-9d@unq.gbl.spaces"
GROUP_ID = "19:meeting_NzY0ZTk-x_y@thread.v2"
MAIL_ID = "AAMkAGI2T-x_yAAA="

MESSAGES = [
    {
        "id": "m1",
        "subject": "Quarterly numbers",
        "bodyPreview": "Hi Shaun, attached are the numbers " + "x" * 400,
        "receivedDateTime": "2026-12-04T15:00:00Z",
        "webLink": "https://outlook.office365.com/owa/?ItemID=m1",
        "from": {
            "emailAddress": {"name": "Ada Lovelace", "address": "ada@example.com"}
        },
    },
    {
        "id": "m2",
        "subject": "",
        "bodyPreview": "",
        "receivedDateTime": "2026-12-04T14:00:00Z",
        "webLink": "https://outlook.office365.com/owa/?ItemID=m2",
        "from": None,
    },
]


def member(uid, name):
    return {"userId": uid, "displayName": name, "email": uid + "@example.com"}


def chat(cid, read, last, sender, members, topic=None, hidden=False, kind="message"):
    return {
        "id": cid,
        "topic": topic,
        "chatType": "group" if topic else "oneOnOne",
        "webUrl": "https://teams.microsoft.com/l/chat/" + cid,
        "viewpoint": {"isHidden": hidden, "lastMessageReadDateTime": read},
        "members": members,
        "lastMessagePreview": {
            "createdDateTime": last,
            "messageType": kind,
            "isDeleted": False,
            "from": {"user": {"id": sender}} if sender else None,
            "body": {
                "contentType": "html",
                "content": "<p>Can you <b>look</b> at &amp; this?</p>",
            },
        },
    }


CHATS = [
    # unread 1:1: the chat is named after the other person
    chat(
        "c1",
        "2026-12-04T10:00:00Z",
        "2026-12-04T12:00:00Z",
        "user-ada",
        [member(ME, "Me"), member("user-ada", "Ada Lovelace")],
    ),
    # read
    chat(
        "c2",
        "2026-12-04T13:00:00Z",
        "2026-12-04T12:30:00Z",
        "user-bob",
        [member(ME, "Me"), member("user-bob", "Bob")],
    ),
    # unread group with a topic
    chat(
        "c3",
        None,
        "2026-12-04T11:00:00Z",
        "user-bob",
        [member(ME, "Me"), member("user-bob", "Bob"), member("user-cy", "Cy")],
        topic="Release crew",
    ),
    # my own last message never counts as unread
    chat(
        "c4",
        "2026-12-01T00:00:00Z",
        "2026-12-04T09:00:00Z",
        ME,
        [member(ME, "Me"), member("user-dee", "Dee")],
    ),
    # hidden chats and system events don't count
    chat(
        "c5",
        None,
        "2026-12-04T08:00:00Z",
        "user-ed",
        [member(ME, "Me"), member("user-ed", "Ed")],
        hidden=True,
    ),
    chat(
        "c6",
        None,
        "2026-12-04T07:00:00Z",
        None,
        [member(ME, "Me"), member("user-fay", "Fay")],
        kind="systemEventMessage",
    ),
]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        req = {
            "method": "GET",
            "path": u.path,
            "query": dict(urllib.parse.parse_qsl(u.query)),
            "auth": self.headers.get("Authorization"),
            "consistency": self.headers.get("ConsistencyLevel"),
            "prefer": self.headers.get("Prefer"),
        }
        self.server.requests.append(req)
        if req["auth"] != "Bearer " + self.server.valid_access:
            return self._send(401, {"error": {"code": "InvalidAuthenticationToken"}})
        if u.path == "/graph/v1.0/me":
            return self._send(200, {"id": ME, "displayName": "Me"})
        if u.path == "/graph/v1.0/me/mailFolders/inbox/messages":
            top = int(req["query"].get("$top", "10"))
            return self._send(200, {"@odata.count": 1048, "value": MESSAGES[:top]})
        if u.path == "/graph/v1.0/me/chats":
            return self._send(200, {"value": self.server.chats})
        if u.path == "/graph/v1.0/organization":
            return self._send(200, {"value": [{"id": ORG_TENANT}]})
        if u.path == "/graph/v1.0/me/calendarView":
            return self._calendar(req["query"])
        self._send(404, {"error": {"code": "NotFound"}})

    def _calendar(self, q):
        """calendarView like Graph: the events overlapping [startDateTime, endDateTime)
        (times read as UTC), paged by ``$top`` (capped at ``page_size``) and ``$skip``
        with an absolute ``@odata.nextLink``."""
        lo, hi = _utc(q["startDateTime"]), _utc(q["endDateTime"])
        events = [
            e
            for e in self.server.events
            if not self.server.filter
            or (_utc(e["start"]["dateTime"]) < hi and _utc(e["end"]["dateTime"]) > lo)
        ]
        skip = int(q.get("$skip", "0"))
        size = min(int(q.get("$top", "10")), self.server.page_size)
        body = {"value": events[skip : skip + size]}
        if skip + size < len(events):
            host = self.server.next_host or (
                "http://127.0.0.1:%d" % self.server.server_address[1]
            )
            body["@odata.nextLink"] = (
                host
                + "/graph/v1.0/me/calendarView?"
                + urllib.parse.urlencode(dict(q, **{"$skip": str(skip + size)}))
            )
        self._send(200, body)

    def _graph_write(self, method):
        """A Graph write (mark-read): recorded raw (the path as sent, still encoded)."""
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode()
        self.server.requests.append(
            {
                "method": method,
                "path": self.path,
                "body": json.loads(raw) if raw else None,
                "auth": self.headers.get("Authorization"),
                "ctype": self.headers.get("Content-Type"),
            }
        )
        if self.headers.get("Authorization") != "Bearer " + self.server.valid_access:
            return self._send(401, {"error": {"code": "InvalidAuthenticationToken"}})
        if self.server.mode == "write-fails":
            return self._send(403, {"error": {"code": "Forbidden", "message": "no"}})
        if self.server.mode == "write-json":
            return self._send(200, {"id": "x", "isRead": True})
        self.send_response(204)
        self.end_headers()

    def do_PATCH(self):
        self._graph_write("PATCH")

    def do_POST(self):
        if self.path.startswith("/graph/"):
            return self._graph_write("POST")
        n = int(self.headers.get("Content-Length") or 0)
        form = dict(urllib.parse.parse_qsl(self.rfile.read(n).decode()))
        self.server.requests.append({"method": "POST", "path": self.path, "form": form})
        if self.path != "/login/tenant-1/oauth2/v2.0/token":
            return self._send(404, {})
        if (
            self.server.mode == "refresh-fails"
            or form.get("refresh_token") != OLD_REFRESH
        ):
            return self._send(
                400, {"error": "invalid_grant", "error_description": "AADSTS70000"}
            )
        self.server.valid_access = NEW_ACCESS
        self._send(
            200,
            {
                "token_type": "Bearer",
                "scope": "Mail.Read Chat.Read",
                "expires_in": 3600,
                "access_token": NEW_ACCESS,
                "refresh_token": NEW_REFRESH,
            },
        )


def _utc(s):
    """A Graph or query time ("2026-12-08T05:00:00Z", "2026-12-08T14:30:00.0000000")
    as an aware UTC datetime."""
    return dt.datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(
        tzinfo=dt.timezone.utc
    )


EST = dt.timezone(dt.timedelta(hours=-5))
NOW = dt.datetime(2026, 12, 8, 10, 0, tzinfo=EST)  # Tue 8 Dec 2026, 10:00 at -05:00


def event(
    eid,
    start,
    end,
    all_day=False,
    cancelled=False,
    response="accepted",
    join=None,
    location="",
    body=None,
):
    """A calendarView event; ``start``/``end`` are UTC (Graph's, with the Prefer header).
    Its body is "SECRET …" unless given: it must only reach ``notes``, and only with
    previews on."""
    return {
        "id": eid,
        "subject": "Subject " + eid,
        "start": {"dateTime": start + ".0000000", "timeZone": "UTC"},
        "end": {"dateTime": end + ".0000000", "timeZone": "UTC"},
        "isAllDay": all_day,
        "isCancelled": cancelled,
        "responseStatus": {"response": response, "time": "0001-01-01T00:00:00Z"},
        "location": {"displayName": location},
        "isOnlineMeeting": bool(join),
        "onlineMeeting": {"joinUrl": join} if join else None,
        "webLink": "https://outlook.office365.com/owa/?itemid=" + eid,
        "organizer": {
            "emailAddress": {"name": "Ada Lovelace", "address": "ada@example.com"}
        },
        "showAs": "busy",
        "body": body or {"contentType": "html", "content": "<p>SECRET body</p>"},
        "bodyPreview": "SECRET preview",
        "attendees": ATTENDEES,
    }


def attendee(name, address, kind, response):
    return {
        "type": kind,
        "status": {"response": response, "time": "0001-01-01T00:00:00Z"},
        "emailAddress": {"name": name, "address": address},
    }


ATTENDEES = [
    attendee("Zed Optional", "zed@example.com", "optional", "tentativelyAccepted"),
    attendee("Ada Lovelace", "ADA@example.com", "required", "organizer"),  # organizer
    attendee("Room 1", "room1@example.com", "resource", "accepted"),
    attendee("rosalind Franklin", "rosalind@example.com", "required", "accepted"),
    attendee("Bob Builder", "bob@example.com", "required", "notResponded"),
    attendee("", "nameless@example.com", "required", "declined"),
]
# An Outlook invite: HTML whitespace, entities, <br>, empty paragraphs and the Teams join
# block (after a line of underscores), which is cut off.
NOTES_HTML = (
    "<html><head><style>p {color: red}</style></head><body>\n"
    "<div>Agenda:</div>\n<div>1. Q4 numbers &amp; risks</div>\n"
    "<div>2.   Hiring</div><div><br></div><div><br></div><div><br></div>\n"
    "<p>Bring&nbsp;the deck.<br>Thanks</p>\n"
    "<div>________________________________________________________________________________</div>"
    "<div>Microsoft Teams meeting</div><div>Join on your computer</div></body></html>"
)


JOIN = "https://teams.microsoft.com/l/meetup-join/e-later"
EVENTS = [
    # Mon 7 Dec 23:30 to Tue 00:30 local: crosses midnight, ended
    event("e-midnight", "2026-12-08T04:30:00", "2026-12-08T05:30:00"),
    # all day Tue 8 Dec (all-day events are floating midnights)
    event("e-allday", "2026-12-08T00:00:00", "2026-12-09T00:00:00", all_day=True),
    event("e-early", "2026-12-08T13:00:00", "2026-12-08T13:30:00"),  # 08:00, ended
    event(
        "e-now",
        "2026-12-08T14:30:00",
        "2026-12-08T15:30:00",
        location="Room 1",
        body={"contentType": "html", "content": NOTES_HTML},
    ),
    event("e-later", "2026-12-08T19:00:00", "2026-12-08T20:00:00", join=JOIN),
    event("e-cancel", "2026-12-08T21:00:00", "2026-12-08T21:30:00", cancelled=True),
    event(
        "e-declined", "2026-12-08T22:00:00", "2026-12-08T22:30:00", response="declined"
    ),
    event("e-wed", "2026-12-09T14:00:00", "2026-12-09T15:00:00"),  # Wed 09:00
    event("e-sun", "2026-12-13T15:00:00", "2026-12-13T16:00:00"),  # Sun 10:00
    event("e-nextmon", "2026-12-14T05:00:00", "2026-12-14T06:00:00"),  # Mon 00:00
    event("e-dec31", "2026-12-31T22:00:00", "2027-01-01T04:00:00"),  # Thu 17:00-23:00
    event("e-jan1", "2027-01-01T05:00:00", "2027-01-01T06:00:00"),  # Fri 1 Jan 00:00
]


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


class M365Test(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.server.requests = []
        self.server.mode = "ok"
        self.server.valid_access = OLD_ACCESS
        self.server.chats = CHATS
        self.server.events = EVENTS
        self.server.filter = True
        self.server.page_size = 100
        self.server.next_host = None
        threading.Thread(
            target=self.server.serve_forever, args=(0.05,), daemon=True
        ).start()
        root = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.dir = tempfile.mkdtemp()
        shutil.copy(os.path.join(PLUGINS, "m365.py"), self.dir)
        self.pm = PluginManager(self.dir, logging.getLogger("test.m365"))
        self.pm.load_all()
        self.ctx = SourceContext(plugins=self.pm, data_dir=self.dir)
        self.token_file = os.path.join(self.dir, "tokens.json")
        self.config_file = os.path.join(self.dir, "config")
        with open(self.config_file, "w") as f:
            f.write("[auth]\nclient_id = client-1\ntenant = tenant-1\n")
        self.write_tokens(saved_at=time.time())
        self.base = {
            "token_file": self.token_file,
            "config_file": self.config_file,
            "graph_url": root + "/graph",
            "login_url": root + "/login",
        }

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def write_tokens(self, saved_at, access=OLD_ACCESS):
        with open(self.token_file, "w") as f:
            json.dump(
                {
                    "token_type": "Bearer",
                    "scope": "Mail.Read Chat.Read",
                    "expires_in": 3600,
                    "access_token": access,
                    "refresh_token": OLD_REFRESH,
                    "_saved_at": saved_at,
                },
                f,
            )

    def fetch(self, **options):
        src = {
            "id": "s",
            "kind": "plugin",
            "plugin": "m365-unread",
            "options": dict(self.base, **options),
        }
        return run(run_source(src, self.ctx))

    def fetch_error(self, **options):
        with self.assertRaises(SourceError) as cm:
            self.fetch(**options)
        return str(cm.exception)

    def graph_gets(self):
        return [r for r in self.server.requests if r["method"] == "GET"]

    def test_mail_counts_focused_unread_with_items(self):
        out = self.fetch(what="mail", max=5)
        self.assertEqual(out["count"], 1048)
        self.assertEqual(out["value"], 1048)
        self.assertEqual(out["label"], "unread")
        first, second = out["items"]
        self.assertEqual(first["from"], "Ada Lovelace")
        self.assertEqual(first["address"], "ada@example.com")
        self.assertEqual(first["subject"], "Quarterly numbers")
        self.assertEqual(first["at"], "2026-12-04T15:00:00Z")
        self.assertEqual(first["url"], "https://outlook.office365.com/owa/?ItemID=m1")
        self.assertLessEqual(len(first["preview"]), 200)
        self.assertTrue(first["preview"].startswith("Hi Shaun"))
        self.assertEqual(second["from"], "")
        self.assertEqual(second["subject"], "(no subject)")
        (req,) = self.graph_gets()
        q = req["query"]
        self.assertIn("isRead eq false", q["$filter"])
        self.assertIn("inferenceClassification eq 'focused'", q["$filter"])
        self.assertEqual(q["$orderby"], "receivedDateTime desc")
        self.assertEqual(q["$count"], "true")
        self.assertEqual(q["$top"], "5")
        self.assertEqual(req["consistency"], "eventual")

    def test_mail_max_zero_still_counts(self):
        out = self.fetch(what="mail", max=0)
        self.assertEqual(out["count"], 1048)
        self.assertEqual(out["items"], [])
        self.assertEqual(self.graph_gets()[0]["query"]["$top"], "1")

    def test_teams_counts_unread_chats_newest_first(self):
        out = self.fetch(what="teams", max=5)
        self.assertEqual(out["count"], 2)
        self.assertEqual(out["value"], 2)
        self.assertEqual(out["label"], "unread chats")
        a, b = out["items"]
        self.assertEqual(a["chat"], "Ada Lovelace")
        self.assertEqual(a["from"], "Ada Lovelace")
        self.assertEqual(a["preview"], "Can you look at & this?")
        self.assertEqual(a["at"], "2026-12-04T12:00:00Z")
        self.assertEqual(a["url"], "https://teams.microsoft.com/l/chat/c1")
        self.assertEqual(b["chat"], "Release crew")
        self.assertEqual(b["from"], "Bob")
        paths = [r["path"] for r in self.graph_gets()]
        self.assertEqual(paths, ["/graph/v1.0/me", "/graph/v1.0/me/chats"])
        q = self.graph_gets()[1]["query"]
        self.assertEqual(q["$expand"], "members,lastMessagePreview")
        self.assertEqual(q["$orderby"], "lastMessagePreview/createdDateTime desc")

    def test_teams_ignore_skips_chats_by_name_or_id(self):
        # Graph can't tell muted chats apart, so they are listed by hand
        out = self.fetch(what="teams", ignore=["release CREW", "c1"])
        self.assertEqual(out["count"], 0)
        out = self.fetch(what="teams", ignore=["Ada Lovelace"])
        self.assertEqual([i["chat"] for i in out["items"]], ["Release crew"])
        out = self.fetch(what="teams", ignore="Release crew")  # one name as a string
        self.assertEqual(out["count"], 1)
        self.assertIn("ignore", self.fetch_error(what="teams", ignore=3))

    def test_teams_max_limits_items_not_count(self):
        out = self.fetch(what="teams", max=1)
        self.assertEqual(out["count"], 2)
        self.assertEqual(len(out["items"]), 1)

    def test_expired_token_is_refreshed_and_written_back(self):
        self.write_tokens(saved_at=time.time() - 7200)
        self.server.valid_access = "nobody-has-this-yet"
        out = self.fetch(what="mail")
        self.assertEqual(out["count"], 1048)
        (post,) = [r for r in self.server.requests if r["method"] == "POST"]
        self.assertEqual(post["form"]["grant_type"], "refresh_token")
        self.assertEqual(post["form"]["client_id"], "client-1")
        self.assertEqual(post["form"]["refresh_token"], OLD_REFRESH)
        self.assertIn("offline_access", post["form"]["scope"].split())
        self.assertIn("Mail.Read", post["form"]["scope"].split())
        with open(self.token_file) as f:
            saved = json.load(f)
        self.assertEqual(saved["access_token"], NEW_ACCESS)
        self.assertEqual(saved["refresh_token"], NEW_REFRESH)
        self.assertAlmostEqual(saved["_saved_at"], time.time(), delta=30)
        self.assertEqual(os.stat(self.token_file).st_mode & 0o777, 0o600)
        self.assertFalse(
            [n for n in os.listdir(self.dir) if n.startswith("tokens.json.")]
        )

    def test_a_401_refreshes_once_and_retries(self):
        self.server.valid_access = "revoked"  # looks fresh, but Graph refuses it
        out = self.fetch(what="mail")
        self.assertEqual(out["count"], 1048)
        self.assertEqual(
            len([r for r in self.server.requests if r["method"] == "POST"]), 1
        )

    def test_failed_refresh_says_to_sign_in_and_leaks_no_token(self):
        self.write_tokens(saved_at=time.time() - 7200)
        self.server.mode = "refresh-fails"
        msg = self.fetch_error(what="mail")
        self.assertIn("o365 auth login", msg)
        for secret in (OLD_ACCESS, OLD_REFRESH, NEW_ACCESS, NEW_REFRESH):
            self.assertNotIn(secret, msg)

    def test_missing_token_file(self):
        os.remove(self.token_file)
        self.assertIn("o365 auth login", self.fetch_error(what="mail"))

    def test_all_returns_both_with_items(self):
        out = self.fetch(what="all", max=1)
        self.assertEqual(out["teams"]["count"], 2)
        self.assertEqual(out["mail"]["count"], 1048)
        self.assertEqual(len(out["teams"]["items"]), 1)
        self.assertEqual(out["mail"]["items"][0]["from"], "Ada Lovelace")
        self.assertEqual(out["value"], 1050)
        self.assertEqual(out["label"], "unread")

    # ------------------------------------------------ the generic `sources` shape

    def test_all_emits_one_source_per_channel_chats_first(self):
        out = self.fetch(what="all", max=5)
        teams, mail = out["sources"]
        self.assertEqual(
            {k: teams[k] for k in ("id", "label", "icon", "count")},
            {"id": "teams", "label": "Chats", "icon": "chat", "count": 2},
        )
        self.assertEqual(
            {k: mail[k] for k in ("id", "label", "icon", "count")},
            {"id": "mail", "label": "Emails", "icon": "mail", "count": 1048},
        )
        # the old keys stay, for cards written against them
        self.assertEqual(out["teams"]["count"], 2)
        self.assertEqual(out["mail"]["count"], 1048)

    def test_one_channel_emits_one_source(self):
        self.assertEqual(
            [s["id"] for s in self.fetch(what="mail")["sources"]], ["mail"]
        )
        self.assertEqual(
            [s["id"] for s in self.fetch(what="teams")["sources"]], ["teams"]
        )

    def test_chat_items_shape(self):
        (src,) = self.fetch(what="teams", max=5)["sources"]
        a, b = src["items"]
        self.assertEqual(
            a,
            {
                "id": "c1",
                "at": "2026-12-04T12:00:00Z",
                "from": "Ada Lovelace",
                # a 1:1 chat has no name of its own: the sender is the context
                "context": "",
                "kind": "oneOnOne",
                "text": "Can you look at & this?",
                "url": "https://teams.microsoft.com/l/chat/c1",
            },
        )
        self.assertEqual(b["context"], "Release crew")
        self.assertEqual(b["kind"], "group")
        self.assertEqual(b["from"], "Bob")

    def test_mail_items_shape(self):
        (src,) = self.fetch(what="mail", max=5)["sources"]
        first, second = src["items"]
        self.assertEqual(first["id"], "m1")
        self.assertEqual(first["at"], "2026-12-04T15:00:00Z")
        self.assertEqual(first["from"], "Ada Lovelace")
        self.assertEqual(first["context"], "Quarterly numbers")
        self.assertEqual(first["kind"], "email")
        self.assertEqual(first["url"], "https://outlook.office365.com/owa/?ItemID=m1")
        self.assertTrue(first["text"].startswith("Hi Shaun, attached"))
        self.assertLessEqual(len(first["text"]), 200)
        self.assertTrue(first["text"].endswith("…"))
        # missing sender and subject
        self.assertEqual(second["from"], "")
        self.assertEqual(second["context"], "(no subject)")
        self.assertEqual(second["text"], "")
        q = self.graph_gets()[0]["query"]
        self.assertIn("id", q["$select"].split(","))

    def test_chat_kinds_html_and_missing_fields(self):
        meeting = chat(
            "c7",
            None,
            "2026-12-04T13:00:00.1234567Z",
            "user-gus",
            [member(ME, "Me"), member("user-gus", "Gus")],
            topic="Sprint review",
        )
        meeting["chatType"] = "meeting"
        meeting["lastMessagePreview"]["body"]["content"] = (
            "<div><p>Notes&nbsp;are <at id='0'>Shaun</at> up</p>"
            "<script>alert(1)</script><style>p{}</style>"
            "<emoji alt='👍'></emoji><br>next&lt;line&gt;"
            '<attachment id="x"></attachment></div>'
        )
        bare = chat(
            "c8",
            None,
            "2026-12-04T06:00:00",  # no offset: Graph times are UTC
            "user-hal",
            [member(ME, "Me")],  # the sender isn't in the member list
            topic=None,
        )
        bare["chatType"] = "group"
        del bare["webUrl"]
        bare["lastMessagePreview"]["from"]["user"]["displayName"] = "Hal"
        bare["lastMessagePreview"]["body"] = None
        text_body = chat(
            "c9",
            None,
            "2026-12-04T05:00:00Z",
            "user-ivy",
            [member(ME, "Me"), member("user-ivy", "Ivy")],
        )
        text_body["chatType"] = "someFutureType"
        text_body["lastMessagePreview"]["body"] = {
            "contentType": "text",
            "content": "a <b> is   not a tag here",
        }
        self.server.chats = [meeting, bare, text_body]
        (src,) = self.fetch(what="teams", max=5)["sources"]
        m, b, t = src["items"]
        self.assertEqual(m["kind"], "meeting")
        self.assertEqual(m["context"], "Sprint review")
        self.assertEqual(m["text"], "Notes are Shaun up 👍 next<line>")
        self.assertEqual(m["at"], "2026-12-04T13:00:00.1234567Z")
        self.assertEqual(b["at"], "2026-12-04T06:00:00Z")
        self.assertEqual(b["from"], "Hal")
        self.assertEqual(b["kind"], "group")
        self.assertEqual(b["context"], "")
        self.assertEqual(b["text"], "")
        self.assertIsNone(b["url"])
        self.assertEqual(t["kind"], "chat")  # an unknown chatType: generic
        self.assertEqual(t["text"], "a <b> is not a tag here")

    def test_sources_honour_ignore_and_max(self):
        out = self.fetch(what="all", max=1, ignore=["Ada Lovelace"])
        teams, mail = out["sources"]
        self.assertEqual(teams["count"], 1)
        self.assertEqual([i["context"] for i in teams["items"]], ["Release crew"])
        self.assertEqual(mail["count"], 1048)
        self.assertEqual(len(mail["items"]), 1)
        out = self.fetch(what="all", max=0)
        self.assertEqual([s["items"] for s in out["sources"]], [[], []])
        self.assertEqual(out["sources"][0]["count"], 2)

    def test_previews_off_leaves_out_message_text(self):
        out = self.fetch(what="all", previews=False)
        for src in out["sources"]:
            for item in src["items"]:
                self.assertNotIn("text", item)
                self.assertIn("from", item)
        for item in out["teams"]["items"] + out["mail"]["items"]:
            self.assertNotIn("preview", item)
        self.assertNotIn("Can you", json.dumps(out))
        out = self.fetch(what="teams", previews="false")  # a rendered template
        self.assertNotIn("text", out["sources"][0]["items"][0])
        out = self.fetch(what="teams", previews=True)
        self.assertIn("text", out["sources"][0]["items"][0])

    def test_bad_what(self):
        msg = self.fetch_error(what="nope")
        self.assertIn("what", msg)
        self.assertIn("calendar", msg)

    # ---------------------------------------------------------- calendar

    def cal(self, now=NOW, tz=EST, **options):
        mod = self.pm.get("m365-unread")
        mod._NOW, mod._TZ = now, tz
        return self.fetch(what="calendar", **options)

    def cal_error(self, **options):
        with self.assertRaises(SourceError) as cm:
            self.cal(**options)
        return str(cm.exception)

    def cal_gets(self):
        return [r for r in self.graph_gets() if r["path"].endswith("/calendarView")]

    @staticmethod
    def ids(items):
        return [e["id"] for e in items]

    def test_calendar_day_hides_ended_meetings_by_default(self):
        out = self.cal()
        (req,) = self.cal_gets()
        q = req["query"]
        self.assertEqual(q["startDateTime"], "2026-12-08T05:00:00Z")
        self.assertEqual(q["endDateTime"], "2026-12-09T05:00:00Z")
        self.assertEqual(q["$orderby"], "start/dateTime")
        self.assertEqual(req["prefer"], 'outlook.timezone="UTC"')
        for field in (
            "subject",
            "start",
            "end",
            "isAllDay",
            "onlineMeeting",
            "webLink",
        ):
            self.assertIn(field, q["$select"].split(","))
        self.assertIn("body", q["$select"].split(","))  # the notes (previews on)
        # ended (e-midnight, e-early), cancelled and declined meetings are left out;
        # the in-progress one stays
        self.assertEqual(self.ids(out["items"]), ["e-allday", "e-now", "e-later"])
        self.assertEqual(out["count"], 3)
        self.assertEqual(out["value"], 3)
        self.assertEqual(out["label"], "meetings left today")
        self.assertEqual(out["range"], "day")
        self.assertEqual(out["today"], "2026-12-08")
        self.assertEqual(out["start"], "2026-12-08T00:00:00-05:00")
        self.assertEqual(out["end"], "2026-12-09T00:00:00-05:00")
        (day,) = out["days"]
        self.assertEqual(day["date"], "2026-12-08")
        self.assertEqual(day["label"], "Tue 8 Dec")
        self.assertEqual(day["count"], 3)
        self.assertEqual(self.ids(day["items"]), ["e-allday", "e-now", "e-later"])

    def test_calendar_event_shape(self):
        out = self.cal()
        allday, now, later = out["items"]
        self.assertEqual(
            now,
            {
                "id": "e-now",
                "subject": "Subject e-now",
                "start": "2026-12-08T09:30:00-05:00",
                "end": "2026-12-08T10:30:00-05:00",
                "all_day": False,
                "time": "09:30–10:30",
                "location": "Room 1",
                "online": False,
                "join_url": None,
                "url": "https://outlook.office365.com/owa/?itemid=e-now",
                "url_label": "Open in Outlook",
                "where": "Room 1",
                "organizer": {"name": "Ada Lovelace", "email": "ada@example.com"},
                "attendees": [
                    {
                        "name": "Bob Builder",
                        "email": "bob@example.com",
                        "type": "required",
                        "response": "none",
                    },
                    {
                        "name": "",
                        "email": "nameless@example.com",
                        "type": "required",
                        "response": "declined",
                    },
                    {
                        "name": "rosalind Franklin",
                        "email": "rosalind@example.com",
                        "type": "required",
                        "response": "accepted",
                    },
                    {
                        "name": "Zed Optional",
                        "email": "zed@example.com",
                        "type": "optional",
                        "response": "tentative",
                    },
                    {
                        "name": "Room 1",
                        "email": "room1@example.com",
                        "type": "resource",
                        "response": "accepted",
                    },
                ],
                "attendees_text": "Bob Builder (no response)\n"
                "nameless@example.com (declined)\n"
                "rosalind Franklin (accepted)\n"
                "Zed Optional (tentative, optional)\n"
                "Room 1 (resource)",
                "notes": "Agenda:\n1. Q4 numbers & risks\n2. Hiring\n\n"
                "Bring the deck.\nThanks",
                "show_as": "busy",
                "now": True,
                "state": "now",
            },
        )
        self.assertEqual(later["url_label"], "Join")
        self.assertEqual(later["where"], "online")
        self.assertEqual(later["notes"], "SECRET body")
        self.assertTrue(later["online"])
        self.assertEqual(later["join_url"], JOIN)
        self.assertEqual(later["url"], JOIN)  # the join link wins over the web link
        self.assertEqual(later["time"], "14:00–15:00")
        self.assertFalse(later["now"])
        self.assertEqual(later["state"], "upcoming")
        self.assertTrue(allday["all_day"])
        self.assertEqual(allday["time"], "all day")
        self.assertEqual(allday["start"], "2026-12-08T00:00:00-05:00")
        self.assertEqual(allday["end"], "2026-12-09T00:00:00-05:00")
        self.assertTrue(allday["now"])  # it runs all day
        self.assertNotIn("past", now)  # only with past: show

    def test_calendar_past_show_keeps_todays_ended_meetings(self):
        out = self.cal(past="show")
        self.assertEqual(
            self.ids(out["items"]),
            ["e-midnight", "e-allday", "e-early", "e-now", "e-later"],
        )
        self.assertEqual(out["label"], "meetings today")
        by = {e["id"]: e for e in out["items"]}
        self.assertTrue(by["e-early"]["past"])
        self.assertEqual(by["e-early"]["state"], "past")
        self.assertFalse(by["e-now"]["past"])
        self.assertFalse(by["e-later"]["past"])
        # a meeting across midnight names the day it ends on
        self.assertEqual(by["e-midnight"]["time"], "23:30–Tue 00:30")
        self.assertEqual(out["days"][0]["count"], 5)

    def test_calendar_declined_option_but_never_cancelled(self):
        out = self.cal(declined=True)
        self.assertIn("e-declined", self.ids(out["items"]))
        self.assertNotIn("e-cancel", self.ids(out["items"]))
        out = self.cal(declined="false")  # a rendered template
        self.assertNotIn("e-declined", self.ids(out["items"]))

    def test_calendar_week_is_monday_to_monday_with_empty_days(self):
        out = self.cal(range="week", past="show")
        q = self.cal_gets()[0]["query"]
        self.assertEqual(q["startDateTime"], "2026-12-07T05:00:00Z")
        self.assertEqual(q["endDateTime"], "2026-12-14T05:00:00Z")
        self.assertEqual(out["range"], "week")
        self.assertEqual(out["start"], "2026-12-07T00:00:00-05:00")
        self.assertEqual(out["end"], "2026-12-14T00:00:00-05:00")
        days = out["days"]
        self.assertEqual(
            [d["label"] for d in days],
            [
                "Mon 7 Dec",
                "Tue 8 Dec",
                "Wed 9 Dec",
                "Thu 10 Dec",
                "Fri 11 Dec",
                "Sat 12 Dec",
                "Sun 13 Dec",
            ],
        )
        self.assertEqual(days[0]["date"], "2026-12-07")
        # a meeting across midnight shows on both days; the flat list has it once
        self.assertEqual(self.ids(days[0]["items"]), ["e-midnight"])
        self.assertEqual(self.ids(days[1]["items"])[0], "e-midnight")
        self.assertEqual(self.ids(out["items"]).count("e-midnight"), 1)
        self.assertEqual(self.ids(days[2]["items"]), ["e-wed"])
        self.assertEqual((days[3]["count"], days[3]["items"]), (0, []))
        self.assertEqual(self.ids(days[6]["items"]), ["e-sun"])
        self.assertNotIn("e-nextmon", self.ids(out["items"]))  # next week's
        self.assertEqual(out["label"], "meetings this week")

    def test_calendar_week_hide_drops_earlier_days_meetings_but_keeps_the_days(self):
        out = self.cal(range="week")
        self.assertEqual(len(out["days"]), 7)
        self.assertEqual(out["days"][0]["items"], [])
        self.assertEqual(
            self.ids(out["items"]), ["e-allday", "e-now", "e-later", "e-wed", "e-sun"]
        )
        self.assertEqual(out["label"], "meetings left this week")

    def test_calendar_out_of_range_events_are_dropped_even_if_graph_sends_them(self):
        self.server.filter = False  # the stub returns every event
        out = self.cal(range="week", past="show")
        self.assertNotIn("e-nextmon", self.ids(out["items"]))
        self.assertNotIn("e-jan1", self.ids(out["items"]))

    def test_calendar_month_starting_mid_week(self):
        out = self.cal(range="month", past="show")
        q = self.cal_gets()[0]["query"]
        self.assertEqual(q["startDateTime"], "2026-12-01T05:00:00Z")
        self.assertEqual(q["endDateTime"], "2027-01-01T05:00:00Z")  # across the year
        self.assertEqual(out["start"], "2026-12-01T00:00:00-05:00")
        days = out["days"]
        self.assertEqual(len(days), 31)
        self.assertEqual(days[0]["label"], "Tue 1 Dec")  # December 2026 starts on a Tue
        self.assertEqual(days[-1]["label"], "Thu 31 Dec")
        self.assertEqual(self.ids(days[-1]["items"]), ["e-dec31"])
        self.assertIn("e-nextmon", self.ids(out["items"]))
        self.assertNotIn("e-jan1", self.ids(out["items"]))
        self.assertEqual(out["label"], "meetings this month")

    def test_calendar_today_is_the_local_day(self):
        # 23:59 on Tue 8 Dec at -05:00 is already Wed in UTC: still Tue's day
        late = dt.datetime(2026, 12, 8, 23, 59, tzinfo=EST)
        out = self.cal(now=late)
        self.assertEqual(
            self.cal_gets()[-1]["query"]["startDateTime"], "2026-12-08T05:00:00Z"
        )
        self.assertEqual(out["today"], "2026-12-08")
        self.assertEqual(self.ids(out["items"]), ["e-allday"])
        # far east of UTC: the local day starts the previous evening in UTC
        tz = dt.timezone(dt.timedelta(hours=13))
        out = self.cal(now=dt.datetime(2026, 12, 8, 10, 0, tzinfo=tz), tz=tz)
        q = self.cal_gets()[-1]["query"]
        self.assertEqual(q["startDateTime"], "2026-12-07T11:00:00Z")
        self.assertEqual(q["endDateTime"], "2026-12-08T11:00:00Z")
        self.assertEqual(out["start"], "2026-12-08T00:00:00+13:00")

    def test_calendar_uses_the_system_zone_and_clock_by_default(self):
        out = self.cal(now=None, tz=None)
        local = dt.datetime.now().astimezone()
        self.assertEqual(out["today"], local.date().isoformat())
        self.assertEqual(out["start"][:10], local.date().isoformat())
        self.assertRegex(out["start"], r"T00:00:00[+-]\d\d:\d\d$")
        self.assertEqual(len(out["days"]), 1)

    def test_calendar_follows_next_links(self):
        self.server.page_size = 2
        out = self.cal(range="month", past="show", declined=True)
        self.assertEqual(len(self.cal_gets()), 6)  # 11 in range, 2 per page
        self.assertEqual(len(out["items"]), 10)
        self.assertEqual(out["count"], 10)

    def test_calendar_refuses_a_next_link_off_graph(self):
        self.server.page_size = 2
        self.server.next_host = "http://example.invalid"
        msg = self.cal_error(range="month")
        self.assertIn("nextLink", msg)
        self.assertEqual(len(self.cal_gets()), 1)

    def test_calendar_max_caps_items_not_count(self):
        out = self.cal(max=1)
        self.assertEqual(out["count"], 3)
        self.assertEqual(out["value"], 3)
        self.assertEqual(self.ids(out["items"]), ["e-allday"])
        self.assertEqual(self.ids(out["days"][0]["items"]), ["e-allday"])
        # without max, a busy day is not cut at the mail default (5)
        self.server.events = [
            event(
                "b%d" % i,
                "2026-12-08T%02d:00:00" % (15 + i),
                "2026-12-08T%02d:30:00" % (15 + i),
            )
            for i in range(8)
        ]
        self.assertEqual(len(self.cal()["items"]), 8)

    def test_calendar_notes_only_with_previews(self):
        out = self.cal(range="month", past="show")
        q = self.cal_gets()[-1]["query"]["$select"].split(",")
        self.assertIn("body", q)
        self.assertIn("attendees", q)
        for e in out["items"]:
            self.assertNotIn("body", e)
            self.assertNotIn("bodyPreview", e)
        self.assertNotIn("SECRET preview", json.dumps(out))
        for previews in (False, "false"):
            out = self.cal(range="month", past="show", previews=previews)
            self.assertNotIn("body", self.cal_gets()[-1]["query"]["$select"])
            self.assertNotIn("SECRET", json.dumps(out))
            self.assertNotIn("Agenda", json.dumps(out))
            for e in out["items"]:
                self.assertNotIn("notes", e)
                self.assertTrue(e["attendees"])  # invitees still go

    def test_calendar_notes_text_and_html_are_cleaned_and_clipped(self):
        long = "word " * 600
        self.server.events = [
            event(
                "t1",
                "2026-12-08T19:00:00",
                "2026-12-08T19:30:00",
                body={"contentType": "text", "content": "a  b\r\n\r\n\r\n\r\nc\n"},
            ),
            event(
                "t2",
                "2026-12-08T20:00:00",
                "2026-12-08T20:30:00",
                body={"contentType": "html", "content": "<p>" + long + "</p>"},
            ),
            event(
                "t3",
                "2026-12-08T21:00:00",
                "2026-12-08T21:30:00",
                body={"contentType": "html", "content": "<p> </p>"},
            ),
        ]
        self.server.events[2]["attendees"] = None
        t1, t2, t3 = self.cal()["items"]
        self.assertEqual(t1["notes"], "a b\n\nc")
        self.assertEqual(len(t2["notes"]), 1500)
        self.assertTrue(t2["notes"].endswith("…"))
        self.assertEqual(t3["notes"], "")
        self.assertEqual((t3["attendees"], t3["attendees_text"]), ([], ""))

    def test_calendar_bad_options(self):
        self.assertIn("range", self.cal_error(range="year"))
        self.assertIn("past", self.cal_error(past="maybe"))

    # ---------------------------------------------------------- mark-read action

    def mark(self, args, **options):
        fn = self.pm.get("m365-unread").ACTIONS["mark-read"]
        return run(fn(dict(self.base, **options), args, self.ctx))

    def mark_error(self, args):
        with self.assertRaises(SourceError) as cm:
            self.mark(args)
        msg = str(cm.exception)
        for secret in (OLD_ACCESS, OLD_REFRESH, NEW_ACCESS, NEW_REFRESH):
            self.assertNotIn(secret, msg)
        return msg

    def writes(self):
        return [
            r
            for r in self.server.requests
            if r["method"] in ("PATCH", "POST") and r["path"].startswith("/graph/")
        ]

    def set_tenant(self, tenant):
        with open(self.config_file, "w") as f:
            f.write("[auth]\nclient_id = client-1\ntenant = %s\n" % tenant)

    def test_mark_read_is_a_declared_action(self):
        (entry,) = [e for e in self.pm.list() if e["kind"] == "m365-unread"]
        self.assertIn("mark-read", entry["actions"])

    def test_mark_read_email_patches_is_read(self):
        out = self.mark({"id": MAIL_ID, "kind": "email"})
        self.assertEqual(out, {"id": MAIL_ID, "kind": "email", "read": True})
        (req,) = self.writes()
        self.assertEqual(req["method"], "PATCH")
        # the id is percent-encoded (its "=" too)
        self.assertEqual(req["path"], "/graph/v1.0/me/messages/AAMkAGI2T-x_yAAA%3D")
        self.assertEqual(req["body"], {"isRead": True})
        self.assertEqual(req["auth"], "Bearer " + OLD_ACCESS)
        self.assertEqual(req["ctype"], "application/json")

    def test_mark_read_chat_with_a_guid_tenant(self):
        self.set_tenant(GUID_TENANT)
        out = self.mark({"id": CHAT_ID, "kind": "oneOnOne"})
        self.assertEqual(out, {"id": CHAT_ID, "kind": "oneOnOne", "read": True})
        (req,) = self.writes()
        self.assertEqual(req["method"], "POST")
        self.assertEqual(
            req["path"],
            "/graph/v1.0/chats/19%3A3f2a_b7c1-9d%40unq.gbl.spaces/markChatReadForUser",
        )
        self.assertEqual(req["body"], {"user": {"id": ME, "tenantId": GUID_TENANT}})
        # the tenant came from the config: no /organization lookup
        self.assertNotIn(
            "/graph/v1.0/organization", [r["path"] for r in self.graph_gets()]
        )

    def test_mark_read_chat_looks_the_tenant_up_once(self):
        # setUp's tenant is "tenant-1", not a GUID (could be a domain or "organizations")
        for kind in ("group", "meeting", "chat"):
            self.mark({"id": GROUP_ID, "kind": kind})
        bodies = [r["body"] for r in self.writes()]
        self.assertEqual(bodies, [{"user": {"id": ME, "tenantId": ORG_TENANT}}] * 3)
        paths = [r["path"] for r in self.graph_gets()]
        self.assertEqual(paths.count("/graph/v1.0/organization"), 1)
        self.assertEqual(paths.count("/graph/v1.0/me"), 1)
        self.assertEqual(self.graph_gets()[1]["query"], {"$select": "id"})

    def test_mark_read_takes_a_json_answer_too(self):
        self.server.mode = "write-json"
        out = self.mark({"id": MAIL_ID, "kind": "email"})
        self.assertEqual(out["read"], True)

    def test_mark_read_refreshes_a_rejected_token_once(self):
        self.server.valid_access = "revoked"
        self.mark({"id": MAIL_ID, "kind": "email"})
        writes = self.writes()
        self.assertEqual(len(writes), 2)
        self.assertEqual(writes[1]["auth"], "Bearer " + NEW_ACCESS)

    def test_mark_read_graph_error(self):
        self.server.mode = "write-fails"
        msg = self.mark_error({"id": MAIL_ID, "kind": "email"})
        self.assertIn("m365 mark-read", msg)
        self.assertIn("403", msg)

    def test_mark_read_validates_before_calling_graph(self):
        bad = [
            None,
            {},
            {"kind": "email"},
            {"id": "", "kind": "email"},
            {"id": 12, "kind": "email"},
            {"id": MAIL_ID},
            {"id": MAIL_ID, "kind": "teams"},
            {"id": MAIL_ID, "kind": ["email"]},
            {"id": "../me", "kind": "email"},
            {"id": "a/b", "kind": "email"},
            {"id": "a b", "kind": "email"},
            {"id": MAIL_ID + "\n", "kind": "email"},
            {"id": "x" * 600, "kind": "email"},
            {"id": "19:a@b", "kind": "email"},  # a chat id is not a message id
            {"id": MAIL_ID, "kind": "oneOnOne"},  # nor the other way round
            {"id": "19:a/b@thread.v2", "kind": "group"},
            {"id": "19:a@thread.v2?x=1", "kind": "group"},
            {"id": "19:a@thread.v2\n", "kind": "group"},
        ]
        for args in bad:
            with self.subTest(args=args):
                msg = self.mark_error(args)
                self.assertIn("m365 mark-read", msg)
        self.assertEqual(self.server.requests, [])


if __name__ == "__main__":
    unittest.main()
