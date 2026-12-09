"""scripts/release: --dry-run against a throwaway git repo (nothing may change)."""

import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "scripts", "release")


@unittest.skipUnless(shutil.which("git"), "needs git")
class ReleaseDryRunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="rel-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.repo = os.path.join(self.tmp, "repo")
        self.env = dict(
            os.environ,
            GIT_CONFIG_GLOBAL=os.devnull,
            GIT_CONFIG_NOSYSTEM="1",
            GIT_AUTHOR_NAME="t",
            GIT_AUTHOR_EMAIL="t@example.invalid",
            GIT_COMMITTER_NAME="t",
            GIT_COMMITTER_EMAIL="t@example.invalid",
        )
        os.makedirs(os.path.join(self.repo, "app"))
        os.makedirs(os.path.join(self.repo, "scripts"))
        shutil.copy(SCRIPT, os.path.join(self.repo, "scripts", "release"))
        self.write("scripts/test", "#!/usr/bin/env bash\necho should-not-run\nexit 1\n")
        os.chmod(os.path.join(self.repo, "scripts", "test"), 0o755)
        self.write("app/__init__.py", '"""x"""\n\nVERSION = "0.3.0"  # note\n')
        self.git("init", "-q", "-b", "main")
        self.commit("chore: start")
        self.git("tag", "-a", "v0.3.0", "-m", "v0.3.0")
        for msg in (
            "feat(update): self-update from releases",
            "fix: a crash",
            "docs: the release flow",
            "backup: deckwall config",
            "tweak without a prefix",
        ):
            self.commit(msg)
        # A bare "origin" (so --dry-run's real fetch works) and a fake gh on PATH.
        self.origin = os.path.join(self.tmp, "origin.git")
        subprocess.run(
            ["git", "init", "-q", "--bare", self.origin], check=True, env=self.env
        )
        self.git("remote", "add", "origin", self.origin)
        self.git("push", "-q", "origin", "main", "v0.3.0")
        self.bin = os.path.join(self.tmp, "bin")
        os.makedirs(self.bin)
        self.gh_log = os.path.join(self.tmp, "gh.log")
        self.fake_gh("shitchell/deckwall", release_rc=0)
        self.env["PATH"] = self.bin + os.pathsep + self.env["PATH"]

    def fake_gh(self, name, release_rc):
        path = os.path.join(self.bin, "gh")
        with open(path, "w") as f:
            f.write(
                "#!/usr/bin/env bash\n"
                'echo "$*" >> %s\n'
                'case "$1 $2" in\n'
                '  "auth status") exit 0 ;;\n'
                '  "repo view") echo %s ;;\n'
                '  "release create") exit %d ;;\n'
                "esac\n" % (self.gh_log, name, release_rc)
            )
        os.chmod(path, 0o755)

    def write(self, rel, text):
        with open(os.path.join(self.repo, rel), "w") as f:
            f.write(text)

    def git(self, *args):
        return subprocess.run(
            ["git", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"]
            + list(args),
            cwd=self.repo,
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        ).stdout

    def commit(self, msg):
        with open(os.path.join(self.repo, "log.txt"), "a") as f:
            f.write(msg + "\n")
        self.git("add", "-A")
        self.git("commit", "-qm", msg)

    def release(self, *args):
        return subprocess.run(
            [os.path.join(self.repo, "scripts", "release")] + list(args),
            cwd=self.repo,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    def test_dry_run_prints_the_steps_and_changes_nothing(self):
        before = (self.git("rev-parse", "HEAD"), self.git("tag"))
        proc = self.release("--dry-run", "patch")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        out = proc.stdout
        self.assertIn("0.3.0 -> 0.3.1", out)
        self.assertIn("## v0.3.1 (", out)
        self.assertIn("### Features\n\n- **update:** self-update from releases (", out)
        self.assertIn("### Fixes\n\n- a crash (", out)
        self.assertIn("### Documentation\n\n- the release flow (", out)
        self.assertIn("### Other\n\n- tweak without a prefix (", out)
        self.assertNotIn("deckwall config", out)  # backup commits are left out
        self.assertNotIn("start", out.split("---- release notes")[1])  # before the tag
        for step in (
            "+ scripts/test",
            "+ git commit -m release:\\ v0.3.1",
            "+ git tag -a v0.3.1 -F",
            "+ git push --atomic origin main v0.3.1",
            "+ git archive --prefix=deckwall-0.3.1/ v0.3.1 | gzip -n > ",
            "+ gh release create v0.3.1 --repo shitchell/deckwall --title v0.3.1",
            "deckwall-0.3.1.tar.gz.sha256",
            "dry run: nothing was changed",
        ):
            self.assertIn(step, out)
        self.assertNotIn("should-not-run", out)
        self.assertEqual((self.git("rev-parse", "HEAD"), self.git("tag")), before)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_dry_run_fetches_for_real_and_builds_before_pushing(self):
        # origin moves ahead: only a real fetch can see it.
        other = os.path.join(self.tmp, "other")
        subprocess.run(
            ["git", "clone", "-q", "-b", "main", self.origin, other],
            check=True,
            env=self.env,
        )
        with open(os.path.join(other, "x"), "w") as f:
            f.write("x")
        for args in (
            ["add", "x"],
            ["-c", "commit.gpgsign=false", "commit", "-qm", "x"],
            ["push", "-q"],
        ):
            subprocess.run(
                ["git"] + args, cwd=other, check=True, env=self.env, capture_output=True
            )
        proc = self.release("--dry-run")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("behind", proc.stderr)
        self.git("pull", "-q", "--no-rebase", "origin", "main")
        out = self.release("--dry-run").stdout
        self.assertLess(out.index("+ git archive"), out.index("+ git push"))
        self.assertLess(out.index("sha256"), out.index("+ git push"))

    def test_refuses_another_github_repo(self):
        self.fake_gh("someone/fork", release_rc=0)
        proc = self.release("--dry-run")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("someone/fork", proc.stderr)

    def test_a_failure_after_the_commit_prints_how_to_finish(self):
        self.write("scripts/test", "#!/usr/bin/env bash\necho tests ok\n")
        self.commit("test: a passing stub")
        self.git("push", "-q", "origin", "main")
        self.fake_gh("shitchell/deckwall", release_rc=1)  # gh release create fails
        proc = self.release("patch")
        self.assertNotEqual(proc.returncode, 0, proc.stdout)
        err = proc.stderr
        self.assertIn("finish by hand", err)
        self.assertIn("gh release create v0.3.1", err)
        self.assertNotIn(
            "git push", err.split("finish by hand", 1)[1]
        )  # that part worked
        work = [
            ln.split("kept ", 1)[1].strip() for ln in err.splitlines() if "kept " in ln
        ]
        self.assertEqual(len(work), 1, err)
        self.addCleanup(shutil.rmtree, work[0], True)
        self.assertTrue(os.path.isfile(os.path.join(work[0], "deckwall-0.3.1.tar.gz")))
        self.assertTrue(
            os.path.isfile(os.path.join(work[0], "deckwall-0.3.1.tar.gz.sha256"))
        )
        # The commit and the tag reached origin before gh failed.
        tags = subprocess.run(
            ["git", "tag"],
            cwd=self.origin,
            capture_output=True,
            text=True,
            env=self.env,
        ).stdout
        self.assertIn("v0.3.1", tags)

    def test_bump_kinds(self):
        for arg, want in (("minor", "0.4.0"), ("major", "1.0.0"), ("0.5.2", "0.5.2")):
            proc = self.release(arg, "--dry-run")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("0.3.0 -> %s" % want, proc.stdout)
        proc = self.release("0.2.9", "--dry-run")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("not newer", proc.stderr)

    def test_refuses_dirty_tree_and_other_branches(self):
        self.write("log.txt", "dirty\n")
        proc = self.release("--dry-run")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("not clean", proc.stderr)
        self.git("checkout", "-q", "--", "log.txt")
        self.git("checkout", "-q", "-b", "feature")
        proc = self.release("--dry-run")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("not on main", proc.stderr)


if __name__ == "__main__":
    unittest.main()
