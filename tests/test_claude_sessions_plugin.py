"""claude-sessions plugin: live-marker parsing, liveness checks, output shape."""

import asyncio, importlib.util, json, os, shutil, tempfile, unittest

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
        cs.collect = (
            lambda live, proc, host, **kw: seen.append((live, proc, host)) or {}
        )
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


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def asst(*blocks, ts="2026-12-06T15:00:00.000Z"):
    content = [{"type": "text", "text": b} if isinstance(b, str) else b for b in blocks]
    return {
        "type": "assistant",
        "timestamp": ts,
        "message": {"role": "assistant", "content": content},
    }


TOOL = {"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}
THINK = {"type": "thinking", "thinking": "hmm"}


class TestLastMessage(Base):
    def setUp(self):
        super().setUp()
        cs._CACHE.clear()
        self.proc_pid(50, "claude", 1796569100)
        self.transcript = os.path.join(self.root, "t.jsonl")

    def write(self, entries, raw=b""):
        with open(self.transcript, "wb") as f:
            f.write(raw)
            for e in entries:
                line = e if isinstance(e, bytes) else json.dumps(e).encode()
                f.write(line + b"\n")

    def row(self, transcript=None, **kw):
        self.marker(
            "s",
            50,
            "2026-12-06T10:00:00-05:00",
            transcript=transcript or self.transcript,
        )
        return cs.collect(self.live, self.proc, "libre", hz=HZ, **kw)["items"][0]

    def test_picks_last_assistant_text(self):
        self.write(
            [
                {"type": "user", "message": {"role": "user", "content": "go"}},
                asst("old", ts="2026-12-06T14:00:00.000Z"),
                asst("newest text", ts="2026-12-06T15:00:00.000Z"),
                asst(TOOL, ts="2026-12-06T15:01:00.000Z"),
                asst(THINK, ts="2026-12-06T15:02:00.000Z"),
                {"type": "user", "message": {"role": "user", "content": "more"}},
                {"type": "system", "timestamp": "2026-12-06T15:03:00.000Z"},
            ]
        )
        row = self.row()
        self.assertEqual(row["last_text"], "newest text")
        self.assertEqual(row["last_at"], "2026-12-06T15:00:00.000Z")

    def test_joins_text_blocks(self):
        self.write([asst("one", THINK, "two", TOOL)])
        self.assertEqual(self.row()["last_text"], "one\n\ntwo")

    def test_truncates_with_ellipsis(self):
        self.write([asst("x" * 2000)])
        self.assertEqual(self.row()["last_text"], "x" * 1500 + "\u2026")
        cs._CACHE.clear()
        self.assertEqual(self.row(last_chars=10)["last_text"], "x" * 10 + "\u2026")
        self.write([asst("short")])
        self.assertEqual(self.row(last_chars=5)["last_text"], "short")

    def test_last_message_false_reads_nothing(self):
        self.write([asst("hi")])
        calls = []
        real = cs._tail
        cs._tail = lambda path, n: calls.append(path) or real(path, n)
        try:
            row = self.row(last_message=False)
        finally:
            cs._tail = real
        self.assertEqual((row["last_text"], row["last_at"]), ("", None))
        self.assertEqual(calls, [])

    def test_missing_transcript_and_no_key(self):
        row = self.row(transcript=os.path.join(self.root, "nope.jsonl"))
        self.assertEqual((row["last_text"], row["last_at"]), ("", None))
        self.marker("s", 50, "2026-12-06T10:00:00-05:00")  # no transcript=
        row = cs.collect(self.live, self.proc, "libre", hz=HZ)["items"][0]
        self.assertEqual((row["last_text"], row["last_at"]), ("", None))

    def test_malformed_lines_and_bad_bytes(self):
        self.write(
            [
                asst("good \xe9"),
                b"{not json",
                b'"a string"',
                b'{"type": "assistant", "message": {"content": "plain"}}',
                b'{"type": "assistant", "message": null}',
                b'{"type": "assistant", "message": {"content": [1, null, {"type": "text"}]}}',
                b"\xff\xfe garbage",
            ]
        )
        self.assertEqual(self.row()["last_text"], "good \xe9")
        self.write(
            [
                b'{"type": "assistant", "message": {"content": [{"type": "text", "text": "a\xffb"}]}}'
            ]
        )
        cs._CACHE.clear()
        self.assertEqual(self.row()["last_text"], "a\ufffdb")

    def test_only_malformed_is_empty(self):
        self.write([b"{nope", b"\x00\x01"])
        row = self.row()
        self.assertEqual((row["last_text"], row["last_at"]), ("", None))

    def test_window_fallback(self):
        real = cs.WINDOWS
        cs.WINDOWS = (200, 2000)
        try:
            # the text entry sits beyond the first 200 bytes, within 2000
            self.write([asst("found it")] + [asst(TOOL)] * 5)
            self.assertGreater(os.path.getsize(self.transcript), 200)
            self.assertEqual(self.row()["last_text"], "found it")
            # beyond both windows: give up
            cs._CACHE.clear()
            self.write([asst("too far")] + [asst(TOOL)] * 40)
            self.assertGreater(os.path.getsize(self.transcript), 2000)
            self.assertEqual(self.row()["last_text"], "")
        finally:
            cs.WINDOWS = real

    def test_partial_first_line_discarded(self):
        real = cs.WINDOWS
        try:
            # a text entry longer than the window: its tail must not be parsed
            self.write([asst("y" * 300), asst(TOOL)])
            size = os.path.getsize(self.transcript)
            cs.WINDOWS = (size - 5,)
            self.assertEqual(self.row()["last_text"], "")
            # a window that covers the whole file keeps the first line
            cs._CACHE.clear()
            cs.WINDOWS = (size,)
            self.assertEqual(self.row()["last_text"], "y" * 300)
        finally:
            cs.WINDOWS = real

    def test_cache_hit_and_invalidation(self):
        self.write([asst("first")])
        calls = []
        real = cs._tail
        cs._tail = lambda path, n: calls.append(n) or real(path, n)
        try:
            self.assertEqual(self.row()["last_text"], "first")
            self.assertEqual(self.row()["last_text"], "first")
            self.assertEqual(len(calls), 1)
            self.write([asst("first"), asst("second")])  # size changes
            self.assertEqual(self.row()["last_text"], "second")
            self.assertEqual(len(calls), 2)
            # same size, new mtime
            before = os.path.getsize(self.transcript)
            self.write([asst("first"), asst("again!")])  # "again!" == len("second")
            self.assertEqual(os.path.getsize(self.transcript), before)
            st = os.stat(self.transcript)
            os.utime(self.transcript, ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
            self.assertEqual(self.row()["last_text"], "again!")
            self.assertEqual(len(calls), 3)
        finally:
            cs._tail = real

    def test_cache_drops_unseen_paths(self):
        self.write([asst("hi")])
        self.row()
        self.assertIn(self.transcript, cs._CACHE)
        os.remove(os.path.join(self.live, "s.50.live"))
        cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(cs._CACHE, {})

    def test_fetch_threads_options(self):
        self.write([asst("z" * 50)])
        self.marker("s", 50, "2026-12-06T10:00:00-05:00", transcript=self.transcript)
        real = cs.collect
        cs.collect = lambda live, proc, host, **kw: real(
            live, self.proc, host, hz=HZ, **kw
        )
        try:
            out = run(cs.fetch({"dir": self.live, "last_chars": "4"}, None))
            self.assertEqual(out["items"][0]["last_text"], "zzzz\u2026")
            for off in (False, "false", "0"):
                out = run(cs.fetch({"dir": self.live, "last_message": off}, None))
                self.assertEqual(out["items"][0]["last_text"], "")
            out = run(cs.fetch({"dir": self.live, "last_message": ""}, None))
            self.assertEqual(len(out["items"][0]["last_text"]), 50)
        finally:
            cs.collect = real

    def test_options_documented(self):
        self.assertIs(cs.OPTIONS["last_message"]["default"], True)
        self.assertEqual(cs.OPTIONS["last_chars"]["default"], 1500)
