"""The home node's proxy to a paired satellite's config (app/node_config.py)."""

import http.server
import json
import os
import threading
import unittest
from unittest import mock

from app import api as api_mod
from tests.server_helper import TestServer

PLUGIN = """
KIND = "sat-only"
OPTIONS = {"q": {"type": "string", "default": "x", "label": "Query"}}


async def fetch(options, ctx):
    return {"ran_on": "satellite", "q": options.get("q", "x")}
"""


class Stub:
    """A fake satellite: records each request, answers with ``reply``."""

    def __init__(self, reply=(404, {"error": "not found"})):
        self.reply = reply
        self.seen = []
        stub = self

        class H(http.server.BaseHTTPRequestHandler):
            def answer(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                stub.seen.append((self.command, self.path, dict(self.headers), body))
                status, obj = stub.reply
                data = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_PUT = do_POST = do_PATCH = do_DELETE = answer

            def log_message(self, *a):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class NodeConfigTest(unittest.TestCase):
    def setUp(self):
        self.sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={"plugins/satonly.py": PLUGIN},
        )
        self.sat_open = True
        self.addCleanup(lambda: self.sat_open and self.sat.close())
        self.token = self.sat.app.generated_node_token
        self.bearer = {"Authorization": "Bearer " + self.token}
        self.home = TestServer()
        self.addCleanup(self.home.close)
        pair = {"name": "libre", "url": self.sat.url, "token": self.token}
        self.assertEqual(self.home.request("POST", "/api/nodes/pair", pair)[0], 201)

    def h(self, method, path, body=None, headers=None):
        return self.home.request(method, "/api/nodes/libre" + path, body, headers)

    def s(self, method, path, body=None):
        return self.sat.request(method, path, body, headers=self.bearer)

    def test_reads_mirror_the_satellite(self):
        self.s(
            "PUT", "/api/config/sources/a", {"id": "a", "kind": "static", "value": 1}
        )
        status, _, cfg = self.h("GET", "/config")
        self.assertEqual(status, 200, cfg)
        self.assertEqual(
            cfg["sources"], {"a": {"id": "a", "kind": "static", "value": 1}}
        )
        self.assertEqual([p["kind"] for p in cfg["plugins"]], ["sat-only"])
        self.assertNotIn("file", cfg["plugins"][0])  # its paths stay on the satellite
        status, _, st = self.h("GET", "/config/settings")
        self.assertEqual(status, 200)
        self.assertEqual(st["effective"]["node"]["name"], "libre")
        self.assertEqual(self.h("GET", "/config/sources/a")[2]["value"], 1)
        self.assertEqual(self.h("GET", "/config/sources/zz")[0], 404)
        self.assertEqual(self.h("GET", "/config/nope/a")[0], 404)
        for what in ("schemas", "registry"):
            status, _, body = self.h("GET", "/" + what)
            self.assertEqual(status, 200)
            self.assertEqual(body, self.s("GET", "/api/" + what)[2])
        status, _, health = self.h("GET", "/health")
        self.assertEqual((health["role"], health["node"]), ("satellite", "libre"))

    def test_writes_land_on_the_satellite(self):
        src = {"id": "jira", "kind": "plugin", "plugin": "sat-only", "every": "5m"}
        status, _, body = self.h("PUT", "/config/sources/jira", src)
        self.assertEqual(status, 200, body)
        path = os.path.join(self.sat.data_dir, "config", "sources", "jira.json")
        with open(path) as f:
            self.assertEqual(json.load(f), src)
        self.assertEqual(self.s("GET", "/api/config/sources/jira")[2], src)
        self.assertIsNone(self.home.app.store.get("sources", "jira"))
        # settings: PATCH and PUT
        patch = {"server": {"allowedHosts": ["libre.lan"]}}
        status, _, body = self.h("PATCH", "/config/settings", patch)
        self.assertEqual(status, 200, body)
        eff = self.s("GET", "/api/config/settings")[2]["effective"]
        self.assertEqual(eff["server"]["allowedHosts"], ["libre.lan"])
        self.assertEqual(self.home.app.settings()["server"]["allowedHosts"], [])
        # backups and undo are the satellite's
        status, _, backups = self.h("GET", "/config/backups")
        self.assertEqual(status, 200)
        self.assertEqual(backups[0]["kind"], "settings")
        status, _, body = self.h("POST", "/config/undo")
        self.assertEqual(status, 200, body)
        eff = self.s("GET", "/api/config/settings")[2]["effective"]
        self.assertEqual(eff["server"]["allowedHosts"], [])
        # delete
        self.assertEqual(self.h("DELETE", "/config/sources/jira")[0], 200)
        self.assertFalse(os.path.exists(path))
        self.assertEqual(self.h("DELETE", "/config/sources/jira")[0], 404)

    def test_a_422_passes_through_with_its_details(self):
        status, _, body = self.h(
            "PUT", "/config/sources/bad", {"id": "bad", "kind": "http"}
        )
        self.assertEqual(status, 422, body)
        self.assertEqual(body["error"], "validation failed")
        self.assertTrue(body["details"])
        status, _, body = self.h("PATCH", "/config/settings", {"node": {"token": "x"}})
        self.assertEqual(status, 422)

    def test_secrets_are_write_only_and_the_satellites(self):
        status, _, body = self.h("PUT", "/secrets/jira_tok", {"value": "s3cr3t-v"})
        self.assertEqual(status, 200, body)
        self.assertEqual(self.sat.app.store.secrets.get("jira_tok"), "s3cr3t-v")
        self.assertIsNone(self.home.app.store.secrets.get("jira_tok"))
        status, _, body = self.h("GET", "/secrets")
        self.assertEqual(status, 200)
        self.assertIn("jira_tok", body["names"])
        self.assertNotIn("s3cr3t-v", json.dumps(body))
        self.assertEqual(self.h("DELETE", "/secrets/jira_tok")[0], 200)
        self.assertIsNone(self.sat.app.store.secrets.get("jira_tok"))
        self.assertEqual(self.h("DELETE", "/secrets/jira_tok")[0], 404)

    def test_test_runs_on_the_satellite(self):
        draft = {"kind": "plugin", "plugin": "sat-only", "options": {"q": "hi"}}
        status, _, body = self.h("POST", "/sources/t/test", draft)
        self.assertEqual(status, 200, body)
        self.assertIsNone(body["error"])
        self.assertEqual(body["raw"], {"ran_on": "satellite", "q": "hi"})
        # the home has no such plugin: a local test fails there
        status, _, local = self.home.request("POST", "/api/sources/t/test", draft)
        self.assertNotEqual(local.get("raw"), body["raw"])

    def test_the_node_token_never_comes_back(self):
        # A satellite answer that contains the token (here: a source's value).
        src = {"id": "leak", "kind": "static", "value": "tok=" + self.token}
        self.s("PUT", "/api/config/sources/leak", src)
        for path in ("/config", "/config/sources/leak"):
            status, _, body = self.h("GET", path)
            self.assertEqual(status, 200)
            self.assertNotIn(self.token, json.dumps(body))
        status, _, body = self.h("POST", "/sources/leak/test", {})
        self.assertNotIn(self.token, json.dumps(body))

    def test_unpaired_nodes_are_404_and_nothing_is_contacted(self):
        stub = Stub(reply=(200, {"ok": True}))
        self.addCleanup(stub.close)
        for name in ("nope", "..", "127.0.0.1:%s" % stub.url.rsplit(":", 1)[1]):
            path = "/api/nodes/%s/config" % name
            self.assertEqual(self.home.request("GET", path)[0], 404, name)
            put = "/api/nodes/%s/config/sources/x" % name
            self.assertEqual(self.home.request("PUT", put, {"id": "x"})[0], 404)
        self.assertEqual(stub.seen, [])

    def test_offline_is_a_502_and_marks_the_node_offline(self):
        self.h("GET", "/config")
        self.assertTrue(self.home.app.nodes.online_map().get("libre"))
        self.sat.close()
        self.sat_open = False
        status, _, body = self.h("GET", "/config/settings")
        self.assertEqual(status, 502, body)
        self.assertTrue(body["offline"])
        self.assertIn("unreachable", body["error"])
        self.assertFalse(self.home.app.nodes.online_map().get("libre"))
        status, _, body = self.h("PUT", "/config/sources/x", {"id": "x"})
        self.assertEqual(status, 502)

    def test_non_kiosk_writes_need_a_login_reads_do_not(self):
        writes = [
            ("PUT", "/config/sources/w", {"id": "w", "kind": "static", "value": 1}),
            ("DELETE", "/config/sources/w", None),
            ("PATCH", "/config/settings", {"sourceTimeout": "30s"}),
            ("PUT", "/config/settings", {}),
            ("POST", "/config/undo", None),
            ("PUT", "/secrets/x", {"value": "v"}),
            ("DELETE", "/secrets/x", None),
            ("POST", "/sources/w/test", {"kind": "static", "value": 1}),
        ]
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            for method, path, body in writes:
                status, _, resp = self.h(method, path, body)
                self.assertEqual(status, 403, (method, path, resp))
                self.assertEqual(
                    resp["error"], "remote actions need the kiosk or a login"
                )
            # no PIN: reads are open, as the home's own config is
            self.assertEqual(self.h("GET", "/config")[0], 200)
            self.assertEqual(self.h("GET", "/secrets")[0], 200)
            # an API token is a login
            tok = self.home.request("POST", "/api/auth/tokens", {"name": "cli"})[2]
            auth = {"Authorization": "Bearer " + tok["token"]}
            status, _, body = self.h("PUT", writes[0][1], writes[0][2], auth)
            self.assertEqual(status, 200, body)
        self.assertIsNone(self.sat.app.store.secrets.get("x"))
        self.assertIsNotNone(self.s("GET", "/api/config/sources/w")[2])

    def test_with_a_pin_reads_need_a_session(self):
        self.home.app.auth.iterations = 1000
        self.home.request("POST", "/api/auth/pin", {"pin": "4321"})
        self.home.cookies.clear()
        for path in ("/config", "/config/settings", "/secrets", "/schemas", "/health"):
            self.assertEqual(self.h("GET", path)[0], 401, path)
        self.home.request("POST", "/api/login", {"pin": "4321"})
        self.assertEqual(self.h("GET", "/config")[0], 200)

    def test_a_satellite_does_not_proxy(self):
        status, _, _ = self.s("GET", "/api/nodes/libre/config")
        self.assertEqual(status, 404)


class StubSatelliteTest(unittest.TestCase):
    """Version skew, a wrong token, and what is (not) forwarded, on a fake satellite."""

    def setUp(self):
        self.stub = Stub()
        self.addCleanup(self.stub.close)
        self.home = TestServer()
        self.addCleanup(self.home.close)
        pair = {"name": "old", "url": self.stub.url, "token": "node-tok-123456"}
        self.home.request("POST", "/api/nodes/pair", pair)

    def test_a_route_the_satellite_lacks_is_a_501(self):
        status, _, body = self.home.request("GET", "/api/nodes/old/schemas")
        self.assertEqual(status, 501, body)
        self.assertTrue(body["unsupported"])
        self.assertIn("older version", body["error"])
        self.stub.reply = (405, {"error": "method not allowed"})
        status, _, body = self.home.request(
            "PATCH", "/api/nodes/old/config/settings", {}
        )
        self.assertEqual(status, 501, body)
        # a real 404 from a handler passes through
        self.stub.reply = (404, {"error": "sources/x not found"})
        status, _, body = self.home.request("GET", "/api/nodes/old/config/sources/x")
        self.assertEqual((status, body["error"]), (404, "sources/x not found"))

    def test_a_refused_token_is_a_502(self):
        self.stub.reply = (401, {"error": "node token or API token required"})
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502, body)
        self.assertIn("pair it again", body["error"])
        self.stub.reply = (500, {"error": "boom"})
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502)

    def test_only_the_node_token_and_the_json_body_are_sent(self):
        self.stub.reply = (200, {"ok": True, "echo": "node-tok-123456"})
        tok = self.home.request("POST", "/api/auth/tokens", {"name": "cli"})[2]["token"]
        status, _, body = self.home.request(
            "PUT",
            "/api/nodes/old/config/sources/a%20b",
            {"id": "a b"},
            headers={"Authorization": "Bearer " + tok, "Cookie": "s=abc"},
        )
        self.assertEqual(status, 200, body)
        self.assertNotIn("node-tok-123456", json.dumps(body))
        method, path, headers, raw = self.stub.seen[-1]
        self.assertEqual((method, path), ("PUT", "/api/config/sources/a%20b"))
        self.assertEqual(headers.get("Authorization"), "Bearer node-tok-123456")
        self.assertNotIn("Cookie", headers)
        self.assertEqual(json.loads(raw), {"id": "a b"})
        self.assertNotEqual(tok, headers.get("Authorization"))

    def test_a_non_json_answer_is_a_502(self):
        self.stub.reply = (200, None)
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502, body)


if __name__ == "__main__":
    unittest.main()
