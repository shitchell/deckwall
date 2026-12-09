"""scripts/deploy: the adb-termux script text (dry run) and a real --local deploy.

The adb path cannot run without the tablet, so its generated Termux script is checked
as text. The target-side steps (install, seed, stop, start, verify) are the same text in
every mode, and the --local tests run them for real.
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(ROOT, "scripts", "deploy")


def run_deploy(*args, check=True, timeout=120, path_prepend=None, env_extra=None):
    env = dict(os.environ, PY=sys.executable, **(env_extra or {}))
    if path_prepend:
        env["PATH"] = path_prepend + os.pathsep + env["PATH"]
    out = subprocess.run(
        [DEPLOY] + list(args),
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        universal_newlines=True,
        timeout=timeout,
    )
    if check and out.returncode != 0:
        raise AssertionError("deploy failed (%d):\n%s" % (out.returncode, out.stdout))
    return out


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class AdbStepsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = run_deploy(
            "--adb-termux",
            "--print-adb-steps",
            "--serial",
            "b89fd8ef",
            "--albums-root",
            "/storage/542D-2B58/k88",
        ).stdout
        cls.host, _, cls.script = cls.out.partition(
            "# ---- deploy.sh (runs inside Termux) ----\n"
        )

    def test_host_steps_use_run_as_and_serial(self):
        self.assertIn("archive --format=tar HEAD | gzip", self.host)
        self.assertIn("adb -s b89fd8ef push", self.host)
        self.assertIn("run-as com.termux", self.host)
        self.assertIn(
            "LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib exec", self.host
        )
        self.assertNotIn("shell -T", self.host)

    def test_script_sets_termux_env_first(self):
        first = self.script.splitlines()[0]
        self.assertTrue(
            first.startswith(
                "export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib"
            )
        )
        self.assertIn("HOME=/data/data/com.termux/files/home", first)

    def test_script_is_valid_shell(self):
        r = subprocess.run(["bash", "-n"], input=self.script, universal_newlines=True)
        self.assertEqual(r.returncode, 0)

    def test_paths_are_termux_home_relative(self):
        self.assertIn('APP="$HOME"/deckwall-app', self.script)
        self.assertIn('DATA="$HOME"/deckwall-data', self.script)

    def test_install_extracts_then_swaps(self):
        s = self.script
        self.assertLess(
            s.index('tar -xzf "$TARBALL" -C "$NEW"'), s.index('mv "$NEW" "$APP"')
        )
        self.assertLess(s.index('mv "$APP" "$APP.old"'), s.index('mv "$NEW" "$APP"'))

    def test_install_ends_a_self_update_trial(self):
        # app/bootguard.py must never roll freshly deployed code back.
        s = self.script
        self.assertLess(s.index('mv "$NEW" "$APP"'), s.index('rm -f "$APP.trial.json"'))

    def test_seed_only_when_data_absent_and_sets_albums_root(self):
        s = self.script
        guard = s.index('if [ -e "$DATA" ]; then')
        self.assertLess(
            guard, s.index('cp -R "$APP/examples/demo/config" "$DATA/config"')
        )
        self.assertIn("ALBUMS_ROOT_SHOWN=/storage/542D-2B58/k88", s)

    def test_data_dir_is_never_removed_or_moved(self):
        for line in self.script.splitlines():
            if "$DATA" in line:
                self.assertNotRegex(line, r"\b(rm|mv)\b", line)

    def test_stops_poc_supervisor_and_server_then_verifies(self):
        s = self.script
        poc = s.index('pkill -f "python serve.py"')
        sup = s.index("pkill -f .termux/boot/deckwall")
        srv = s.index('pkill -f "$PAT"')
        start = s.index('nohup "$APP/bin/deckwall" serve --data "$DATA" --port "$PORT"')
        health = s.index("/api/health")
        self.assertTrue(poc < sup < srv < start < health)
        self.assertIn('SUP="$HOME"/.termux/boot/deckwall', s)

    def test_fully_only_on_request(self):
        self.assertNotIn("de.ozerov.fully", self.out)
        out = run_deploy("--adb-termux", "--print-adb-steps", "--open-fully").stdout
        self.assertIn("-d http://localhost:8088/ -n de.ozerov.fully/.MainActivity", out)

    def test_install_boot_needs_boot_script(self):
        r = run_deploy("--adb-termux", "--install-boot", check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("--boot-script", r.stdout)


@unittest.skipUnless(
    shutil.which("git"), "deploy ships `git archive` output; needs git"
)
class LocalDeployTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="deploy-")
        self.app = os.path.join(self.tmp, "app")
        self.data = os.path.join(self.tmp, "data")
        self.addCleanup(self.cleanup)

    def cleanup(self):
        subprocess.run(["pkill", "-f", "app serve --data " + self.data])
        shutil.rmtree(self.tmp, ignore_errors=True)

    def deploy(self, *extra):
        return run_deploy(
            "--local",
            "--worktree",
            "--app-dir",
            self.app,
            "--data-dir",
            self.data,
            *extra
        )

    def settings(self):
        with open(os.path.join(self.data, "config", "settings.json")) as f:
            return json.load(f)

    def test_first_deploy_seeds_and_later_deploys_leave_data_alone(self):
        out = self.deploy("--no-restart", "--albums-root", "/srv/photos").stdout
        self.assertIn("seeded", out)
        self.assertTrue(os.access(os.path.join(self.app, "bin", "deckwall"), os.X_OK))
        self.assertTrue(
            os.path.isfile(os.path.join(self.data, "config", "sources", "todo.json"))
        )
        self.assertTrue(
            os.path.isfile(os.path.join(self.data, "plugins", "hackernews.py"))
        )
        self.assertEqual(self.settings()["albums"]["root"], "/srv/photos")
        self.assertIn("theme", self.settings())  # demo settings kept

        with open(os.path.join(self.data, "config", "settings.json"), "w") as f:
            json.dump({"mine": 1}, f)
        stale = os.path.join(self.app, "stale-file")
        open(stale, "w").close()

        out = self.deploy("--no-restart", "--albums-root", "/elsewhere").stdout
        self.assertIn("exists; not touched", out)
        self.assertEqual(self.settings(), {"mine": 1})
        self.assertFalse(os.path.exists(stale), "old code was not replaced")
        self.assertEqual(sorted(os.listdir(self.tmp)), ["app", "data"])

    def test_deploy_starts_server_and_redeploy_restarts_it(self):
        self.deploy("--no-restart")
        with open(os.path.join(self.data, "config", "settings.json"), "w") as f:
            json.dump({"discovery": {"enabled": False}}, f)
        port = free_port()

        out = self.deploy("--port", str(port)).stdout
        self.assertIn("health ok", out)
        with open(self.app + ".pid") as f:
            pid1 = int(f.read())
        with urllib.request.urlopen(
            "http://127.0.0.1:%d/api/health" % port, timeout=5
        ) as r:
            self.assertTrue(json.loads(r.read().decode())["ok"])

        out = self.deploy("--port", str(port)).stdout
        self.assertIn("stopped the running server", out)
        self.assertIn("health ok", out)
        with open(self.app + ".pid") as f:
            pid2 = int(f.read())
        self.assertNotEqual(pid1, pid2)
        time.sleep(0.2)
        with self.assertRaises(OSError):
            os.kill(pid1, 0)
        self.assertEqual(self.settings(), {"discovery": {"enabled": False}})

    def test_refuses_to_start_when_port_is_taken(self):
        self.deploy("--no-restart")
        with socket.socket() as squatter:
            squatter.bind(("127.0.0.1", 0))
            squatter.listen(1)
            port = squatter.getsockname()[1]
            r = run_deploy(
                "--local",
                "--worktree",
                "--app-dir",
                self.app,
                "--data-dir",
                self.data,
                "--port",
                str(port),
                check=False,
            )
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("port %d is still in use" % port, r.stdout)
        self.assertNotIn("health ok", r.stdout)

    def test_ssh_mode_runs_the_same_steps_over_ssh(self):
        # `ssh localhost` needs a known host key here, so a stub `ssh` on PATH runs the
        # remote command locally and records the host; the transport plumbing is real.
        bindir = os.path.join(self.tmp, "bin")
        os.makedirs(bindir)
        hosts = os.path.join(self.tmp, "ssh-hosts")
        stub = os.path.join(bindir, "ssh")
        with open(stub, "w") as f:
            f.write(
                '#!/usr/bin/env bash\necho "$1" >> %s\nshift\nexec bash -c "$*"\n'
                % hosts
            )
        os.chmod(stub, 0o755)
        port = free_port()
        self.deploy("--no-restart")
        with open(os.path.join(self.data, "config", "settings.json"), "w") as f:
            json.dump({"discovery": {"enabled": False}}, f)

        out = run_deploy(
            "--ssh",
            "box.example",
            "--worktree",
            "--app-dir",
            self.app,
            "--data-dir",
            self.data,
            "--port",
            str(port),
            path_prepend=bindir,
        ).stdout
        self.assertIn("health ok", out)
        with open(hosts) as f:
            self.assertEqual(set(f.read().split()), {"box.example"})
        self.assertEqual(
            sorted(os.listdir(self.tmp)),
            ["app", "app.log", "app.pid", "bin", "data", "ssh-hosts"],
        )

    def test_ssh_mode_takes_DECKWALL_SSH_and_the_targets_TMPDIR(self):
        # A wrapper with its own flags (like k88-tablet's tablet/ssh); the archive goes
        # to the target's $TMPDIR (Termux has no /tmp).
        bindir = os.path.join(self.tmp, "bin")
        os.makedirs(bindir)
        calls = os.path.join(self.tmp, "calls")
        ttmp = os.path.join(self.tmp, "ttmp")
        os.makedirs(ttmp)
        stub = os.path.join(bindir, "myssh")
        with open(stub, "w") as f:
            f.write(
                "#!/usr/bin/env bash\n"
                'echo "$1 $2" >> %s\n'
                "shift 2\n"
                'echo "$*" >> %s.cmds\n'
                'TMPDIR=%s exec bash -c "$*"\n' % (calls, calls, ttmp)
            )
        os.chmod(stub, 0o755)
        port = free_port()
        self.deploy("--no-restart")
        with open(os.path.join(self.data, "config", "settings.json"), "w") as f:
            json.dump({"discovery": {"enabled": False}}, f)
        out = run_deploy(
            "--ssh",
            "k88",
            "--worktree",
            "--app-dir",
            self.app,
            "--data-dir",
            self.data,
            "--port",
            str(port),
            env_extra={"DECKWALL_SSH": stub + " --flag"},
        ).stdout
        self.assertIn("health ok", out)
        with open(calls) as f:
            self.assertEqual(set(f.read().split("\n")) - {""}, {"--flag k88"})
        self.assertEqual(
            os.listdir(ttmp), [], "the archive was written there, then removed"
        )


if __name__ == "__main__":
    unittest.main()
