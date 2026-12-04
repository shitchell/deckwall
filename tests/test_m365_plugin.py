"""The ``m365-unread`` plugin (Outlook focused unread, Teams unread chats) against
local stubs of Microsoft Graph and the Entra ID token endpoint.

It reuses the o365 CLI's sign-in: ``tokens.json`` (access/refresh token,
``_saved_at``, ``expires_in``, ``scope``) and ``config`` (``[auth] client_id,
tenant``), refreshing and writing the token file back when it expires.
"""

import asyncio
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
            return self._send(200, {"value": CHATS})
        self._send(404, {"error": {"code": "NotFound"}})

    def do_POST(self):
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

    def test_bad_what(self):
        self.assertIn("what", self.fetch_error(what="calendar"))


if __name__ == "__main__":
    unittest.main()
