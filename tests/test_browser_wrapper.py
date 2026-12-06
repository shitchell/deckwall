"""bin/deckwall-browser: the decision (pure, from injected facts), browser choice,
the tmux-client-on-VT matcher, and main() with an injected runner (no real browser,
loginctl, tmux or /proc)."""

import importlib.machinery
import importlib.util
import io
import os
import stat
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "bin", "deckwall-browser")


def load():
    loader = importlib.machinery.SourceFileLoader("deckwall_browser", SCRIPT)
    spec = importlib.util.spec_from_loader("deckwall_browser", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


db = load()
UID = 1000
TTY2 = (4 << 8) | 2
TTY3 = (4 << 8) | 3
TTY6 = (4 << 8) | 6
PTS = (136 << 8) | 4


def session(sid, vt, typ, user=UID, **extra):
    s = {
        "Id": sid,
        "Name": "guy" if user == UID else "user",
        "User": str(user),
        "TTY": "tty%d" % vt if vt else "",
        "VTNr": str(vt or 0),
        "Type": typ,
        "Display": "",
        "Leader": "100",
    }
    s.update(extra)
    return s


def facts(**kw):
    """Non-interactive facts for libre: guy's wayland on tty2, guy's fbterm+tmux on
    tty6, user's session on tty3; the active VT defaults to tty2."""
    f = {
        "env": {"PATH": "/usr/bin", "HOME": "/home/guy", "BROWSER": "x"},
        "interactive": False,
        "uid": UID,
        "active_vt": "tty2",
        "vt_dev": TTY2,
        "sessions": [
            session("1", 0, "unspecified"),
            session("37", 2, "wayland"),
            session("4", 6, "tty"),
            session("3", 3, "tty", user=1001),
        ],
        "session_environ": {
            "37": {
                "WAYLAND_DISPLAY": "wayland-0",
                "DISPLAY": ":0",
                "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus",
            }
        },
        "runtime_sockets": ["bus", "wayland-0", "wayland-0.lock"],
        # client 500 in fbterm (pid 400, on tty6) in session main
        "tmux_clients": [{"pid": 500, "tty": "/dev/pts/4", "session": "main"}],
        "proc": {500: (450, PTS), 450: (400, PTS), 400: (1, TTY6), 1: (0, 0)},
    }
    f.update(kw)
    return f


class DecideTest(unittest.TestCase):
    def test_interactive_with_a_display_is_gui_with_own_env(self):
        for k in ("WAYLAND_DISPLAY", "DISPLAY"):
            env = {"PATH": "/usr/bin", k: "x", "BROWSER": "deckwall-browser"}
            plan = db.decide({"env": env, "interactive": True})
            self.assertEqual(plan["mode"], "gui")
            self.assertEqual(plan["env"], {"PATH": "/usr/bin", k: "x"})

    def test_interactive_console_is_foreground_in_or_out_of_tmux(self):
        for env in (
            {"PATH": "/usr/bin", "TERM": "fbterm"},
            {"PATH": "/usr/bin", "TMUX": "/tmp/tmux-1000/default,1,0"},
        ):
            plan = db.decide({"env": dict(env, BROWSER="x"), "interactive": True})
            self.assertEqual(plan, {"mode": "foreground", "env": env})

    def test_graphical_session_on_active_vt_gets_its_env(self):
        f = facts()
        f["env"]["WAYLAND_DISPLAY"] = "stale"
        plan = db.decide(f)
        self.assertEqual(plan["mode"], "gui")
        env = plan["env"]
        self.assertEqual(env["XDG_RUNTIME_DIR"], "/run/user/1000")
        self.assertEqual(env["WAYLAND_DISPLAY"], "wayland-0")
        self.assertEqual(env["DISPLAY"], ":0")
        self.assertEqual(
            env["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1000/bus"
        )
        self.assertEqual(env["PATH"], "/usr/bin")
        self.assertNotIn("BROWSER", env)

    def test_wayland_falls_back_to_the_single_socket(self):
        plan = db.decide(facts(session_environ={}))
        self.assertEqual(plan["env"]["WAYLAND_DISPLAY"], "wayland-0")
        self.assertNotIn("DISPLAY", plan["env"])
        self.assertEqual(
            plan["env"]["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1000/bus"
        )
        two = ["wayland-0", "wayland-1"]
        with self.assertRaisesRegex(db.Failure, "no display"):
            db.decide(facts(session_environ={}, runtime_sockets=two))

    def test_user_manager_env_fills_in_when_session_procs_lack_a_display(self):
        manager = {
            "WAYLAND_DISPLAY": "wayland-1",
            "DISPLAY": ":0",
            "XAUTHORITY": "/run/user/1000/.mutter-Xwaylandauth.X",
            "DBUS_SESSION_BUS_ADDRESS": "unix:path=/elsewhere",
        }
        environ = {"37": {"DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus"}}
        env = db.decide(facts(session_environ=environ, manager_env=manager))["env"]
        self.assertEqual(env["WAYLAND_DISPLAY"], "wayland-1")
        self.assertEqual(env["DISPLAY"], ":0")
        self.assertEqual(env["XAUTHORITY"], manager["XAUTHORITY"])
        self.assertEqual(
            env["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1000/bus"
        )
        # the session's own display wins over the manager's
        env = db.decide(facts(manager_env=manager))["env"]
        self.assertEqual(env["WAYLAND_DISPLAY"], "wayland-0")
        self.assertNotIn("XAUTHORITY", env)

    def test_x11_falls_back_to_the_session_display(self):
        sessions = [session("9", 2, "x11", Display=":1")]
        plan = db.decide(facts(sessions=sessions, session_environ={}))
        self.assertEqual(plan["env"]["DISPLAY"], ":1")

    def test_tmux_client_on_active_vt(self):
        plan = db.decide(facts(active_vt="tty6", vt_dev=TTY6))
        self.assertEqual(plan["mode"], "tmux")
        self.assertEqual(plan["session"], "main")
        self.assertNotIn("BROWSER", plan["env"])

    def test_most_recent_client_on_vt_wins(self):
        clients = [
            {"pid": 500, "tty": "/dev/pts/4", "session": "main", "activity": 10},
            {"pid": 501, "tty": "/dev/pts/5", "session": "work", "activity": 30},
            {"pid": 502, "tty": "/dev/pts/6", "session": "other", "activity": 99},
        ]
        proc = dict(facts()["proc"])
        proc[501] = (400, PTS)  # also under fbterm on tty6
        proc[502] = (600, PTS)
        proc[600] = (1, TTY2)  # under something on tty2
        f = facts(active_vt="tty6", vt_dev=TTY6, tmux_clients=clients, proc=proc)
        self.assertEqual(db.decide(f)["session"], "work")

    def test_neither_is_an_error(self):
        f = facts(active_vt="tty5", vt_dev=(4 << 8) | 5)
        with self.assertRaises(db.Failure) as cm:
            db.decide(f)
        self.assertEqual(
            str(cm.exception), "tty5: no graphical session or tmux client of yours"
        )

    def test_another_users_session_on_active_vt_is_not_used(self):
        sessions = [session("3", 3, "wayland", user=1001)]
        environ = {"3": {"WAYLAND_DISPLAY": "wayland-0"}}
        f = facts(
            active_vt="tty3", vt_dev=TTY3, sessions=sessions, session_environ=environ
        )
        with self.assertRaisesRegex(db.Failure, "^tty3: no graphical"):
            db.decide(f)

    def test_tty_session_on_active_vt_without_tmux_is_an_error(self):
        f = facts(active_vt="tty6", vt_dev=TTY6, tmux_clients=[])
        with self.assertRaisesRegex(db.Failure, "^tty6: no graphical"):
            db.decide(f)


class MatcherTest(unittest.TestCase):
    def test_walks_parents_to_the_vt(self):
        table = {500: (450, PTS), 450: (400, PTS), 400: (1, TTY6), 1: (0, 0)}
        self.assertTrue(db.client_on_vt(500, TTY6, table.get))
        self.assertFalse(db.client_on_vt(500, TTY2, table.get))

    def test_unreadable_and_loops_stop(self):
        self.assertFalse(db.client_on_vt(500, TTY6, {500: (450, PTS)}.get))
        loop = {5: (6, PTS), 6: (5, PTS)}
        self.assertFalse(db.client_on_vt(5, TTY6, loop.get))

    def test_tty_nr_encoding(self):
        self.assertEqual(db.tty_nr(4, 6), TTY6)
        self.assertEqual(db.tty_nr(136, 300), (300 & 0xFF) | (136 << 8) | (256 << 12))

    def test_read_stat_parses_comm_with_spaces_and_parens(self):
        line = "400 (fb (term) x) S 1 400 400 1030 400 4194560 0 0\n"
        with mock.patch.object(db, "read_text", return_value=line):
            self.assertEqual(db.read_stat(400), (1, 1030))


def executable(path):
    with open(path, "w") as f:
        f.write("#!/bin/sh\nexit 0\n")
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
    return path


class ChooseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.bin = os.path.join(self.tmp.name, "bin")
        os.mkdir(self.bin)
        self.env = {"PATH": self.bin, "HOME": os.path.join(self.tmp.name, "home")}
        self.me = executable(os.path.join(self.tmp.name, "deckwall-browser"))

    def test_first_on_path_wins(self):
        executable(os.path.join(self.bin, "chromium"))
        executable(os.path.join(self.bin, "firefox"))
        got = db.choose_browser(
            "GUI", ["brave-browser", "firefox", "chromium"], self.env, self.me
        )
        self.assertEqual(got, [os.path.join(self.bin, "firefox")])

    def test_none_found(self):
        with self.assertRaisesRegex(db.Failure, "no CLI browser found"):
            db.choose_browser("CLI", ["w3m"], self.env, self.me)

    def test_candidate_resolving_to_self_is_skipped(self):
        os.symlink(self.me, os.path.join(self.bin, "www-browser"))
        executable(os.path.join(self.bin, "w3m"))
        got = db.choose_browser("CLI", ["www-browser", "w3m"], self.env, self.me)
        self.assertEqual(got, [os.path.join(self.bin, "w3m")])

    def test_xdg_default_from_desktop_file(self):
        apps = os.path.join(self.tmp.name, "data", "applications")
        os.makedirs(apps)
        with open(os.path.join(apps, "brave-browser.desktop"), "w") as f:
            f.write(
                "[Desktop Entry]\nName=Brave\nExec=brave-browser-stable --x %U\n"
                "[Desktop Action new-window]\nExec=brave-browser-stable --new\n"
            )
        env = dict(self.env, XDG_DATA_HOME=os.path.join(self.tmp.name, "data"))
        argv = db.desktop_exec("brave-browser.desktop", env)
        self.assertEqual(argv, ["brave-browser-stable", "--x", "{url}"])
        executable(os.path.join(self.bin, "brave-browser-stable"))
        executable(os.path.join(self.bin, "firefox"))
        got = db.choose_browser("GUI", ["firefox"], env, self.me, argv)
        self.assertEqual(
            got, [os.path.join(self.bin, "brave-browser-stable"), "--x", "{url}"]
        )
        self.assertEqual(db.with_url(got, "https://x.test/")[-1], "https://x.test/")

    def test_xdg_default_search_order_and_missing(self):
        data_dirs = os.path.join(self.tmp.name, "share")
        os.makedirs(os.path.join(data_dirs, "applications"))
        with open(os.path.join(data_dirs, "applications", "ff.desktop"), "w") as f:
            f.write("[Desktop Entry]\nExec=env MOZ=1 firefox %u\n")
        env = dict(self.env, XDG_DATA_DIRS=data_dirs)
        argv = db.desktop_exec("ff.desktop", env)
        self.assertEqual(argv, ["env", "MOZ=1", "firefox", "{url}"])
        self.assertEqual(db.program_of(argv), "firefox")
        self.assertIsNone(db.desktop_exec("nope.desktop", env))
        self.assertIsNone(db.desktop_exec(None, env))
        # an xdg default not on PATH falls through to the list
        executable(os.path.join(self.bin, "chromium"))
        got = db.choose_browser("GUI", ["chromium"], env, self.me, argv)
        self.assertEqual(got, [os.path.join(self.bin, "chromium")])


class FakeRunner:
    def __init__(self, spawn_rc=None, run_rc=0, run_err=""):
        self.calls = []
        self.spawn_rc, self.run_rc, self.run_err = spawn_rc, run_rc, run_err

    def spawn(self, argv, env):
        self.calls.append(("spawn", argv, env))
        return self.spawn_rc

    def run(self, argv, env):
        self.calls.append(("run", argv, env))
        return self.run_rc, self.run_err

    def call(self, argv, env):
        self.calls.append(("call", argv, env))
        return 0

    def execvpe(self, argv, env):
        self.calls.append(("exec", argv, env))


class MainTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.bin = os.path.join(self.tmp.name, "bin")
        os.mkdir(self.bin)
        for name in ("firefox", "chromium", "w3m", "lynx"):
            executable(os.path.join(self.bin, name))
        self.me = executable(os.path.join(self.tmp.name, "deckwall-browser"))
        self.env = {"PATH": self.bin, "HOME": self.tmp.name, "BROWSER": self.me}

    def main(self, argv, f, runner):
        err = io.StringIO()
        with mock.patch.object(db.sys, "stderr", err):
            rc = db.main(argv, f["env"], facts=f, runner=runner, self_path=self.me)
        return rc, err.getvalue()

    def test_gui_launch_per_url_without_browser_env(self):
        f = facts(env=self.env, xdg_default=None)
        r = FakeRunner()
        rc, err = self.main(["https://a.test/", "https://b.test/"], f, r)
        self.assertEqual((rc, err), (0, ""))
        ff = os.path.join(self.bin, "firefox")
        self.assertEqual(
            [c[1] for c in r.calls], [[ff, "https://a.test/"], [ff, "https://b.test/"]]
        )
        for c in r.calls:
            self.assertEqual(c[0], "spawn")
            self.assertNotIn("BROWSER", c[2])
            self.assertEqual(c[2]["WAYLAND_DISPLAY"], "wayland-0")

    def test_gui_early_exit_is_an_error(self):
        f = facts(env=self.env, xdg_default=None)
        rc, err = self.main(["https://a.test/"], f, FakeRunner(spawn_rc=3))
        self.assertEqual(rc, 1)
        self.assertIn("firefox exited with status 3", err)
        self.assertTrue(err.startswith("deckwall-browser: "))

    def test_list_override_by_flag_and_env(self):
        f = facts(
            env=dict(self.env, DECKWALL_GUI_BROWSERS="chromium"), xdg_default=None
        )
        r = FakeRunner()
        self.main(["https://a.test/"], f, r)
        self.assertEqual(r.calls[0][1][0], os.path.join(self.bin, "chromium"))
        r = FakeRunner()
        self.main(["--gui", "firefox,chromium", "https://a.test/"], f, r)
        self.assertEqual(r.calls[0][1][0], os.path.join(self.bin, "firefox"))
        f = {"env": dict(self.env, DECKWALL_CLI_BROWSERS="lynx"), "interactive": True}
        r = FakeRunner()
        self.main(["https://a.test/"], f, r)
        self.assertEqual(r.calls[0][1][0], os.path.join(self.bin, "lynx"))
        r = FakeRunner()
        self.main(["--cli", "w3m", "https://a.test/"], f, r)
        self.assertEqual(r.calls[0][1][0], os.path.join(self.bin, "w3m"))

    def test_foreground_execs_last_url(self):
        f = {"env": self.env, "interactive": True}
        r = FakeRunner()
        rc, _ = self.main(["https://a.test/", "https://b.test/"], f, r)
        self.assertEqual(rc, 0)
        w3m = os.path.join(self.bin, "w3m")
        self.assertEqual(
            [(c[0], c[1]) for c in r.calls],
            [("call", [w3m, "https://a.test/"]), ("exec", [w3m, "https://b.test/"])],
        )
        self.assertNotIn("BROWSER", r.calls[1][2])

    def test_tmux_new_window(self):
        f = facts(env=self.env, active_vt="tty6", vt_dev=TTY6)
        r = FakeRunner()
        rc, err = self.main(["https://a.test/"], f, r)
        self.assertEqual((rc, err), (0, ""))
        w3m = os.path.join(self.bin, "w3m")
        self.assertEqual(
            r.calls,
            [
                (
                    "run",
                    [
                        "tmux",
                        "new-window",
                        "-t",
                        "main:",
                        "--",
                        "env",
                        "-u",
                        "BROWSER",
                        w3m,
                        "https://a.test/",
                    ],
                    r.calls[0][2],
                )
            ],
        )
        self.assertNotIn("BROWSER", r.calls[0][2])

    def test_tmux_failure(self):
        f = facts(env=self.env, active_vt="tty6", vt_dev=TTY6)
        r = FakeRunner(run_rc=1, run_err="can't find session: main\n")
        rc, err = self.main(["https://a.test/"], f, r)
        self.assertEqual(rc, 1)
        self.assertEqual(err, "deckwall-browser: tmux: can't find session: main\n")

    def test_no_target_reports_on_stderr(self):
        f = facts(env=self.env, active_vt="tty3", vt_dev=TTY3)
        r = FakeRunner()
        rc, err = self.main(["https://a.test/"], f, r)
        self.assertEqual(rc, 1)
        self.assertEqual(
            err,
            "deckwall-browser: tty3: no graphical session or tmux client of yours\n",
        )
        self.assertEqual(r.calls, [])

    def test_no_browser_found(self):
        f = {"env": dict(self.env, PATH=self.tmp.name), "interactive": True}
        rc, err = self.main(
            ["--cli", "deckwall-browser", "https://a.test/"], f, FakeRunner()
        )
        self.assertEqual(rc, 1)
        self.assertIn("no CLI browser found", err)

    def test_script_is_executable_and_python3(self):
        self.assertTrue(os.access(SCRIPT, os.X_OK))
        with open(SCRIPT) as f:
            self.assertEqual(f.readline().strip(), "#!/usr/bin/env python3")


if __name__ == "__main__":
    unittest.main()
