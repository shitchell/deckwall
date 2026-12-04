"""Tests for app.screen: effective dashboard, manual hold, show/dismiss, claude card."""

import asyncio
import shutil
import tempfile
import unittest

from app.config import Store
from app.events import Bus
from app.screen import Screen


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


class ScreenTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = Store(self.dir)
        self.bus = Bus()
        self.clock = Clock()
        self.ctx = {"time": {"hour": 12}}
        self.screen = Screen(self.bus, self.store, lambda: self.ctx, clock=self.clock)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def events(self, type):
        return [e for e in self.bus.recent(limit=None) if e["type"] == type]

    def test_initial_state(self):
        self.assertEqual(
            self.screen.state(),
            {
                "dashboard": "main",
                "manual": False,
                "focus": None,
                "show": None,
                "toast": None,
                "claude": None,
            },
        )

    def test_state_is_a_snapshot(self):
        s = self.screen.state()
        s["dashboard"] = "mutated"
        self.assertEqual(self.screen.state()["dashboard"], "main")

    def test_rule_driven_dashboard(self):
        self.store.put_settings(
            {"dashboard": ["main", {"when": "time.hour >= 23", "value": "photos"}]}
        )
        self.assertFalse(self.screen.evaluate())
        self.ctx["time"]["hour"] = 23
        self.assertTrue(self.screen.evaluate())
        self.assertEqual(self.screen.state()["dashboard"], "photos")
        ev = self.events("screen.changed")
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["screen"]["dashboard"], "photos")
        self.assertFalse(self.screen.evaluate())  # no change, no event
        self.assertEqual(len(self.events("screen.changed")), 1)

    def test_manual_hold_and_auto(self):
        self.store.put_settings({"screen": {"manualHold": "10m"}})
        self.screen.set(dashboard="work")
        st = self.screen.state()
        self.assertEqual((st["dashboard"], st["manual"]), ("work", True))
        self.clock.t += 599
        self.screen.tick()
        self.assertEqual(self.screen.state()["dashboard"], "work")
        self.clock.t += 2
        self.screen.tick()
        st = self.screen.state()
        self.assertEqual((st["dashboard"], st["manual"]), ("main", False))
        self.screen.set(dashboard="work")
        self.screen.set(dashboard="auto")
        self.assertEqual(self.screen.state()["dashboard"], "main")

    def test_focus_and_dashboard_change_clears_focus(self):
        self.screen.set(focus="todo")
        self.assertEqual(self.screen.state()["focus"], "todo")
        self.screen.set(focus=None)
        self.assertIsNone(self.screen.state()["focus"])
        self.screen.set(focus="todo")
        self.screen.set(dashboard="work")
        self.assertIsNone(self.screen.state()["focus"])

    def test_toast_expires(self):
        self.screen.set(toast="hello")
        t = self.screen.state()["toast"]
        self.assertEqual(t["text"], "hello")
        self.screen.set(toast={"text": "long", "ttl": "1m"})
        self.clock.t += 30
        self.screen.tick()
        self.assertEqual(self.screen.state()["toast"]["text"], "long")
        self.clock.t += 31
        self.screen.tick()
        self.assertIsNone(self.screen.state()["toast"])

    def test_bad_set_values(self):
        for kw in (
            {"dashboard": 5},
            {"focus": 3},
            {"toast": 7},
            {"toast": {"ttl": "1s"}},
        ):
            with self.assertRaises(ValueError):
                self.screen.set(**kw)

    def test_show_replace_timeout_history(self):
        self.store.put_settings({"show": {"defaultTtl": "1m", "history": 2}})
        a = self.screen.show({"title": "A", "md": "# hi"})
        show = self.screen.state()["show"]
        self.assertEqual(show["id"], a)
        self.assertEqual(show["view"], "markdown")
        self.assertEqual(show["expires"], self.clock.t + 60)
        b = self.screen.show({"view": "bignum", "data": 42, "ttl": "5s"})
        dis = self.events("show.dismissed")
        self.assertEqual([(e["show_id"], e["reason"]) for e in dis], [(a, "replaced")])
        self.clock.t += 6
        self.screen.tick()
        self.assertIsNone(self.screen.state()["show"])
        dis = self.events("show.dismissed")
        self.assertEqual(dis[-1]["show_id"], b)
        self.assertEqual(dis[-1]["reason"], "timeout")
        c = self.screen.show({"data": "plain", "pin": True})
        self.clock.t += 10**6
        self.screen.tick()
        self.assertEqual(self.screen.state()["show"]["id"], c)  # pinned: no expiry
        self.assertIsNone(self.screen.state()["show"]["expires"])
        hist = self.screen.history()
        self.assertEqual([h["id"] for h in hist], [c, b])  # newest first, capped at 2
        self.assertEqual(hist[1]["reason"], "timeout")

    def test_dismiss(self):
        a = self.screen.show({"data": "x"})
        self.assertFalse(self.screen.dismiss("other"))
        self.assertTrue(self.screen.dismiss(a))
        self.assertIsNone(self.screen.state()["show"])
        self.assertFalse(self.screen.dismiss())
        self.screen.show({"data": "y"})
        self.assertTrue(self.screen.dismiss(reason="tap"))
        self.assertEqual(self.events("show.dismissed")[-1]["reason"], "tap")

    def test_bad_show_payloads(self):
        for bad in (
            None,
            "text",
            {"view": 5},
            {"ttl": "forever"},
            {"pin": "yes"},
            {"js": "alert(1)"},
            {"md": 3},
        ):
            with self.assertRaises(ValueError):
                self.screen.show(bad)

    def test_canvas_show_uses_claude_dashboard(self):
        self.screen.set_claude_card({"view": "text", "data": "before"})
        sid = self.screen.show({"view": "html", "html": "<b>x</b>", "canvas": True})
        st = self.screen.state()
        self.assertIsNone(st["show"])
        self.assertEqual(st["dashboard"], "claude")
        self.assertEqual(st["claude"]["html"], "<b>x</b>")
        self.assertTrue(self.screen.dismiss(sid))
        st = self.screen.state()
        self.assertEqual(st["dashboard"], "main")
        self.assertEqual(st["claude"]["data"], "before")

    def test_explicit_dashboard_ends_canvas_show(self):
        sid = self.screen.show({"md": "x", "canvas": True})
        self.assertEqual(self.screen.state()["dashboard"], "claude")
        self.screen.set(dashboard="work")
        st = self.screen.state()
        self.assertEqual(st["dashboard"], "work")
        self.assertIsNone(st["claude"])
        dis = self.events("show.dismissed")
        self.assertEqual(
            [(e["show_id"], e["reason"]) for e in dis], [(sid, "replaced")]
        )
        self.screen.set(focus="c")  # non-dashboard changes don't end anything
        self.assertEqual(len(self.events("show.dismissed")), 1)

    def test_settings_callable_is_used(self):
        calls = []

        def settings():
            calls.append(1)
            return self.store.settings()

        screen = Screen(self.bus, self.store, lambda: self.ctx, settings=settings)
        screen.evaluate()
        self.assertTrue(calls)

    def test_claude_card(self):
        self.screen.set_claude_card({"title": "T", "md": "**b**"})
        claude = self.screen.state()["claude"]
        self.assertEqual((claude["title"], claude["view"]), ("T", "markdown"))
        with self.assertRaises(ValueError):
            self.screen.set_claude_card({"ttl": "1m"})
        self.screen.set_claude_card(None)
        self.assertIsNone(self.screen.state()["claude"])

    def test_on_change_callback(self):
        calls = []
        self.screen.on_change(lambda st: calls.append(st["dashboard"]))
        self.screen.set(dashboard="work")
        self.assertEqual(calls, ["work"])

    def test_timers_fire_on_a_running_loop(self):
        async def go():
            screen = Screen(self.bus, self.store, lambda: self.ctx)
            screen.show({"data": "x", "ttl": "50ms"})
            await asyncio.sleep(0.2)
            return screen.state()["show"]

        self.assertIsNone(asyncio.run(go()))


if __name__ == "__main__":
    unittest.main()
