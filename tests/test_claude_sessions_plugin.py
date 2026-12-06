"""claude-sessions plugin: live-marker parsing, liveness checks, output shape."""

import asyncio, importlib.util, os, shutil, tempfile, unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(REPO, "examples", "satellite-work", "plugins", "claude_sessions.py")
spec = importlib.util.spec_from_file_location("claude_sessions", PATH)
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

BTIME = 1796500000  # boot time (epoch s)
HZ = 100


def stat_line(pid, comm, start_ticks):
    # field 22 = starttime (ticks since boot); comm may contain spaces/parens.
    # After "pid (comm)": field 3 state, field 4 ppid, 17 fields (5-21), field 22.
    rest = ["S", "1"] + ["0"] * 17 + [str(start_ticks)] + ["0"] * 10
    return "%d (%s) %s\n" % (pid, comm, " ".join(rest))


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.proc = os.path.join(self.root, "proc")
        self.live = os.path.join(self.root, "live")
        os.makedirs(self.proc)
        os.makedirs(self.live)
        with open(os.path.join(self.proc, "stat"), "w") as f:
            f.write("cpu 1 2 3\nbtime %d\n" % BTIME)

    def tearDown(self):
        shutil.rmtree(self.root)

    def proc_pid(self, pid, comm, started_epoch):
        d = os.path.join(self.proc, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "comm"), "w") as f:
            f.write(comm + "\n")
        with open(os.path.join(d, "stat"), "w") as f:
            f.write(stat_line(pid, comm, int((started_epoch - BTIME) * HZ)))

    def marker(self, sid, pid, started, **extra):
        lines = {
            "session_id": sid,
            "claude_pid": str(pid),
            "started": started,
            "cwd": "/home/guy/projects/deckwall",
            "model": "claude-opus-5-5",
            "tmux": "/tmp/tmux-1000/default,1,2",
            "host": "libre",
        }
        lines.update(extra)
        lines = {k: v for k, v in lines.items() if v is not None}  # None drops a key
        with open(os.path.join(self.live, "%s.%d.live" % (sid, pid)), "w") as f:
            for k, v in lines.items():
                f.write("%s=%s\n" % (k, v))
            f.write("reentered=2026-12-06T10:00:00-05:00\tsource=clear\n")  # ignored


class TestLiveness(Base):
    # 2026-12-06T10:00:00-05:00 == 1796569200
    def test_alive(self):
        self.proc_pid(10, "claude", 1796569100)
        self.marker("a", 10, "2026-12-06T10:00:00-05:00", state="working")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(out["total"], 1)

    def test_dead_pid(self):
        self.marker("a", 11, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_wrong_comm(self):
        self.proc_pid(12, "bash", 1796569100)
        self.marker("a", 12, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_reused_pid_started_after_marker(self):
        self.proc_pid(13, "node", 1796569300)  # 100 s after the marker
        self.marker("a", 13, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_started_within_the_truncated_second(self):
        self.proc_pid(14, "claude", 1796569200.5)
        self.marker("a", 14, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 1)

    def test_clock_skew_within_tolerance(self):
        # an NTP step can make a live process look like it started after its marker
        self.proc_pid(15, "claude", 1796569230)  # 30 s after
        self.marker("a", 15, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 1)

    def test_z_timestamps(self):
        # 2026-12-06T15:00:00Z == 1796569200; Python 3.8 fromisoformat rejects "Z"
        self.proc_pid(16, "claude", 1796569100)
        self.marker(
            "a",
            16,
            "2026-12-06T15:00:00Z",
            state="needs-you",
            state_at="2026-12-06T15:01:00Z",
        )
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual((out["total"], out["needs_you"]), (1, 1))

    def test_missing_btime_counts_nothing(self):
        with open(os.path.join(self.proc, "stat"), "w") as f:
            f.write("cpu 1 2 3\n")
        self.proc_pid(17, "claude", 1796569100)
        self.marker("a", 17, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_missing_started_counts_nothing(self):
        self.proc_pid(18, "claude", 1796569100)
        self.marker("a", 18, None)
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 0)

    def test_pid_falls_back_to_filename(self):
        self.proc_pid(19, "claude", 1796569100)
        self.marker("a", 19, "2026-12-06T10:00:00-05:00", claude_pid=None)
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(out["total"], 1)
        self.assertEqual(out["items"][0]["id"], "a.19")

    def test_never_deletes_markers(self):
        self.marker("a", 11, "2026-12-06T10:00:00-05:00")
        cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(len(os.listdir(self.live)), 1)


class TestProcessStart(Base):
    def write_stat(self, pid, text):
        d = os.path.join(self.proc, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "stat"), "w") as f:
            f.write(text)

    def test_comm_with_parens_and_spaces(self):
        self.write_stat(40, stat_line(40, "a) (b c", 12345))
        self.assertEqual(cs.process_start(40, self.proc, HZ, BTIME), BTIME + 123.45)

    def test_no_close_paren_is_none(self):
        # enough numeric fields that a naive parse would return a number
        self.write_stat(41, "41 claude S " + " ".join(["7"] * 40) + "\n")
        self.assertIsNone(cs.process_start(41, self.proc, HZ, BTIME))

    def test_too_few_fields_is_none(self):
        self.write_stat(42, "42 (claude) S 1 0 0\n")
        self.assertIsNone(cs.process_start(42, self.proc, HZ, BTIME))

    def test_missing_pid_is_none(self):
        self.assertIsNone(cs.process_start(43, self.proc, HZ, BTIME))


class TestShape(Base):
    def test_counts_rows_and_sort(self):
        self.proc_pid(20, "claude", 1796569000)
        self.proc_pid(21, "claude", 1796569000)
        self.proc_pid(22, "claude", 1796569000)
        self.marker(
            "w",
            20,
            "2026-12-06T10:00:00-05:00",
            state="working",
            state_at="2026-12-06T10:05:00-05:00",
        )
        self.marker(
            "n1",
            21,
            "2026-12-06T10:00:00-05:00",
            state="needs-you",
            state_at="2026-12-06T10:09:00-05:00",
        )
        self.marker(
            "n2",
            22,
            "2026-12-06T10:00:00-05:00",
            state="needs-you",
            state_at="2026-12-06T10:02:00-05:00",
            cwd="/home/guy",
        )
        out = cs.collect(self.live, self.proc, "libre", hz=HZ, home="/home/guy")
        self.assertEqual((out["total"], out["working"], out["needs_you"]), (3, 1, 2))
        self.assertEqual(out["host"], "libre")
        self.assertEqual([r["session"] for r in out["items"]], ["n2", "n1", "w"])
        row = out["items"][0]
        self.assertEqual(row["id"], "n2.22")
        self.assertEqual(row["project"], "~")
        self.assertEqual(row["since"], "2026-12-06T10:02:00-05:00")
        self.assertEqual(out["items"][1]["project"], "deckwall")
        # status: a word the table view's `status` column type understands
        self.assertEqual(row["status"], "warn")
        self.assertEqual(out["items"][2]["status"], "running")
        for k in ("cwd", "model", "tmux", "host", "started", "state"):
            self.assertIn(k, row)

    def test_missing_state_counts_as_working_since_started(self):
        self.proc_pid(30, "claude", 1796569000)
        self.marker("old", 30, "2026-12-06T10:00:00-05:00")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(out["working"], 1)
        self.assertEqual(out["items"][0]["since"], "2026-12-06T10:00:00-05:00")

    def test_missing_dir_is_empty_not_error(self):
        out = cs.collect(os.path.join(self.root, "nope"), self.proc, "libre", hz=HZ)
        self.assertEqual(
            out,
            {"total": 0, "working": 0, "needs_you": 0, "host": "libre", "items": []},
        )


class TestFetch(Base):
    def test_fetch_uses_options(self):
        class Ctx:  # minimal ctx; fetch must not need secrets or http
            log = None

        loop = asyncio.new_event_loop()
        try:
            out = loop.run_until_complete(
                cs.fetch({"dir": self.live, "host": "box"}, Ctx())
            )
        finally:
            loop.close()
        self.assertEqual(out["host"], "box")

    def test_fetch_dir_expansion_and_default(self):
        seen = []
        real = cs.collect
        cs.collect = lambda live, proc, host: seen.append((live, proc, host)) or {}
        try:
            for opts in ({"dir": "~/x"}, {"dir": ""}, {}):
                loop = asyncio.new_event_loop()
                try:
                    loop.run_until_complete(cs.fetch(opts, None))
                finally:
                    loop.close()
        finally:
            cs.collect = real
        default = os.path.expanduser("~/.claude/live")
        self.assertEqual(
            seen,
            [
                (os.path.expanduser("~/x"), "/proc", ""),
                (default, "/proc", ""),
                (default, "/proc", ""),
            ],
        )
        self.assertFalse(seen[0][0].startswith("~"))
