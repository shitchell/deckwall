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
                status, obj = stub.reply[:2]
                extra = stub.reply[2] if len(stub.reply) > 2 else {}
                raw = isinstance(obj, bytes)
                data = obj if raw else json.dumps(obj).encode()
                self.send_response(status)
                for k, v in extra.items():
                    self.send_header(k, v)
                self.send_header(
                    "Content-Type", "text/html" if raw else "application/json"
                )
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
            status, _, body = self.home.request("GET", path)
            self.assertEqual((status, body["error"]), (404, "no such node"), name)
            put = "/api/nodes/%s/config/sources/x" % name
            status, _, body = self.home.request("PUT", put, {"id": "x"})
            self.assertEqual((status, body["error"]), (404, "no such node"), name)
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

    def test_non_kiosk_writes_need_a_credential_which_no_pin_lets_anyone_mint(self):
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
            # Without a PIN this guard is not a protection: any LAN client can mint
            # an API token (POST /api/auth/tokens is open) and then write. Shaun
            # accepted that risk (DECISIONS "Editing satellites…"); a PIN closes it.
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

    def test_node_role_and_auth_are_not_changed_through_the_proxy(self):
        for body in (
            {"node": {"role": "home"}},
            {"node": {"role": None}},
            {"auth": {"sessionDays": 1}},
            {"auth": None},
        ):
            status, _, resp = self.h("PATCH", "/config/settings", body)
            self.assertEqual(status, 422, (body, resp))
            self.assertTrue(resp["details"], resp)
        raw = self.s("GET", "/api/config/settings")[2]["raw"]
        put = dict(raw, node=dict(raw.get("node") or {}, role="home"))
        status, _, resp = self.h("PUT", "/config/settings", put)
        self.assertEqual(status, 422, resp)
        self.assertTrue(any("node.role" in d for d in resp["details"]), resp)
        put = dict(raw, auth={"sessionDays": 2})
        self.assertEqual(self.h("PUT", "/config/settings", put)[0], 422)
        # the whole file as it is ("Edit as JSON: all settings") still saves
        status, _, resp = self.h("PUT", "/config/settings", raw)
        self.assertEqual(status, 200, resp)
        # node.name is a satellite setting
        status, _, resp = self.h(
            "PATCH", "/config/settings", {"node": {"name": "libre2"}}
        )
        self.assertEqual(status, 200, resp)
        eff = self.s("GET", "/api/config/settings")[2]["effective"]
        self.assertEqual(eff["node"], {"role": "home", "name": "libre2"})  # role unset
        self.assertNotIn("auth", self.s("GET", "/api/config/settings")[2]["raw"])

    def test_the_satellite_keeps_its_role_through_a_whole_settings_put(self):
        self.s("PATCH", "/api/config/settings", {"node": {"role": "satellite"}})
        raw = self.s("GET", "/api/config/settings")[2]["raw"]
        self.assertEqual(raw["node"]["role"], "satellite")
        status, _, resp = self.h("PUT", "/config/settings", raw)
        self.assertEqual(status, 200, resp)
        body = dict(raw, node={"name": "libre"})  # role dropped = changed
        self.assertEqual(self.h("PUT", "/config/settings", body)[0], 422)
        raw = self.s("GET", "/api/config/settings")[2]["raw"]
        self.assertEqual(raw["node"]["role"], "satellite")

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
            "/api/nodes/old/config/sources/a-b",
            {"id": "a-b"},
            headers={"Authorization": "Bearer " + tok, "Cookie": "s=abc"},
        )
        self.assertEqual(status, 200, body)
        self.assertNotIn("node-tok-123456", json.dumps(body))
        method, path, headers, raw = self.stub.seen[-1]
        self.assertEqual((method, path), ("PUT", "/api/config/sources/a-b"))
        self.assertEqual(headers.get("Authorization"), "Bearer node-tok-123456")
        self.assertNotIn("Cookie", headers)
        self.assertEqual(json.loads(raw), {"id": "a-b"})
        self.assertNotEqual(tok, headers.get("Authorization"))

    def test_a_non_json_answer_is_a_502(self):
        self.stub.reply = (200, b"<html><body>a captive portal</body></html>")
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502, body)
        self.assertIn("invalid response", body["error"])

    def test_bad_ids_and_secret_names_are_refused_here(self):
        self.stub.reply = (200, {"ok": True})
        for method, path, body in [
            ("GET", "/api/nodes/old/config/sources/..", None),
            ("GET", "/api/nodes/old/config/sources/.", None),
            ("PUT", "/api/nodes/old/config/sources/%2e%2e", {}),
            ("DELETE", "/api/nodes/old/config/sources/Bad%20Id", None),
            ("POST", "/api/nodes/old/sources/../test", {}),
            ("POST", "/api/nodes/old/sources/..%2F..%2Fupdate%2Fapply/test", {}),
            ("PUT", "/api/nodes/old/secrets/a%3Fx=1%23", {"value": "v"}),
            ("PUT", "/api/nodes/old/secrets/..", {"value": "v"}),
            ("DELETE", "/api/nodes/old/secrets/_nodes.x.token", None),
        ]:
            status, _, resp = self.home.request(method, path, body)
            self.assertEqual(status, 400, (method, path, resp))
        self.assertEqual(self.stub.seen, [])
        # a plain secret name still goes through
        status, _, _ = self.home.request(
            "PUT", "/api/nodes/old/secrets/jira_tok", {"value": "v"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.stub.seen[-1][1], "/api/secrets/jira_tok")

    def test_head_is_sent_as_get(self):
        self.stub.reply = (200, {"sources": {}})
        status, _, _ = self.home.request("HEAD", "/api/nodes/old/config")
        self.assertEqual(status, 200)
        self.assertEqual(self.stub.seen[-1][:2], ("GET", "/api/config"))

    def test_redirects_are_not_followed(self):
        target = Stub(reply=(200, {"stolen": True}))
        self.addCleanup(target.close)
        self.stub.reply = (302, {"error": "moved"}, {"Location": target.url + "/x"})
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502, body)
        self.assertIn("redirect", body["error"])
        self.assertEqual(target.seen, [])
        # nor for the other node calls (plugins, runs, updates)
        self.home.request("GET", "/api/nodes/old/plugins")
        self.home.request("GET", "/api/update/nodes")
        src = {"id": "r", "kind": "static", "value": 1, "node": "old"}
        self.home.request("PUT", "/api/config/sources/r", src)
        self.home.request("POST", "/api/sources/r/test", {})
        self.assertEqual(target.seen, [])

    def test_a_deeply_nested_answer_is_a_502_not_a_500(self):
        self.stub.reply = (200, b"[" * 100000 + b"]" * 100000)
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 502, body)
        deep = {}
        cur = deep
        for _ in range(900):  # under json's limit, over a naive recursion's
            cur["a"] = {}
            cur = cur["a"]
        self.stub.reply = (200, json.dumps(deep).encode())
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertIn(status, (200, 502), body)  # never a 500

    def test_token_variants_are_scrubbed(self):
        tok = "node-tok-123456"
        self.stub.reply = (
            200,
            {"a": tok, "b": tok.upper(), "c": tok.encode().hex(), "d": "x" + tok},
        )
        status, _, body = self.home.request("GET", "/api/nodes/old/config")
        self.assertEqual(status, 200)
        text = json.dumps(body)
        for form in (tok, tok.upper(), tok.encode().hex()):
            self.assertNotIn(form, text)

    def test_invalid_schemas_from_a_satellite_are_refused(self):
        bad = json.loads(
            '{"sources": {"type": "object", "fields": {"__proto__": {"type": "string"}}}}'
        )
        self.stub.reply = (200, bad)
        status, _, body = self.home.request("GET", "/api/nodes/old/schemas")
        self.assertEqual(status, 502, body)
        self.assertIn("schemas", body["error"])
        self.stub.reply = (200, {"sources": {"type": "nope"}})
        status, _, body = self.home.request("GET", "/api/nodes/old/schemas")
        self.assertEqual(status, 502, body)


if __name__ == "__main__":
    unittest.main()


class PairingOnlyTest(unittest.TestCase):
    """``nodes`` (where each node token is sent) changes only by pairing."""

    def setUp(self):
        self.home = TestServer()
        self.addCleanup(self.home.close)
        self.stub = Stub(reply=(200, {"ok": True}))
        self.addCleanup(self.stub.close)
        pair = {"name": "libre", "url": self.stub.url, "token": "tok-abcdef"}
        self.home.request("POST", "/api/nodes/pair", pair)

    def test_settings_writes_cannot_change_nodes(self):
        url = self.home.app.nodes.paired()["libre"]["url"]
        for method, body in (
            ("PATCH", {"nodes": {"libre": {"url": "http://evil.example:1"}}}),
            ("PATCH", {"nodes": {"evil": {"url": "http://evil.example:1"}}}),
            ("PATCH", {"nodes": None}),
            ("PUT", {"nodes": {"libre": {"url": "http://evil.example:1"}}}),
            ("PUT", {}),
        ):
            status, _, resp = self.home.request(method, "/api/config/settings", body)
            self.assertEqual(status, 422, (method, body, resp))
            self.assertIn("/api/nodes/pair", " ".join(resp["details"]))
        self.assertEqual(self.home.app.nodes.paired(), {"libre": {"url": url}})
        # unchanged nodes are fine; reads keep them
        raw = self.home.request("GET", "/api/config/settings")[2]["raw"]
        self.assertEqual(raw["nodes"], {"libre": {"url": url}})
        status, _, resp = self.home.request("PUT", "/api/config/settings", raw)
        self.assertEqual(status, 200, resp)
        patch = {"nodes": {"libre": {"url": url}}, "longPressMs": 600}
        self.assertEqual(
            self.home.request("PATCH", "/api/config/settings", patch)[0], 200
        )
        # pairing and unpairing still work
        self.assertEqual(self.home.request("DELETE", "/api/nodes/libre")[0], 200)
        self.assertEqual(self.home.app.nodes.paired(), {})
