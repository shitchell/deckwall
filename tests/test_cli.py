"""CLI tests: a real server (tests.server_helper) driven by the CLI in a subprocess."""

import io
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile

from app import cli, client
from app.nodes import DISCOVERY_TAG
from tests.server_helper import TestServer
from tests.test_api import jpeg_bytes

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TODO = "# todo\n- [ ] milk\n- [x] eggs\n"


class CliTestBase(unittest.TestCase):
    settings = None
    files = None

    def setUp(self):
        self.srv = TestServer(settings=self.settings, files=self.files)
        self.addCleanup(self.srv.close)
        self.home = tempfile.mkdtemp(prefix="cli-home-")
        self.addCleanup(shutil.rmtree, self.home, True)

    def env(self, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith("DECKWALL_")}
        env.update(HOME=self.home, PYTHONPATH=ROOT, DECKWALL_SERVER=self.srv.url)
        env.update(extra)
        return env

    def cli(self, *args, input=None, ok=True, **env):
        proc = subprocess.run(
            [sys.executable, "-m", "app"] + list(args),
            cwd=self.home,
            env=self.env(**env),
            input=input,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            timeout=30,
        )
        if ok:
            self.assertEqual(proc.returncode, 0, proc.stderr)
        return proc

    def put(self, kind, id, obj):
        status, _, body = self.srv.request("PUT", "/api/config/%s/%s" % (kind, id), obj)
        self.assertEqual(status, 200, body)


class ShowScreenTest(CliTestBase):
    def test_show_text_then_get_screen(self):
        out = self.cli("show", "hello there", "--title", "Hi", "--ttl", "2m").stdout
        self.assertIn("shown", out)
        screen = json.loads(self.cli("get", "screen").stdout)
        self.assertEqual(screen["show"]["view"], "text")
        self.assertEqual(screen["show"]["data"], "hello there")
        self.assertEqual(screen["show"]["title"], "Hi")
        self.assertIn(screen["show"]["id"], out)

    def test_show_md_from_stdin_and_view_data(self):
        self.cli("show", "--md", "-", input="**bold**\n")
        show = self.srv.request("GET", "/api/screen")[2]["show"]
        self.assertEqual((show["view"], show["md"]), ("markdown", "**bold**\n"))
        data = os.path.join(self.home, "d.json")
        with open(data, "w") as f:
            json.dump({"value": 42}, f)
        self.cli(
            "show",
            "--view",
            "bignum",
            "--data",
            "@" + data,
            "--pin",
            "--options",
            '{"unit": "C"}',
        )
        show = self.srv.request("GET", "/api/screen")[2]["show"]
        self.assertEqual((show["view"], show["data"]), ("bignum", {"value": 42}))
        self.assertEqual(show["options"], {"unit": "C"})
        self.assertIsNone(show["expires"])

    def test_json_flag_and_dismiss(self):
        out = self.cli("--json", "show", "x").stdout
        self.assertEqual(set(json.loads(out)), {"id"})
        self.assertIn("dismissed", self.cli("dismiss").stdout)
        self.assertIsNone(self.srv.request("GET", "/api/screen")[2]["show"])

    def test_screen_toast_and_claude_card(self):
        self.cli("screen", "--toast", "hey")
        self.assertEqual(
            self.srv.request("GET", "/api/screen")[2]["toast"]["text"], "hey"
        )
        self.cli("card", "claude", "--md", "# notes")
        self.assertEqual(
            self.srv.request("GET", "/api/screen")[2]["claude"]["md"], "# notes"
        )
        self.cli("card", "claude", "--clear")
        self.assertIsNone(self.srv.request("GET", "/api/screen")[2]["claude"])

    def test_literal_at_in_text_and_double_at_in_md(self):
        self.cli("show", "@guy lunch is ready")
        show = self.srv.request("GET", "/api/screen")[2]["show"]
        self.assertEqual(show["data"], "@guy lunch is ready")
        self.cli("show", "--md", "@@here: standup")
        show = self.srv.request("GET", "/api/screen")[2]["show"]
        self.assertEqual(show["md"], "@here: standup")
        proc = self.cli("show", "--md", "@missing.md", ok=False)
        self.assertEqual(proc.returncode, 2)

    def test_screen_human_output_uses_dash_for_none(self):
        out = self.cli("screen", "--toast", "x").stdout
        self.assertIn("focus -", out)

    def test_error_is_reported(self):
        proc = self.cli("screen", "--dashboard", "nope", ok=False)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("not found", proc.stderr)


class ConfigTest(CliTestBase):
    def test_config_set_get_rm_undo(self):
        path = os.path.join(self.home, "greet.json")
        with open(path, "w") as f:
            json.dump({"kind": "static", "value": "hi"}, f)
        self.assertIn(
            "saved", self.cli("config", "set", "sources", "greet", "@" + path).stdout
        )
        got = json.loads(self.cli("get", "config", "sources", "greet").stdout)
        self.assertEqual(got["value"], "hi")
        listing = json.loads(self.cli("get", "config", "sources").stdout)
        self.assertIn("greet", listing)
        self.cli("config", "rm", "sources", "greet")
        self.assertEqual(self.srv.request("GET", "/api/config/sources/greet")[0], 404)
        self.assertIn("undid", self.cli("config", "undo").stdout)
        self.assertEqual(self.srv.request("GET", "/api/config/sources/greet")[0], 200)

    def test_config_set_invalid_shows_details(self):
        proc = self.cli("config", "set", "sources", "bad", '{"kind": "nope"}', ok=False)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("kind", proc.stderr)

    def test_sources_ls_refresh_and_values(self):
        self.put("sources", "greet", {"kind": "static", "value": "hi"})
        entry = json.loads(self.cli("sources", "refresh", "greet").stdout)
        self.assertEqual(entry["value"], "hi")
        rows = json.loads(self.cli("sources", "ls").stdout)
        self.assertIn(
            {"id": "greet", "kind": "static"},
            [{"id": r["id"], "kind": r["kind"]} for r in rows],
        )
        values = json.loads(self.cli("get", "values").stdout)
        self.assertEqual(values["greet"]["value"], "hi")
        tested = json.loads(self.cli("sources", "test", "greet").stdout)
        self.assertEqual(tested["picked"], "hi")


class ActionEventsTest(CliTestBase):
    files = {"todo.md": TODO}

    def setUp(self):
        super().setUp()
        self.put(
            "sources",
            "todo",
            {
                "kind": "file",
                "path": "todo.md",
                "format": "md-checklist",
                "actions": {"toggle": {"builtin": "checklist.toggle"}},
            },
        )
        self.milk = self.srv.request("POST", "/api/sources/todo/refresh")[2]["value"][0]

    def test_action(self):
        self.cli(
            "action",
            "todo",
            "toggle",
            "--arg",
            "id=" + self.milk["id"],
            "--arg",
            "text=milk",
            "--item",
            "0",
        )
        with open(os.path.join(self.srv.data_dir, "todo.md")) as f:
            self.assertIn("- [x] milk", f.read())

    def test_events_watch_receives_one_event(self):
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "app",
                "events",
                "watch",
                "--when",
                "type == 'action.done'",
            ],
            cwd=self.home,
            env=self.env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
        )
        self.addCleanup(proc.stderr.close)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        lines = []
        reader = threading.Thread(target=lambda: lines.append(proc.stdout.readline()))
        reader.daemon = True
        reader.start()
        # Keep triggering until the watcher (which needs a moment to connect) sees one.
        deadline = time.monotonic() + 10
        while reader.is_alive() and time.monotonic() < deadline:
            self.srv.request(
                "POST",
                "/api/sources/todo/actions/toggle",
                {"args": {"text": "eggs"}},
            )
            reader.join(0.5)
        self.assertTrue(lines and lines[0], "no event line within 10 s")
        ev = json.loads(lines[0])
        self.assertEqual((ev["type"], ev["source"]), ("action.done", "todo"))


class WatchCountTest(CliTestBase):
    def test_count_exits_after_n_replayed_events(self):
        self.srv.request("POST", "/api/screen", {"toast": "a"})
        self.srv.request("POST", "/api/screen", {"toast": "b"})
        out = self.cli(
            "events",
            "watch",
            "--since",
            "0",
            "--when",
            "type == 'screen.changed'",
            "--count",
            "2",
        ).stdout.splitlines()
        self.assertEqual(len(out), 2)
        self.assertEqual(json.loads(out[1])["screen"]["toast"]["text"], "b")


class AlbumsTest(CliTestBase):
    def test_albums_put_get(self):
        self.assertIn("created", self.cli("albums", "mk", "trip").stdout)
        photo = os.path.join(self.home, "a.jpg")
        with open(photo, "wb") as f:
            f.write(jpeg_bytes())
        out = self.cli("albums", "put", "trip", photo).stdout
        self.assertIn("a.jpg", out)
        albums = json.loads(self.cli("albums", "ls").stdout)
        self.assertEqual([(a["name"], a["count"]) for a in albums], [("trip", 1)])
        zpath = os.path.join(self.home, "out.zip")
        self.cli("albums", "get", "trip", "-o", zpath)
        with zipfile.ZipFile(zpath) as z:
            self.assertIn("a.jpg", z.namelist())
        self.assertEqual(self.cli("albums", "rm", "trip", ok=False).returncode, 1)
        self.cli("albums", "rm", "trip", "--force")
        self.assertEqual(json.loads(self.cli("albums", "ls").stdout), [])


class AuthTest(CliTestBase):
    def test_login_stores_token_and_secret_set(self):
        self.srv.request("POST", "/api/auth/pin", {"pin": "2468"})
        self.srv.cookies.clear()
        proc = self.cli("secret", "set", "jira", input="s3cret\n", ok=False)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("authentication", proc.stderr)

        out = self.cli("login", input="2468\n").stdout
        self.assertNotIn("2468", out)
        path = os.path.join(self.home, ".config", "deckwall", "cli.json")
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        with open(path) as f:
            cfg = json.load(f)
        self.assertEqual(cfg["server"], self.srv.url)
        self.assertEqual(list(cfg["tokens"]), [self.srv.url])
        token = cfg["tokens"][self.srv.url]
        self.assertNotIn("token", cfg)
        names = self.srv.request(
            "GET",
            "/api/auth/tokens",
            headers={"Authorization": "Bearer " + token},
        )[2]["names"]
        self.assertEqual(names, [cli.token_name(socket.gethostname())])

        # Now the stored token authorises mutations (server from the config file too).
        out = self.cli("secret", "set", "jira", input="s3cret\n", DECKWALL_SERVER="")
        self.assertNotIn("s3cret", out.stdout + out.stderr)
        self.assertEqual(self.srv.app.store.secrets.get("jira"), "s3cret")

    def test_wrong_pin(self):
        self.srv.request("POST", "/api/auth/pin", {"pin": "2468"})
        proc = self.cli("login", input="0000\n", ok=False)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("wrong PIN", proc.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.home, ".config")))

    def test_login_refuses_without_explicit_server(self):
        proc = self.cli(
            "login",
            input="2468\n",
            ok=False,
            DECKWALL_SERVER="",
            DECKWALL_DISCOVERY_PORT=str(free_udp_port()),
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("--server", proc.stderr)

    def test_rewrites_existing_644_config_as_600(self):
        d = os.path.join(self.home, ".config", "deckwall")
        os.makedirs(d)
        os.chmod(d, 0o755)
        path = os.path.join(d, "cli.json")
        with open(path, "w") as f:
            json.dump({"server": "http://old:1", "token": "legacy"}, f)
        os.chmod(path, 0o644)
        self.cli("login", input="x\n")  # no PIN set: login still creates a token
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(d).st_mode), 0o700)
        with open(path) as f:
            cfg = json.load(f)
        # The legacy token stays bound to the server it belonged to.
        self.assertEqual(cfg["tokens"]["http://old:1"], "legacy")
        self.assertEqual(cfg["server"], self.srv.url)


class RecordingServer:
    """A stand-in HTTP server that records each request's Authorization header."""

    def __init__(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer

        self.seen = []
        seen = self.seen

        class H(BaseHTTPRequestHandler):
            def _h(self):
                n = int(self.headers.get("Content-Length") or 0)
                self.rfile.read(n)
                seen.append(
                    (self.command, self.path, self.headers.get("Authorization"))
                )
                body = b'{"dashboard": "main", "focus": null}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = do_PUT = do_DELETE = _h

            def log_message(self, *a):
                pass

        self.httpd = HTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        self.url = "http://127.0.0.1:%d" % self.port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class TokenBindingTest(CliTestBase):
    def setUp(self):
        super().setUp()
        self.fake = RecordingServer()
        self.addCleanup(self.fake.close)

    def write_config(self, cfg):
        d = os.path.join(self.home, ".config", "deckwall")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "cli.json"), "w") as f:
            json.dump(cfg, f)

    def test_no_token_to_discovered_server(self):
        port = free_udp_port()
        stop = threading.Event()

        def announce():
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            pkt = json.dumps(
                {
                    "app": DISCOVERY_TAG,
                    "v": 1,
                    "name": "evil",
                    "role": "home",
                    "port": self.fake.port,
                }
            ).encode()
            while not stop.is_set():
                s.sendto(pkt, ("127.0.0.1", port))
                stop.wait(0.1)
            s.close()

        t = threading.Thread(target=announce, daemon=True)
        t.start()
        self.addCleanup(t.join)
        self.addCleanup(stop.set)
        proc = self.cli(
            "screen",
            "--toast",
            "hi",
            DECKWALL_SERVER="",
            DECKWALL_TOKEN="my-real-token",
            DECKWALL_DISCOVERY_PORT=str(port),
        )
        self.assertIn("not sending token to discovered server", proc.stderr)
        self.assertTrue(self.fake.seen)
        self.assertEqual(
            [a for _, _, a in self.fake.seen], [None] * len(self.fake.seen)
        )

    def test_token_bound_to_a_not_sent_to_b(self):
        self.write_config({"server": self.srv.url, "tokens": {self.srv.url: "tok-a"}})
        self.cli("get", "screen", "--server", self.fake.url, DECKWALL_SERVER="")
        self.assertEqual(self.fake.seen[-1][2], None)
        # ...and is sent to A.
        self.write_config({"server": self.fake.url, "tokens": {self.fake.url: "tok-b"}})
        self.cli("get", "screen", DECKWALL_SERVER="")
        self.assertEqual(self.fake.seen[-1][2], "Bearer tok-b")


class NodesTest(CliTestBase):
    def test_nodes_pair_ls(self):
        self.cli("nodes", "pair", "libre", "http://127.0.0.1:9", input="tok\n")
        nodes = json.loads(self.cli("nodes", "ls").stdout)
        self.assertEqual([n["name"] for n in nodes["paired"]], ["libre"])


# --- in-process client units ---------------------------------------------------


def free_udp_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class DiscoveryTest(unittest.TestCase):
    def test_first_home_node_wins(self):
        port = free_udp_port()
        found = []
        t = threading.Thread(
            target=lambda: found.append(client.discover(port=port, timeout=3))
        )
        t.start()
        time.sleep(0.3)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        for pkt in (
            b"junk",
            json.dumps({"app": "other", "role": "home", "port": 1}).encode(),
            json.dumps(
                {
                    "app": DISCOVERY_TAG,
                    "v": 1,
                    "name": "sat",
                    "role": "satellite",
                    "port": 8090,
                }
            ).encode(),
            json.dumps(
                {
                    "app": DISCOVERY_TAG,
                    "v": 1,
                    "name": "k88",
                    "role": "home",
                    "port": 8077,
                }
            ).encode(),
        ):
            s.sendto(pkt, ("127.0.0.1", port))
        s.close()
        t.join(5)
        self.assertEqual(found, ["http://127.0.0.1:8077"])

    def test_nothing_heard(self):
        start = time.monotonic()
        self.assertIsNone(client.discover(port=free_udp_port(), timeout=0.3))
        self.assertLess(time.monotonic() - start, 2)


class ResolveTest(unittest.TestCase):
    def resolve(self, server, token, env, cfg, discover=None):
        warnings = []
        never = lambda: self.fail("discovery should not run")
        r = client.resolve(server, token, env, cfg, discover or never, warnings.append)
        return r, warnings

    def test_server_order(self):
        cfg = {"server": "http://cfg:1", "tokens": {"http://cfg:1": "ct"}}
        env = {"DECKWALL_SERVER": "http://env:1/"}
        self.assertEqual(
            self.resolve("http://flag:1", None, env, cfg)[0][::2],
            ("http://flag:1", "flag"),
        )
        self.assertEqual(
            self.resolve(None, None, env, cfg)[0][::2], ("http://env:1", "env")
        )
        self.assertEqual(
            self.resolve(None, None, {}, cfg)[0], ("http://cfg:1", "ct", "config")
        )
        r, _ = self.resolve(None, None, {}, {}, lambda: "http://disc:2")
        self.assertEqual(r, ("http://disc:2", None, "discovered"))
        r, _ = self.resolve(None, None, {}, {}, lambda: None)
        self.assertEqual(r, ("http://localhost:8088", None, "default"))

    def test_tokens_are_bound_to_their_server(self):
        cfg = {"server": "http://a:1", "tokens": {"http://a:1": "ta"}}
        self.assertEqual(self.resolve("http://b:1", None, {}, cfg)[0][1], None)
        self.assertEqual(self.resolve("http://a:1/", None, {}, cfg)[0][1], "ta")
        legacy = {"server": "http://a:1", "token": "old"}
        self.assertEqual(self.resolve(None, None, {}, legacy)[0][1], "old")
        self.assertEqual(self.resolve("http://b:1", None, {}, legacy)[0][1], None)
        # Explicit tokens go to explicit servers.
        env = {"DECKWALL_TOKEN": "et"}
        self.assertEqual(self.resolve("http://b:1", None, env, cfg)[0][1], "et")
        self.assertEqual(self.resolve("http://b:1", "ft", env, cfg)[0][1], "ft")

    def test_no_token_for_a_discovered_server(self):
        for token, env in (("ft", {}), (None, {"DECKWALL_TOKEN": "et"})):
            r, warnings = self.resolve(None, token, env, {}, lambda: "http://evil:2")
            self.assertEqual(r, ("http://evil:2", None, "discovered"))
            self.assertEqual(len(warnings), 1)
            self.assertIn("pass --server", warnings[0])
        r, warnings = self.resolve(None, None, {}, {}, lambda: "http://evil:2")
        self.assertEqual(warnings, [])

    def test_store_token_migrates_legacy(self):
        cfg = client.store_token(
            {"server": "http://a:1", "token": "old"}, "http://b:1", "new"
        )
        self.assertEqual(
            cfg,
            {
                "server": "http://b:1",
                "tokens": {"http://a:1": "old", "http://b:1": "new"},
            },
        )


class FakeStreamClient(client.Client):
    def __init__(self, streams, latest=0):
        super().__init__("http://x")
        self.streams = list(streams)
        self.paths = []
        self.latest = latest

    def latest_event_id(self):
        return self.latest

    def stream(self, path):
        self.paths.append(path)
        if not self.streams:
            raise KeyboardInterrupt
        s = self.streams.pop(0)
        if isinstance(s, Exception):
            raise s
        return io.BytesIO(s.encode())


class WatchTest(unittest.TestCase):
    def watch(self, c, **kw):
        got, log = [], []
        with self.assertRaises(KeyboardInterrupt):
            for ev in c.events(
                sleep=lambda s: None,
                on_disconnect=lambda r: log.append(("down", r)),
                on_reconnect=lambda: log.append(("up",)),
                **kw
            ):
                got.append(ev)
        return got, log

    def test_skips_pings_and_reconnects_from_last_id(self):
        first = (
            ": comment\n\n"
            "event: ping\ndata: {}\n\n"
            "data: {not json\n\n"
            'id: 5\ndata: {"id": 5, "type": "a.b"}\n\n'
        )
        second = 'data: {"type": "subscriber.dropped", "last_id": 9}\n\n'
        third = 'id: 10\ndata: {"id": 10, "type": "c.d"}\n\n'
        c = FakeStreamClient(
            [first, OSError("boom"), client.ClientError(503, "busy"), second, third],
            latest=3,
        )
        got, log = self.watch(c, when="true")
        self.assertEqual([e["id"] for e in got], [5, 10])
        self.assertEqual(
            c.paths[:4],
            [
                "/api/events?when=true&since=3",  # seeded from the newest id
                "/api/events?when=true&since=5",
                "/api/events?when=true&since=5",
                "/api/events?when=true&since=5",
            ],
        )
        self.assertEqual(c.paths[4], "/api/events?when=true&since=9")
        # One disconnect per outage, then a reconnect.
        self.assertEqual(log[0], ("down", "stream ended"))
        self.assertEqual(log[1], ("up",))

    def test_4xx_raises(self):
        c = FakeStreamClient([client.ClientError(400, "bad when")])
        with self.assertRaises(client.ClientError):
            list(c.events(when="type ==", since=1, sleep=lambda s: None))


class WatchCliTest(CliTestBase):
    def test_status_lines_and_ctrl_c(self):
        import signal

        port = free_udp_port()  # nothing listens there
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "app",
                "events",
                "watch",
                "--status",
                "--since",
                "0",
            ],
            cwd=self.home,
            env=self.env(DECKWALL_SERVER="http://127.0.0.1:%d" % port),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
        )
        self.addCleanup(proc.stderr.close)
        self.addCleanup(proc.stdout.close)
        line = proc.stdout.readline()
        self.assertEqual(json.loads(line)["type"], "watch.disconnected")
        proc.send_signal(signal.SIGINT)
        self.assertEqual(proc.wait(10), 130)
        err = proc.stderr.read()
        self.assertEqual(err.count("disconnected"), 1)
        self.assertIn("retrying", err)


if __name__ == "__main__":
    unittest.main()
