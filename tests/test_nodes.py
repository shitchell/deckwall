"""Tests for app.nodes: pairing, status, remote runs, discovery and online tracking."""

import asyncio
import http.server
import json
import re
import shutil
import socket
import tempfile
import threading
import time
import unittest
from unittest import mock

from app import nodes as nodes_mod
from app.config import Store, node_token_secret
from app.events import Bus
from app import nodes as nodes_mod
from app.nodes import DISCOVERY_TAG, Nodes
from app.sources import SourceError


class StubSatellite:
    """A tiny HTTP server answering POST /api/sources/<id>/run."""

    def __init__(self):
        self.calls = []
        self.bodies = []
        self.reply = (200, {"value": 7, "at": 1.0, "state": "ok", "error": None})
        self.gets = []
        self.get_reply = (200, [])
        self.get_delay = 0
        stub = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                stub.gets.append((self.path, self.headers.get("Authorization")))
                if stub.get_delay:
                    time.sleep(stub.get_delay)
                status, body = stub.get_reply
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                stub.bodies.append(json.loads(self.rfile.read(n) or b"null"))
                stub.calls.append((self.path, self.headers.get("Authorization")))
                status, body = stub.reply
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def free_udp_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class NodesTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = Store(self.dir)
        self.store.put_settings({"node": {"name": "home1"}})
        self.bus = Bus()
        self.clock = Clock()
        self.nodes = Nodes(self.store, self.bus, "home", 8088, clock=self.clock)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def events(self):
        return [(e["type"], e["node"]) for e in self.bus.recent(limit=None)]

    def test_pair_and_unpair(self):
        self.nodes.pair("libre", "http://10.0.0.5:8090/", "tok-123456")
        settings = self.store.raw_settings()
        self.assertEqual(settings["nodes"], {"libre": {"url": "http://10.0.0.5:8090"}})
        self.assertNotIn("tok-123456", json.dumps(settings))
        self.assertEqual(
            self.store.secrets.get(node_token_secret("libre")), "tok-123456"
        )
        self.assertNotIn(node_token_secret("libre"), self.store.secrets.names())
        st = self.nodes.status()
        self.assertEqual(
            st["paired"],
            [
                {
                    "name": "libre",
                    "url": "http://10.0.0.5:8090",
                    "online": False,
                    "last_seen": None,
                }
            ],
        )
        self.assertNotIn("tok-123456", json.dumps(st))
        self.nodes.unpair("libre")
        self.assertEqual(self.nodes.status()["paired"], [])
        self.assertIsNone(self.store.secrets.get(node_token_secret("libre")))
        with self.assertRaises(KeyError):
            self.nodes.unpair("libre")

    def test_run_remote_forwards_options(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "secret-token")
        asyncio.run(self.nodes.run_remote("libre", "jira"))
        asyncio.run(self.nodes.run_remote("libre", "jira", {"jql": "project = X"}))
        self.assertEqual(stub.bodies, [{}, {"options": {"jql": "project = X"}}])

    def test_plugins_remote_lists_a_satellites_plugins_cached(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.get_reply = (
            200,
            [
                {
                    "kind": "jira",
                    "options": {"total": {"type": "boolean", "default": False}},
                    "actions": [],
                    "file": "/home/someone/plugins/jira.py",
                    "error": None,
                }
            ],
        )
        self.nodes.pair("libre", stub.url, "secret-token")
        got = asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertEqual(
            got,
            [
                {
                    "kind": "jira",
                    "options": {"total": {"type": "bool", "default": False}},
                    "actions": [],
                    "error": None,
                }
            ],
        )
        self.assertEqual(stub.gets, [("/api/plugins", "Bearer secret-token")])
        self.assertEqual(self.events(), [("node.online", "libre")])
        asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertEqual(len(stub.gets), 1)  # cached
        self.clock.t += nodes_mod.PLUGINS_TTL + 1
        asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertEqual(len(stub.gets), 2)

    def test_plugins_remote_offline_and_errors(self):
        stub = StubSatellite()
        url = stub.url
        stub.close()
        self.nodes.pair("libre", url, "secret-token")
        with self.assertRaises(SourceError) as cm:
            asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertIn("unreachable", str(cm.exception))
        self.assertNotIn("secret-token", str(cm.exception))
        with self.assertRaises(SourceError):
            asyncio.run(self.nodes.plugins_remote("ghost"))
        bad = StubSatellite()
        self.addCleanup(bad.close)
        bad.get_reply = (200, {"not": "a list"})
        self.nodes.pair("bad", bad.url, "t")
        with self.assertRaises(SourceError) as cm:
            asyncio.run(self.nodes.plugins_remote("bad"))
        self.assertIn("invalid", str(cm.exception))
        denied = StubSatellite()
        self.addCleanup(denied.close)
        denied.get_reply = (401, {"error": "node token required"})
        self.nodes.pair("denied", denied.url, "t")
        with self.assertRaises(SourceError) as cm:
            asyncio.run(self.nodes.plugins_remote("denied"))
        self.assertIn("401", str(cm.exception))

    def test_plugins_remote_dedupes_concurrent_requests(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.get_delay = 0.3
        stub.get_reply = (200, [{"kind": "a", "options": {}}])
        self.nodes.pair("libre", stub.url, "t")

        async def both():
            return await asyncio.gather(
                self.nodes.plugins_remote("libre"), self.nodes.plugins_remote("libre")
            )

        a, b = asyncio.run(both())
        self.assertEqual(a, b)
        self.assertEqual(len(stub.gets), 1)

    def test_plugins_remote_has_a_total_deadline(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "t")
        slow = lambda node: time.sleep(1.5) or ("ok", [])  # e.g. a slow connect + read
        self.nodes._get_plugins_blocking = slow
        start = time.monotonic()
        with mock.patch.object(nodes_mod, "PLUGINS_TIMEOUT", 0.3):
            with self.assertRaises(SourceError) as cm:
                asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertLess(time.monotonic() - start, 1.2)
        self.assertIn("timed out", str(cm.exception))

    # --- todo (plan 2026-12-09-todo, Task 7) ---------------------------------

    def test_todo_read(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        items = [{"id": "a1", "text": "Milk", "done": False}]
        stub.reply = (
            200,
            {
                "node": "libre",
                "providers": {"my list": {"state": "ok", "items": items}},
                "at": 5.0,
            },
        )
        self.nodes.pair("libre", stub.url, "secret-token")
        got = asyncio.run(self.nodes.todo_read("libre", ["my list"]))
        self.assertEqual(got, {"my list": {"state": "ok", "items": items}})
        self.assertEqual(stub.calls, [("/api/todo/read", "Bearer secret-token")])
        self.assertEqual(stub.bodies, [{"providers": ["my list"]}])
        self.assertEqual(self.events(), [("node.online", "libre")])

    def test_todo_read_bad_reply_and_timeout(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.reply = (200, {"providers": ["not", "a", "map"]})
        self.nodes.pair("libre", stub.url, "t")
        with self.assertRaisesRegex(SourceError, "invalid"):
            asyncio.run(self.nodes.todo_read("libre", ["text"]))
        self.assertEqual(nodes_mod.TODO_TIMEOUT, 8.0)
        slow = lambda *a, **kw: time.sleep(1.5) or ("ok", {"providers": {}})
        self.nodes._post_blocking = slow
        start = time.monotonic()
        with mock.patch.object(nodes_mod, "TODO_TIMEOUT", 0.3):
            with self.assertRaises(nodes_mod.NodeUnreachable) as cm:
                asyncio.run(self.nodes.todo_read("libre", ["text"]))
        self.assertLess(time.monotonic() - start, 1.2)
        self.assertIn("timed out", str(cm.exception))

    def test_todo_read_offline_is_unreachable(self):
        stub = StubSatellite()
        url = stub.url
        stub.close()
        self.nodes.pair("libre", url, "secret-token")
        with self.assertRaises(nodes_mod.NodeUnreachable) as cm:
            asyncio.run(self.nodes.todo_read("libre", ["text"]))
        self.assertIsInstance(cm.exception, SourceError)
        self.assertIn("unreachable", str(cm.exception))
        self.assertNotIn("secret-token", str(cm.exception))

    def test_todo_calls_to_an_older_satellite_say_update_it(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "t")
        stub.reply = (405, {"error": "method not allowed"})  # POST to the UI mount
        stub.get_reply = (404, {"error": "not found"})
        msg = "node libre doesn't support todo (update it)"
        with self.assertRaisesRegex(SourceError, r"^%s$" % re.escape(msg)):
            asyncio.run(self.nodes.todo_read("libre", ["text"]))
        with self.assertRaisesRegex(SourceError, r"^%s$" % re.escape(msg)):
            asyncio.run(self.nodes.todo_act("libre", "text", "toggle", {"id": "a"}))
        with self.assertRaisesRegex(SourceError, r"^%s$" % re.escape(msg)):
            asyncio.run(self.nodes.todo_providers("libre"))

    def test_todo_act(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.reply = (200, {"ok": True, "result": {"id": "n1"}})
        self.nodes.pair("libre", stub.url, "secret-token")
        got = asyncio.run(self.nodes.todo_act("libre", "my list", "add", {"text": "x"}))
        self.assertEqual(got, {"id": "n1"})
        self.assertEqual(
            stub.calls, [("/api/todo/providers/my%20list/add", "Bearer secret-token")]
        )
        self.assertEqual(stub.bodies, [{"args": {"text": "x"}}])
        # The satellite's own refusal comes back as its message.
        stub.reply = (400, {"error": "item not found (the list changed); refreshing"})
        with self.assertRaisesRegex(
            SourceError, r"^libre: item not found \(the list changed\); refreshing$"
        ):
            asyncio.run(self.nodes.todo_act("libre", "text", "toggle", {"id": "a"}))
        stub.reply = (404, {"error": "no todo provider 'zz'"})
        with self.assertRaisesRegex(SourceError, "^libre: no todo provider 'zz'$"):
            asyncio.run(self.nodes.todo_act("libre", "zz", "toggle", {"id": "a"}))

    def test_todo_act_offline_is_unreachable(self):
        stub = StubSatellite()
        url = stub.url
        stub.close()
        self.nodes.pair("libre", url, "t")
        with self.assertRaises(nodes_mod.NodeUnreachable):
            asyncio.run(self.nodes.todo_act("libre", "text", "toggle", {"id": "a"}))
        with self.assertRaises(SourceError):
            asyncio.run(self.nodes.todo_act("ghost", "text", "toggle", {"id": "a"}))

    def test_todo_providers_cached(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        listed = [{"name": "text", "kind": "text", "can_add": True}]
        stub.get_reply = (200, {"node": "libre", "providers": listed})
        self.nodes.pair("libre", stub.url, "secret-token")
        got = asyncio.run(self.nodes.todo_providers("libre"))
        self.assertEqual(got, listed)
        got[0]["can_add"] = False  # a deep copy: the cache is untouched
        self.assertEqual(stub.gets, [("/api/todo/providers", "Bearer secret-token")])
        self.assertEqual(asyncio.run(self.nodes.todo_providers("libre")), listed)
        self.assertEqual(len(stub.gets), 1)
        self.clock.t += nodes_mod.PLUGINS_TTL + 1
        asyncio.run(self.nodes.todo_providers("libre"))
        self.assertEqual(len(stub.gets), 2)
        # The plugin listing has its own cache.
        stub.get_reply = (200, [])
        self.assertEqual(asyncio.run(self.nodes.plugins_remote("libre")), [])

    def test_todo_providers_failures(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.get_reply = (200, {"providers": "nope"})
        self.nodes.pair("libre", stub.url, "t")
        with self.assertRaisesRegex(SourceError, "invalid"):
            asyncio.run(self.nodes.todo_providers("libre"))
        self.assertEqual(len(stub.gets), 1)
        with self.assertRaises(SourceError):  # cached briefly
            asyncio.run(self.nodes.todo_providers("libre"))
        self.assertEqual(len(stub.gets), 1)
        gone = StubSatellite()
        url = gone.url
        gone.close()
        self.nodes.pair("off", url, "t")
        with self.assertRaises(nodes_mod.NodeUnreachable):
            asyncio.run(self.nodes.todo_providers("off"))

    def test_plugins_remote_caches_a_failure_briefly(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        stub.get_reply = (500, {"error": "boom"})
        self.nodes.pair("libre", stub.url, "t")
        for _ in range(2):
            with self.assertRaises(SourceError):
                asyncio.run(self.nodes.plugins_remote("libre"))
        self.assertEqual(len(stub.gets), 1)
        self.clock.t += nodes_mod.PLUGINS_FAIL_TTL + 1
        stub.get_reply = (200, [])
        self.assertEqual(asyncio.run(self.nodes.plugins_remote("libre")), [])

    def test_pair_validation(self):
        for args in (
            ("Bad Name", "http://x", "t"),
            ("ok", "ftp://x", "t"),
            ("ok", "nope", "t"),
            ("ok", "http://x", ""),
        ):
            with self.assertRaises(ValueError):
                self.nodes.pair(*args)

    def test_name_defaults_to_hostname(self):
        self.store.put_settings({})
        self.assertTrue(self.nodes.name())

    def test_run_remote(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "secret-token")
        value = asyncio.run(self.nodes.run_remote("libre", "jira mine"))
        self.assertEqual(value, 7)
        self.assertEqual(
            stub.calls, [("/api/sources/jira%20mine/run", "Bearer secret-token")]
        )
        self.assertTrue(self.nodes.status()["paired"][0]["online"])
        self.assertEqual(self.events(), [("node.online", "libre")])

        stub.reply = (200, {"value": None, "state": "error", "error": "boom"})
        with self.assertRaisesRegex(SourceError, "boom"):
            asyncio.run(self.nodes.run_remote("libre", "x"))
        stub.reply = (401, {"error": "node token required"})
        with self.assertRaisesRegex(SourceError, "401.*node token required"):
            asyncio.run(self.nodes.run_remote("libre", "x"))
        self.assertEqual(len(self.events()), 1)  # still online: it answered

        stub.close()
        with self.assertRaisesRegex(SourceError, "unreachable"):
            asyncio.run(self.nodes.run_remote("libre", "x"))
        self.assertEqual(self.events()[-1], ("node.offline", "libre"))
        self.assertNotIn("secret-token", json.dumps(self.bus.recent(limit=None)))

    def test_run_remote_caps_response_size(self):
        self.assertEqual(nodes_mod.MAX_RESPONSE_BYTES, 10 * 1024 * 1024)
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "t")
        stub.reply = (200, {"value": "x" * 5000, "state": "ok"})
        with mock.patch.object(nodes_mod, "MAX_RESPONSE_BYTES", 4096):
            with self.assertRaisesRegex(SourceError, "too large"):
                asyncio.run(self.nodes.run_remote("libre", "x"))
            stub.reply = (200, {"value": "small", "state": "ok"})
            self.assertEqual(asyncio.run(self.nodes.run_remote("libre", "x")), "small")

    def test_run_remote_unknown_node(self):
        with self.assertRaisesRegex(SourceError, "not paired"):
            asyncio.run(self.nodes.run_remote("ghost", "x"))

    def test_action_remote(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "secret-token")
        stub.reply = (200, {"ok": True, "result": {"done": 1}})
        result = asyncio.run(
            self.nodes.action_remote("libre", "jira mine", "go/now", {"k": 1}, 3)
        )
        self.assertEqual(result, {"done": 1})
        self.assertEqual(
            stub.calls,
            [("/api/sources/jira%20mine/actions/go%2Fnow", "Bearer secret-token")],
        )
        self.assertEqual(stub.bodies, [{"args": {"k": 1}, "item": 3}])
        self.assertEqual(self.events(), [("node.online", "libre")])

        stub.reply = (502, {"error": "plugin said no"})
        with self.assertRaisesRegex(
            SourceError, r"^node libre: HTTP 502: plugin said no$"
        ):
            asyncio.run(self.nodes.action_remote("libre", "x", "go", {}, None))
        stub.reply = (200, ["not", "a", "dict"])
        with self.assertRaisesRegex(SourceError, "node libre sent an invalid response"):
            asyncio.run(self.nodes.action_remote("libre", "x", "go", {}, None))
        self.assertEqual(len(self.events()), 1)  # still online: it answered

        stub.close()
        with self.assertRaisesRegex(SourceError, "^node libre unreachable: "):
            asyncio.run(self.nodes.action_remote("libre", "x", "go", {}, None))
        self.assertEqual(self.events()[-1], ("node.offline", "libre"))

    def test_open_remote(self):
        stub = StubSatellite()
        self.addCleanup(stub.close)
        self.nodes.pair("libre", stub.url, "secret-token")
        stub.reply = (200, {"ok": True})
        asyncio.run(self.nodes.open_remote("libre", "https://example.test/a?b=1"))
        self.assertEqual(stub.calls, [("/api/open", "Bearer secret-token")])
        self.assertEqual(stub.bodies, [{"url": "https://example.test/a?b=1"}])
        stub.reply = (502, {"error": "could not open: no browser"})
        with self.assertRaisesRegex(
            SourceError, r"^node libre: HTTP 502: could not open: no browser$"
        ):
            asyncio.run(self.nodes.open_remote("libre", "https://example.test/"))

    def test_action_remote_unknown_node(self):
        with self.assertRaisesRegex(SourceError, "not paired"):
            asyncio.run(self.nodes.action_remote("ghost", "x", "go", {}, None))

    def test_packet_handling_and_silence_goes_offline(self):
        self.nodes.pair("libre", "http://10.0.0.5:8090", "t")
        pkt = {
            "app": DISCOVERY_TAG,
            "v": 1,
            "name": "libre",
            "role": "satellite",
            "port": 8090,
        }
        self.nodes.on_packet(json.dumps(pkt).encode(), ("10.0.0.5", 5555))
        self.nodes.on_packet(b"not json", ("10.0.0.9", 1))
        self.nodes.on_packet(json.dumps(dict(pkt, app="other")).encode(), ("x", 1))
        own = dict(pkt, name="home1", port=8088)
        self.nodes.on_packet(json.dumps(own).encode(), ("127.0.0.1", 1))
        st = self.nodes.status()
        self.assertEqual(len(st["discovered"]), 1)
        d = st["discovered"][0]
        self.assertEqual(
            (d["name"], d["host"], d["port"], d["url"], d["role"], d["paired"]),
            ("libre", "10.0.0.5", 8090, "http://10.0.0.5:8090", "satellite", True),
        )
        self.assertTrue(st["paired"][0]["online"])
        self.clock.t += nodes_mod.MIN_OFFLINE_AFTER + 1
        self.nodes.check()
        st = self.nodes.status()
        self.assertFalse(st["paired"][0]["online"])
        self.assertEqual(st["discovered"], [])
        self.assertEqual(
            self.events(), [("node.online", "libre"), ("node.offline", "libre")]
        )

    def test_discovered_is_capped(self):
        for i in range(nodes_mod.MAX_DISCOVERED + 10):
            self.clock.t += 0.001
            pkt = {"app": DISCOVERY_TAG, "v": 1, "name": "n%d" % i, "port": 1}
            self.nodes.on_packet(json.dumps(pkt).encode(), ("10.0.0.%d" % (i % 250), 1))
        names = {d["name"] for d in self.nodes.status()["discovered"]}
        self.assertEqual(len(names), nodes_mod.MAX_DISCOVERED)
        self.assertNotIn("n0", names)  # oldest dropped
        self.assertIn("n%d" % (nodes_mod.MAX_DISCOVERED + 9), names)

    def test_packets_use_the_settings_callable(self):
        calls = []

        def settings():
            calls.append(1)
            return {"node": {"name": "home1"}, "nodes": {}}

        n = Nodes(self.store, self.bus, "home", 8088, settings=settings)
        pkt = {"app": DISCOVERY_TAG, "v": 1, "name": "x", "port": 1}
        n.on_packet(json.dumps(pkt).encode(), ("10.0.0.1", 1))
        self.assertTrue(calls)

    def test_discovery_binds_to_given_host(self):
        port = free_udp_port()
        self.store.put_settings(
            {"node": {"name": "home1"}, "discovery": {"port": port, "every": "1s"}}
        )
        n = Nodes(self.store, self.bus, "home", 8088)

        async def go():
            await n.start("127.0.0.1")
            addr = n._transport.get_extra_info("sockname")
            await n.stop()
            return addr

        self.assertEqual(asyncio.run(go()), ("127.0.0.1", port))

    def test_udp_discovery_end_to_end(self):
        port = free_udp_port()
        settings = {
            "node": {"name": "home1"},
            "discovery": {"enabled": True, "port": port, "every": "50ms"},
        }
        self.store.put_settings(settings)
        other_dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, other_dir)
        other_store = Store(other_dir)
        other_store.put_settings(dict(settings, node={"name": "libre"}))
        listener = Nodes(self.store, self.bus, "home", 8088)
        announcer = Nodes(
            other_store, Bus(), "satellite", 8090, targets=[("127.0.0.1", port)]
        )

        async def go():
            await listener.start()
            # The announcer must not bind the same port (unicast goes to one socket).
            announcer._discovery = lambda s=None: (True, free_udp_port(), 0.05)
            await announcer.start()
            for _ in range(60):
                await asyncio.sleep(0.05)
                if listener.status()["discovered"]:
                    break
            await announcer.stop()
            await listener.stop()
            return listener.status()["discovered"]

        found = asyncio.run(go())
        self.assertEqual([(d["name"], d["port"]) for d in found], [("libre", 8090)])


if __name__ == "__main__":
    unittest.main()
