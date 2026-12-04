import asyncio
import os
import tempfile
import threading
import time
import unittest

from app import events
from app.events import Bus

try:  # Task 2 owns app/expr.py; `when` tests need it.
    import app.expr  # noqa: F401

    HAVE_EXPR = True
except ImportError:
    HAVE_EXPR = False

needs_expr = unittest.skipUnless(HAVE_EXPR, "app.expr (Task 2) not available yet")


def run(coro, timeout=5):
    return asyncio.run(asyncio.wait_for(coro, timeout))


async def take(sub, n):
    out = []
    async for ev in sub:
        out.append(ev)
        if len(out) == n:
            break
    return out


class EmitRecentTest(unittest.TestCase):
    def test_emit_returns_event_with_id_type_at_and_data(self):
        bus = Bus()
        ev = bus.emit("source.changed", source="todo", value=3)
        self.assertEqual(ev["type"], "source.changed")
        self.assertEqual(ev["source"], "todo")
        self.assertEqual(ev["value"], 3)
        self.assertIsInstance(ev["id"], int)
        self.assertIsInstance(ev["at"], float)

    def test_ids_increase(self):
        bus = Bus()
        ids = [bus.emit("a.b")["id"] for _ in range(5)]
        self.assertEqual(ids, sorted(ids))
        self.assertEqual(len(set(ids)), 5)

    def test_recent_all_since_limit(self):
        bus = Bus()
        evs = [bus.emit("a.b", n=i) for i in range(10)]
        self.assertEqual([e["n"] for e in bus.recent()], list(range(10)))
        self.assertEqual([e["n"] for e in bus.recent(since=evs[6]["id"])], [7, 8, 9])
        # limit keeps the most recent, still oldest-first
        self.assertEqual([e["n"] for e in bus.recent(limit=3)], [7, 8, 9])
        self.assertEqual(bus.recent(since=evs[-1]["id"]), [])

    def test_reserved_keys_rejected(self):
        bus = Bus()
        with self.assertRaises(ValueError):
            bus.emit("a.b", id=1)
        with self.assertRaises(ValueError):
            bus.emit("a.b", at=1.0)
        with self.assertRaises(ValueError):
            bus.emit("")

    def test_buffer_eviction(self):
        bus = Bus(buffer=5)
        for i in range(12):
            bus.emit("a.b", n=i)
        self.assertEqual([e["n"] for e in bus.recent()], [7, 8, 9, 10, 11])

    @needs_expr
    def test_recent_when_filter(self):
        bus = Bus()
        bus.emit("a.b", source="x")
        bus.emit("c.d", source="y")
        bus.emit("a.b", source="y")
        got = bus.recent(when="type == 'a.b'")
        self.assertEqual([e["source"] for e in got], ["x", "y"])

    def test_recent_limit_edges(self):
        bus = Bus()
        for i in range(3):
            bus.emit("a.b", n=i)
        self.assertEqual(bus.recent(limit=0), [])
        self.assertEqual(bus.recent(limit=-2), [])
        self.assertEqual(len(bus.recent(limit=None)), 3)

    def test_emit_copies_kwargs(self):
        bus = Bus()
        data = {"n": 1}
        ev = bus.emit("a.b", **data)
        data["n"] = 2
        self.assertEqual(ev["n"], 1)
        self.assertEqual(bus.recent()[0]["n"], 1)

    def test_empty_when_means_all(self):
        bus = Bus()
        bus.emit("a.b")
        self.assertEqual(len(bus.recent(when="")), 1)
        self.assertEqual(len(bus.recent(when=None)), 1)


class SubscribeTest(unittest.TestCase):
    def test_since_replay_then_live(self):
        async def main():
            bus = Bus()
            first = bus.emit("a.b", n=0)
            bus.emit("a.b", n=1)
            bus.emit("a.b", n=2)
            sub = bus.subscribe(since=first["id"])

            async def later():
                await asyncio.sleep(0.01)
                bus.emit("a.b", n=3)
                bus.emit("a.b", n=4)

            asyncio.ensure_future(later())
            got = await take(sub, 4)
            sub.close()
            return [e["n"] for e in got]

        self.assertEqual(run(main()), [1, 2, 3, 4])

    def test_no_since_is_live_only(self):
        async def main():
            bus = Bus()
            bus.emit("a.b", n=0)
            sub = bus.subscribe()
            bus.emit("a.b", n=1)
            got = await take(sub, 1)
            sub.close()
            return [e["n"] for e in got]

        self.assertEqual(run(main()), [1])

    def test_since_zero_replays_whole_buffer(self):
        async def main():
            bus = Bus()
            bus.emit("a.b", n=0)
            bus.emit("a.b", n=1)
            sub = bus.subscribe(since=0)
            got = await take(sub, 2)
            sub.close()
            return [e["n"] for e in got]

        self.assertEqual(run(main()), [0, 1])

    def test_close_ends_iteration(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()

            async def closer():
                await asyncio.sleep(0.01)
                sub.close()

            asyncio.ensure_future(closer())
            got = [e async for e in sub]
            # closed subscription receives nothing further
            bus.emit("a.b")
            return got, len(bus._subs)

        got, nsubs = run(main())
        self.assertEqual(got, [])
        self.assertEqual(nsubs, 0)

    @needs_expr
    def test_when_filter_on_replay_and_live(self):
        async def main():
            bus = Bus()
            bus.emit("a.b", n=0)
            bus.emit("c.d", n=1)
            sub = bus.subscribe(when="type == 'a.b'", since=0)
            bus.emit("c.d", n=2)
            bus.emit("a.b", n=3)
            got = await take(sub, 2)
            sub.close()
            return [e["n"] for e in got]

        self.assertEqual(run(main()), [0, 3])

    def test_cross_thread_emit(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()

            def worker():
                for i in range(50):
                    bus.emit("a.b", n=i)

            t = threading.Thread(target=worker)
            t.start()
            got = await take(sub, 50)
            t.join()
            sub.close()
            return [e["n"] for e in got]

        self.assertEqual(run(main()), list(range(50)))

    def test_cross_thread_emit_wakes_waiting_subscriber(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()
            loop = asyncio.get_event_loop()
            # subscriber is already parked awaiting when the thread emits
            loop.call_later(
                0.02,
                lambda: threading.Thread(
                    target=bus.emit, args=("a.b",), kwargs={"n": 7}
                ).start(),
            )
            got = await take(sub, 1)
            sub.close()
            return got[0]["n"]

        self.assertEqual(run(main()), 7)

    def test_slow_subscriber_dropped(self):
        async def main():
            bus = Bus(buffer=5000)
            sub = bus.subscribe()
            for i in range(events.MAX_QUEUE + 5):
                bus.emit("a.b", n=i)
            self.assertEqual(len(bus._subs), 0)
            got = [e async for e in sub]
            return got

        got = run(main())
        self.assertEqual(got[-1]["type"], "subscriber.dropped")
        normal = got[:-1]
        self.assertEqual(len(normal), events.MAX_QUEUE)
        self.assertEqual([e["n"] for e in normal], list(range(events.MAX_QUEUE)))
        # tells the client where to resume with since=
        self.assertEqual(got[-1]["last_id"], normal[-1]["id"])

    def test_large_replay_does_not_count_as_slow(self):
        async def main():
            bus = Bus(buffer=3000)
            for i in range(events.MAX_QUEUE + 500):
                bus.emit("a.b", n=i)
            sub = bus.subscribe(since=0)
            bus.emit("a.b", n=-1)
            self.assertEqual(len(bus._subs), 1)
            got = await take(sub, events.MAX_QUEUE + 501)
            sub.close()
            return got

        got = run(main())
        self.assertEqual(got[-1]["n"], -1)
        self.assertNotIn("subscriber.dropped", [e["type"] for e in got])

    def test_async_with_closes(self):
        async def main():
            bus = Bus()
            async with bus.subscribe(since=0) as sub:
                bus.emit("a.b", n=1)
                got = await take(sub, 1)
            return got[0]["n"], len(bus._subs), [e async for e in sub]

        self.assertEqual(run(main()), (1, 0, []))

    def test_concurrent_reads_rejected(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()
            first = asyncio.ensure_future(sub.__anext__())
            await asyncio.sleep(0)
            with self.assertRaises(RuntimeError):
                await sub.__anext__()
            bus.emit("a.b", n=5)
            ev = await first
            sub.close()
            return ev["n"]

        self.assertEqual(run(main()), 5)

    def test_close_from_another_thread(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()
            loop = asyncio.get_event_loop()
            loop.call_later(0.01, lambda: threading.Thread(target=sub.close).start())
            return [e async for e in sub], len(bus._subs)

        self.assertEqual(run(main()), ([], 0))

    def test_cancelled_read_then_read_again(self):
        async def main():
            bus = Bus()
            sub = bus.subscribe()
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(sub.__anext__(), 0.01)
            threading.Thread(target=bus.emit, args=("x.y",)).start()
            ev = await asyncio.wait_for(sub.__anext__(), 2)
            sub.close()
            return ev["type"]

        self.assertEqual(run(main()), "x.y")

    def test_ids_contiguous_when_subscribing_during_emits(self):
        """replay + live must hand over with no gap and no duplicate."""

        async def trial():
            bus = Bus(buffer=100000)
            stop = threading.Event()

            def worker():
                while not stop.is_set():
                    bus.emit("a.b")

            threads = [threading.Thread(target=worker) for _ in range(3)]
            for t in threads:
                t.start()
            await asyncio.sleep(0.005)
            sub = bus.subscribe(since=0)
            got = []

            async def consume():
                async for e in sub:
                    got.append(e)

            task = asyncio.ensure_future(consume())
            await asyncio.sleep(0.02)
            stop.set()
            for t in threads:
                t.join()
            await asyncio.sleep(0.05)
            sub.close()
            await task
            ids = [e["id"] for e in got if "id" in e]
            dropped = [e for e in got if e["type"] == "subscriber.dropped"]
            self.assertEqual(ids, list(range(1, ids[-1] + 1)))
            if dropped:
                self.assertEqual(dropped[0]["last_id"], ids[-1])
            else:
                self.assertEqual(ids[-1], bus._next - 1)

        for _ in range(5):
            run(trial())

    def test_abandoned_subscription_on_dead_loop_is_removed(self):
        bus = Bus()

        async def main():
            sub = bus.subscribe()
            asyncio.ensure_future(sub.__anext__())
            await asyncio.sleep(0.01)

        # asyncio.run cancels the pending read and closes the loop; sub is never closed
        asyncio.run(main())
        for _ in range(events.MAX_QUEUE + 1):
            bus.emit("a.b")
        self.assertEqual(len(bus._subs), 0)


class SequencePersistenceTest(unittest.TestCase):
    def test_ids_continue_across_instances(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "config", ".event-seq")
            a = Bus(seq_path=path)
            last_a = [a.emit("a.b")["id"] for _ in range(3)][-1]
            b = Bus(seq_path=path)
            first_b = b.emit("a.b")["id"]
            self.assertGreater(first_b, last_a)
            self.assertTrue(os.path.exists(path))

    def test_ids_continue_past_a_reserved_block(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, ".event-seq")
            a = Bus(seq_path=path)
            last_a = [a.emit("a.b")["id"] for _ in range(events.SEQ_BLOCK + 10)][-1]
            b = Bus(seq_path=path)
            self.assertGreater(b.emit("a.b")["id"], last_a)

    def test_corrupt_seq_file_starts_from_clock(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, ".event-seq")
            with open(path, "w") as f:
                f.write("garbage")
            before = int(time.time() * 1000)
            with self.assertLogs("app.events", "WARNING"):
                bus = Bus(seq_path=path)
            first = bus.emit("a.b")["id"]
            self.assertGreaterEqual(first, before)
            self.assertLessEqual(first, int(time.time() * 1000))
            # and the file is repaired so the next process continues past it
            self.assertGreater(Bus(seq_path=path).emit("a.b")["id"], first)

    def test_missing_seq_file_starts_at_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            bus = Bus(seq_path=os.path.join(tmp, ".event-seq"))
            self.assertEqual(bus.emit("a.b")["id"], 1)
            self.assertTrue(bus.seq_persisted)

    def test_no_seq_path_is_not_persisted(self):
        bus = Bus()
        bus.emit("a.b")
        self.assertFalse(bus.seq_persisted)

    @unittest.skipIf(hasattr(os, "geteuid") and os.geteuid() == 0, "root ignores modes")
    def test_unwritable_seq_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            ro = os.path.join(tmp, "ro")
            os.mkdir(ro)
            os.chmod(ro, 0o500)
            path = os.path.join(ro, ".event-seq")
            try:
                with self.assertLogs("app.events", "WARNING") as cm:
                    bus = Bus(seq_path=path)
                    ids = [bus.emit("a.b")["id"] for _ in range(20)]
                self.assertEqual(ids, list(range(1, 21)))
                self.assertFalse(bus.seq_persisted)
                self.assertFalse(os.path.exists(path))
                # retried on each emit, but warned only once (rate-limited)
                self.assertEqual(len(cm.output), 1)
                # once writable again, the next emit persists
                os.chmod(ro, 0o700)
                bus.emit("a.b")
                self.assertTrue(bus.seq_persisted)
                self.assertGreater(Bus(seq_path=path).emit("a.b")["id"], 21)
            finally:
                os.chmod(ro, 0o700)


if __name__ == "__main__":
    unittest.main()
