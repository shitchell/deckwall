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
            "+ git fetch --tags origin",
            "+ scripts/test",
            "+ git commit -m release:\\ v0.3.1",
            "+ git tag -a v0.3.1 -F",
            "+ git push --atomic origin main v0.3.1",
            "+ git archive --prefix=deckwall-0.3.1/ v0.3.1 | gzip -n > deckwall-0.3.1.tar.gz",
            "+ gh release create v0.3.1 --title v0.3.1 --notes-file",
            "deckwall-0.3.1.tar.gz.sha256",
            "dry run: nothing was changed",
        ):
            self.assertIn(step, out)
        self.assertNotIn("should-not-run", out)
        self.assertEqual((self.git("rev-parse", "HEAD"), self.git("tag")), before)
        self.assertEqual(self.git("status", "--porcelain"), "")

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
