import asyncio
import logging
import shutil
import tempfile
import threading
import time
import unittest
from unittest import mock

from app.config import Store
from app.events import Bus
from app.scheduler import MAX_EVENT_VALUE, Scheduler
from app.sources.merge import combine

FAST = "50ms"

logging.getLogger("app.scheduler").setLevel(logging.ERROR)  # expected failures


def static(id, **extra):
    src = {"id": id, "kind": "static", "value": 0}
    src.update(extra)
    return src


class FakeRunner:
    """Records calls per source id; `results[id]` is a value, an exception, or a
    callable(n) -> value/exception (n = 1-based call count)."""

    def __init__(self, delay=0.0):
        self.calls = {}
        self.results = {}
        self.delay = delay
        self.active = 0
        self.max_active = 0
        self.seen = []

    async def __call__(self, src):
        sid = src["id"]
        self.calls[sid] = self.calls.get(sid, 0) + 1
        self.seen.append(src)
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            delay = src.get("delay", self.delay)
            if delay:
                await asyncio.sleep(delay)
            r = self.results.get(sid, self.calls[sid])
            if callable(r) and not isinstance(r, type):
                r = r(self.calls[sid])
            if isinstance(r, BaseException):
                raise r
            return r
        finally:
            self.active -= 1


class SchedCase(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.store = Store(self.root)
        self.store.put_settings({"sourceEvery": FAST, "sourceTimeout": "1s"})
        self.bus = Bus()
        self.runner = FakeRunner()
        self.ctx = {}

    def tearDown(self):
        shutil.rmtree(self.root)

    def make(self, **kw):
        kw.setdefault("min_interval", 0.01)
        return Scheduler(self.store, self.runner, self.bus, lambda: self.ctx, **kw)

    def run_async(self, coro, timeout=10):
        return asyncio.run(asyncio.wait_for(coro, timeout))

    def events(self, type):
        return [e for e in self.bus.recent(limit=None) if e["type"] == type]


class TestPolling(SchedCase):
    def test_in_use_source_is_polled_and_cached(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.28)
            snap = s.snapshot()
            await s.stop()
            return snap

        snap = self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)
        entry = snap["a"]
        self.assertEqual(entry["state"], "ok")
        self.assertIsNone(entry["error"])
        self.assertIsInstance(entry["value"], int)
        self.assertIsInstance(entry["at"], float)
        self.assertIsInstance(entry["ms"], (int, float))

    def test_sources_not_in_use_are_not_run(self):
        self.store.put("sources", "a", static("a"))
        self.store.put("sources", "b", static("b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.15)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertNotIn("b", self.runner.calls)
        self.assertNotIn("b", snap)

    def test_set_in_use_before_start(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.set_in_use(["a"])
            await asyncio.sleep(0.1)
            self.assertNotIn("a", self.runner.calls)
            s.start()
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 1)

    def test_unknown_in_use_id_starts_when_created(self):
        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["later"])
            await asyncio.sleep(0.1)
            self.assertNotIn("later", self.runner.calls)
            self.store.put("sources", "later", static("later"))
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["later"], 1)

    def test_stop_cancels_tasks(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.12)
            await s.stop()
            n = self.runner.calls["a"]
            await asyncio.sleep(0.15)
            return n

        n = self.run_async(go())
        self.assertEqual(self.runner.calls["a"], n)


class TestInterval(SchedCase):
    def test_source_every_used_when_setting_yields_nothing(self):
        self.store.put_settings({"sourceEvery": [], "sourceTimeout": "1s"})
        self.store.put("sources", "fast", static("fast", every=FAST))
        self.store.put("sources", "slow", static("slow", every="10s"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["fast", "slow"])
            await asyncio.sleep(0.28)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["fast"], 3)
        self.assertEqual(self.runner.calls["slow"], 1)

    def test_default_interval_is_60s(self):
        self.store.put_settings({"sourceEvery": []})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.2)
            await s.stop()

        self.run_async(go())
        self.assertEqual(self.runner.calls["a"], 1)

    def test_setting_overrides_source_every(self):
        self.store.put("sources", "a", static("a", every="10s"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.28)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)

    def test_every_rule_spec_uses_ctx(self):
        self.store.put_settings({"sourceEvery": []})
        self.store.put(
            "sources",
            "a",
            static("a", every=["10s", {"when": "screen.on", "value": FAST}]),
        )
        self.ctx = {"screen": {"on": True}}

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.28)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)

    def test_setting_rule_that_does_not_match_falls_back(self):
        self.store.put_settings(
            {"sourceEvery": [{"when": "screen.on == false", "value": "10m"}]}
        )
        self.store.put("sources", "a", static("a", every=FAST))
        self.ctx = {"screen": {"on": True}}

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.28)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)


class TestEvents(SchedCase):
    def test_changed_only_when_value_or_state_changes(self):
        self.store.put("sources", "a", static("a"))
        # 1st: {"x":1}, 2nd: same, 3rd: error, 4th+: {"x":2}
        seq = {1: {"x": 1}, 2: {"x": 1}, 3: RuntimeError("boom")}
        self.runner.results["a"] = lambda n: seq.get(n, {"x": 2})

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.6)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 5)
        changed = self.events("source.changed")
        self.assertEqual(
            [(e["state"], e["value"]) for e in changed],
            [("ok", {"x": 1}), ("error", {"x": 1}), ("ok", {"x": 2})],
        )
        self.assertTrue(all(e["source"] == "a" for e in changed))
        errors = self.events("source.error")
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["source"], "a")
        self.assertIn("boom", errors[0]["error"])

    def test_error_keeps_stale_value(self):
        self.store.put("sources", "a", static("a", every="10s"))
        self.runner.results["a"] = lambda n: 42 if n == 1 else ValueError("bad")

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.1)
            first = dict(s.snapshot()["a"])
            entry = await s.refresh("a")
            await s.stop()
            return first, entry

        first, entry = self.run_async(go())
        self.assertEqual(entry["state"], "error")
        self.assertIn("bad", entry["error"])
        self.assertEqual(entry["value"], 42)
        self.assertEqual(entry["at"], first["at"])


class TestTimeoutsAndOverlap(SchedCase):
    def test_settings_timeout(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "50ms"})
        self.store.put("sources", "a", static("a", delay=1.0))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.2)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertEqual(snap["a"]["state"], "error")
        self.assertIn("timed out", snap["a"]["error"])

    def test_source_timeout_beats_setting(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "10s"})
        self.store.put("sources", "a", static("a", delay=1.0, timeout="50ms"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.2)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertEqual(snap["a"]["state"], "error")

    def test_refresh_during_run_does_not_overlap(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "5s"})
        self.store.put("sources", "a", static("a", delay=0.15))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.03)  # the loop's first run is in flight
            entries = await asyncio.gather(s.refresh("a"), s.refresh("a"))
            await s.stop()
            return entries

        entries = self.run_async(go())
        self.assertEqual(self.runner.max_active, 1)
        self.assertEqual(self.runner.calls["a"], 1)
        self.assertEqual(entries[0]["state"], "ok")

    def test_slow_runs_never_overlap_with_fast_interval(self):
        self.store.put("sources", "a", static("a", delay=0.12))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.4)
            await s.stop()

        self.run_async(go())
        self.assertEqual(self.runner.max_active, 1)

    def test_refresh_runs_source_not_in_use(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("a")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual(entry["state"], "ok")
        self.assertEqual(self.runner.calls["a"], 1)

    def test_refresh_unknown_source_raises(self):
        async def go():
            s = self.make()
            s.start()
            try:
                with self.assertRaises(KeyError):
                    await s.refresh("nope")
            finally:
                await s.stop()

        self.run_async(go())


class TestBackoff(SchedCase):
    def test_backoff_doubles_and_resets_on_success(self):
        # Interval 50ms. Failing runs at t=0, then waits 100, 200 -> run 3 at ~300ms.
        self.runner.results["a"] = lambda n: RuntimeError("x") if n <= 3 else n
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.2)
            early = self.runner.calls["a"]
            await asyncio.sleep(0.5)  # run 3 at ~0.3, run 4 (ok) at ~0.7
            mid = self.runner.calls["a"]
            await asyncio.sleep(0.3)  # back to 50ms polling
            late = self.runner.calls["a"]
            await s.stop()
            return early, mid, late

        early, mid, late = self.run_async(go())
        self.assertEqual(early, 2)  # without backoff it would be ~4
        self.assertGreaterEqual(mid, 3)
        self.assertGreaterEqual(late - mid, 3)

    def test_backoff_is_capped(self):
        self.runner.results["a"] = RuntimeError("x")
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make(max_backoff=0.1)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.75)
            await s.stop()

        self.run_async(go())
        # 0, .1, .2 (cap .1 after the doubled .1), ... -> at least 6 runs
        self.assertGreaterEqual(self.runner.calls["a"], 6)


class TestConfigChanges(SchedCase):
    def test_source_change_restarts_with_new_config(self):
        self.store.put("sources", "a", static("a", tag=1))
        self.store.put_settings({"sourceEvery": "10s"})

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            self.store.put("sources", "a", static("a", tag=2))
            await asyncio.sleep(0.05)
            await s.stop()

        self.run_async(go())
        self.assertEqual([src["tag"] for src in self.runner.seen], [1, 2])

    def test_settings_change_restarts_tasks(self):
        self.store.put("sources", "a", static("a"))
        self.store.put_settings({"sourceEvery": "10s"})

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            self.store.put_settings({"sourceEvery": FAST})
            await asyncio.sleep(0.25)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 4)

    def test_change_to_unused_source_is_ignored(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            self.store.put("sources", "a", static("a", tag=2))
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertNotIn("a", self.runner.calls)

    def test_delete_stops_task_and_drops_cache(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.08)
            self.store.delete("sources", "a")
            await asyncio.sleep(0.02)
            n = self.runner.calls["a"]
            await asyncio.sleep(0.15)
            await s.stop()
            return n, s.snapshot()

        n, snap = self.run_async(go())
        self.assertEqual(self.runner.calls["a"], n)
        self.assertNotIn("a", snap)

    def test_change_from_another_thread(self):
        self.store.put("sources", "a", static("a", tag=1))
        self.store.put_settings({"sourceEvery": "10s"})

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(
                None, self.store.put, "sources", "a", static("a", tag=2)
            )
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertEqual([src["tag"] for src in self.runner.seen], [1, 2])


class TestPausing(SchedCase):
    def test_unused_source_paused_after_grace(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make(pause_after=0.15)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            s.set_in_use([])
            await asyncio.sleep(0.12)  # still within grace: keeps polling
            during = self.runner.calls["a"]
            await asyncio.sleep(0.1)  # grace over
            paused = self.runner.calls["a"]
            await asyncio.sleep(0.2)
            after = self.runner.calls["a"]
            snap = s.snapshot()
            await s.stop()
            return during, paused, after, snap

        during, paused, after, snap = self.run_async(go())
        self.assertGreaterEqual(during, 3)
        self.assertEqual(after, paused)
        self.assertIn("a", snap)  # cache survives pausing

    def test_flip_back_within_grace_keeps_task(self):
        self.store.put("sources", "a", static("a"))
        self.store.put_settings({"sourceEvery": "10s"})

        async def go():
            s = self.make(pause_after=0.1)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.03)
            s.set_in_use([])
            await asyncio.sleep(0.03)
            s.set_in_use(["a"])
            await asyncio.sleep(0.15)
            await s.stop()

        self.run_async(go())
        # same task kept: no restart, so only the initial run (interval 10s)
        self.assertEqual(self.runner.calls["a"], 1)

    def test_resumed_source_polls_again(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make(pause_after=0.05)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.03)
            s.set_in_use([])
            await asyncio.sleep(0.15)
            n = self.runner.calls["a"]
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            await s.stop()
            return n

        n = self.run_async(go())
        self.assertGreater(self.runner.calls["a"], n)


class TestNodes(SchedCase):
    def setUp(self):
        super().setUp()
        self.remote_calls = []

        async def remote(node, src_id, options=None):
            self.remote_calls.append(
                (node, src_id) if options is None else (node, src_id, options)
            )
            return {"from": node}

        self.remote = remote

    def run_one(self, src, **kw):
        self.store.put("sources", src["id"], src)

        async def go():
            s = self.make(**kw)
            s.start()
            entry = await s.refresh(src["id"])
            await s.stop()
            return entry

        return self.run_async(go())

    def test_home_and_local_name_run_locally(self):
        self.store.put_settings({"node": {"name": "laptop"}})
        self.run_one(static("h", node="home"), remote_runner=self.remote)
        self.run_one(static("l", node="laptop"), remote_runner=self.remote)
        self.assertEqual(self.remote_calls, [])
        self.assertEqual(self.runner.calls, {"h": 1, "l": 1})

    def test_other_node_uses_remote_runner(self):
        entry = self.run_one(static("w", node="work"), remote_runner=self.remote)
        self.assertEqual(self.remote_calls, [("work", "w")])
        self.assertEqual(entry["value"], {"from": "work"})
        self.assertNotIn("w", self.runner.calls)

    def test_remote_plugin_source_forwards_its_options(self):
        src = {
            "id": "j",
            "kind": "plugin",
            "plugin": "jira-search",
            "node": "work",
            "options": {"jql": "project = X"},
        }
        self.run_one(src, remote_runner=self.remote)
        self.assertEqual(self.remote_calls, [("work", "j", {"jql": "project = X"})])

    def test_other_node_without_remote_runner_errors(self):
        entry = self.run_one(static("w", node="work"))
        self.assertEqual(entry["state"], "error")
        self.assertIn("work", entry["error"])


class TestContextChanged(SchedCase):
    """I1: wakes, run-start anchoring, recheck cap."""

    def screen_rules(self):
        self.store.put_settings({"sourceEvery": []})
        self.store.put(
            "sources",
            "a",
            static("a", every=["10s", {"when": "screen.on", "value": FAST}]),
        )
        self.ctx = {"screen": {"on": False}}

    def test_screen_on_runs_within_two_intervals(self):
        self.screen_rules()

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.12)  # first run done; now waiting 10s
            self.assertEqual(self.runner.calls["a"], 1)
            self.ctx["screen"]["on"] = True
            s.context_changed()
            await asyncio.sleep(0.1)
            n = self.runner.calls["a"]
            await s.stop()
            return n

        self.assertGreaterEqual(self.run_async(go()), 2)

    def test_context_changed_from_another_thread(self):
        self.screen_rules()

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.12)
            self.ctx["screen"]["on"] = True
            t = threading.Thread(target=s.context_changed)
            t.start()
            t.join()
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 2)

    def test_no_extra_run_when_interval_not_elapsed(self):
        self.store.put_settings({"sourceEvery": "10s"})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            for _ in range(3):
                s.context_changed()
                await asyncio.sleep(0.03)
            await s.stop()

        self.run_async(go())
        self.assertEqual(self.runner.calls["a"], 1)

    def test_refresh_pushes_next_run_back(self):
        self.store.put_settings({"sourceEvery": "200ms"})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])  # run 1 at t=0
            await asyncio.sleep(0.1)
            await s.refresh("a")  # run 2 at t=0.1 -> next due at 0.3
            await asyncio.sleep(0.15)  # t=0.25: the old 0.2 deadline passed
            at_025 = self.runner.calls["a"]
            await asyncio.sleep(0.15)  # t=0.4
            at_04 = self.runner.calls["a"]
            await s.stop()
            return at_025, at_04

        at_025, at_04 = self.run_async(go())
        self.assertEqual(at_025, 2)
        self.assertEqual(at_04, 3)

    def test_recheck_applies_rule_changes_without_a_wake(self):
        self.screen_rules()

        async def go():
            s = self.make(recheck=0.05)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.08)
            self.ctx["screen"]["on"] = True  # no context_changed()
            await asyncio.sleep(0.2)
            await s.stop()

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)

    def test_settings_change_wakes_without_extra_run(self):
        self.store.put_settings({"sourceEvery": "10s"})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.05)
            self.store.put_settings({"sourceEvery": "20s"})
            await asyncio.sleep(0.1)
            await s.stop()

        self.run_async(go())
        self.assertEqual(self.runner.calls["a"], 1)


class TestRobustness(SchedCase):
    def test_transient_ctx_error_does_not_kill_polling(self):
        """I2: an exception while evaluating the interval is logged; polling goes on."""
        boom = {"on": False}

        def ctx():
            if boom["on"]:
                raise RuntimeError("ctx boom")
            return {}

        self.store.put("sources", "a", static("a"))
        logger = logging.getLogger("app.scheduler")

        async def go():
            s = Scheduler(self.store, self.runner, self.bus, ctx, min_interval=0.01)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.07)
            logger.disabled = True
            boom["on"] = True
            await asyncio.sleep(0.05)
            boom["on"] = False
            logger.disabled = False
            n = self.runner.calls["a"]
            await asyncio.sleep(0.2)
            alive = not s._tasks["a"].done()
            await s.stop()
            return n, alive

        n, alive = self.run_async(go())
        self.assertTrue(alive)
        self.assertGreater(self.runner.calls["a"], n)

    def test_sync_raising_runner_becomes_error_entry(self):
        def runner(src):
            raise ValueError("sync boom")

        self.store.put("sources", "a", static("a"))

        async def go():
            s = Scheduler(self.store, runner, self.bus, dict, min_interval=0.01)
            s.start()
            entry = await s.refresh("a")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual(entry["state"], "error")
        self.assertIn("sync boom", entry["error"])

    def test_non_awaitable_runner_result_becomes_error_entry(self):
        self.store.put("sources", "a", static("a"))

        async def go():
            s = Scheduler(self.store, lambda src: 5, self.bus, dict)
            s.start()
            entry = await s.refresh("a")
            await s.stop()
            return entry

        self.assertEqual(self.run_async(go())["state"], "error")

    def test_nothing_runs_after_stop(self):
        """I3: in-use / config changes racing stop() start no new tasks."""
        self.store.put("sources", "a", static("a"))
        self.store.put("sources", "b", static("b"))

        async def go():
            baseline = asyncio.all_tasks()
            s = self.make()
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.06)

            async def poke():
                await asyncio.sleep(0)
                s.set_in_use(["a", "b"])
                self.store.put("sources", "a", static("a", tag=2))

            poker = asyncio.ensure_future(poke())
            await s.stop()
            await poker
            n = sum(self.runner.calls.values())
            await asyncio.sleep(0.2)
            live = [
                t
                for t in asyncio.all_tasks()
                if t not in baseline and t is not poker and not t.done()
            ]
            with self.assertRaises(RuntimeError):
                await s.refresh("a")
            return n, live

        n, live = self.run_async(go())
        self.assertEqual(sum(self.runner.calls.values()), n)
        self.assertEqual(live, [])

    def test_runner_ignoring_cancellation_times_out_and_stop_returns(self):
        """I4."""

        async def stubborn(src):
            for _ in range(20):
                try:
                    await asyncio.sleep(0.05)
                except asyncio.CancelledError:
                    pass
            raise RuntimeError("late")

        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "100ms"})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = Scheduler(self.store, stubborn, self.bus, dict)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.3)
            snap = s.snapshot()
            t0 = time.monotonic()
            await s.stop()
            stop_s = time.monotonic() - t0
            await asyncio.sleep(1.0)  # let the abandoned runner finish (and be reaped)
            return snap, stop_s

        snap, stop_s = self.run_async(go())
        self.assertEqual(snap["a"]["state"], "error")
        self.assertIn("timed out", snap["a"]["error"])
        self.assertLess(stop_s, 0.5)


class TestClamps(SchedCase):
    """I5."""

    def test_zero_interval_is_clamped(self):
        self.store.put_settings({"sourceEvery": "0s"})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make(min_interval=0.05)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.2)
            await s.stop()

        self.run_async(go())
        self.assertLessEqual(self.runner.calls["a"], 6)

    def test_default_min_interval_is_one_second(self):
        self.store.put_settings({"sourceEvery": FAST})
        self.store.put("sources", "a", static("a"))

        async def go():
            s = Scheduler(self.store, self.runner, self.bus, dict)
            s.start()
            s.set_in_use(["a"])
            await asyncio.sleep(0.3)
            await s.stop()

        self.run_async(go())
        self.assertEqual(self.runner.calls["a"], 1)

    def test_zero_timeout_is_clamped_to_100ms(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "0s"})
        self.store.put("sources", "a", static("a", delay=0.03))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("a")
            await s.stop()
            return entry

        self.assertEqual(self.run_async(go())["state"], "ok")


class TestEventPayloadAndEntries(SchedCase):
    def refresh_values(self, values):
        it = iter(values)
        self.runner.results["a"] = lambda n: next(it)
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            for _ in values:
                await s.refresh("a")
            await s.stop()
            return s.snapshot()

        return self.run_async(go())

    def test_large_value_omitted_from_event(self):
        """I6."""
        big = "x" * 20000
        snap = self.refresh_values([big, big, big + "y"])
        changed = self.events("source.changed")
        self.assertEqual(len(changed), 2)  # unchanged big value not re-announced
        for e in changed:
            self.assertNotIn("value", e)
            self.assertTrue(e["value_omitted"])
            self.assertGreater(e["size"], 2048)
        self.assertEqual(snap["a"]["value"], big + "y")

    def test_inline_limit_is_2048_bytes_of_json(self):
        # json.dumps of a str adds two quote characters.
        self.assertEqual(MAX_EVENT_VALUE, 2048)
        self.refresh_values(["x" * 2046, "y" * 2047])
        first, second = self.events("source.changed")
        self.assertEqual(first["value"], "x" * 2046)
        self.assertNotIn("value", second)
        self.assertTrue(second["value_omitted"])
        self.assertEqual(second["size"], 2049)

    def test_settings_getter_replaces_store_reads(self):
        calls = []
        real = self.store.settings

        def getter():
            calls.append(1)
            return real()

        def forbidden():
            raise AssertionError("store.settings() read directly")

        self.store.put("sources", "a", static("a"))
        self.runner.results["a"] = 7
        self.store.settings = forbidden

        async def go():
            s = self.make(settings_getter=getter)
            s.set_in_use(["a"])
            s.start()
            await s.refresh("a")
            await asyncio.sleep(0.05)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertEqual(snap["a"]["state"], "ok")
        self.assertEqual(snap["a"]["value"], 7)
        self.assertGreaterEqual(len(calls), 2)  # _run and _poll both use it

    def test_small_value_inline(self):
        self.refresh_values([{"n": 1}])
        (e,) = self.events("source.changed")
        self.assertEqual(e["value"], {"n": 1})
        self.assertNotIn("value_omitted", e)

    def test_checked_is_last_attempt(self):
        """M3."""
        self.runner.results["a"] = lambda n: 1 if n == 1 else RuntimeError("x")
        self.store.put("sources", "a", static("a"))

        async def go():
            s = self.make()
            s.start()
            ok = await s.refresh("a")
            await asyncio.sleep(0.02)
            err = await s.refresh("a")
            await s.stop()
            return ok, err

        ok, err = self.run_async(go())
        self.assertEqual(ok["checked"], ok["at"])
        self.assertEqual(err["at"], ok["at"])
        self.assertGreater(err["checked"], ok["checked"])

    def test_invalid_source_every_setting_falls_back_to_source_every(self):
        """M4."""
        self.store.put_settings({"sourceEvery": [{"value": "soon"}]})
        self.store.put("sources", "a", static("a", every=FAST))
        logger = logging.getLogger("app.scheduler")

        async def go():
            s = self.make()
            s.start()
            logger.disabled = True
            s.set_in_use(["a"])
            await asyncio.sleep(0.28)
            await s.stop()
            logger.disabled = False

        self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 3)


def merge(id, *inputs, **extra):
    src = {"id": id, "kind": "merge", "inputs": [{"source": i} for i in inputs]}
    src.update(extra)
    return src


class TestMerge(SchedCase):
    def setUp(self):
        super().setUp()
        self.store.put("sources", "a", static("a"))
        self.store.put("sources", "b", static("b"))
        self.runner.results["a"] = {"n": 1, "items": [{"id": 1}]}
        self.runner.results["b"] = {"n": 2, "items": [{"id": 2}]}

    def merge_events(self, id="m"):
        return [e for e in self.events("source.changed") if e["source"] == id]

    def test_merge_combines_inputs_without_the_runner(self):
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a", "b"])
            await asyncio.sleep(0.2)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertNotIn("m", self.runner.calls)
        value = snap["m"]["value"]
        self.assertEqual(snap["m"]["state"], "ok")
        self.assertEqual(value["n"], 3)
        self.assertEqual([r["id"] for r in value["items"]], [1, 2])
        self.assertEqual((value["ok"], value["pending"]), (2, 0))

    def test_merge_waits_for_every_input_before_publishing(self):
        # A merge task runs at once, before its inputs have entries; publishing then
        # ({items: [], pending: N}) made every row look "added" to update cues.
        self.store.put("sources", "a", static("a", delay=0.1))
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a", "b"])
            await asyncio.sleep(0.3)
            await s.stop()

        self.run_async(go())
        events = self.merge_events()
        self.assertTrue(events)
        first = events[0]["value"]
        self.assertEqual([r["id"] for r in first["items"]], [1, 2])
        self.assertEqual(first["pending"], 0)
        self.assertFalse([e for e in events if e["value"]["pending"]])

    def test_merge_of_failed_inputs_still_publishes(self):
        self.runner.results["a"] = RuntimeError("down")
        self.store.put("sources", "m", merge("m", "a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a"])
            await asyncio.sleep(0.15)
            await s.stop()
            return s.snapshot()

        entry = self.run_async(go())["m"]
        self.assertEqual(entry["state"], "ok")
        self.assertEqual((entry["value"]["failed"], entry["value"]["pending"]), (1, 0))

    def test_refresh_merge_with_a_shared_input_waits_for_it(self):
        # m -> [inner, b], inner -> [b]: refresh(m) refreshes b once; inner's run
        # must still see b's entry, not publish it as pending.
        self.store.put("sources", "b", static("b", delay=0.05))
        self.store.put("sources", "inner", merge("inner", "b"))
        self.store.put("sources", "m", merge("m", "inner", "b"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m")
            snap = s.snapshot()
            await s.stop()
            return entry, snap

        entry, snap = self.run_async(go())
        self.assertEqual(self.runner.calls["b"], 1)
        self.assertEqual(snap["inner"]["value"]["pending"], 0)
        self.assertEqual(entry["value"]["pending"], 0)
        self.assertEqual(entry["value"]["n"], 4)

    def test_input_change_reruns_merge_without_waiting(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a", "b"])
            await asyncio.sleep(0.1)
            self.runner.results["a"] = {"n": 40}
            await s.refresh("a")
            await asyncio.sleep(0.05)
            snap = s.snapshot()
            await s.stop()
            return snap

        snap = self.run_async(go())
        self.assertEqual(snap["m"]["value"]["n"], 42)

    def test_merge_does_not_poll(self):
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            with mock.patch("app.scheduler.combine", wraps=combine) as spy:
                s = self.make()
                s.start()
                s.set_in_use(["m", "a", "b"])
                await asyncio.sleep(0.2)
                before = spy.call_count
                await asyncio.sleep(0.4)  # many input intervals, no changes
                after = spy.call_count
                await s.stop()
            return before, after

        before, after = self.run_async(go())
        self.assertGreaterEqual(self.runner.calls["a"], 5)
        self.assertGreaterEqual(before, 1)
        self.assertEqual(after, before)

    def test_unchanged_inputs_do_not_change_the_merge(self):
        # refresh(m) re-runs both inputs (new `at`, same values) and the merge
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            first = await s.refresh("m")
            n = len(self.merge_events())
            await asyncio.sleep(0.02)
            again = await s.refresh("m")
            await s.stop()
            return first, again, n

        first, again, n = self.run_async(go())
        self.assertEqual(self.runner.calls["a"], 2)
        self.assertNotEqual(first["value"]["groups"][0]["at"], None)
        self.assertNotEqual(
            first["value"]["groups"][0]["at"], again["value"]["groups"][0]["at"]
        )  # the cached value keeps `at`
        self.assertEqual(len(self.merge_events()), n)

    def test_refresh_merge_refreshes_inputs_first(self):
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual((self.runner.calls["a"], self.runner.calls["b"]), (1, 1))
        self.assertEqual(entry["value"]["n"], 3)
        self.assertEqual(entry["value"]["pending"], 0)

    def test_cycle_is_an_error(self):
        self.store.put("sources", "m1", merge("m1", "a", "m2"))
        self.store.put("sources", "m2", merge("m2", "m1"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m1")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual(entry["state"], "error")
        self.assertIn("cycle", entry["error"])
        self.assertIn("m1 -> m2 -> m1", entry["error"])

    def test_unknown_input_is_an_error(self):
        self.store.put("sources", "m", merge("m", "a", "ghost"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual(entry["state"], "error")
        self.assertIn("unknown input source: ghost", entry["error"])

    def test_all_inputs_failed_is_still_ok(self):
        self.runner.results["a"] = RuntimeError("down")
        self.store.put("sources", "m", merge("m", "a"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m")
            await s.stop()
            return entry

        entry = self.run_async(go())
        self.assertEqual(entry["state"], "ok")
        self.assertEqual(entry["value"]["failed"], 1)
        self.assertEqual(entry["value"]["groups"][0]["state"], "error")

    def test_merge_of_merges(self):
        self.store.put("sources", "inner", merge("inner", "a"))
        self.store.put("sources", "m", merge("m", "inner", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "inner", "a", "b"])
            await asyncio.sleep(0.2)
            await s.stop()
            return s.snapshot()

        value = self.run_async(go())["m"]["value"]
        self.assertEqual(value["n"], 3)
        self.assertEqual(value["items"][0]["_source"], "a")  # innermost kept

    def test_unused_merge_is_not_started_by_an_input(self):
        self.store.put("sources", "m", merge("m", "a"))

        async def go():
            s = self.make()
            s.start()
            await s.refresh("a")
            await asyncio.sleep(0.05)
            await s.stop()
            return s.snapshot()

        self.assertNotIn("m", self.run_async(go()))

    def test_merge_pick_applies_to_output(self):
        self.store.put("sources", "m", merge("m", "a", "b", pick="$.n"))

        async def go():
            s = self.make()
            s.start()
            entry = await s.refresh("m")
            await s.stop()
            return entry

        self.assertEqual(self.run_async(go())["value"], 3)

    def test_restarted_merge_task_reruns(self):
        # m paused while its input changed: its new task must run, not just wait
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a"))
        self.runner.results["a"] = {"n": 1}

        async def go():
            s = self.make(pause_after=0.02)
            s.start()
            s.set_in_use(["m", "a"])
            await asyncio.sleep(0.1)
            s.set_in_use(["a"])
            await asyncio.sleep(0.1)
            self.assertNotIn("m", s._tasks)
            self.runner.results["a"] = {"n": 7}
            await s.refresh("a")
            s.set_in_use(["m", "a"])
            await asyncio.sleep(0.1)
            snap = s.snapshot()
            await s.stop()
            return snap

        self.assertEqual(self.run_async(go())["m"]["value"]["n"], 7)

    def test_input_error_text_change_announces_and_refreshes_merge(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a"))
        self.runner.results["a"] = RuntimeError("one")

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a"])
            await asyncio.sleep(0.1)
            self.runner.results["a"] = RuntimeError("two")
            await s.refresh("a")
            await asyncio.sleep(0.05)
            snap = s.snapshot()
            await s.stop()
            return snap

        snap = self.run_async(go())
        self.assertIn("two", snap["m"]["value"]["groups"][0]["error"])
        a_events = [e for e in self.events("source.changed") if e["source"] == "a"]
        self.assertEqual(len(a_events), 2)

    def test_merge_reaching_a_cycle_runs_normally(self):
        self.store.put("sources", "m1", merge("m1", "m2"))
        self.store.put("sources", "m2", merge("m2", "m1"))
        self.store.put("sources", "m", merge("m", "a", "m1"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "m1", "m2", "a"])
            await asyncio.sleep(0.2)
            await s.stop()
            return s.snapshot()

        snap = self.run_async(go())
        self.assertEqual(snap["m1"]["state"], "error")
        self.assertIn("merge cycle: m1 -> m2 -> m1", snap["m1"]["error"])
        self.assertEqual(snap["m2"]["state"], "error")
        self.assertEqual(snap["m"]["state"], "ok")
        g = snap["m"]["value"]["groups"]
        self.assertEqual(g[1]["state"], "error")
        self.assertEqual(
            (snap["m"]["value"]["ok"], snap["m"]["value"]["failed"]), (1, 1)
        )

    def test_cycle_with_running_tasks_settles(self):
        self.store.put("sources", "m1", merge("m1", "a", "m2"))
        self.store.put("sources", "m2", merge("m2", "m1"))

        async def go():
            with mock.patch("app.scheduler.combine", wraps=combine) as spy:
                s = self.make()
                s.start()
                s.set_in_use(["m1", "m2", "a"])
                await asyncio.sleep(0.2)
                n = len(self.events("source.changed"))
                await asyncio.sleep(0.3)
                snap = s.snapshot()
                await s.stop()
            return snap, n, spy.call_count

        snap, n, combined = self.run_async(go())
        self.assertEqual((snap["m1"]["state"], snap["m2"]["state"]), ("error",) * 2)
        self.assertEqual(combined, 0)  # never combined
        self.assertEqual(len(self.events("source.changed")), n)  # no storm
        self.assertLessEqual(len(self.merge_events("m1")), 1)

    def test_merge_of_merge_propagates_changes(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "inner", merge("inner", "a"))
        self.store.put("sources", "m", merge("m", "inner", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "inner", "a", "b"])
            await asyncio.sleep(0.15)
            self.assertEqual(s.snapshot()["m"]["value"]["n"], 3)
            self.runner.results["a"] = {"n": 10}
            await s.refresh("a")
            await asyncio.sleep(0.05)
            snap = s.snapshot()
            await s.stop()
            return snap

        self.assertEqual(self.run_async(go())["m"]["value"]["n"], 12)

    def test_editing_a_running_merge_reruns_it(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a", "b"])
            await asyncio.sleep(0.15)
            self.assertEqual(s.snapshot()["m"]["value"]["n"], 1)
            self.store.put("sources", "m", merge("m", "a", "b"))
            await asyncio.sleep(0.05)
            snap = s.snapshot()
            await s.stop()
            return snap

        self.assertEqual(self.run_async(go())["m"]["value"]["n"], 3)

    def test_deleting_an_input_reruns_merge_to_unknown(self):
        self.store.put_settings({"sourceEvery": "10s", "sourceTimeout": "1s"})
        self.store.put("sources", "m", merge("m", "a", "b"))

        async def go():
            s = self.make()
            s.start()
            s.set_in_use(["m", "a", "b"])
            await asyncio.sleep(0.15)
            self.assertEqual(s.snapshot()["m"]["state"], "ok")
            self.store.delete("sources", "b")
            await asyncio.sleep(0.05)
            snap = s.snapshot()
            await s.stop()
            return snap

        entry = self.run_async(go())["m"]
        self.assertEqual(entry["state"], "error")
        self.assertIn("unknown input source: b", entry["error"])


if __name__ == "__main__":
    unittest.main()
