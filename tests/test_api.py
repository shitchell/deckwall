"""End-to-end API tests: a real server on a temp data dir and an ephemeral port."""

import asyncio
import http.client
import http.server
import io
import json
import os
import socket
import subprocess
import threading
import time
import unittest
import zipfile
from unittest import mock

from app import auth as auth_mod
from app.albums import find_tool
from app.nodes import DISCOVERY_TAG
from app.config import SECRET_PIN
from app import api as api_mod
from app import units
from app import server as server_mod
from tests.server_helper import TestServer

TODO = "# todo\n- [ ] milk\n- [x] eggs\nnot an item\n- [ ] bread\n"


def jpeg_bytes():
    """A small real JPEG (ImageMagick) or, without it, a JPEG-ish stub."""
    tool = find_tool()
    if tool:
        out = subprocess.run(
            tool + ["-size", "64x48", "xc:red", "jpg:-"], stdout=subprocess.PIPE
        )
        if out.returncode == 0 and out.stdout:
            return out.stdout
    return b"\xff\xd8\xff\xe0fakejpeg\xff\xd9"


class ApiTestBase(unittest.TestCase):
    settings = None
    files = None

    def setUp(self):
        self.srv = TestServer(settings=self.settings, files=self.files)
        self.addCleanup(self.srv.close)

    def req(self, *a, **kw):
        return self.srv.request(*a, **kw)

    def put(self, kind, id, obj):
        status, _, body = self.req("PUT", "/api/config/%s/%s" % (kind, id), obj)
        self.assertEqual(status, 200, body)
        return body

    def wait(self, pred, timeout=5.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if pred():
                return True
            time.sleep(0.05)
        return False


class BasicsTest(ApiTestBase):
    def test_health(self):
        status, _, body = self.req("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["role"], "home")
        self.assertEqual(body["auth"], {"pin": False, "authenticated": True})
        for k in ("version", "node", "uptime"):
            self.assertIn(k, body)

    def test_reserved_claude_objects_exist_without_undo_entries(self):
        for kind in ("sources", "cards", "dashboards"):
            status, _, body = self.req("GET", "/api/config/%s/claude" % kind)
            self.assertEqual(status, 200, kind)
        self.assertEqual(
            self.req("GET", "/api/config/cards/claude")[2]["view"], "claude"
        )
        # the claude card fills the screen in both orientations
        layouts = self.req("GET", "/api/config/dashboards/claude")[2]["layouts"]
        for o in ("landscape", "portrait"):
            self.assertEqual(
                layouts[o], {"grid": [1, 1], "place": {"claude": [0, 0, 1, 1]}}, o
            )
        status, _, body = self.req("POST", "/api/config/undo")
        self.assertEqual(status, 409)
        self.assertEqual(body["error"], "nothing to undo")

    def test_ui_pages_and_static(self):
        status, headers, _ = self.req("GET", "/")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/html"))
        status, headers, _ = self.req("GET", "/ui/js/api.js")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/javascript"))

    def test_content_type_guard(self):
        status, _, body = self.req(
            "POST",
            "/api/show",
            raw=b'{"data":"x"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status, 415)
        status, _, _ = self.req("POST", "/api/show", raw=b'{"data":"x"}')
        self.assertEqual(status, 415)  # no Content-Type at all
        status, _, _ = self.req(
            "PUT",
            "/api/config/sources/x",
            raw=b"--b--",
            headers={"Content-Type": "multipart/form-data; boundary=b"},
        )
        self.assertEqual(status, 415)  # multipart only on the upload route
        # An empty body without Content-Type is fine (e.g. undo, logout).
        self.assertEqual(self.req("POST", "/api/logout")[0], 200)
        self.assertEqual(self.req("POST", "/api/show", {"data": "x"})[0], 200)

    def test_null_origin_rejected(self):
        status, _, _ = self.req(
            "POST", "/api/config/undo", raw=b"", headers={"Origin": "null"}
        )
        self.assertEqual(status, 403)
        status, _, _ = self.req("GET", "/api/config", headers={"Origin": "null"})
        self.assertEqual(status, 403)
        status, _, _ = self.req(
            "POST", "/api/show", {"data": "x"}, headers={"Origin": self.srv.url}
        )
        self.assertEqual(status, 200)

    def test_unknown_route_and_bad_json(self):
        self.assertEqual(self.req("GET", "/api/nope")[0], 404)
        status, _, _ = self.req(
            "POST",
            "/api/show",
            raw=b"{bad",
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 400)

    def test_logs(self):
        status, _, body = self.req("GET", "/api/logs?lines=50")
        self.assertEqual(status, 200)
        self.assertTrue(any("listening" in line for line in body["lines"]))
        self.assertTrue(
            os.path.exists(os.path.join(self.srv.data_dir, "logs", "server.log"))
        )


class ConfigTest(ApiTestBase):
    def test_crud_validation_undo(self):
        src = {"id": "greeting", "kind": "static", "value": "hi"}
        body = self.put("sources", "greeting", src)
        self.assertEqual(body, {"obj": src, "warnings": []})
        self.assertEqual(self.req("GET", "/api/config/sources/greeting")[2], src)
        cfg = self.req("GET", "/api/config")[2]
        self.assertIn("greeting", cfg["sources"])
        self.assertIn("plugins", cfg)
        self.assertNotIn("secrets", cfg)

        status, _, body = self.req("PUT", "/api/config/sources/bad", {"kind": "nope"})
        self.assertEqual(status, 422)
        self.assertTrue(body["details"])

        card = self.put("cards", "c1", {"view": "text", "source": "missing"})
        self.assertEqual(card["warnings"], ["unknown source 'missing'"])

        self.assertEqual(self.req("PUT", "/api/config/widgets/x", {})[0], 404)
        self.assertEqual(self.req("PUT", "/api/config/sources/Bad%20Id", {})[0], 400)
        self.assertEqual(self.req("GET", "/api/config/sources/absent")[0], 404)

        self.assertEqual(self.req("DELETE", "/api/config/sources/greeting")[0], 200)
        self.assertEqual(self.req("GET", "/api/config/sources/greeting")[0], 404)
        self.assertEqual(self.req("DELETE", "/api/config/sources/greeting")[0], 404)

        backups = self.req("GET", "/api/config/backups")[2]
        self.assertEqual(backups[0]["op"], "delete")
        status, _, body = self.req("POST", "/api/config/undo")
        self.assertEqual((status, body["id"], body["op"]), (200, "greeting", "delete"))
        self.assertEqual(self.req("GET", "/api/config/sources/greeting")[2], src)

    def test_settings(self):
        status, _, body = self.req("GET", "/api/config/settings")
        self.assertEqual(status, 200)
        self.assertEqual(set(body), {"raw", "effective", "problems"})
        status, _, body = self.req(
            "PATCH", "/api/config/settings", {"theme": "daylight"}
        )
        self.assertEqual(status, 200, body)
        eff = self.req("GET", "/api/config/settings")[2]["effective"]
        self.assertEqual(eff["theme"], "daylight")
        self.assertFalse(eff["discovery"]["enabled"])  # merged, not replaced
        for bad in (
            {"auth": {"pin": "1234"}},
            {"node": {"token": "x"}},
            {"nodes": {"libre": {"url": "http://x", "token": "t"}}},
        ):
            status, _, body = self.req("PUT", "/api/config/settings", bad)
            self.assertEqual(status, 422, bad)
        self.assertEqual(
            self.req("PUT", "/api/config/settings", {"theme": "x"})[0], 200
        )
        raw = self.req("GET", "/api/config/settings")[2]["raw"]
        self.assertEqual(raw, {"theme": "x"})


class MenusTest(ApiTestBase):
    LABELS = [
        "Refresh",
        "Unfocus",
        "Focus",
        "Hide until tomorrow",
        "Edit card",
        "Menu\u2026",
    ]

    def test_card_menu_seeded_without_undo_entry(self):
        status, _, body = self.req("GET", "/api/config/menus/card")
        self.assertEqual(status, 200)
        self.assertEqual(body["id"], "card")
        self.assertEqual(body["title"], "{{card.title}}")
        self.assertEqual([i["label"] for i in body["items"]], self.LABELS)
        self.assertEqual(
            body["items"][4]["do"], {"open": "/settings#cards/{{card.id|urlencode}}"}
        )
        self.assertIn("card", self.req("GET", "/api/config")[2]["menus"])
        status, _, body = self.req("POST", "/api/config/undo")
        self.assertEqual((status, body["error"]), (409, "nothing to undo"))

    def test_edited_card_menu_survives_restart(self):
        edited = {"id": "card", "items": [{"label": "Only", "do": "refresh"}]}
        self.put("menus", "card", edited)
        again = TestServer(data_dir=self.srv.data_dir)
        self.addCleanup(again.close)
        self.assertEqual(again.request("GET", "/api/config/menus/card")[2], edited)

    def test_card_menu_not_reserved(self):
        self.assertEqual(self.req("DELETE", "/api/config/menus/card")[0], 200)
        self.assertEqual(self.req("GET", "/api/config/menus/card")[0], 404)
        status, _, body = self.req(
            "PUT", "/api/config/menus/card", {"items": [{"label": 1}]}
        )
        self.assertEqual(status, 422)


class SecretsAndAuthTest(ApiTestBase):
    def test_secrets_write_only(self):
        self.assertEqual(
            self.req("PUT", "/api/secrets/jira_token", {"value": "s3cret"})[0], 200
        )
        status, _, body = self.req("GET", "/api/secrets")
        self.assertEqual(body, {"names": ["jira_token"]})
        self.assertEqual(self.req("GET", "/api/secrets/jira_token")[0], 405)
        for path in ("/api/config", "/api/config/settings", "/api/health"):
            self.assertNotIn("s3cret", json.dumps(self.req("GET", path)[2]))
        self.assertEqual(
            self.req("PUT", "/api/secrets/_auth.pin", {"value": "x"})[0], 400
        )
        self.assertEqual(self.req("PUT", "/api/secrets/x", {"value": 5})[0], 400)
        self.assertEqual(self.req("DELETE", "/api/secrets/jira_token")[0], 200)
        self.assertEqual(self.req("DELETE", "/api/secrets/jira_token")[0], 404)

    def test_pin_cookie_and_token(self):
        # Use cheap hashing so the test is quick; the API path is unchanged.
        self.srv.app.auth.iterations = 1000
        status, _, body = self.req("POST", "/api/auth/pin", {"pin": "2468"})
        self.assertEqual((status, body["pin"]), (200, True))
        self.assertIn("session", self.srv.cookies)  # the setter stays logged in
        self.assertNotIn("_auth.pin", self.req("GET", "/api/secrets")[2]["names"])
        stored = self.srv.app.store.secrets.get(SECRET_PIN)
        self.assertNotIn("2468", stored)
        session = self.srv.cookies.pop("session")

        # Unauthenticated: mutations 401; protected GETs 401; public GETs fine.
        self.assertEqual(self.req("POST", "/api/show", {"data": "x"})[0], 401)
        self.assertEqual(self.req("GET", "/api/secrets")[0], 401)
        self.assertEqual(self.req("GET", "/api/logs")[0], 401)
        self.assertEqual(self.req("GET", "/api/screen")[0], 200)
        cfg = self.req("GET", "/api/config")[2]
        self.assertNotIn("auth", cfg["settings"])
        health = self.req("GET", "/api/health")[2]
        self.assertEqual(health["auth"], {"pin": True, "authenticated": False})

        # Wrong PIN, then right PIN (cookie).
        self.assertEqual(self.req("POST", "/api/login", {"pin": "0000"})[0], 401)
        status, headers, _ = self.req("POST", "/api/login", {"pin": "2468"})
        self.assertEqual(status, 200)
        self.assertIn("HttpOnly", headers["set-cookie"])
        self.assertEqual(self.req("POST", "/api/show", {"data": "x"})[0], 200)
        self.assertIn("auth", self.req("GET", "/api/config")[2]["settings"])
        self.assertEqual(
            self.req(
                "POST",
                "/api/show",
                {"data": "x"},
                headers={"Cookie": "session=" + session},
            )[0],
            200,
        )

        # API token.
        status, _, body = self.req("POST", "/api/auth/tokens", {"name": "cli-test"})
        self.assertEqual(status, 201)
        token = body["token"]
        self.assertEqual(
            self.req("GET", "/api/auth/tokens")[2], {"names": ["cli-test"]}
        )
        self.req("POST", "/api/logout")
        self.assertNotIn("session", self.srv.cookies)
        bearer = {"Authorization": "Bearer " + token}
        self.assertEqual(
            self.req("POST", "/api/show", {"data": "x"}, headers=bearer)[0], 200
        )
        self.assertEqual(
            self.req(
                "POST",
                "/api/show",
                {"data": "x"},
                headers={"Authorization": "Bearer no"},
            )[0],
            401,
        )
        self.assertEqual(
            self.req("DELETE", "/api/auth/tokens/cli-test", headers=bearer)[0], 200
        )
        self.assertEqual(
            self.req("POST", "/api/show", {"data": "x"}, headers=bearer)[0], 401
        )

    def test_login_throttle(self):
        self.srv.app.auth.iterations = 1000
        self.req("POST", "/api/auth/pin", {"pin": "1357"})
        self.srv.cookies.clear()
        for _ in range(5):
            self.assertEqual(self.req("POST", "/api/login", {"pin": "0"})[0], 401)
        status, headers, _ = self.req("POST", "/api/login", {"pin": "1357"})
        self.assertEqual(status, 429)
        self.assertIn("retry-after", headers)

    def test_login_without_pin(self):
        status, _, body = self.req("POST", "/api/login", {"pin": "x"})
        self.assertEqual((status, body), (200, {"ok": True, "pin": False}))


class LiveTest(ApiTestBase):
    def test_screen_reload_reaches_live_clients(self):
        def trigger(_events):
            status, _, body = self.req("POST", "/api/screen/reload")
            self.assertEqual((status, body), (200, {"ok": True}))

        events = self.srv.sse("/api/live", count=2, after=trigger)
        self.assertEqual(events[1]["event"], "reload")

    def test_snapshot_then_value_and_config_deltas(self):
        self.put("sources", "greet", {"id": "greet", "kind": "static", "value": "hi"})
        status, _, entry = self.req("POST", "/api/sources/greet/refresh")
        self.assertEqual((status, entry["value"], entry["state"]), (200, "hi", "ok"))

        def trigger(_events):
            self.put(
                "sources", "greet", {"id": "greet", "kind": "static", "value": "yo"}
            )
            self.req("POST", "/api/sources/greet/refresh")

        events = self.srv.sse("/api/live", count=3, after=trigger)
        snap = events[0]
        self.assertEqual(snap["event"], "snapshot")
        self.assertEqual(
            set(snap["data"]), {"config", "values", "screen", "nodes", "ui"}
        )
        # a fingerprint of the UI files: pages reload when it changes (a deploy)
        self.assertRegex(snap["data"]["ui"], r"^[0-9a-f]{12}$")
        self.assertEqual(snap["data"]["values"]["greet"]["value"], "hi")
        self.assertEqual(snap["data"]["screen"]["dashboard"], "main")
        self.assertEqual(snap["data"]["nodes"], {"paired": [], "discovered": []})
        self.assertIn("plugins", snap["data"]["config"])
        by_type = {e["event"]: e for e in events[1:]}
        cfg = by_type["config"]["data"]
        self.assertEqual(
            (cfg["kind"], cfg["id"], cfg["op"], cfg["obj"]["value"]),
            ("sources", "greet", "put", "yo"),
        )
        val = by_type["value"]["data"]
        self.assertEqual(
            (val["source"], val["value"], val["state"]), ("greet", "yo", "ok")
        )
        for k in ("at", "error", "ms"):
            self.assertIn(k, val)
        self.assertTrue(by_type["value"]["id"].isdigit())

    def test_large_value_frame_carries_full_value(self):
        """Bus events omit values over 2 KB; /api/live value frames must not."""
        big = "z" * 5000
        self.put("sources", "big", {"id": "big", "kind": "static", "value": "a"})
        self.req("POST", "/api/sources/big/refresh")

        def trigger(_events):
            self.put("sources", "big", {"id": "big", "kind": "static", "value": big})
            self.req("POST", "/api/sources/big/refresh")

        events = self.srv.sse("/api/live", count=3, after=trigger)
        (val,) = [e for e in events if e["event"] == "value"]
        self.assertEqual(val["data"]["value"], big)
        changed = [
            e
            for e in self.srv.app.bus.recent(limit=None)
            if e["type"] == "source.changed" and e["source"] == "big"
        ]
        self.assertNotIn("value", changed[-1])
        self.assertTrue(changed[-1]["value_omitted"])

    def test_screen_delta_on_focus(self):
        def trigger(_events):
            self.req("POST", "/api/screen", {"focus": "c1"})

        events = self.srv.sse("/api/live", count=2, after=trigger)
        self.assertEqual(events[1]["event"], "screen")
        self.assertEqual(events[1]["data"]["focus"], "c1")

    def test_named_ping_events(self):
        self.srv.app.sse_ping = 0.1
        events = self.srv.sse("/api/live", count=3, skip_pings=False, timeout=5)
        self.assertEqual(events[0]["event"], "snapshot")
        self.assertEqual([e["event"] for e in events[1:]], ["ping", "ping"])
        self.assertEqual(events[1]["data"], {})
        self.assertNotIn("id", events[1])

    def test_last_event_id_query_accepted(self):
        events = self.srv.sse("/api/live?last_event_id=3", count=1)
        self.assertEqual(events[0]["event"], "snapshot")
        status, _, _ = self.req("GET", "/api/live?last_event_id=abc")
        self.assertEqual(status, 400)


class WiringTest(ApiTestBase):
    def test_cached_settings_reader_and_connection_cap(self):
        app = self.srv.app
        self.assertEqual(app.scheduler._settings, app.settings)
        self.assertEqual(app.albums.settings_getter, app.settings)
        self.assertEqual(app.http.max_connections, 64)


class UnitsPrefsTest(ApiTestBase):
    settings = {"clock": "12h"}

    def test_settings_set_the_system_prefs_and_the_when_context(self):
        self.addCleanup(units.set_system, None)
        app = self.srv.app
        app.settings()
        self.assertEqual(units.system()["clock"], "12h")
        self.assertEqual(app.context()["settings"], {"clock": "12h", "units": "metric"})
        path = os.path.join(app.store.dir, "settings.json")
        with open(path, "w") as f:
            json.dump({"units": "imperial", "discovery": {"enabled": False}}, f)
        app.settings()
        self.assertEqual(units.system(), {"clock": "24h", "units": "imperial"})
        self.assertEqual(app.context()["settings"], units.system())

    def test_source_templates_pick_up_a_hand_edited_settings_file(self):
        # The scheduler renders source fields with units.system(); a hand edit of
        # settings.json must reach them without anything else calling settings() first.
        from app.sources import run_source

        self.addCleanup(units.set_system, None)
        app = self.srv.app
        app.settings()
        for clock in ("12h", "24h"):
            with open(os.path.join(app.data_dir, clock + ".txt"), "w") as f:
                f.write(clock)
        src = {"id": "c", "kind": "file", "path": "{{ settings.clock }}.txt"}
        self.assertEqual(asyncio.run(run_source(src, app.source_ctx)), "12h")
        path = os.path.join(app.store.dir, "settings.json")
        with open(path, "w") as f:
            json.dump({"clock": "24h", "discovery": {"enabled": False}}, f)
        self.assertEqual(asyncio.run(run_source(src, app.source_ctx)), "24h")


class ScreenShowTest(ApiTestBase):
    def test_screen_control(self):
        self.assertEqual(
            self.req("POST", "/api/screen", {"dashboard": "ghost"})[0], 404
        )
        self.put("dashboards", "work", {"id": "work", "cards": []})
        status, _, st = self.req(
            "POST", "/api/screen", {"dashboard": "work", "toast": "hey"}
        )
        self.assertEqual((status, st["dashboard"], st["manual"]), (200, "work", True))
        self.assertEqual(st["toast"]["text"], "hey")
        st = self.req("POST", "/api/screen", {"dashboard": "auto"})[2]
        self.assertEqual((st["dashboard"], st["manual"]), ("main", False))
        self.assertEqual(self.req("POST", "/api/screen", {"focus": 5})[0], 400)
        self.assertEqual(self.req("GET", "/api/screen")[2]["dashboard"], "main")

    def test_show_dismiss_history(self):
        status, _, body = self.req(
            "POST", "/api/show", {"title": "Hi", "md": "**x**", "ttl": "1m"}
        )
        self.assertEqual(status, 200)
        sid = body["id"]
        show = self.req("GET", "/api/screen")[2]["show"]
        self.assertEqual(
            (show["id"], show["view"], show["md"]), (sid, "markdown", "**x**")
        )
        self.assertAlmostEqual(show["expires"] - show["at"], 60, places=3)
        self.assertEqual(self.req("POST", "/api/show", {"js": "x"})[0], 400)
        self.assertEqual(
            self.req("DELETE", "/api/show?id=other")[2]["dismissed"], False
        )
        self.assertEqual(
            self.req("DELETE", "/api/show?id=" + sid)[2]["dismissed"], True
        )
        self.assertIsNone(self.req("GET", "/api/screen")[2]["show"])
        hist = self.req("GET", "/api/show/history")[2]
        self.assertEqual((hist[0]["id"], hist[0]["reason"]), (sid, "api"))
        recent = self.req(
            "GET", "/api/events/recent?when=type%20==%20'show.dismissed'"
        )[2]
        self.assertEqual(recent[-1]["show_id"], sid)

    def test_claude_card(self):
        status, _, body = self.req(
            "PUT", "/api/claude/card", {"view": "bignum", "data": 7}
        )
        self.assertEqual((status, body["view"], body["data"]), (200, "bignum", 7))
        self.assertEqual(self.req("GET", "/api/screen")[2]["claude"]["data"], 7)
        self.assertEqual(self.req("PUT", "/api/claude/card", {"ttl": "1m"})[0], 400)
        self.assertEqual(self.req("DELETE", "/api/claude/card")[0], 200)
        self.assertIsNone(self.req("GET", "/api/screen")[2]["claude"])

    def test_client_event(self):
        self.assertEqual(
            self.req("POST", "/api/client/event", {"type": "other"})[0], 400
        )
        status, _, _ = self.req(
            "POST",
            "/api/client/event",
            {"type": "card.tap", "card": "todo", "dashboard": "main", "item": 2},
        )
        self.assertEqual(status, 200)
        ev = self.req("GET", "/api/events/recent?limit=1")[2][0]
        self.assertEqual((ev["type"], ev["card"], ev["item"]), ("card.tap", "todo", 2))


class EventsAndActionsTest(ApiTestBase):
    files = {"todo.md": TODO}

    def test_checklist_action_emits_action_done(self):
        self.put(
            "sources",
            "todo",
            {
                "id": "todo",
                "kind": "file",
                "path": "todo.md",
                "format": "md-checklist",
                "actions": {"toggle": {"builtin": "checklist.toggle"}},
            },
        )
        items = self.req("POST", "/api/sources/todo/refresh")[2]["value"]
        milk = items[0]

        def trigger(_events):
            status, _, body = self.req(
                "POST",
                "/api/sources/todo/actions/toggle",
                {"args": {"id": milk["id"], "text": milk["text"]}, "item": 0},
            )
            self.assertEqual(status, 200, body)

        t = threading.Timer(0.3, trigger, args=([],))
        t.start()
        events = self.srv.sse("/api/events?when=type%20==%20'action.done'", count=1)
        t.join()
        ev = events[0]["data"]
        self.assertEqual(
            (ev["type"], ev["source"], ev["action"], ev["item"]),
            ("action.done", "todo", "toggle", 0),
        )
        self.assertEqual(events[0]["id"], str(ev["id"]))
        with open(os.path.join(self.srv.data_dir, "todo.md")) as f:
            self.assertIn("- [x] milk", f.read())
        values = self.req("GET", "/api/values")[2]
        self.assertTrue(values["todo"]["value"][0]["done"])

        # since / Last-Event-ID replay
        replay = self.srv.sse("/api/events?since=%d" % (ev["id"] - 1), count=1)
        self.assertEqual(replay[0]["data"]["id"], ev["id"])
        replay = self.srv.sse(
            "/api/events?since=0&when=type%20==%20'action.done'",
            count=1,
            headers={"Last-Event-ID": str(ev["id"] - 1)},
        )
        self.assertEqual(replay[0]["data"]["id"], ev["id"])

        self.assertEqual(self.req("POST", "/api/sources/todo/actions/nope", {})[0], 404)
        self.assertEqual(
            self.req("POST", "/api/sources/ghost/actions/toggle", {})[0], 404
        )
        status, _, body = self.req(
            "POST",
            "/api/sources/todo/actions/toggle",
            {"args": {"id": "99", "text": "zzz"}},
        )
        self.assertEqual(status, 502)
        self.assertIn("error", body)

    def test_bad_when_is_400(self):
        self.assertEqual(self.req("GET", "/api/events?when=type%20==")[0], 400)
        self.assertEqual(self.req("GET", "/api/events/recent?when=((")[0], 400)
        self.assertEqual(self.req("GET", "/api/events?since=x")[0], 400)

    def test_source_test_endpoint(self):
        status, _, body = self.req(
            "POST",
            "/api/sources/draft/test",
            {"kind": "static", "value": {"a": [1, 2]}, "pick": "$.a[1]"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            (body["raw"], body["picked"], body["error"]), ({"a": [1, 2]}, 2, None)
        )
        self.assertEqual(
            self.req("POST", "/api/sources/draft/test", {"kind": "zzz"})[0], 422
        )
        self.assertEqual(self.req("POST", "/api/sources/ghost/test")[0], 404)

    def test_client_state_marks_sources_in_use(self):
        self.put("sources", "greet", {"id": "greet", "kind": "static", "value": "hi"})
        self.put("sources", "other", {"id": "other", "kind": "static", "value": 1})
        self.put(
            "cards",
            "greet-card",
            {"id": "greet-card", "view": "text", "source": "other"},
        )
        status, _, body = self.req(
            "POST",
            "/api/client/state",
            {
                "orientation": "portrait",
                "screen_on": True,
                "battery": 80,
                "charging": False,
                "online": True,
                "dashboard": "main",
                "visible_cards": ["greet", "greet-card", "nonexistent"],
            },
        )
        self.assertEqual(status, 200, body)
        self.assertEqual(body["in_use"], ["greet", "other"])
        self.assertTrue(
            self.wait(
                lambda: set(self.req("GET", "/api/values")[2]) >= {"greet", "other"}
            )
        )
        ev = self.req("GET", "/api/events/recent?when=type%20==%20'client.state'")[2][
            -1
        ]
        self.assertEqual((ev["orientation"], ev["battery"]), ("portrait", 80))
        ctx = self.srv.on_loop(self.srv.app.context)
        self.assertEqual(
            (ctx["orientation"], ctx["screen"]["on"], ctx["battery"]),
            ("portrait", True, 80),
        )


class TodoSourceActionsTest(ApiTestBase):
    settings = {
        "node": {"name": "k88"},
        "todo": {"providers": {"text": {"kind": "text", "path": "t.md"}}},
    }
    files = {"t.md": "- [ ] Milk <!-- id:mk01 -->\n"}

    def test_implicit_toggle_flips_and_emits(self):
        self.put("sources", "t", {"id": "t", "kind": "todo"})
        value = self.req("POST", "/api/sources/t/refresh")[2]["value"]
        self.assertEqual(value["items"][0]["key"], "k88:text/mk01")

        def trigger():
            status, _, body = self.req(
                "POST",
                "/api/sources/t/actions/toggle",
                {"args": {"provider": "k88:text", "id": "mk01"}},
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(body["result"]["changes"], [{"id": "mk01", "done": True}])

        t = threading.Timer(0.3, trigger)
        t.start()
        events = self.srv.sse("/api/events?when=type%20==%20'action.done'", count=1)
        t.join()
        ev = events[0]["data"]
        self.assertEqual((ev["source"], ev["action"]), ("t", "toggle"))
        with open(os.path.join(self.srv.data_dir, "t.md")) as f:
            self.assertIn("- [x] Milk", f.read())
        values = self.req("GET", "/api/values")[2]
        self.assertTrue(values["t"]["value"]["items"][0]["done"])

    def test_add_remove_and_errors(self):
        self.put("sources", "t", {"id": "t", "kind": "todo"})
        status, _, body = self.req(
            "POST", "/api/sources/t/actions/add", {"args": {"text": "Eggs"}}
        )
        self.assertEqual(status, 200, body)
        new = body["result"]["id"]
        status, _, body = self.req(
            "POST",
            "/api/sources/t/actions/remove",
            {"args": {"provider": "k88:text", "id": new}},
        )
        self.assertEqual(status, 200, body)
        self.assertEqual(self.req("POST", "/api/sources/t/actions/nope", {})[0], 404)
        status, _, body = self.req(
            "POST",
            "/api/sources/t/actions/toggle",
            {"args": {"provider": "k88:text", "id": "gone1"}},
        )
        self.assertEqual(status, 502)
        self.assertIn("item not found", body["error"])

    def test_actions_key_is_refused(self):
        status, _, body = self.req(
            "PUT",
            "/api/config/sources/t",
            {"id": "t", "kind": "todo", "actions": {"go": {"url": "http://x"}}},
        )
        self.assertEqual(status, 422, body)


class TodoRoutesTest(ApiTestBase):
    settings = {
        "node": {"name": "k88"},
        "todo": {
            "providers": {
                "text": {"kind": "text", "path": "t.md"},
                "bad": {"kind": "nope"},
            }
        },
    }
    files = {"t.md": "- [ ] Milk <!-- id:mk01 -->\n"}

    def test_providers(self):
        status, _, body = self.req("GET", "/api/todo/providers")
        self.assertEqual(status, 200)
        self.assertEqual(body["node"], "k88")
        self.assertEqual([p["name"] for p in body["providers"]], ["text", "bad"])
        self.assertTrue(body["providers"][0]["can_add"])
        self.assertIn("unknown todo provider kind", body["providers"][1]["error"])

    def test_read(self):
        status, _, body = self.req("POST", "/api/todo/read", {})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["node"], "k88")
        self.assertIsInstance(body["at"], float)
        self.assertEqual(body["providers"]["text"]["items"][0]["key"], "k88:text/mk01")
        self.assertEqual(body["providers"]["bad"]["state"], "error")
        body = self.req("POST", "/api/todo/read", {"providers": ["text"]})[2]
        self.assertEqual(list(body["providers"]), ["text"])
        for bad in ({"providers": "text"}, {"providers": ["../x"]}, {"providers": [3]}):
            self.assertEqual(self.req("POST", "/api/todo/read", bad)[0], 400, bad)

    def test_ops(self):
        def trigger():
            status, _, body = self.req(
                "POST", "/api/todo/providers/text/toggle", {"args": {"id": "mk01"}}
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(body["result"]["changes"], [{"id": "mk01", "done": True}])

        t = threading.Timer(0.3, trigger)
        t.start()
        events = self.srv.sse("/api/events?when=type%20==%20'action.done'", count=1)
        t.join()
        ev = events[0]["data"]
        self.assertEqual(
            (ev["source"], ev["provider"], ev["action"]), (None, "text", "toggle")
        )
        status, _, body = self.req(
            "POST", "/api/todo/providers/text/add", {"args": {"text": "Eggs"}}
        )
        self.assertEqual(status, 200, body)
        self.assertTrue(body["ok"])
        new = body["result"]["id"]
        status, _, body = self.req(
            "POST", "/api/todo/providers/text/remove", {"args": {"id": new}}
        )
        self.assertEqual(status, 200, body)

    def test_op_errors(self):
        post = lambda path, body=None: self.req("POST", path, body or {})
        self.assertEqual(post("/api/todo/providers/zz/toggle")[0], 404)
        self.assertEqual(post("/api/todo/providers/text/explode")[0], 404)
        self.assertEqual(post("/api/todo/providers/Bad%20Name/toggle")[0], 400)
        status, _, body = post(
            "/api/todo/providers/text/toggle", {"args": {"id": "gone1"}}
        )
        self.assertEqual(status, 400)
        self.assertIn("item not found", body["error"])
        self.assertEqual(post("/api/todo/providers/text/toggle", {"args": "x"})[0], 400)
        ev = self.req(
            "GET", "/api/events/recent?limit=1&when=type%20==%20'action.failed'"
        )[2][0]
        self.assertEqual((ev["provider"], ev["source"]), ("text", None))

    def test_satellite_needs_the_node_token(self):
        sat = TestServer(
            role="satellite",
            settings=self.settings,
            files=self.files,
        )
        self.addCleanup(sat.close)
        bearer = {"Authorization": "Bearer " + sat.app.generated_node_token}
        self.assertEqual(sat.request("GET", "/api/todo/providers")[0], 401)
        self.assertEqual(sat.request("POST", "/api/todo/read", {})[0], 401)
        self.assertEqual(
            sat.request(
                "POST", "/api/todo/providers/text/toggle", {"args": {"id": "mk01"}}
            )[0],
            401,
        )
        self.assertEqual(
            sat.request("GET", "/api/todo/providers", headers=bearer)[0], 200
        )
        status, _, body = sat.request("POST", "/api/todo/read", {}, headers=bearer)
        self.assertEqual(status, 200, body)
        self.assertEqual(len(body["providers"]["text"]["items"]), 1)


class InUseExpansionTest(ApiTestBase):
    """in_use_sources adds merge inputs and cue cards' sources (plan 2026-12-06,
    change 3)."""

    def setUp(self):
        super().setUp()
        for id in ("a", "b", "c", "lone"):
            self.put("sources", id, {"id": id, "kind": "static", "value": 1})
        self.put(
            "sources",
            "inner",
            {"id": "inner", "kind": "merge", "inputs": [{"source": "b"}]},
        )
        self.put(
            "sources",
            "m",
            {
                "id": "m",
                "kind": "merge",
                "inputs": [{"source": "a"}, {"source": "inner"}],
            },
        )
        self.put("cards", "mcard", {"id": "mcard", "view": "list", "source": "m"})
        self.put(
            "cards",
            "cued",
            {"id": "cued", "view": "text", "source": "c", "cues": {"mode": "basic"}},
        )
        self.app = self.srv.app

    def report(self, visible):
        self.app.clients.report("t", {"visible_cards": visible})

    def test_visible_merge_card_uses_merge_and_its_inputs(self):
        self.report(["mcard"])
        self.assertEqual(
            self.app.in_use_sources(), {"m", "a", "inner", "b", "c"}
        )  # c: the cued card, a client is connected

    def test_cue_card_in_use_while_a_client_is_connected(self):
        self.report(["lone"])
        self.assertEqual(self.app.in_use_sources(), {"lone", "c"})

    def test_no_clients_no_expansion(self):
        self.assertEqual(self.app.in_use_sources(), set())

    def test_config_change_updates_in_use(self):
        status, _, body = self.req("POST", "/api/client/state", {"visible_cards": []})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["in_use"], ["c"])
        self.put(
            "cards",
            "cued2",
            {"id": "cued2", "view": "text", "source": "lone", "cues": {"x": 1}},
        )
        self.assertTrue(self.wait(lambda: "lone" in self.req("GET", "/api/values")[2]))

    def test_merge_cycle_terminates(self):
        self.put(
            "sources",
            "x",
            {"id": "x", "kind": "merge", "inputs": [{"source": "y"}]},
        )
        self.put(
            "sources",
            "y",
            {"id": "y", "kind": "merge", "inputs": [{"source": "x"}]},
        )
        self.report(["x"])
        self.assertEqual(self.app.in_use_sources(), {"x", "y", "c"})


class AlbumsTest(ApiTestBase):
    def test_upload_media_zip(self):
        self.assertEqual(self.req("POST", "/api/albums", {"name": "trip"})[0], 201)
        self.assertEqual(self.req("POST", "/api/albums", {"name": "trip"})[0], 409)
        self.assertEqual(self.req("POST", "/api/albums", {"name": "../x"})[0], 400)
        jpg = jpeg_bytes()
        status, _, body = self.srv.multipart(
            "/api/albums/trip/photos",
            [("a.jpg", jpg), ("b.jpg", jpg), ("evil.sh", b"#!")],
        )
        self.assertEqual(status, 201, body)
        self.assertEqual(body["added"], ["a.jpg", "b.jpg"])
        self.assertEqual(body["rejected"][0]["filename"], "evil.sh")
        photos = self.req("GET", "/api/albums/trip/photos")[2]
        self.assertEqual([p["path"] for p in photos], ["a.jpg", "b.jpg"])
        self.assertEqual(self.req("GET", "/api/albums")[2][0]["count"], 2)
        ev = self.req("GET", "/api/events/recent?when=type%20==%20'album.added'")[2]
        self.assertEqual(sorted(e["path"] for e in ev), ["a.jpg", "b.jpg"])

        status, headers, data = self.req("GET", "/media/trip/a.jpg?size=orig")
        self.assertEqual((status, data), (200, jpg))
        self.assertTrue(headers["content-type"].startswith("image/jpeg"))
        self.assertEqual(self.req("GET", "/media/trip/a.jpg")[0], 200)
        self.assertEqual(self.req("GET", "/media/trip/a.jpg?size=huge")[0], 400)
        self.assertEqual(self.req("GET", "/media/trip/zzz.jpg")[0], 404)

        status, headers, data = self.req("GET", "/api/albums/trip/zip")
        self.assertEqual(status, 200)
        self.assertIn("trip.zip", headers["content-disposition"])
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            self.assertEqual(sorted(zf.namelist()), ["a.jpg", "b.jpg"])
            self.assertEqual(zf.read("a.jpg"), jpg)
        self.assertEqual(self.req("GET", "/api/albums/ghost/zip")[0], 404)

        self.assertEqual(self.req("DELETE", "/api/albums/trip/photos/b.jpg")[0], 200)
        self.assertEqual(
            self.req("PATCH", "/api/albums/trip", {"name": "trip2"})[0], 200
        )
        self.assertEqual(self.req("DELETE", "/api/albums/trip2")[0], 409)
        self.assertEqual(self.req("DELETE", "/api/albums/trip2?force=1")[0], 200)
        self.assertEqual(self.req("GET", "/api/albums")[2], [])


def route_paths(router):
    """``[(method, concrete_path)]`` for every route, with params filled in."""
    out = []
    for method, compiled, _handler in router.routes:
        segs = []
        for kind, val in compiled:
            segs.append({"lit": val, "param": "x", "rest": "x/y.jpg"}[kind])
        out.append((method, "/" + "/".join(segs)))
    return out


ECHO_PLUGIN = """
KIND = "echo"
OPTIONS = {"jql": {"type": "string", "default": "saved"}}


async def fetch(options, ctx):
    return dict(options)
"""


ACTION_PLUGIN = """
KIND = "act"
OPTIONS = {"jql": {"type": "string", "default": "saved"}}


async def fetch(options, ctx):
    return 1


def go(options, args, ctx):
    return {"args": args, "jql": options["jql"]}


def boom(options, args, ctx):
    raise RuntimeError("kaput")


ACTIONS = {"go": go, "boom": boom}
"""


class SatelliteTest(unittest.TestCase):
    def test_run_merges_option_overrides_for_plugin_sources(self):
        sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={"plugins/echo.py": ECHO_PLUGIN},
        )
        self.addCleanup(sat.close)
        bearer = {"Authorization": "Bearer " + sat.app.generated_node_token}
        src = {
            "id": "j",
            "kind": "plugin",
            "plugin": "echo",
            "options": {"jql": "saved", "max": 5},
        }
        self.assertEqual(
            sat.request("PUT", "/api/config/sources/j", src, headers=bearer)[0], 200
        )
        run = lambda body: sat.request(
            "POST", "/api/sources/j/run", body, headers=bearer
        )
        self.assertEqual(run({})[2]["value"], {"jql": "saved", "max": 5})
        status, _, body = run({"options": {"jql": "mine"}})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["value"], {"jql": "mine", "max": 5})
        self.assertEqual(body["state"], "ok")
        # the override is one-off: the saved source and its cached value are unchanged
        self.assertEqual(run({})[2]["value"], {"jql": "saved", "max": 5})
        self.assertEqual(run({"options": "x"})[0], 400)
        # only plugin sources take overrides
        st = {"id": "s", "kind": "static", "value": 1}
        sat.request("PUT", "/api/config/sources/s", st, headers=bearer)
        status, _, body = sat.request(
            "POST", "/api/sources/s/run", {"options": {"a": 1}}, headers=bearer
        )
        self.assertEqual(status, 400)
        self.assertIn("plugin", body["error"])

    def test_home_lists_a_paired_satellites_plugins(self):
        sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={
                "plugins/echo.py": ECHO_PLUGIN.replace(
                    '"string", "default": "saved"}}',
                    '"string", "default": "saved"}, "all": {"type": "boolean"}}',
                )
            },
        )
        closed = []
        self.addCleanup(lambda: closed or sat.close())
        token = sat.app.generated_node_token
        home = TestServer()
        self.addCleanup(home.close)
        self.assertEqual(home.request("GET", "/api/nodes/libre/plugins")[0], 404)
        home.request(
            "POST", "/api/nodes/pair", {"name": "libre", "url": sat.url, "token": token}
        )
        status, _, body = home.request("GET", "/api/nodes/libre/plugins")
        self.assertEqual(status, 200, body)
        self.assertEqual([p["kind"] for p in body], ["echo"])
        self.assertEqual(body[0]["options"]["all"], {"type": "bool"})
        self.assertNotIn("file", body[0])
        self.assertNotIn(token, json.dumps(body))
        # offline: a 502 with the reason, never the token
        sat.close()
        closed.append(True)
        home.app.nodes._plugins.clear()
        status, _, body = home.request("GET", "/api/nodes/libre/plugins")
        self.assertEqual(status, 502, body)
        self.assertIn("unreachable", body["error"])
        self.assertNotIn(token, json.dumps(body))

    def test_pairing_and_remote_source(self):
        sat = TestServer(role="satellite", settings={"node": {"name": "libre"}})
        self.addCleanup(sat.close)
        # First start generated a node token (serve() prints it once to stderr).
        token = sat.app.generated_node_token
        self.assertTrue(token)
        with open(sat.app.log_path) as f:
            self.assertNotIn(token, f.read())
        bearer = {"Authorization": "Bearer " + token}
        self.assertEqual(sat.request("GET", "/api/health")[0], 200)
        self.assertEqual(sat.request("GET", "/", headers=bearer)[0], 404)  # no UI
        self.assertEqual(sat.request("GET", "/api/config")[0], 401)
        status, _, _ = sat.request(
            "PUT",
            "/api/config/sources/jira",
            {"id": "jira", "kind": "static", "value": [1, 2]},
            headers=bearer,
        )
        self.assertEqual(status, 200)
        self.assertEqual(sat.request("POST", "/api/sources/jira/run")[0], 401)
        ok = sat.request("POST", "/api/sources/jira/run", headers=bearer)
        self.assertEqual(ok[0], 200)
        self.assertEqual(
            ok[2], {"value": [1, 2], "at": ok[2]["at"], "state": "ok", "error": None}
        )
        self.assertEqual(
            sat.request("POST", "/api/sources/ghost/run", headers=bearer)[0], 404
        )

        home = TestServer()
        self.addCleanup(home.close)
        status, _, body = home.request(
            "POST", "/api/nodes/pair", {"name": "libre", "url": sat.url, "token": token}
        )
        self.assertEqual(status, 201, body)
        self.assertNotIn(token, json.dumps(home.request("GET", "/api/config")[2]))
        home.request(
            "PUT",
            "/api/config/sources/jira",
            {"id": "jira", "kind": "static", "value": None, "node": "libre"},
        )
        entry = home.request("POST", "/api/sources/jira/refresh")[2]
        self.assertEqual((entry["state"], entry["value"]), ("ok", [1, 2]))
        nodes = home.request("GET", "/api/nodes")[2]
        self.assertEqual(nodes["paired"][0]["name"], "libre")
        self.assertTrue(nodes["paired"][0]["online"])
        self.assertEqual(home.request("DELETE", "/api/nodes/libre")[0], 200)
        self.assertEqual(home.request("DELETE", "/api/nodes/libre")[0], 404)
        self.assertEqual(home.request("GET", "/api/nodes")[2]["paired"], [])

    def test_actions_on_satellite_sources_are_forwarded(self):
        sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={"plugins/act.py": ACTION_PLUGIN},
        )
        self.addCleanup(sat.close)
        token = sat.app.generated_node_token
        bearer = {"Authorization": "Bearer " + token}
        actions = {"go": {"plugin": "go"}, "boom": {"plugin": "boom"}}
        src = {
            "id": "j",
            "kind": "plugin",
            "plugin": "act",
            "options": {"jql": "saved"},
            "actions": actions,
        }
        self.assertEqual(
            sat.request("PUT", "/api/config/sources/j", src, headers=bearer)[0], 200
        )

        home = TestServer()
        self.addCleanup(home.close)
        status, _, body = home.request(
            "POST", "/api/nodes/pair", {"name": "libre", "url": sat.url, "token": token}
        )
        self.assertEqual(status, 201, body)
        # The home copy declares the actions; the home has no "act" plugin itself.
        home.request(
            "PUT",
            "/api/config/sources/j",
            {
                "id": "j",
                "kind": "static",
                "value": None,
                "node": "libre",
                "actions": actions,
            },
        )
        status, _, body = home.request(
            "POST", "/api/sources/j/actions/go", {"args": {"n": 2}, "item": 1}
        )
        self.assertEqual(status, 200, body)
        self.assertEqual(
            body, {"ok": True, "result": {"args": {"n": 2}, "jql": "saved"}}
        )

        status, _, body = home.request("POST", "/api/sources/j/actions/boom", {})
        self.assertEqual(status, 502, body)
        self.assertIn("node libre: HTTP 502", body["error"])
        self.assertIn("kaput", body["error"])
        # Undeclared on the home copy: 404 without asking the satellite.
        self.assertEqual(
            home.request("POST", "/api/sources/j/actions/nope", {})[0], 404
        )

    def test_open_with_a_node_is_forwarded_to_the_satellite(self):
        sat = TestServer(role="satellite", settings={"node": {"name": "libre"}})
        self.addCleanup(sat.close)
        got = []
        sat.app.open_url = lambda url, settings: got.append(url)
        token = sat.app.generated_node_token
        home = TestServer()
        self.addCleanup(home.close)
        home.app.open_url = lambda url, settings: self.fail("opened on the home")
        status, _, body = home.request(
            "POST", "/api/nodes/pair", {"name": "libre", "url": sat.url, "token": token}
        )
        self.assertEqual(status, 201, body)
        status, _, body = home.request(
            "POST", "/api/open", {"url": "https://x.test/p?q=1", "node": "libre"}
        )
        self.assertEqual((status, body), (200, {"ok": True, "node": "libre"}))
        self.assertEqual(got, ["https://x.test/p?q=1"])

        # The satellite's own failure comes back as a 502 with its message.
        def boom(url, settings):
            raise OSError("no display")

        sat.app.open_url = boom
        status, _, body = home.request(
            "POST", "/api/open", {"url": "https://x.test/", "node": "libre"}
        )
        self.assertEqual(status, 502, body)
        self.assertIn("could not open: no display", body["error"])

    def test_existing_node_token_is_kept(self):
        sat = TestServer(role="satellite")
        self.addCleanup(sat.close)
        token = sat.app.generated_node_token
        sat2 = TestServer(role="satellite", data_dir=sat.data_dir)
        self.addCleanup(sat2.close)
        self.assertIsNone(sat2.app.generated_node_token)
        self.assertTrue(
            sat2.app.auth.node_authenticated(
                _FakeReq({"authorization": "Bearer " + token})
            )
        )

    def test_every_route_but_health_needs_auth_on_a_satellite(self):
        sat = TestServer(role="satellite")
        self.addCleanup(sat.close)
        checked = 0
        for method, path in route_paths(sat.app.router):
            if (method, path) in (
                ("GET", "/api/health"),
                ("POST", "/api/node/prove"),  # open, reveals nothing without the token
            ):
                continue
            body = None if method in ("GET", "DELETE") else {}
            status = sat.request(method, path, body)[0]
            self.assertEqual(status, 401, "%s %s" % (method, path))
            checked += 1
        self.assertGreater(checked, 40)


class SourceTestForwardingTest(unittest.TestCase):
    """POST /api/sources/{id}/test of a source with a satellite `node` runs on that node."""

    def setUp(self):
        self.sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={"plugins/echo.py": ECHO_PLUGIN},
        )
        self.sat_closed = False
        self.addCleanup(lambda: self.sat_closed or self.sat.close())
        self.token = self.sat.app.generated_node_token
        self.bearer = {"Authorization": "Bearer " + self.token}
        self.home = TestServer()
        self.addCleanup(self.home.close)
        pair = {"name": "libre", "url": self.sat.url, "token": self.token}
        self.assertEqual(self.home.request("POST", "/api/nodes/pair", pair)[0], 201)

    def dry_run(self, id, body=None, headers=None):
        return self.home.request(
            "POST", "/api/sources/%s/test" % id, body or {}, headers=headers
        )

    def test_a_draft_runs_on_its_node_with_the_nodes_plugins(self):
        draft = {"kind": "plugin", "plugin": "echo", "options": {"jql": "mine"}}
        draft["node"] = "libre"
        draft["pick"] = "$.jql"
        status, _, body = self.dry_run("jira", draft)
        self.assertEqual(status, 200, body)
        self.assertIsNone(body["error"], body)
        self.assertEqual(body["raw"], {"jql": "mine"})
        self.assertEqual(body["picked"], "mine")
        self.assertEqual(set(body), {"raw", "picked", "error", "ms", "truncated"})
        self.assertNotIn(self.token, json.dumps(body))
        # Locally, the home node has no such plugin.
        del draft["node"]
        status, _, body = self.dry_run("jira", draft)
        self.assertEqual(status, 200, body)
        self.assertIn("echo", body["error"])

    def test_a_saved_source_tests_the_satellites_copy_with_the_homes_options(self):
        # As a real run (run_remote): the satellite's saved copy, the home's plugin
        # options merged over it; a draft body is tested as sent instead.
        sat_src = {"id": "j", "kind": "plugin", "plugin": "echo"}
        sat_src["options"] = {"jql": "sat", "max": 5}
        put = self.sat.request(
            "PUT", "/api/config/sources/j", sat_src, headers=self.bearer
        )
        self.assertEqual(put[0], 200)
        src = {"id": "j", "kind": "plugin", "plugin": "echo", "node": "libre"}
        src["options"] = {"jql": "home"}
        self.assertEqual(self.home.request("PUT", "/api/config/sources/j", src)[0], 200)
        status, _, body = self.dry_run("j")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["raw"], {"jql": "home", "max": 5})
        status, _, body = self.dry_run("j", src)
        self.assertEqual(body["raw"], {"jql": "home"})
        # a stub copy on the home node (no options): the satellite's copy as saved
        stub = {"id": "j", "kind": "static", "value": None, "node": "libre"}
        self.home.request("PUT", "/api/config/sources/j", stub)
        status, _, body = self.dry_run("j")
        self.assertEqual(body["raw"], {"jql": "sat", "max": 5})

    def test_satellite_test_with_options_only_overrides_its_saved_plugin_source(self):
        sat_src = {"id": "j", "kind": "plugin", "plugin": "echo", "options": {"a": 1}}
        self.sat.request("PUT", "/api/config/sources/j", sat_src, headers=self.bearer)
        st = {"id": "s", "kind": "static", "value": 1}
        self.sat.request("PUT", "/api/config/sources/s", st, headers=self.bearer)
        t = lambda id, body: self.sat.request(
            "POST", "/api/sources/%s/test" % id, body, headers=self.bearer
        )
        status, _, body = t("j", {"options": {"b": 2}})
        self.assertEqual((status, body["raw"]), (200, {"a": 1, "b": 2}), body)
        self.assertEqual(t("s", {"options": {"b": 2}})[0], 400)
        self.assertEqual(t("nope", {"options": {}})[0], 404)

    def test_the_home_scrubs_its_token_for_the_node(self):
        token = self.token

        async def leaky(node, id, src):
            return {"raw": "tok=" + token, "picked": None, "error": token, "ms": 1}

        with mock.patch.object(self.home.app.nodes, "test_remote", leaky):
            draft = {"kind": "plugin", "plugin": "echo", "node": "libre"}
            status, _, body = self.dry_run("x", draft)
        self.assertEqual(status, 200, body)
        self.assertNotIn(token, json.dumps(body))
        self.assertEqual(body["raw"], "tok=[secret]")

    def test_the_nodes_secrets_are_scrubbed(self):
        self.sat.request(
            "PUT", "/api/secrets/tok", {"value": "s3cr3t-v4lue"}, headers=self.bearer
        )
        draft = {"kind": "command", "cmd": "echo {{secret:tok}}", "node": "libre"}
        status, _, body = self.dry_run("c", draft)
        self.assertEqual(status, 200, body)
        self.assertIsNone(body["error"], body)
        self.assertNotIn("s3cr3t-v4lue", json.dumps(body))
        self.assertIn("[secret]", body["raw"])  # the mask

    def test_an_invalid_draft_is_refused_here_and_an_offline_node_is_an_error(self):
        status, _, body = self.dry_run("x", {"kind": "plugin", "node": "libre"})
        self.assertEqual(status, 422, body)
        self.sat.close()
        self.sat_closed = True
        draft = {"kind": "plugin", "plugin": "echo", "node": "libre"}
        status, _, body = self.dry_run("x", draft)
        self.assertEqual(status, 200, body)
        self.assertIn("unreachable", body["error"])
        self.assertIsNone(body["raw"])
        self.assertNotIn(self.token, json.dumps(body))
        status, _, body = self.dry_run("x", dict(draft, node="ghost"))
        self.assertEqual(status, 200, body)
        self.assertIn("not paired", body["error"])

    def test_forwarding_needs_the_kiosk_or_a_login(self):
        draft = {"kind": "plugin", "plugin": "echo", "node": "libre"}
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            status, _, body = self.dry_run("x", draft)
            self.assertEqual(status, 403, body)
            # a local test is not a satellite run
            status, _, body = self.dry_run("y", {"kind": "static", "value": 1})
            self.assertEqual(status, 200, body)


class RemoteWriteGuardTest(unittest.TestCase):
    """Satellite writes and browser launches need the kiosk (loopback) or a login."""

    def setUp(self):
        self.sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}},
            files={"plugins/act.py": ACTION_PLUGIN},
        )
        self.addCleanup(self.sat.close)
        self.sat_opened = []
        self.sat.app.open_url = lambda url, settings: self.sat_opened.append(url)
        token = self.sat.app.generated_node_token
        self.bearer = {"Authorization": "Bearer " + token}
        actions = {"go": {"plugin": "go"}}
        src = {"id": "j", "kind": "plugin", "plugin": "act", "actions": actions}
        src["options"] = {"jql": "saved"}
        self.assertEqual(
            self.sat.request("PUT", "/api/config/sources/j", src, headers=self.bearer)[
                0
            ],
            200,
        )
        self.home = TestServer(files={"todo.md": TODO})
        self.addCleanup(self.home.close)
        self.home_opened = []
        self.home.app.open_url = lambda url, settings: self.home_opened.append(url)
        pair = {"name": "libre", "url": self.sat.url, "token": token}
        self.assertEqual(self.home.request("POST", "/api/nodes/pair", pair)[0], 201)
        remote = {"id": "j", "kind": "static", "value": None, "node": "libre"}
        remote["actions"] = actions
        self.home.request("PUT", "/api/config/sources/j", remote)
        todo = {
            "id": "todo",
            "kind": "file",
            "path": "todo.md",
            "format": "md-checklist",
            "actions": {"add": {"builtin": "checklist.add"}},
        }
        self.home.request("PUT", "/api/config/sources/todo", todo)

    def remote_calls(self, headers=None):
        h = self.home.request
        return [
            h("POST", "/api/sources/j/actions/go", {}, headers=headers),
            h(
                "POST",
                "/api/open",
                {"url": "https://x.test/", "node": "libre"},
                headers=headers,
            ),
            h("POST", "/api/open", {"url": "https://y.test/"}, headers=headers),
        ]

    def test_loopback_is_allowed_without_a_pin(self):
        for status, _, body in self.remote_calls():
            self.assertEqual(status, 200, body)
        self.assertEqual(self.sat_opened, ["https://x.test/"])
        self.assertEqual(self.home_opened, ["https://y.test/"])

    def test_non_loopback_without_a_credential_is_refused(self):
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            for status, _, body in self.remote_calls():
                self.assertEqual(status, 403, body)
                self.assertEqual(
                    body["error"], "remote actions need the kiosk or a login"
                )
            # A local action is not a remote write: still allowed.
            status, _, body = self.home.request(
                "POST", "/api/sources/todo/actions/add", {"args": {"text": "tea"}}
            )
            self.assertEqual(status, 200, body)
        self.assertEqual((self.sat_opened, self.home_opened), ([], []))

    def test_non_loopback_with_an_api_token_is_allowed(self):
        token = self.home.request("POST", "/api/auth/tokens", {"name": "cli"})[2]
        headers = {"Authorization": "Bearer " + token["token"]}
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            for status, _, body in self.remote_calls(headers):
                self.assertEqual(status, 200, body)

    def test_non_loopback_with_a_pin_login_is_allowed(self):
        self.home.app.auth.iterations = 1000
        self.home.request("POST", "/api/auth/pin", {"pin": "9999"})
        self.home.cookies.clear()
        self.assertEqual(
            self.home.request("POST", "/api/login", {"pin": "9999"})[0], 200
        )
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            for status, _, body in self.remote_calls():
                self.assertEqual(status, 200, body)

    def test_satellite_routes_are_unaffected(self):
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            status, _, body = self.sat.request(
                "POST", "/api/open", {"url": "https://z.test/"}, headers=self.bearer
            )
            self.assertEqual(status, 200, body)
            status, _, body = self.sat.request(
                "POST", "/api/sources/j/actions/go", {}, headers=self.bearer
            )
            self.assertEqual(status, 200, body)

    def test_is_loopback(self):
        def req(host):
            r = _FakeReq({})
            r.client = (host, 1234) if host is not None else None
            return r

        for host in ("127.0.0.1", "127.8.0.1", "::1", "::ffff:127.0.0.1"):
            self.assertTrue(api_mod.is_loopback(req(host)), host)
        for host in ("10.0.0.5", "192.168.1.2", "::ffff:10.0.0.1", "", "x", None):
            self.assertFalse(api_mod.is_loopback(req(host)), host)


class TodoAcrossNodesTest(unittest.TestCase):
    """A home's todo source over a satellite's provider (plan 2026-12-09-todo,
    Task 9): reads merge, actions go to the owning node, and an action on a
    satellite's provider needs the kiosk or a login (open question 7)."""

    SAT_TODO = "- [ ] Remote milk <!-- id:rm01 -->\n"
    HOME_TODO = "- [ ] Local tea <!-- id:lt01 -->\n"

    def setUp(self):
        providers = {"text": {"kind": "text", "path": "t.md"}, "bad": {"kind": "nope"}}
        self.sat = TestServer(
            role="satellite",
            settings={"node": {"name": "libre"}, "todo": {"providers": providers}},
            files={"t.md": self.SAT_TODO},
        )
        self.addCleanup(lambda: self.sat_up and self.sat.close())
        self.sat_up = True
        self.home = TestServer(
            settings={
                "node": {"name": "k88"},
                "todo": {"providers": {"text": {"kind": "text", "path": "t.md"}}},
            },
            files={"t.md": self.HOME_TODO},
        )
        self.addCleanup(self.home.close)
        token = self.sat.app.generated_node_token
        pair = {"name": "libre", "url": self.sat.url, "token": token}
        self.assertEqual(self.home.request("POST", "/api/nodes/pair", pair)[0], 201)
        self.src = {
            "id": "tm",
            "kind": "todo",
            "from": ["k88:text", "libre:text"],
            "addTo": "libre:text",
        }
        status, _, body = self.home.request("PUT", "/api/config/sources/tm", self.src)
        self.assertEqual(status, 200, body)

    def sat_file(self):
        with open(os.path.join(self.sat.data_dir, "t.md")) as f:
            return f.read()

    def home_file(self):
        with open(os.path.join(self.home.data_dir, "t.md")) as f:
            return f.read()

    def act(self, name, args, headers=None):
        return self.home.request(
            "POST", "/api/sources/tm/actions/" + name, {"args": args}, headers=headers
        )

    REMOTE = [
        ("toggle", {"provider": "libre:text", "id": "rm01"}),
        ("add", {"text": "Remote bread"}),  # no parent: addTo, on libre
        ("add", {"text": "Kid", "parent": "rm01", "provider": "libre:text"}),
        ("remove", {"provider": "libre:text", "id": "rm01"}),
    ]

    def test_read_merges_the_satellites_items(self):
        status, _, body = self.home.request("POST", "/api/sources/tm/refresh")
        self.assertEqual(status, 200, body)
        v = body["value"]
        self.assertEqual(
            [i["key"] for i in v["items"]], ["k88:text/lt01", "libre:text/rm01"]
        )
        self.assertEqual([p["state"] for p in v["providers"]], ["ok", "ok"])
        self.assertTrue(v["canAdd"])

    def test_remote_todo_actions_without_kiosk_or_login_are_refused(self):
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            for name, args in self.REMOTE:
                status, _, body = self.act(name, args)
                self.assertEqual(status, 403, (name, args, body))
                self.assertEqual(
                    body["error"], "remote actions need the kiosk or a login"
                )
            # A provider the list doesn't have (work isn't even a node) is a 400.
            status, _, body = self.act("toggle", {"provider": "work:text", "id": "x1"})
            self.assertEqual(status, 400, body)
            # A local provider's action keeps today's behaviour: open to the LAN.
            status, _, body = self.act("toggle", {"provider": "k88:text", "id": "lt01"})
            self.assertEqual(status, 200, body)
        self.assertEqual(self.sat_file(), self.SAT_TODO)
        self.assertIn("- [x] Local tea", self.home_file())

    def test_a_local_alias_is_local(self):
        # from has k88:text; home:text names the same (local) provider.
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            status, _, body = self.act(
                "toggle", {"provider": "home:text", "id": "lt01"}
            )
            self.assertEqual(status, 200, body)
        self.assertIn("- [x] Local tea", self.home_file())

    def test_the_target_is_resolved_once(self):
        seen = []
        real = self.home.app.todo.act

        async def spy(src, name, args, target=None):
            seen.append(target)
            return await real(src, name, args, target=target)

        self.home.app.todo.act = spy
        status, _, body = self.act("toggle", {"provider": "libre:text", "id": "rm01"})
        self.assertEqual(status, 200, body)
        self.assertEqual(seen, [("libre:text", False)])

    def test_remote_todo_actions_from_the_kiosk_run_on_the_satellite(self):
        for name, args in self.REMOTE:
            status, _, body = self.act(name, args)
            self.assertEqual(status, 200, (name, args, body))
        text = self.sat_file()
        self.assertIn("Remote bread", text)
        self.assertNotIn("Remote milk", text)  # removed with its new kid
        self.assertNotIn("Kid", text)
        self.assertEqual(self.home_file(), self.HOME_TODO)

    def test_remote_todo_actions_with_an_api_token_are_allowed(self):
        token = self.home.request("POST", "/api/auth/tokens", {"name": "cli"})[2]
        headers = {"Authorization": "Bearer " + token["token"]}
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            status, _, body = self.act(
                "toggle", {"provider": "libre:text", "id": "rm01"}, headers
            )
            self.assertEqual(status, 200, body)
        self.assertIn("- [x] Remote milk", self.sat_file())

    def test_remote_todo_actions_with_a_pin_login_are_allowed(self):
        self.home.app.auth.iterations = 1000
        self.home.request("POST", "/api/auth/pin", {"pin": "9999"})
        self.home.cookies.clear()
        self.assertEqual(
            self.home.request("POST", "/api/login", {"pin": "9999"})[0], 200
        )
        with mock.patch.object(api_mod, "is_loopback", return_value=False):
            status, _, body = self.act("add", {"text": "Logged in"})
            self.assertEqual(status, 200, body)
        self.assertIn("Logged in", self.sat_file())

    def test_offline_satellite(self):
        self.home.request("POST", "/api/sources/tm/refresh")
        self.sat.close()
        self.sat_up = False
        v = self.home.request("POST", "/api/sources/tm/refresh")[2]["value"]
        remote = [i for i in v["items"] if i["provider"] == "libre:text"]
        self.assertEqual([i["id"] for i in remote], ["rm01"])
        self.assertTrue(remote[0]["offline"])
        self.assertEqual(v["providers"][1]["state"], "offline")
        self.assertEqual(v["addToState"], "offline")
        self.assertFalse(v["canAdd"])
        status, _, body = self.act("add", {"text": "Later"})
        self.assertEqual(status, 502, body)
        self.assertEqual(body["error"], "libre is offline")

    def test_save_checks_add_to(self):
        src = dict(self.src, id="t2", **{"from": ["libre:bad"], "addTo": "libre:bad"})
        status, _, body = self.home.request("PUT", "/api/config/sources/t2", src)
        self.assertEqual(status, 422, body)
        self.assertIn("addTo: libre:bad can't add items", body["details"])
        src = dict(self.src, id="t2", **{"from": ["libre:zz"]})
        src.pop("addTo")
        status, _, body = self.home.request("PUT", "/api/config/sources/t2", src)
        self.assertEqual(status, 422, body)
        self.assertIn("from: libre has no todo provider 'zz'", body["details"])
        self.assertIsNone(
            self.home.request("GET", "/api/config/sources/t2")[2].get("id")
        )
        # A bad shape is reported by validation, without asking any node.
        src = dict(self.src, id="t2", **{"from": ["Nope:x"]})
        src.pop("addTo")
        status, _, body = self.home.request("PUT", "/api/config/sources/t2", src)
        self.assertEqual(status, 422, body)
        self.assertEqual(body["details"], ['from[0] must be "node:provider"'])

    def test_read_only_is_checked_before_asking_any_node(self):
        from app.config import ReadOnlyError

        def read_only(kind, id):
            raise ReadOnlyError("read-only")

        asked = []

        async def check(obj):
            asked.append(obj)
            return [], []

        self.home.app.store._check_writable = read_only
        self.home.app.todo.check_source = check
        status, _, body = self.home.request("PUT", "/api/config/sources/tm", self.src)
        self.assertEqual(status, 409, body)
        self.assertEqual(asked, [])

    def test_save_with_an_offline_node_warns(self):
        self.sat.close()
        self.sat_up = False
        self.home.app.nodes._todo_providers.clear()  # the listing is cached 30 s
        status, _, body = self.home.request("PUT", "/api/config/sources/tm", self.src)
        self.assertEqual(status, 200, body)
        self.assertIn("addTo: node libre is offline; not checked", body["warnings"])


class ActionRefreshTest(ApiTestBase):
    files = {"todo.md": TODO}

    def test_refresh_false_skips_the_refresh(self):
        calls = []

        async def refresh(id):
            calls.append(id)

        self.srv.app.scheduler.refresh = refresh
        actions = {
            "add": {"builtin": "checklist.add"},
            "quiet": {"builtin": "checklist.add", "refresh": False},
        }
        src = {"id": "todo", "kind": "file", "path": "todo.md"}
        src.update(format="md-checklist", actions=actions)
        self.put("sources", "todo", src)
        args = {"args": {"text": "tea"}}
        status, _, body = self.req("POST", "/api/sources/todo/actions/quiet", args)
        self.assertEqual(status, 200, body)
        self.assertEqual(calls, [])
        status, _, body = self.req("POST", "/api/sources/todo/actions/add", args)
        self.assertEqual(status, 200, body)
        self.assertEqual(calls, ["todo"])


class _FakeReq:
    def __init__(self, headers):
        self.headers = headers
        self.cookies = {}


class RouteAuthTableTest(ApiTestBase):
    def test_pin_protects_every_mutation_and_the_protected_gets(self):
        self.srv.app.auth.iterations = 1000
        self.req("POST", "/api/auth/pin", {"pin": "9999"})
        self.srv.cookies.clear()
        public = {
            ("POST", "/api/login"),
            ("POST", "/api/logout"),
            # Exempt on a home node so a kiosk that never logged in keeps reporting:
            ("POST", "/api/client/state"),
            ("POST", "/api/client/event"),
            # Open on every node: it reveals nothing without the node token.
            ("POST", "/api/node/prove"),
        }
        protected_gets = {
            "/api/secrets",
            "/api/logs",
            "/api/auth/tokens",
            "/api/nodes/x/plugins",
        }
        checked = 0
        for method, path in route_paths(self.srv.app.router):
            if (method, path) in public:
                continue
            if method == "GET" and path not in protected_gets:
                continue
            body = None if method in ("GET", "DELETE") else {}
            status = self.req(method, path, body)[0]
            self.assertEqual(status, 401, "%s %s" % (method, path))
            checked += 1
        self.assertGreater(checked, 30)


class HostOriginTest(ApiTestBase):
    def test_host_allowlist(self):
        name = self.srv.on_loop(self.srv.app.nodes.name)
        for host in (
            "127.0.0.1:1",
            "[::1]:8088",
            "10.1.2.3",
            "localhost:9",
            name,
            name + ".local:80",
        ):
            self.assertEqual(
                self.req("GET", "/api/health", headers={"Host": host})[0], 200, host
            )
        status, _, body = self.req(
            "GET", "/api/health", headers={"Host": "evil.example"}
        )
        self.assertEqual(status, 421)
        self.assertIn("error", body)
        self.req(
            "PATCH", "/api/config/settings", {"server": {"allowedHosts": ["Wall.Lan"]}}
        )
        self.assertEqual(
            self.req("GET", "/api/health", headers={"Host": "wall.lan:8088"})[0], 200
        )

    def test_cross_origin_mutations_refused(self):
        evil = {"Origin": "http://evil.example"}
        self.assertEqual(self.req("POST", "/api/config/undo", headers=evil)[0], 403)
        self.assertEqual(
            self.req("POST", "/api/show", {"data": "x"}, headers=evil)[0], 403
        )
        self.req("POST", "/api/albums", {"name": "a"})
        status, _, _ = self.srv.request(
            "POST",
            "/api/albums/a/photos",
            raw=b"--b--\r\n",
            headers=dict(evil, **{"Content-Type": "multipart/form-data; boundary=b"}),
        )
        self.assertEqual(status, 403)
        self.assertEqual(
            self.req("GET", "/api/screen", headers=evil)[0], 200
        )  # reads ok
        same = {"Origin": self.srv.url}
        self.assertEqual(
            self.req("POST", "/api/show", {"data": "x"}, headers=same)[0], 200
        )
        port = self.srv.port
        other_port = {"Origin": "http://127.0.0.1:%d" % (port + 1)}
        self.assertEqual(
            self.req("POST", "/api/show", {"data": "x"}, headers=other_port)[0], 403
        )

    def test_node_token_endpoints_need_a_credential(self):
        self.assertEqual(self.req("POST", "/api/auth/node-token")[0], 401)
        self.assertEqual(self.req("DELETE", "/api/auth/node-token")[0], 401)
        token = self.req("POST", "/api/auth/tokens", {"name": "admin"})[2]["token"]
        bearer = {"Authorization": "Bearer " + token}
        self.assertEqual(
            self.req("POST", "/api/auth/node-token", headers=bearer)[0], 201
        )
        self.assertEqual(
            self.req("DELETE", "/api/auth/node-token", headers=bearer)[0], 200
        )


class MiscHardeningTest(ApiTestBase):
    def test_reserved_secrets_unreachable_from_source_templates(self):
        self.srv.app.auth.iterations = 1000
        self.req("PUT", "/api/secrets/visible", {"value": "VIS"})
        self.req("POST", "/api/auth/tokens", {"name": "t"})
        status, _, body = self.req(
            "POST",
            "/api/sources/probe/test",
            {
                "kind": "command",
                "cmd": "echo '{{secret:_auth.tokens}}|{{secret:visible}}'",
            },
        )
        self.assertEqual(status, 200, body)
        self.assertEqual(body["raw"].strip(), "|[secret]")

    def test_settings_auth_redacted_when_unauthenticated(self):
        self.srv.app.auth.iterations = 1000
        self.req("PATCH", "/api/config/settings", {"auth": {"sessionDays": 30}})
        self.req("POST", "/api/auth/pin", {"pin": "1234"})
        self.assertIn("auth", self.req("GET", "/api/config/settings")[2]["raw"])
        self.srv.cookies.clear()
        body = self.req("GET", "/api/config/settings")[2]
        self.assertNotIn("auth", body["raw"])
        self.assertNotIn("auth", body["effective"])

    def test_client_bodies_strictly_validated(self):
        bad_states = (
            {"battery": 250},
            {"battery": True},
            {"orientation": "sideways"},
            {"screen_on": "yes"},
            {"visible_cards": ["x"] * 201},
            {"visible_cards": ["x" * 65]},
            {"visible_cards": [1]},
            {"dashboard": "d" * 65},
            {"evil": 1},
        )
        for body in bad_states:
            self.assertEqual(self.req("POST", "/api/client/state", body)[0], 400, body)
        self.assertEqual(
            self.req("POST", "/api/client/state", {"battery": 55.5})[0], 200
        )
        self.assertEqual(self.srv.on_loop(self.srv.app.context)["battery"], 55.5)
        bad_events = (
            {"type": "card.tap"},
            {"type": "card.tap", "card": "c", "extra": 1},
            {"type": "card.tap", "card": "c" * 65},
            {"type": "card.tap", "card": "c", "item": "x" * 3000},
            {"type": "other", "card": "c"},
        )
        for body in bad_events:
            self.assertEqual(self.req("POST", "/api/client/event", body)[0], 400, body)

    def test_client_reports_open_with_pin_on_home_only(self):
        self.srv.app.auth.iterations = 1000
        self.req("POST", "/api/auth/pin", {"pin": "1234"})
        self.srv.cookies.clear()
        self.assertEqual(self.req("POST", "/api/show", {"data": "x"})[0], 401)
        self.assertEqual(
            self.req("POST", "/api/client/state", {"screen_on": True})[0], 200
        )
        tap = {"type": "card.tap", "card": "todo", "item": {"id": "1"}}
        self.assertEqual(self.req("POST", "/api/client/event", tap)[0], 200)
        evil = {"Origin": "http://evil.example"}
        self.assertEqual(
            self.req("POST", "/api/client/state", {}, headers=evil)[0], 403
        )
        sat = TestServer(role="satellite")
        self.addCleanup(sat.close)
        self.assertEqual(sat.request("POST", "/api/client/state", {})[0], 401)


if __name__ == "__main__":
    unittest.main()


class OpenTest(ApiTestBase):
    def setUp(self):
        super().setUp()
        self.opened = []
        self.srv.app.open_url = lambda url, settings: self.opened.append(url)

    def test_rejects_non_http_urls(self):
        for bad in ("javascript:alert(1)", "file:///etc/passwd", "ftp://x/", "", 5):
            status, _, body = self.req("POST", "/api/open", {"url": bad})
            self.assertEqual(status, 400, (bad, body))
        self.assertEqual(self.req("POST", "/api/open", {})[0], 400)
        self.assertEqual(self.opened, [])

    def test_rejects_urls_that_cannot_be_passed_safely(self):
        bad = [
            "https://x.test/a b",
            "https://x.test/a\tb",
            "https://x.test/a\nb",
            "https://x.test/\x00",
            "https://x.test/\x7f",
            "https://x.test/\u2028",
            'https://x.test/"x"',
            "https://x.test/'x'",
            "https://x.test/`id`",
        ]
        for url in bad:
            for node in (None, "ghost"):
                status, _, body = self.req(
                    "POST", "/api/open", {"url": url, "node": node}
                )
                self.assertEqual(status, 400, (url, body))
                self.assertEqual(
                    body["error"], "URL has characters that can't be passed safely"
                )
        self.assertEqual(self.opened, [])

    def test_calls_the_opener(self):
        status, _, body = self.req("POST", "/api/open", {"url": "https://x.test/a"})
        self.assertEqual((status, body), (200, {"ok": True}))
        # "home", "local" and our own name are this node
        for node in ("home", "local"):
            self.req("POST", "/api/open", {"url": "http://y.test/", "node": node})
        self.assertEqual(
            self.opened, ["https://x.test/a", "http://y.test/", "http://y.test/"]
        )

    def test_opener_failure_is_502(self):
        def boom(url, settings):
            raise OSError("no browser")

        self.srv.app.open_url = boom
        status, _, body = self.req("POST", "/api/open", {"url": "https://x.test/"})
        self.assertEqual(status, 502)
        self.assertEqual(body["error"], "could not open: no browser")

    def test_unknown_node_is_502(self):
        status, _, body = self.req(
            "POST", "/api/open", {"url": "https://x.test/", "node": "ghost"}
        )
        self.assertEqual(status, 502, body)
        self.assertIn("not paired", body["error"])

    def test_pin_protects_open(self):
        self.srv.app.auth.iterations = 1000
        self.req("POST", "/api/auth/pin", {"pin": "9999"})
        self.srv.cookies.clear()
        status = self.req("POST", "/api/open", {"url": "https://x.test/"})[0]
        self.assertEqual(status, 401)


class OpenUrlTest(unittest.TestCase):
    """The real opener, with process spawning and webbrowser patched out."""

    def test_command_argv(self):
        argv = server_mod.open_command_argv
        self.assertEqual(
            argv(["firefox", "--new-tab", "{url}"], "https://x.test/?a=1&b"),
            ["firefox", "--new-tab", "https://x.test/?a=1&b"],
        )
        self.assertEqual(
            argv(["xdg-open"], "https://x.test/"), ["xdg-open", "https://x.test/"]
        )
        self.assertIsNone(argv([], "https://x.test/"))
        self.assertIsNone(argv(None, "https://x.test/"))
        for bad in ("firefox {url}", [1, "{url}"], {"a": 1}):
            with self.assertRaises(OSError):
                argv(bad, "https://x.test/")

    def test_command_runs_without_a_shell(self):
        settings = {"open": {"command": ["firefox", "{url}"]}}
        done = server_mod.subprocess.CompletedProcess([], 0, stderr=b"")
        with mock.patch.object(
            server_mod.subprocess, "run", return_value=done
        ) as run, mock.patch.object(server_mod.webbrowser, "open") as wb:
            server_mod.open_url("https://x.test/", settings)
        wb.assert_not_called()
        run.assert_called_once()
        args, kwargs = run.call_args
        self.assertEqual(args[0], ["firefox", "https://x.test/"])
        self.assertNotIn("shell", kwargs)
        self.assertEqual(kwargs["stdin"], server_mod.subprocess.DEVNULL)
        self.assertEqual(kwargs["stdout"], server_mod.subprocess.DEVNULL)
        self.assertEqual(kwargs["stderr"], server_mod.subprocess.PIPE)
        self.assertEqual(kwargs["timeout"], 15)

    def test_command_failure_reports_last_stderr_line(self):
        settings = {"open": {"command": ["opener", "{url}"]}}
        err = b"warming up\nopener: tty3: no graphical session\n\n  \n"
        done = server_mod.subprocess.CompletedProcess([], 1, stderr=err)
        with mock.patch.object(server_mod.subprocess, "run", return_value=done):
            with self.assertRaises(OSError) as cm:
                server_mod.open_url("https://x.test/", settings)
        self.assertEqual(str(cm.exception), "opener: tty3: no graphical session")

    def test_command_failure_long_stderr_is_trimmed(self):
        settings = {"open": {"command": ["opener"]}}
        done = server_mod.subprocess.CompletedProcess([], 2, stderr=b"x" * 500)
        with mock.patch.object(server_mod.subprocess, "run", return_value=done):
            with self.assertRaises(OSError) as cm:
                server_mod.open_url("https://x.test/", settings)
        self.assertLessEqual(len(str(cm.exception)), 201)
        self.assertTrue(str(cm.exception).startswith("xxx"))

    def test_command_failure_without_stderr_reports_exit_status(self):
        settings = {"open": {"command": ["opener"]}}
        for err in (b"", None, b"\n  \n"):
            done = server_mod.subprocess.CompletedProcess([], 3, stderr=err)
            with mock.patch.object(server_mod.subprocess, "run", return_value=done):
                with self.assertRaisesRegex(OSError, "^exit status 3$"):
                    server_mod.open_url("https://x.test/", settings)

    def test_command_timeout(self):
        settings = {"open": {"command": ["opener"]}}
        boom = server_mod.subprocess.TimeoutExpired(["opener"], 15)
        with mock.patch.object(server_mod.subprocess, "run", side_effect=boom):
            with self.assertRaisesRegex(OSError, "^timed out after 15s$"):
                server_mod.open_url("https://x.test/", settings)

    def test_command_failure_reaches_the_api_as_502(self):
        srv = TestServer()
        self.addCleanup(srv.close)
        srv.request("PATCH", "/api/config/settings", {"open": {"command": ["opener"]}})
        done = server_mod.subprocess.CompletedProcess([], 1, stderr=b"no display\n")
        with mock.patch.object(server_mod.subprocess, "run", return_value=done):
            status, _, body = srv.request(
                "POST", "/api/open", {"url": "https://x.test/"}
            )
        self.assertEqual(status, 502, body)
        self.assertIn("could not open: no display", str(body))

    def test_unsafe_url_is_refused_before_launching(self):
        settings = {"open": {"command": ["firefox", "{url}"]}}
        for url in ("https://x.test/ a", "https://x.test/`x`", "https://x.test/'"):
            with mock.patch.object(
                server_mod.subprocess, "run"
            ) as run, mock.patch.object(server_mod.webbrowser, "open") as wb:
                with self.assertRaisesRegex(ValueError, "passed safely"):
                    server_mod.open_url(url, settings)
                with self.assertRaisesRegex(ValueError, "passed safely"):
                    server_mod.open_url(url, {})
            run.assert_not_called()
            wb.assert_not_called()

    def test_spawn_failure_raises_oserror(self):
        settings = {"open": {"command": ["nope-browser", "{url}"]}}
        with mock.patch.object(
            server_mod.subprocess,
            "run",
            side_effect=FileNotFoundError("nope-browser"),
        ):
            with self.assertRaises(OSError):
                server_mod.open_url("https://x.test/", settings)

    def test_webbrowser_when_no_command(self):
        for settings in ({}, {"open": {"command": []}}):
            with mock.patch.object(
                server_mod.subprocess, "run"
            ) as run, mock.patch.object(
                server_mod.webbrowser, "open", return_value=True
            ) as wb:
                server_mod.open_url("https://x.test/", settings)
            run.assert_not_called()
            wb.assert_called_once_with("https://x.test/")
        with mock.patch.object(server_mod.webbrowser, "open", return_value=False):
            with self.assertRaisesRegex(OSError, "browser"):
                server_mod.open_url("https://x.test/", {})

    def test_app_uses_the_real_opener_by_default(self):
        srv = TestServer()
        self.addCleanup(srv.close)
        self.assertIs(srv.app.open_url, server_mod.open_url)
        with mock.patch.object(server_mod.webbrowser, "open", return_value=True) as wb:
            status, _, body = srv.request(
                "POST", "/api/open", {"url": "https://x.test/"}
            )
        self.assertEqual(status, 200, body)
        wb.assert_called_once_with("https://x.test/")


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class NodeProveTest(unittest.TestCase):
    """POST /api/node/prove (design 2026-12-15-node-follow): open, cheap, throttled."""

    def setUp(self):
        self.sat = TestServer(role="satellite", settings={"node": {"name": "libre"}})
        self.addCleanup(self.sat.close)
        self.token = self.sat.app.generated_node_token

    def prove(self, body, srv=None):
        return (srv or self.sat).request("POST", "/api/node/prove", body)

    def test_answers_without_a_token_with_a_mac_bound_to_its_address(self):
        nonce = "ab" * 32
        status, _, body = self.prove({"nonce": nonce})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["node"], "libre")
        want = auth_mod.prove_mac(
            self.token, "libre", "127.0.0.1:%d" % self.sat.port, nonce
        )
        self.assertEqual(body["mac"], want)
        self.assertEqual(set(body), {"node", "mac"})
        self.assertNotIn(self.token, json.dumps(body))

    def test_bad_nonces_are_400(self):
        for bad in (None, 7, "", "ab" * 15, "zz" * 16, "AB" * 16, "a" * 129):
            status, _, body = self.prove({"nonce": bad})
            self.assertEqual(status, 400, (bad, body))
        self.assertEqual(self.prove({})[0], 400)

    def test_refuses_without_a_node_token(self):
        self.sat.app.auth.clear_node_token()
        status, _, body = self.prove({"nonce": "ab" * 16})
        self.assertEqual(status, 403, body)
        self.assertNotIn("mac", body)

    def test_is_throttled(self):
        for _ in range(auth_mod.PROVE_PER_IP):
            self.assertEqual(self.prove({"nonce": "ab" * 16})[0], 200)
        status, headers, body = self.prove({"nonce": "ab" * 16})
        self.assertEqual(status, 429, body)
        self.assertIn("retry-after", headers)

    def test_a_home_node_answers_it_too_even_with_a_pin(self):
        home = TestServer(settings={"node": {"name": "k88"}})
        self.addCleanup(home.close)
        home.app.auth.iterations = 1000
        home.app.auth.set_pin("9999")
        self.assertEqual(self.prove({"nonce": "ab" * 16}, home)[0], 403)  # no token
        token = home.app.auth.set_node_token()
        status, _, body = self.prove({"nonce": "ab" * 16}, home)
        self.assertEqual(status, 200, body)
        self.assertEqual(
            body["mac"],
            auth_mod.prove_mac(token, "k88", "127.0.0.1:%d" % home.port, "ab" * 16),
        )


class RecordingRelay:
    """A spoofer: answers POST /api/node/prove by relaying the nonce to the real
    satellite (so its answer is a real satellite proof, for the wrong address), and
    records every Authorization header it receives."""

    def __init__(self, target):
        self.auth_headers = []
        self.bodies = []
        relay = self

        class H(http.server.BaseHTTPRequestHandler):
            def handle_any(self):
                relay.auth_headers.append(self.headers.get("Authorization"))
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n)
                relay.bodies.append(raw)
                status, data = 404, b'{"error": "not found"}'
                if self.path == "/api/node/prove":
                    conn = http.client.HTTPConnection("127.0.0.1", target, timeout=5)
                    conn.request(
                        "POST", self.path, raw, {"Content-Type": "application/json"}
                    )
                    resp = conn.getresponse()
                    status, data = resp.status, resp.read()
                    conn.close()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = handle_any

            def log_message(self, *a):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class NodeFollowIntegrationTest(unittest.TestCase):
    """A real home and satellite: the home follows the satellite to a new address."""

    def setUp(self):
        self.sat = TestServer(role="satellite", settings={"node": {"name": "libre"}})
        self.addCleanup(self.sat.close)
        self.token = self.sat.app.generated_node_token
        self.home = TestServer(settings={"node": {"name": "k88"}})
        self.addCleanup(self.home.close)
        status, _, body = self.home.request(
            "POST",
            "/api/nodes/pair",
            {"name": "libre", "url": self.sat.url, "token": self.token},
        )
        self.assertEqual(status, 201, body)
        # The satellite "moved": the stored URL now points at a dead port.
        self.dead = "http://127.0.0.1:%d" % _free_port()
        self.home.app.nodes._set_url("libre", self.dead)

    def stored_url(self):
        return self.home.app.store.raw_settings()["nodes"]["libre"]["url"]

    def announce(self, port):
        pkt = json.dumps(
            {
                "app": DISCOVERY_TAG,
                "v": 1,
                "name": "libre",
                "role": "satellite",
                "port": port,
            }
        ).encode()
        self.home.on_loop(self.home.app.nodes.on_packet, pkt, ("127.0.0.1", 40000))

        async def drain():
            tasks = self.home.app.nodes._follow_tasks
            while tasks:
                await asyncio.gather(*list(tasks))

        self.home.call(drain())

    def moved(self):
        status, _, events = self.home.request(
            "GET", "/api/events/recent?when=type%20==%20'node.moved'"
        )
        self.assertEqual(status, 200, events)
        return events

    def test_home_follows_the_satellite_to_its_real_address(self):
        self.announce(self.sat.port)
        self.assertEqual(self.stored_url(), self.sat.url)
        ev = self.moved()
        self.assertEqual(len(ev), 1)
        self.assertEqual(
            (ev[0]["name"], ev[0]["from"], ev[0]["to"]),
            ("libre", self.dead, self.sat.url),
        )
        nodes = self.home.request("GET", "/api/nodes")[2]
        self.assertTrue(nodes["paired"][0]["online"])
        self.assertNotIn(self.token, json.dumps(nodes))
        # and the pairing works at the new address (the token was kept)
        status, _, body = self.home.request("GET", "/api/nodes/libre/plugins")
        self.assertEqual(status, 200, body)

    def test_a_spoofed_announcement_is_not_followed_and_never_gets_the_token(self):
        relay = RecordingRelay(self.sat.port)
        self.addCleanup(relay.close)
        self.announce(relay.port)
        self.assertEqual(self.stored_url(), self.dead)
        self.assertEqual(self.moved(), [])
        self.assertTrue(relay.bodies)  # it was asked to prove itself...
        self.assertEqual(set(relay.auth_headers), {None})  # ...but never sent the token
        self.assertFalse(any(self.token.encode() in b for b in relay.bodies))
        nodes = self.home.request("GET", "/api/nodes")[2]
        self.assertFalse(nodes["paired"][0]["online"])


class UiRevisionTest(unittest.TestCase):
    def test_changes_with_the_ui_files(self):
        import tempfile

        from app.server import ui_revision

        d = tempfile.mkdtemp()
        os.makedirs(os.path.join(d, "js"))
        with open(os.path.join(d, "js", "a.js"), "w") as f:
            f.write("one")
        first = ui_revision(d)
        self.assertEqual(ui_revision(d), first)
        with open(os.path.join(d, "js", "a.js"), "w") as f:
            f.write("three")
        self.assertNotEqual(ui_revision(d), first)
