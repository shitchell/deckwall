import io
import os
import subprocess
import sys
import unittest
from contextlib import redirect_stdout

import app
from app import cli

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class SmokeTest(unittest.TestCase):
    def test_version_constant(self):
        self.assertIsInstance(app.VERSION, str)
        self.assertRegex(app.VERSION, r"^\d+\.\d+\.\d+$")

    def test_cli_version(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli.main(["version"])
        self.assertEqual(rc, 0)
        self.assertIn(app.VERSION, buf.getvalue())

    def test_cli_serve_has_flags(self):
        # `serve` really starts a server now (Task 11); only check its argument surface.
        with self.assertRaises(SystemExit) as cm, redirect_stdout(io.StringIO()) as buf:
            cli.main(["serve", "--help"])
        self.assertEqual(cm.exception.code, 0)
        for flag in ("--data", "--port", "--role", "--host"):
            self.assertIn(flag, buf.getvalue())

    def test_cli_no_command_shows_usage(self):
        with self.assertRaises(SystemExit) as cm, redirect_stdout(io.StringIO()):
            cli.main([])
        self.assertNotEqual(cm.exception.code, 0)

    def test_bin_shim_version(self):
        env = dict(os.environ, PY=sys.executable)
        out = subprocess.run(
            [os.path.join(ROOT, "bin", "deckwall"), "version"],
            cwd="/",
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            timeout=30,
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn(app.VERSION, out.stdout)

    def test_bin_shim_via_symlink(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            link = os.path.join(tmp, "dw")
            os.symlink(os.path.join(ROOT, "bin", "deckwall"), link)
            env = dict(os.environ, PY=sys.executable)
            out = subprocess.run(
                [link, "version"],
                cwd=tmp,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                universal_newlines=True,
                timeout=30,
            )
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn(app.VERSION, out.stdout)


if __name__ == "__main__":
    unittest.main()
