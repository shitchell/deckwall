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

    def proc_pid(self, pid, comm, started_epoch, argv=None):
        d = os.path.join(self.proc, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "comm"), "w") as f:
            f.write(comm + "\n")
        if argv is not None:
            with open(os.path.join(d, "cmdline"), "w") as f:
                f.write("\0".join(argv) + "\0")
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

    def test_claude_exe_is_claude(self):
        # a Remote Control session's bridge child runs as claude.exe
        self.proc_pid(16, "claude.exe", 1796569100)
        self.marker("a", 16, "2026-12-06T10:00:00-05:00")
        self.assertEqual(cs.collect(self.live, self.proc, "libre", hz=HZ)["total"], 1)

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
            state="working",
            state_at="2026-12-06T15:01:00Z",
        )
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual((out["total"], out["working"]), (1, 1))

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
        for pid in (20, 21, 22, 23):
            self.proc_pid(pid, "claude", 1796569000)
        self.marker(
            "w",
            20,
            "2026-12-06T10:00:00-05:00",
            state="working",
            state_at="2026-12-06T10:05:00-05:00",
            agents="a1",
        )
        self.marker(
            "s",
            21,
            "2026-12-06T10:00:00-05:00",
            state="subagents",
            state_at="2026-12-06T10:09:00-05:00",
            agents="a2,b3",
        )
        self.marker(
            "i",
            22,
            "2026-12-06T10:00:00-05:00",
            state="idle",
            state_at="2026-12-06T10:02:00-05:00",
            agents="",
            cwd="/home/guy",
        )
        # a marker from the old hook: needs-you, no agents= line
        self.marker(
            "old",
            23,
            "2026-12-06T10:00:00-05:00",
            state="needs-you",
            state_at="2026-12-06T10:07:00-05:00",
        )
        out = cs.collect(self.live, self.proc, "libre", hz=HZ, home="/home/guy")
        self.assertEqual(
            (out["total"], out["working"], out["subagents"], out["idle"]), (4, 1, 1, 2)
        )
        self.assertEqual(out["needs_you"], 0)
        self.assertEqual(out["host"], "libre")
        # most recent since first; no state is sorted ahead of another
        self.assertEqual([r["session"] for r in out["items"]], ["s", "old", "w", "i"])
        rows = {r["session"]: r for r in out["items"]}
        self.assertEqual(
            [(rows[k]["state"], rows[k]["agents"]) for k in ("w", "s", "i", "old")],
            [("working", 1), ("subagents", 2), ("idle", 0), ("idle", 0)],
        )
        # status: a word the table view's `status` column type understands
        self.assertEqual(
            [rows[k]["status"] for k in ("w", "s", "i", "old")],
            ["running", "background", "idle", "idle"],
        )
        self.assertEqual(rows["i"]["project"], "~")
        self.assertEqual(rows["i"]["since"], "2026-12-06T10:02:00-05:00")
        self.assertEqual(rows["w"]["project"], "deckwall")
        for k in ("cwd", "model", "tmux", "host", "started", "state", "agents"):
            self.assertIn(k, rows["w"])

    def test_needs_overlays_the_state(self):
        for pid in (40, 41, 42, 43):
            self.proc_pid(pid, "claude", 1796569000)
        # main waits on a question while working
        self.marker(
            "q",
            40,
            "2026-12-06T10:00:00-05:00",
            state="working",
            state_at="2026-12-06T10:04:00-05:00",
            agents="",
            needs="main",
        )
        # two subagents wait on permission prompts after the parent stopped
        self.marker(
            "p",
            41,
            "2026-12-06T10:00:00-05:00",
            state="subagents",
            state_at="2026-12-06T10:08:00-05:00",
            agents="a1,b2",
            needs="a1,b2",
        )
        # an empty needs= (and a missing one) leave the state as it is
        self.marker(
            "w",
            42,
            "2026-12-06T10:00:00-05:00",
            state="working",
            state_at="2026-12-06T10:06:00-05:00",
            agents="",
            needs="",
        )
        self.marker(
            "i",
            43,
            "2026-12-06T10:00:00-05:00",
            state="idle",
            state_at="2026-12-06T10:02:00-05:00",
        )
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(
            (
                out["total"],
                out["working"],
                out["subagents"],
                out["idle"],
                out["needs_you"],
            ),
            (4, 1, 0, 1, 2),
        )
        self.assertEqual(
            list(out),
            [
                "total",
                "working",
                "subagents",
                "idle",
                "needs_you",
                "shells",
                "stuck",
                "context_full",
                "errored",
                "compacting",
                "host",
                "items",
            ],
        )
        # the sort is unchanged: most recent since first, needs-you not pulled ahead
        self.assertEqual([r["session"] for r in out["items"]], ["p", "w", "q", "i"])
        rows = {r["session"]: r for r in out["items"]}
        self.assertEqual(
            [(rows[k]["state"], rows[k]["status"]) for k in ("q", "p", "w", "i")],
            [
                ("needs-you", "warn"),
                ("needs-you", "warn"),
                ("working", "running"),
                ("idle", "idle"),
            ],
        )
        self.assertEqual(rows["p"]["agents"], 2)  # agents is still the running count
        self.assertEqual(rows["q"]["since"], "2026-12-06T10:04:00-05:00")

    def test_missing_or_unknown_state_is_idle_since_started(self):
        self.proc_pid(30, "claude", 1796569000)
        self.proc_pid(31, "claude", 1796569000)
        self.marker("old", 30, "2026-12-06T10:00:00-05:00")
        self.marker("odd", 31, "2026-12-06T10:00:00-05:00", state="bogus")
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual((out["idle"], out["working"]), (2, 0))
        self.assertEqual(out["items"][0]["since"], "2026-12-06T10:00:00-05:00")
        self.assertEqual(out["items"][0]["agents"], 0)

    def test_agents_ignores_empty_ids(self):
        self.proc_pid(32, "claude", 1796569000)
        self.marker(
            "a", 32, "2026-12-06T10:00:00-05:00", state="working", agents="x,,y,"
        )
        self.assertEqual(
            cs.collect(self.live, self.proc, "libre", hz=HZ)["items"][0]["agents"], 2
        )

    def test_missing_dir_is_empty_not_error(self):
        out = cs.collect(os.path.join(self.root, "nope"), self.proc, "libre", hz=HZ)
        self.assertEqual(
            out,
            {
                "total": 0,
                "working": 0,
                "subagents": 0,
                "idle": 0,
                "needs_you": 0,
                "shells": 0,
                "stuck": 0,
                "context_full": 0,
                "errored": 0,
                "compacting": 0,
                "host": "libre",
                "items": [],
            },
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


def user(content, **extra):
    entry = {"type": "user", "message": {"role": "user", "content": content}}
    entry.update(extra)
    return entry


# the title entries Claude Code writes (seen in real transcripts, 2026-12)
def CUSTOM(title):  # /rename, or a session started with a name
    return {"type": "custom-title", "customTitle": title, "sessionId": "s"}


def AI(title):  # the automatic title
    return {"type": "ai-title", "aiTitle": title, "sessionId": "s"}


def SUMMARY(text):  # older Claude Code versions
    return {"type": "summary", "summary": text, "leafUuid": "u"}


class TestLastMessage(Base):
    def setUp(self):
        super().setUp()
        cs._CACHE.clear()
        cs._HEAD.clear()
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

    def test_last_message_false_keeps_titles_drops_prompt_text(self):
        # no last_text, and the name never falls back to the first prompt's text
        self.write([user("secret prompt"), asst("hi")])
        row = self.row(last_message=False)
        self.assertEqual((row["last_text"], row["last_at"]), ("", None))
        self.assertEqual(row["name"], "deckwall")
        cs._CACHE.clear()
        cs._HEAD.clear()
        self.write([user("secret prompt"), asst("hi"), CUSTOM("mine")])
        self.assertEqual(self.row(last_message=False)["name"], "mine")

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


class TestNameAndUpdated(TestLastMessage):
    def name(self, entries, **kw):
        cs._CACHE.clear()
        cs._HEAD.clear()
        self.write(entries)
        return self.row(**kw)["name"]

    def test_custom_title_beats_auto_titles(self):
        self.assertEqual(
            self.name([user("hi"), SUMMARY("sum"), CUSTOM("mine"), AI("auto")]),
            "mine",
        )

    def test_latest_of_several(self):
        self.assertEqual(self.name([CUSTOM("one"), asst("x"), CUSTOM("two")]), "two")
        self.assertEqual(self.name([AI("old"), asst("x"), AI("new")]), "new")
        # ai-title and summary are one tier: the later wins
        self.assertEqual(self.name([AI("ai"), SUMMARY("sum")]), "sum")
        self.assertEqual(self.name([SUMMARY("sum"), AI("ai")]), "ai")

    def test_auto_title_beats_prompt(self):
        self.assertEqual(self.name([user("do the thing"), AI("Auto")]), "Auto")
        self.assertEqual(self.name([SUMMARY("Fix bug"), user("do it")]), "Fix bug")

    def test_first_prompt_string(self):
        self.assertEqual(
            self.name([user("  fix   the\nbuild  "), asst("ok"), user("later")]),
            "fix the build",
        )

    def test_first_prompt_blocks(self):
        blocks = [
            {"type": "text", "text": "look at"},
            {"type": "image", "source": {}},
            {"type": "text", "text": "this"},
        ]
        self.assertEqual(self.name([user(blocks)]), "look at this")

    def test_first_prompt_skips_meta_commands_and_tool_results(self):
        entries = [
            user("<local-command-caveat>x</local-command-caveat>", isMeta=True),
            user("<command-name>/clear</command-name>"),
            user("<local-command-stdout></local-command-stdout>"),
            user([{"type": "tool_result", "tool_use_id": "t", "content": "out"}]),
            user("the real ask"),
        ]
        self.assertEqual(self.name(entries), "the real ask")

    def test_first_prompt_truncated(self):
        name = self.name([user("w" * 100)])
        self.assertEqual(name, "w" * 60 + "\u2026")

    def test_project_fallback(self):
        self.assertEqual(self.name([asst("no prompt, no title")]), "deckwall")
        self.assertEqual(self.name([]), "deckwall")
        row = self.row(transcript=os.path.join(self.root, "nope.jsonl"))
        self.assertEqual(row["name"], "deckwall")
        self.marker("s", 50, "2026-12-06T10:00:00-05:00")  # no transcript=
        row = cs.collect(self.live, self.proc, "libre", hz=HZ)["items"][0]
        self.assertEqual(row["name"], "deckwall")

    def test_ignores_malformed_and_empty_titles(self):
        entries = [
            user("ask"),
            b"{bad json",
            b'{"type": "custom-title", "customTitle": 5}',
            b'{"type": "custom-title", "customTitle": "   "}',
            b'{"type": "ai-title"}',
            b"\xff\xfe",
            b'["custom-title"]',
        ]
        self.assertEqual(self.name(entries), "ask")

    def test_head_finds_title_beyond_the_tail(self):
        real = cs.WINDOWS
        cs.WINDOWS = (300,)
        try:
            entries = [user("ask"), CUSTOM("early")] + [asst("x" * 50)] * 10
            self.assertEqual(self.name(entries), "early")
            # a newer title in the tail beats the head's
            self.assertEqual(self.name(entries + [CUSTOM("late")]), "late")
        finally:
            cs.WINDOWS = real

    def test_oversized_first_line_is_skipped(self):
        real = cs.HEAD
        cs.HEAD = 100
        try:
            self.assertEqual(self.name([user("z" * 200), asst("ok")]), "deckwall")
        finally:
            cs.HEAD = real

    def test_updated_is_the_newest_timestamped_entry(self):
        # Claude Code rewrites untimestamped metadata (last-prompt, ai-title, mode,
        # permission-mode, session-owner, atis-latch) into an idle session's
        # transcript, which moves its mtime (seen 2026-12-16: idle since 18:05, mtime
        # 22:36). updated must stay at the last real entry, not the mtime.
        import datetime

        meta = [
            {"type": "last-prompt", "leafUuid": "x"},
            AI("Travel"),
            {"type": "mode", "mode": "normal"},
            {"type": "atis-latch", "atis": ""},
        ]
        self.write(
            [user("go"), asst("done", ts="2026-12-16T23:05:19.074Z")]
            + meta
            + [
                {
                    "type": "system",
                    "subtype": "turn_duration",
                    "timestamp": "2026-12-16T23:05:19.251Z",
                }
            ]
            + meta
        )
        os.utime(self.transcript, (1797478612, 1797478612))  # 2026-12-17 03:36:52Z
        updated = self.row()["updated"]
        self.assertEqual(
            datetime.datetime.fromisoformat(updated).timestamp(), 1797462319
        )  # 23:05:19Z, the newest timestamped entry, to the second

    def test_updated_is_mtime_without_timestamps(self):
        import datetime, re

        self.write(
            [{"type": "ai-title", "aiTitle": "t"}, {"type": "mode", "mode": "x"}]
        )
        os.utime(self.transcript, (1796569200, 1796569200))
        updated = self.row()["updated"]
        self.assertRegex(updated, r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$")
        self.assertEqual(
            datetime.datetime.fromisoformat(updated).timestamp(), 1796569200
        )

    def test_updated_falls_back_to_since(self):
        row = self.row(transcript=os.path.join(self.root, "nope.jsonl"))
        self.assertEqual(row["updated"], row["since"])
        self.marker(
            "s", 50, "2026-12-06T10:00:00-05:00", state_at="2026-12-06T11:00:00-05:00"
        )
        row = cs.collect(self.live, self.proc, "libre", hz=HZ)["items"][0]
        self.assertEqual(row["updated"], "2026-12-06T11:00:00-05:00")

    def test_cache_no_reread_when_unchanged(self):
        self.write([user("ask"), asst("a")])
        heads, tails = [], []
        real_h, real_t = cs._head, cs._tail
        cs._head = lambda path, n: heads.append(n) or real_h(path, n)
        cs._tail = lambda path, n: tails.append(n) or real_t(path, n)
        try:
            self.assertEqual(self.row()["name"], "ask")
            self.assertEqual(self.row()["name"], "ask")
            self.assertEqual((len(heads), len(tails)), (1, 1))
            # appended: the tail is re-read, the head (prompt found) is not
            self.write([user("ask"), asst("a"), AI("Titled")])
            self.assertEqual(self.row()["name"], "Titled")
            self.assertEqual((len(heads), len(tails)), (1, 2))
            # rewritten smaller: the head is read again
            self.write([user("new")])
            self.assertEqual(self.row()["name"], "new")
            self.assertEqual((len(heads), len(tails)), (2, 3))
        finally:
            cs._head, cs._tail = real_h, real_t

    def test_head_rereads_while_short_and_promptless(self):
        self.write([asst("a")])
        heads = []
        real = cs._head
        cs._head = lambda path, n: heads.append(n) or real(path, n)
        try:
            self.assertEqual(self.row()["name"], "deckwall")
            self.assertEqual(self.row()["name"], "deckwall")
            self.assertEqual(len(heads), 1)
            self.write([asst("a"), user("now")])
            self.assertEqual(self.row()["name"], "now")
            self.assertEqual(len(heads), 2)
            self.write([asst("a"), user("now"), asst("b")])
            self.row()
            self.assertEqual(len(heads), 2)  # prompt found: head is settled
        finally:
            cs._head = real

    def test_head_cache_drops_unseen_paths(self):
        self.write([user("ask")])
        self.row()
        self.assertIn(self.transcript, cs._HEAD)
        os.remove(os.path.join(self.live, "s.50.live"))
        cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual(cs._HEAD, {})


# the head of a Remote Control bridge's transcript while idle (real, 2026-12)
RC_HEAD = [
    {"type": "mode", "mode": "normal", "sessionId": "s"},
    {"type": "session-owner", "accountUuid": "a", "organizationUuid": "o"},
    {"type": "permission-mode", "permissionMode": "bypassPermissions"},
    {"type": "cost-state", "sessionId": "s", "totalCostUSD": 0},
]
RC_HOST = ["/x/node/bin/claude", "rc", "--spawn", "same-dir"]
RC_CHILD = [
    "/x/claude-code/bin/claude.exe",
    "--print",
    "--sdk-url",
    "https://api.example/v1/code/sessions/cse_1",
    "--session-id",
    "cse_1",
]


class TestRemoteControl(Base):
    """`claude rc` keeps a pre-spawned bridge child (claude.exe --sdk-url ...) per
    session; the child fires the hooks. Older hooks filed its marker under the
    `claude rc` host's pid. Both are RC sessions (via "rc"), hidden while idle."""

    def setUp(self):
        super().setUp()
        cs._CACHE.clear()
        cs._HEAD.clear()

    def transcript(self, name, entries):
        path = os.path.join(self.root, name + ".jsonl")
        with open(path, "w") as f:
            for e in entries:
                f.write(json.dumps(e) + "\n")
        return path

    def rows(self):
        return cs.collect(self.live, self.proc, "libre", hz=HZ)["items"]

    def add(self, sid, pid, comm, argv, entries):
        self.proc_pid(pid, comm, 1796569100, argv=argv)
        path = self.transcript(sid, entries)
        self.marker(sid, pid, "2026-12-06T10:00:00-05:00", transcript=path)

    def test_idle_bridge_misfiled_under_rc_host_is_hidden(self):
        for pid, sub in ((13, "rc"), (14, "remote-control")):
            argv = RC_HOST[:1] + [sub] + RC_HOST[2:]
            self.add("idle%d" % pid, pid, "claude", argv, RC_HEAD)
        self.assertEqual(self.rows(), [])
        out = cs.collect(self.live, self.proc, "libre", hz=HZ)
        self.assertEqual((out["total"], out["working"], out["idle"]), (0, 0, 0))

    def test_misfiled_bridge_shows_once_it_has_a_prompt(self):
        self.add("b", 13, "claude", RC_HOST, RC_HEAD)
        self.assertEqual(self.rows(), [])
        with open(os.path.join(self.root, "b.jsonl"), "a") as f:
            f.write(json.dumps(user("check the build")) + "\n")
        rows = self.rows()
        self.assertEqual([(r["session"], r["via"]) for r in rows], [("b", "rc")])
        self.assertEqual(rows[0]["name"], "check the build")

    def test_bridge_with_only_a_title_is_shown(self):
        self.add("t", 13, "claude", RC_HOST, RC_HEAD + [CUSTOM("named")])
        self.assertEqual(
            [(r["name"], r["via"]) for r in self.rows()], [("named", "rc")]
        )

    def test_child_filed_under_its_own_pid(self):
        self.add("idle", 20, "claude.exe", RC_CHILD, RC_HEAD)
        self.add("busy", 21, "claude.exe", RC_CHILD, RC_HEAD + [user("hi"), asst("yo")])
        self.assertEqual(
            [(r["session"], r["via"]) for r in self.rows()], [("busy", "rc")]
        )

    def test_sdk_url_equals_form(self):
        argv = RC_CHILD[:2] + ["--sdk-url=https://api.example/x"]
        self.add("eq", 22, "claude.exe", argv, RC_HEAD + [user("hi")])
        self.assertEqual([r["via"] for r in self.rows()], ["rc"])

    def test_cli_session_is_cli_even_when_idle(self):
        # CLI transcripts carry session-owner too: not a Remote Control signal
        self.add(
            "cli", 30, "claude", ["claude", "--dangerously-skip-permissions"], RC_HEAD
        )
        self.add("nocmd", 31, "claude", None, [])
        self.assertEqual(
            sorted((r["session"], r["via"]) for r in self.rows()),
            [("cli", "cli"), ("nocmd", "cli")],
        )

    def test_resume_rc_argument_is_cli(self):
        # "rc" as an argument (a session named rc), not the subcommand
        self.add("r", 15, "claude", ["claude", "--resume", "rc"], RC_HEAD)
        self.assertEqual(
            [(r["session"], r["via"]) for r in self.rows()], [("r", "cli")]
        )


NOW = 1796572800.0  # 2026-12-06T11:00:00-05:00


def shell(key, first, kind, cmd, origin="main"):
    # the hook's line: key, first_seen epoch, kind, origin, the command as a JSON string
    return "\t".join([key, str(int(first)), kind, origin, json.dumps(cmd)])


class TestShells(Base):
    def setUp(self):
        super().setUp()
        self.pid = 60

    def row(self, state="idle", shells=(), needs="", raw=None, **kw):
        """Write one marker with these shell= lines and return (output, its row)."""
        self.pid += 1
        self.proc_pid(self.pid, "claude", 1796569000)
        self.marker(
            "s%d" % self.pid,
            self.pid,
            "2026-12-06T10:00:00-05:00",
            state=state,
            state_at="2026-12-06T10:30:00-05:00",
            agents="",
            needs=needs,
        )
        path = os.path.join(self.live, "s%d.%d.live" % (self.pid, self.pid))
        with open(path, "a") as f:
            for line in shells:
                f.write("shell=%s\n" % line)
            if raw is not None:
                f.write(raw)
        kw.setdefault("now", NOW)
        out = cs.collect(self.live, self.proc, "libre", hz=HZ, **kw)
        rows = [r for r in out["items"] if r["session"] == "s%d" % self.pid]
        os.remove(path)
        return out, rows[0]

    def test_no_shell_lines(self):
        _, r = self.row("idle")
        self.assertEqual(
            (r["state"], r["status"], r["shells"], r["shells_bg"], r["shell_stuck"]),
            ("idle", "idle", 0, 0, False),
        )
        self.assertEqual(r["stuck_command"], "")

    def test_idle_with_a_shell_is_shell(self):
        out, r = self.row(
            "idle",
            [
                shell("b1", NOW - 30, "bg", "npm test"),
                shell("tu1", NOW - 10, "fg", "ls -la"),
            ],
        )
        self.assertEqual((r["state"], r["status"]), ("shell", "shell"))
        self.assertEqual((r["shells"], r["shells_bg"], r["shell_stuck"]), (2, 1, False))
        self.assertEqual((out["shells"], out["stuck"], out["idle"]), (1, 0, 0))
        self.assertEqual(r["since"], "2026-12-06T10:30:00-05:00")  # state_at

    def test_pending_bg_lines_are_not_counted(self):
        _, r = self.row(
            "idle", [shell("tu9", NOW - 900, "bgp", "while true; do :; done")]
        )
        self.assertEqual(
            (r["state"], r["shells"], r["shell_stuck"]), ("idle", 0, False)
        )

    def test_working_and_subagents_beat_a_plain_shell(self):
        for state, status in (("working", "running"), ("subagents", "background")):
            _, r = self.row(state, [shell("b1", NOW - 30, "bg", "npm test")])
            self.assertEqual((r["state"], r["status"], r["shells"]), (state, status, 1))

    def test_stuck_needs_age_and_pattern(self):
        old, young = NOW - 301, NOW - 299
        cases = [
            (shell("b1", old, "bg", "while sleep 5; do grep -c x f; done"), True),
            (shell("b1", young, "bg", "while sleep 5; do grep -c x f; done"), False),
            (shell("t1", old, "fg", "npm test"), False),  # long but not loop-prone
            (shell("t1", old, "fg", "tail -f /var/log/syslog"), True),
            (shell("t1", old, "fg", "tail -n 5 log"), False),
            (shell("t1", old, "fg", "./run --read-only --find-links x"), False),
            (shell("t1", old, "fg", "cd x && find . -name '*.py'"), True),
            (shell("t1", old, "fg", "yes | head"), True),
            (shell("t1", old, "fg", "pytest -k 'grep'"), True),  # the word anywhere
        ]
        for line, stuck in cases:
            _, r = self.row("idle", [line])
            self.assertEqual(r["shell_stuck"], stuck, line)
            self.assertEqual(r["state"], "shell-stuck" if stuck else "shell", line)
            self.assertEqual(r["status"], "stuck" if stuck else "shell", line)

    def test_stuck_beats_working_and_subagents_but_not_needs_you(self):
        loop = shell("t1", NOW - 600, "fg", "while :; do grep x y; done")
        for state in ("working", "subagents", "idle"):
            out, r = self.row(state, [loop])
            self.assertEqual((r["state"], r["status"]), ("shell-stuck", "stuck"))
            self.assertEqual((out["stuck"], out[state]), (1, 0))
        out, r = self.row("working", [loop], needs="main")
        self.assertEqual(
            (r["state"], r["status"], r["shell_stuck"]), ("needs-you", "warn", True)
        )
        self.assertEqual((out["needs_you"], out["stuck"]), (1, 0))

    def test_stuck_command_is_the_first_stuck_one_clipped(self):
        cmd = "while true; do\n\tgrep   -r " + "x" * 300 + "; done"
        _, r = self.row(
            "idle",
            [
                shell("t0", NOW - 900, "fg", "npm test"),
                shell("t1", NOW - 900, "fg", cmd),
                shell("t2", NOW - 900, "fg", "sleep 999"),
            ],
        )
        self.assertTrue(r["stuck_command"].startswith("while true; do grep -r xxx"))
        self.assertEqual(len(r["stuck_command"]), 121)  # 120 + the ellipsis
        self.assertTrue(r["stuck_command"].endswith("\u2026"))
        _, r = self.row("idle", [shell("t1", NOW - 900, "fg", cmd)], commands=False)
        self.assertEqual((r["shell_stuck"], r["stuck_command"]), (True, ""))

    def test_options_after_and_pattern(self):
        line = shell("t1", NOW - 120, "fg", "make deploy")
        _, r = self.row("idle", [line])
        self.assertFalse(r["shell_stuck"])
        _, r = self.row(
            "idle", [line], stuck_after=60, stuck_pattern=cs.stuck_regex(r"\bmake\b")
        )
        self.assertTrue(r["shell_stuck"])

    def test_malformed_shell_lines_are_skipped_or_tolerated(self):
        raw = (
            "shell=\n"
            "shell=onlykey\n"
            'shell=k\tnotanumber\tfg\tmain\t"grep"\n'
            "shell=k2\t%d\tfg\tmain\tnot json grep\n"  # raw text still matches
            'shell=k3\t%d\tfg\tmain\t"cut \\u00\n'  # a broken escape
            'shell=k4\t%d\tzz\tmain\t"grep"\n'  # unknown kind
        ) % (NOW - 900, NOW - 900, NOW - 900)
        _, r = self.row("idle", raw=raw)
        self.assertEqual(r["shells"], 2)  # k2 and k3
        self.assertTrue(r["shell_stuck"])
        self.assertEqual(r["stuck_command"], "not json grep")

    def test_totals_keys(self):
        out, _ = self.row("idle")
        self.assertEqual(
            list(out),
            [
                "total",
                "working",
                "subagents",
                "idle",
                "needs_you",
                "shells",
                "stuck",
                "context_full",
                "errored",
                "compacting",
                "host",
                "items",
            ],
        )

    def test_stuck_regex_rejects_bad_patterns(self):
        with self.assertRaises(ValueError) as e:
            cs.stuck_regex("(unclosed")
        self.assertIn("shell_stuck_pattern", str(e.exception))
        default = cs.OPTIONS["shell_stuck_pattern"]["default"]
        for blank in ("", None):  # blank = the default, like the other options
            self.assertEqual(cs.stuck_regex(blank).pattern, default)

    def test_options_documented(self):
        self.assertEqual(cs.OPTIONS["shell_stuck_after"]["default"], 300)
        self.assertIs(cs.OPTIONS["commands"]["default"], True)
        rx = cs.stuck_regex(cs.OPTIONS["shell_stuck_pattern"]["default"])
        for word in ("grep", "while", "for", "until", "watch", "sleep", "read", "find"):
            self.assertTrue(rx.search("x %s y" % word), word)
        for cmd in (
            "grepper",
            "fortune",
            "foreach",
            "git-grep-ish",
            "--read-only",
            "ls",
            # a keyword inside a path or file name is not a command (Shaun's
            # farm-pm false red, 2026-12-07)
            "/tmp/x/job-monitor/watch.sh",
            "./grep.py --once",
            "cat notes/for/later.txt",
        ):
            self.assertFalse(rx.search(cmd), cmd)
        # still a command when it is one
        for cmd in (
            "watch -n 5 ls",
            "ls | grep foo",
            "x; while true; do :; done",
            "(sleep 9)",
        ):
            self.assertTrue(rx.search(cmd), cmd)

    def test_fetch_threads_shell_options(self):
        seen = []
        real = cs.collect
        cs.collect = lambda live, proc, host, **kw: seen.append(kw) or {}
        try:
            run(cs.fetch({"dir": self.live}, None))
            run(
                cs.fetch(
                    {
                        "dir": self.live,
                        "shell_stuck_after": "60",
                        "shell_stuck_pattern": r"\bmake\b",
                        "commands": "false",
                    },
                    None,
                )
            )
            for bad in ({"shell_stuck_after": "soon"}, {"shell_stuck_pattern": "("}):
                with self.assertRaises(ValueError):
                    run(cs.fetch(dict(bad, dir=self.live), None))
        finally:
            cs.collect = real
        self.assertEqual(
            (
                seen[0]["stuck_after"],
                seen[0]["stuck_pattern"].pattern,
                seen[0]["commands"],
            ),
            (300, cs.OPTIONS["shell_stuck_pattern"]["default"], True),
        )
        self.assertEqual(
            (
                seen[1]["stuck_after"],
                seen[1]["stuck_pattern"].pattern,
                seen[1]["commands"],
            ),
            (60, r"\bmake\b", False),
        )


class TestFailureAndCompacting(Base):
    """failure= (the last turn ended on an API error) and compacting= (a compaction
    runs) from the hook; shown order: needs-you > context-full = errored >
    shell-stuck > compacting > working > subagents > shell > idle."""

    row = TestShells.row

    def setUp(self):
        super().setUp()
        self.pid = 60

    def flags(self, state="idle", failure=None, compacting=None, **kw):
        extra = []
        if failure is not None:
            extra.append("failure=%s\n" % failure)
        if compacting is not None:
            extra.append("compacting=%s\n" % compacting)
        return self.row(state, raw="".join(extra), **kw)

    def test_context_full(self):
        out, r = self.flags("idle", failure="context")
        self.assertEqual((r["state"], r["status"]), ("context-full", "full"))
        self.assertEqual((r["failure"], r["compacting"]), ("context", ""))
        self.assertEqual((out["context_full"], out["errored"], out["idle"]), (1, 0, 0))
        self.assertEqual(r["since"], "2026-12-06T10:30:00-05:00")  # state_at

    def test_other_failures_are_errored(self):
        for kind in ("rate_limit", "server_error", "invalid_request", "unknown"):
            out, r = self.flags("idle", failure=kind)
            self.assertEqual((r["state"], r["status"]), ("errored", "bad"), kind)
            self.assertEqual(r["failure"], kind)
            self.assertEqual((out["errored"], out["context_full"]), (1, 0))

    def test_compacting(self):
        for trigger in ("manual", "auto"):
            out, r = self.flags("working", compacting=trigger)
            self.assertEqual((r["state"], r["status"]), ("compacting", "compacting"))
            self.assertEqual((r["compacting"], r["failure"]), (trigger, ""))
            self.assertEqual((out["compacting"], out["working"]), (1, 0))

    def test_empty_and_missing_flags_change_nothing(self):
        _, r = self.flags("working", failure="", compacting="")
        self.assertEqual(
            (r["state"], r["failure"], r["compacting"]), ("working", "", "")
        )
        _, r = self.row("subagents")  # an older marker: neither line
        self.assertEqual(
            (r["state"], r["failure"], r["compacting"]), ("subagents", "", "")
        )

    def test_order(self):
        loop = shell("t1", NOW - 600, "fg", "while :; do grep x y; done")
        bg = shell("b1", NOW - 30, "bg", "npm test")
        cases = [
            # (state, needs, failure, compacting, shells) -> shown state
            (("working", "main", "context", "auto", [loop]), "needs-you"),
            (("working", "", "context", "auto", [loop]), "context-full"),
            (("working", "", "rate_limit", "auto", [loop]), "errored"),
            (("working", "", "", "auto", [loop]), "shell-stuck"),
            (("working", "", "", "auto", [bg]), "compacting"),
            (("subagents", "", "", "manual", []), "compacting"),
            (("idle", "", "", "manual", [bg]), "compacting"),
            (("working", "", "", "", [bg]), "working"),
            (("subagents", "", "", "", [bg]), "subagents"),
            (("idle", "", "", "", [bg]), "shell"),
            (("idle", "", "", "", []), "idle"),
        ]
        for (state, needs, failure, compacting, shells), shown in cases:
            _, r = self.flags(
                state,
                failure=failure,
                compacting=compacting,
                needs=needs,
                shells=shells,
            )
            self.assertEqual(r["state"], shown, (state, needs, failure, compacting))
            # the raw flags are reported whatever is shown
            self.assertEqual((r["failure"], r["compacting"]), (failure, compacting))

    def test_flag_values_are_reported_as_written(self):
        _, r = self.flags("idle", failure="max_output_tokens", compacting="auto")
        self.assertEqual(
            (r["state"], r["failure"], r["compacting"]),
            ("errored", "max_output_tokens", "auto"),
        )
