"""Self-update: versions, release selection, download + checksum, staging, swap,
crash-loop rollback (app/bootguard.py), plugin refresh, and the API. No network: a
local stub stands in for GitHub."""

import asyncio
import hashlib
import http.server
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
import unittest.mock

from app import VERSION, bootguard, updater
from app.updater import (
    UpdateError,
    Updater,
    compare,
    is_newer,
    parse_sha256,
    parse_version,
    refresh_plugins,
    release_info,
    safe_extract,
    select_release,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOTGUARD_SRC = os.path.join(ROOT, "app", "bootguard.py")


# --------------------------------------------------------------------- fixtures


def make_code(dest, version, main_body="", extra=None):
    """A minimal installable copy: bin/deckwall, app/ with the modules the sanity
    check imports, and the real bootguard."""
    os.makedirs(os.path.join(dest, "bin"), exist_ok=True)
    os.makedirs(os.path.join(dest, "app"), exist_ok=True)
    with open(os.path.join(dest, "bin", "deckwall"), "w") as f:
        f.write("#!/usr/bin/env bash\nexit 0\n")
    files = {
        "app/__init__.py": 'VERSION = "%s"\n' % version,
        "app/cli.py": "",
        "app/server.py": "",
        "app/__main__.py": main_body,
    }
    files.update(extra or {})
    for rel, text in files.items():
        path = os.path.join(dest, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
    shutil.copy(BOOTGUARD_SRC, os.path.join(dest, "app", "bootguard.py"))


def tarball_of(src_dir, prefix):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        tf.add(src_dir, arcname=prefix)
    return buf.getvalue()


class Stub:
    """A tiny GitHub: ``/repos/o/r/releases`` plus download URLs on the same port."""

    def __init__(self):
        self.routes = {}  # path -> (status, headers, body bytes)
        self.hits = []
        self.etag = None
        stub = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                stub.hits.append((self.path, dict(self.headers)))
                if (
                    stub.etag
                    and self.path.startswith("/repos/")
                    and self.headers.get("If-None-Match") == stub.etag
                ):
                    self.send_response(304)
                    self.end_headers()
                    return
                status, headers, body = stub.routes.get(
                    self.path, (404, {}, b'{"message":"Not Found"}')
                )
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                if stub.etag and self.path.startswith("/repos/"):
                    self.send_header("ETag", stub.etag)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def asset_url(self, version, name, repo="o/r"):
        """Where GitHub serves a release asset (on the stub's origin)."""
        return "%s/%s/releases/download/v%s/%s" % (self.url, repo, version, name)

    def release(self, version, tarball, sha=None, prerelease=False, asset=True):
        """Publish one release (replacing the list) with its asset + .sha256, laid out
        like GitHub: assets under /<repo>/releases/download/<tag>/, the tag tarball
        under /repos/<repo>/tarball/<tag>, the release under /repos/<repo>/releases/
        tags/<tag>."""
        name = "deckwall-%s.tar.gz" % version
        digest = sha or hashlib.sha256(tarball).hexdigest()
        self.routes[self.path_of(self.asset_url(version, name))] = (200, {}, tarball)
        self.routes[self.path_of(self.asset_url(version, name + ".sha256"))] = (
            200,
            {},
            ("%s  %s\n" % (digest, name)).encode(),
        )
        self.routes["/repos/o/r/tarball/v" + version] = (200, {}, tarball)
        rel = {
            "tag_name": "v" + version,
            "name": "v" + version,
            "draft": False,
            "prerelease": prerelease,
            "html_url": "https://example.invalid/v" + version,
            "tarball_url": self.url + "/repos/o/r/tarball/v" + version,
            "assets": (
                [
                    {
                        "name": name,
                        "browser_download_url": self.asset_url(version, name),
                    },
                    {
                        "name": name + ".sha256",
                        "browser_download_url": self.asset_url(
                            version, name + ".sha256"
                        ),
                    },
                ]
                if asset
                else []
            ),
        }
        self.set_releases([rel])
        return rel

    def path_of(self, url):
        return url[len(self.url) :]

    def set_releases(self, releases):
        self.routes["/repos/o/r/releases?per_page=30"] = (
            200,
            {"Content-Type": "application/json"},
            json.dumps(releases).encode(),
        )
        for rel in releases:
            if isinstance(rel, dict) and rel.get("tag_name"):
                self.routes["/repos/o/r/releases/tags/" + rel["tag_name"]] = (
                    200,
                    {"Content-Type": "application/json"},
                    json.dumps(rel).encode(),
                )


class Tmp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="upd-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.root = os.path.join(self.tmp, "app-code")
        self.data = os.path.join(self.tmp, "data")
        os.makedirs(os.path.join(self.data, "plugins"))

    def settings(self, **update):
        conf = {"mode": "auto", "every": "6h", "prerelease": False}
        conf.update(update)
        return lambda: {"update": conf}


# --------------------------------------------------------------------- versions


class TestVersions(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(parse_version("v1.2.3"), (1, 2, 3, ()))
        self.assertEqual(parse_version("0.4.0-rc.1"), (0, 4, 0, ("rc", "1")))
        self.assertEqual(parse_version("1.2.3+build.5"), (1, 2, 3, ()))
        for bad in ("1.2", "v1.2.x", "", None, "1.2.3.4", "latest"):
            self.assertIsNone(parse_version(bad), bad)

    def test_compare(self):
        cases = [
            ("0.3.1", "0.3.0", 1),
            ("0.10.0", "0.9.9", 1),
            ("1.0.0", "1.0.0", 0),
            ("v1.0.0", "1.0.0", 0),
            ("1.0.0-rc.1", "1.0.0", -1),
            ("1.0.0-rc.2", "1.0.0-rc.10", -1),
            ("1.0.0-alpha", "1.0.0-1", 1),  # alphanumeric ids outrank numeric
            ("2.0.0", "10.0.0", -1),
        ]
        for a, b, want in cases:
            self.assertEqual(compare(a, b), want, (a, b))
        self.assertTrue(is_newer("0.3.1", "0.3.0"))
        self.assertFalse(is_newer("junk", "0.3.0"))

    def test_select_release(self):
        rels = [
            {"tag_name": "v0.4.0-rc.1", "prerelease": True},
            {"tag_name": "v0.3.2", "prerelease": False},
            {"tag_name": "v0.5.0", "draft": True},
            {"tag_name": "nightly", "prerelease": False},
            {"tag_name": "v0.3.10", "prerelease": False},
            {"tag_name": "v0.4.1-beta", "prerelease": False},  # semver pre, unflagged
            "junk",
        ]
        self.assertEqual(select_release(rels)["tag_name"], "v0.3.10")
        self.assertEqual(
            select_release(rels, prerelease=True)["tag_name"], "v0.4.1-beta"
        )
        self.assertIsNone(select_release([]))
        self.assertIsNone(select_release({"message": "rate limited"}))

    def test_release_info_and_sha(self):
        info = release_info(
            {
                "tag_name": "v1.2.3",
                "tarball_url": "T",
                "assets": [
                    {
                        "name": "deckwall-1.2.3.tar.gz.sha256",
                        "browser_download_url": "S",
                    },
                    {"name": "deckwall-1.2.3.tar.gz", "browser_download_url": "A"},
                ],
            }
        )
        self.assertEqual(
            (info["version"], info["asset"], info["sha256_url"], info["tarball_url"]),
            ("1.2.3", "A", "S", "T"),
        )
        self.assertIsNone(release_info({"tag_name": "v1.0.0"})["asset"])
        h = "ab" * 32
        self.assertEqual(parse_sha256("%s  deckwall-1.tar.gz\n" % h.upper()), h)
        with self.assertRaises(UpdateError):
            parse_sha256("nope")


# --------------------------------------------------------------------- staging


class TestStaging(Tmp):
    def tar(self, entries):
        """entries: (name, kind, data) with kind file|dir|sym."""
        path = os.path.join(self.tmp, "t.tar.gz")
        with tarfile.open(path, "w:gz") as tf:
            for name, kind, data in entries:
                ti = tarfile.TarInfo(name)
                if kind == "dir":
                    ti.type = tarfile.DIRTYPE
                    tf.addfile(ti)
                elif kind == "sym":
                    ti.type = tarfile.SYMTYPE
                    ti.linkname = data
                    tf.addfile(ti)
                elif kind == "fifo":
                    ti.type = tarfile.FIFOTYPE
                    tf.addfile(ti)
                else:
                    ti.size = len(data)
                    ti.mode = 0o755 if name.endswith("deckwall") else 0o644
                    tf.addfile(ti, io.BytesIO(data))
        return path

    def test_extract_strips_the_top_dir(self):
        p = self.tar(
            [
                ("deckwall-1.0.0/", "dir", None),
                ("deckwall-1.0.0/bin/deckwall", "file", b"x"),
                ("deckwall-1.0.0/a.txt", "file", b"a"),
            ]
        )
        out = os.path.join(self.tmp, "out")
        os.makedirs(out)
        safe_extract(p, out)
        self.assertEqual(sorted(os.listdir(out)), ["a.txt", "bin"])
        self.assertTrue(os.access(os.path.join(out, "bin", "deckwall"), os.X_OK))

    def test_extract_refuses_unsafe_entries(self):
        for entries in (
            [("top/../evil", "file", b"x")],
            [("/abs", "file", b"x"), ("rel", "file", b"y")],
            [("top/link", "sym", "/etc/passwd")],
        ):
            out = tempfile.mkdtemp(dir=self.tmp)
            with self.assertRaises(UpdateError, msg=entries):
                safe_extract(self.tar(entries), out)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "evil")))

    def test_git_archive_tarball_extracts(self):
        # A real `git archive --prefix` (with its pax global header) of a tiny repo.
        if not shutil.which("git"):
            self.skipTest("no git")
        repo = os.path.join(self.tmp, "repo")
        make_code(repo, "9.9.9")
        env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        run = lambda *a: subprocess.run(
            a, cwd=repo, env=env, check=True, capture_output=True
        )
        run("git", "init", "-q")
        run("git", "add", "-A")
        run(
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "x",
        )
        data = subprocess.run(
            ["git", "archive", "--prefix=deckwall-9.9.9/", "HEAD"],
            cwd=repo,
            env=env,
            check=True,
            capture_output=True,
        ).stdout
        path = os.path.join(self.tmp, "g.tar.gz")
        import gzip

        with open(path, "wb") as f:
            f.write(gzip.compress(data))
        out = os.path.join(self.tmp, "gout")
        os.makedirs(out)
        safe_extract(path, out)
        self.assertEqual(sorted(os.listdir(out)), ["app", "bin"])

    def test_stage_sanity_checks(self):
        src = os.path.join(self.tmp, "src")
        make_code(src, "1.0.0")
        tar = os.path.join(self.tmp, "r.tar.gz")
        with open(tar, "wb") as f:
            f.write(tarball_of(src, "deckwall-1.0.0"))
        os.makedirs(self.root)
        staging = updater.stage(tar, self.root, "1.0.0")
        self.assertEqual(staging, self.root + ".new")
        self.assertEqual(updater.read_version(staging), "1.0.0")
        with self.assertRaisesRegex(UpdateError, "version 1.0.0, expected 2.0.0"):
            updater.stage(tar, self.root, "2.0.0")
        self.assertFalse(os.path.exists(self.root + ".new"))
        # Code that doesn't import with this Python is refused.
        broken = os.path.join(self.tmp, "broken")
        make_code(broken, "1.0.0", extra={"app/server.py": "def (:\n"})
        with open(tar, "wb") as f:
            f.write(tarball_of(broken, "x"))
        with self.assertRaisesRegex(UpdateError, "fails to compile"):
            updater.stage(tar, self.root, "1.0.0")
        # No bin/deckwall.
        os.remove(os.path.join(broken, "bin", "deckwall"))
        with open(tar, "wb") as f:
            f.write(tarball_of(broken, "x"))
        with self.assertRaisesRegex(UpdateError, "bin/deckwall"):
            updater.stage(tar, self.root, "1.0.0")

    def test_extract_needs_one_expected_top_dir(self):
        cases = {
            "absolute": [("/etc/x", "file", b"x")],
            "top-is-a-file": [
                ("deckwall-1", "file", b"1"),
                ("deckwall-1/x", "file", b"2"),
            ],
            "two-tops": [("a/x", "file", b"1"), ("b/y", "file", b"2")],
            "fifo": [("deckwall-1/", "dir", None), ("deckwall-1/f", "fifo", None)],
        }
        for name, entries in cases.items():
            out = tempfile.mkdtemp(dir=self.tmp)
            with self.assertRaises(UpdateError, msg=name):
                safe_extract(self.tar(entries), out)
        wrong = self.tar([("evil/", "dir", None), ("evil/bin/deckwall", "file", b"#")])
        with self.assertRaisesRegex(UpdateError, "top-level"):
            safe_extract(wrong, tempfile.mkdtemp(dir=self.tmp), top="deckwall-1.0.0")
        right = self.tar([("deckwall-1.0.0/bin/deckwall", "file", b"#")])
        out = tempfile.mkdtemp(dir=self.tmp)
        safe_extract(right, out, top="deckwall-1.0.0")
        self.assertTrue(os.path.isfile(os.path.join(out, "bin", "deckwall")))

    def test_extract_caps(self):
        many = self.tar([("d/f%d" % i, "file", b"x") for i in range(30)])
        with unittest.mock.patch.object(updater, "MAX_MEMBERS", 10):
            with self.assertRaisesRegex(UpdateError, "too many"):
                safe_extract(many, tempfile.mkdtemp(dir=self.tmp))
        big = self.tar([("d/big", "file", b"x" * 5000)])
        with unittest.mock.patch.object(updater, "MAX_EXTRACT_BYTES", 1000):
            with self.assertRaisesRegex(UpdateError, "too large"):
                safe_extract(big, tempfile.mkdtemp(dir=self.tmp))

    def test_extract_turns_a_truncated_archive_into_an_update_error(self):
        good = self.tar([("d/f%d" % i, "file", os.urandom(4000)) for i in range(5)])
        with open(good, "rb") as f:
            data = f.read()
        with open(good, "wb") as f:
            f.write(data[: len(data) // 2])
        with self.assertRaises(UpdateError):
            safe_extract(good, tempfile.mkdtemp(dir=self.tmp))

    def test_sanity_check_compiles_everything_and_runs_the_entry_point(self):
        tar = os.path.join(self.tmp, "r.tar.gz")
        os.makedirs(self.root)
        for label, extra in (
            ("__main__ syntax", {"app/__main__.py": "def (:\n"}),
            ("lazy module syntax", {"app/lazy.py": "x = = 1\n"}),
            ("entry point fails", {"app/__main__.py": "raise SystemExit(3)\n"}),
        ):
            src = os.path.join(self.tmp, "src-" + label.replace(" ", "-"))
            make_code(src, "1.0.0", extra=extra)
            with open(tar, "wb") as f:
                f.write(tarball_of(src, "x"))
            with self.assertRaises(UpdateError, msg=label):
                updater.stage(tar, self.root, "1.0.0")
            self.assertFalse(os.path.exists(self.root + ".new"), label)

    def test_swap_crash_between_renames_is_recoverable(self):
        """Death after the first rename leaves no APP, and APP.prev must then be the
        complete old copy, so `[ -d APP ] || mv APP.prev APP` restores it."""
        make_code(self.root, "1.0.0")
        make_code(self.root + ".prev", "0.9.0")
        new = self.root + ".new"
        make_code(new, "1.1.0")
        real_rename, calls = os.rename, []

        def dying_rename(a, b):
            calls.append((a, b))
            if a == new:
                raise SystemExit("power cut")
            real_rename(a, b)

        with unittest.mock.patch.object(updater.os, "rename", dying_rename):
            with self.assertRaises(SystemExit):
                updater.swap(self.root, new)
        self.assertFalse(os.path.exists(self.root))
        self.assertEqual(updater.read_version(self.root + ".prev"), "1.0.0")
        subprocess.run(
            [
                "sh",
                "-c",
                '[ -d "$1" ] || { [ -d "$1.prev" ] && mv "$1.prev" "$1"; }',
                "sh",
                self.root,
            ],
            check=True,
        )
        self.assertEqual(updater.read_version(self.root), "1.0.0")

    def test_swap_never_leaves_a_half_deleted_prev(self):
        make_code(self.root, "1.0.0")
        make_code(self.root + ".prev", "0.9.0")
        new = self.root + ".new"
        make_code(new, "1.1.0")

        def dying_rmtree(path, *a, **k):
            os.remove(os.path.join(path, "app", "__init__.py"))  # part-way through
            raise SystemExit("power cut")

        with unittest.mock.patch.object(updater.shutil, "rmtree", dying_rmtree):
            with self.assertRaises(SystemExit):
                updater.swap(self.root, new)
        prev = self.root + ".prev"
        if os.path.exists(prev):
            self.assertIsNotNone(updater.read_version(prev), "APP.prev is half-deleted")

    def test_swap_keeps_one_prev(self):
        make_code(self.root, "1.0.0")
        os.makedirs(self.root + ".prev")  # an older prev is replaced
        new = self.root + ".new"
        make_code(new, "1.1.0")
        updater.swap(self.root, new)
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        self.assertEqual(updater.read_version(self.root + ".prev"), "1.0.0")
        self.assertFalse(os.path.exists(new))

    def test_refusals(self):
        make_code(self.root, "1.0.0")
        self.assertIsNone(updater.refusal(self.root))
        with open(os.path.join(self.root, ".git"), "w") as f:
            f.write("gitdir: elsewhere\n")  # a worktree's .git is a file
        self.assertIn("git checkout", updater.refusal(self.root))
        os.remove(os.path.join(self.root, ".git"))
        os.makedirs(os.path.join(self.root, ".git"))
        self.assertIn("git checkout", updater.refusal(self.root))
        # This repo's own checkout is refused too (tests run from one).
        self.assertIn("git checkout", updater.refusal(ROOT))


# --------------------------------------------------------------------- updater


class TestUpdater(Tmp):
    def setUp(self):
        super().setUp()
        self.stub = Stub()
        self.addCleanup(self.stub.close)
        make_code(self.root, "1.0.0")
        self.exits = []

    def updater(self, repo="o/r", **conf):
        return Updater(
            self.data,
            self.settings(**conf),
            root=self.root,
            version="1.0.0",
            api_base=self.stub.url,
            repo=repo,
            request_exit=self.exits.append,
        )

    def publish(self, version="1.1.0", **kw):
        src = os.path.join(self.tmp, "src-" + version)
        make_code(src, version)
        return self.stub.release(version, tarball_of(src, "deckwall-" + version), **kw)

    def test_check_reports_available(self):
        self.publish()
        u = self.updater()
        self.assertEqual(u.status()["state"], "unchecked")
        st = u.check()
        self.assertEqual(
            (st["state"], st["latest"], st["available"], st["version"]),
            ("available", "1.1.0", True, "1.0.0"),
        )
        for k in (
            "version",
            "latest",
            "mode",
            "last_check",
            "state",
            "reason",
            "available",
        ):
            self.assertIn(k, st)
        path, headers = self.stub.hits[-1]
        self.assertEqual(path, "/repos/o/r/releases?per_page=30")
        self.assertEqual(headers["User-Agent"], "deckwall/%s" % VERSION)
        self.assertNotIn("Authorization", headers)
        # The state survives a restart.
        self.assertEqual(self.updater().status()["latest"], "1.1.0")

    def test_repo_comes_from_code_or_env_never_settings(self):
        settings = lambda: {"update": {"mode": "auto", "repo": "evil/x"}}
        env = {
            k: v for k, v in os.environ.items() if not k.startswith("DECKWALL_UPDATE")
        }
        with unittest.mock.patch.dict(os.environ, env, clear=True):
            u = Updater(self.data, settings, root=self.root)
            self.assertEqual(
                (u.repo, u.api_base), (updater.DEFAULT_REPO, updater.API_BASE)
            )
            self.assertEqual(u.status()["repo"], "shitchell/deckwall")
            os.environ["DECKWALL_UPDATE_REPO"] = "me/fork"
            self.assertEqual(
                Updater(self.data, settings, root=self.root).repo, "me/fork"
            )
            os.environ["DECKWALL_UPDATE_REPO"] = "not a repo; rm -rf"
            self.assertEqual(
                Updater(self.data, settings, root=self.root).repo, updater.DEFAULT_REPO
            )
        u = self.updater()
        with unittest.mock.patch.dict(os.environ, {"DECKWALL_UPDATE_REPO": "evil/x"}):
            u.check()  # read once at startup: a later change has no effect
        self.assertEqual(self.stub.hits[-1][0], "/repos/o/r/releases?per_page=30")

    def test_download_urls_are_pinned_to_the_repo_and_tag(self):
        ok = lambda url, repo="o/r", tag="v1.1.0", base=updater.API_BASE: (
            updater.asset_allowed(url, repo, tag, base)
        )
        good = "https://github.com/o/r/releases/download/v1.1.0/deckwall-1.1.0.tar.gz"
        self.assertTrue(ok(good))
        self.assertTrue(ok(good.replace("o/r", "O/R")))  # case-insensitive
        for url in (
            "https://github.com/attacker/x/releases/download/v1.1.0/a.tar.gz",
            "https://github.com/o/r/releases/download/v9.9.9/a.tar.gz",  # other tag
            "https://github.com/o/r/releases/download/v1.1.0/../../../x/y/a.tar.gz",
            "https://github.com/o/r/releases/download/v1.1.0/%2e%2e/a.tar.gz",
            "https://github.com/o/r/releases/download/v1.1.0/a.tar.gz?x=1",
            "https://github.com/o/r/releases/download/v1.1.0/sub/a.tar.gz",
            "https://GITHUB.COM:8443/o/r/releases/download/v1.1.0/a.tar.gz",
            "https://github.com:443@evil.example/o/r/releases/download/v1.1.0/a",
            "http://github.com/o/r/releases/download/v1.1.0/a.tar.gz",
            "https://objects.githubusercontent.com/o/r/releases/download/v1.1.0/a",
            "https://evil.example/o/r/releases/download/v1.1.0/a.tar.gz",
            self.stub.asset_url("1.1.0", "a.tar.gz"),  # local, without an override
            None,
        ):
            self.assertFalse(ok(url), url)
        # With an overridden API base (machine-local env), its own origin serves.
        self.assertTrue(
            ok(self.stub.asset_url("1.1.0", "a.tar.gz"), base=self.stub.url)
        )
        self.assertFalse(
            ok(self.stub.asset_url("1.1.0", "a.tar.gz", repo="x/y"), base=self.stub.url)
        )

    def test_cdn_hosts_are_redirect_targets_only(self):
        r = lambda url, base=updater.API_BASE: updater.redirect_allowed(url, base)
        for url in (
            "https://objects.githubusercontent.com/x",
            "https://release-assets.githubusercontent.com/x?sig=1",
            "https://codeload.github.com/o/r/legacy.tar.gz/v1",
            "https://objects.githubusercontent.com:443/x",
        ):
            self.assertTrue(r(url), url)
        for url in (
            "https://github.com/attacker/x/releases/download/v1/a",
            "https://objects.githubusercontent.com:8443/x",
            "http://objects.githubusercontent.com/x",
            "https://evil.example/x",
            "https://u:p@objects.githubusercontent.com/x",
        ):
            self.assertFalse(r(url), url)
        self.assertFalse(
            updater.asset_allowed(
                "https://objects.githubusercontent.com/x", "o/r", "v1", updater.API_BASE
            )
        )

    def test_an_asset_off_the_repo_is_refused(self):
        rel = self.publish()
        for bad in (
            "https://evil.example.invalid/x.tar.gz",
            "https://github.com/attacker/x/releases/download/v1.1.0/deckwall-1.1.0.tar.gz",
        ):
            rel["assets"][0]["browser_download_url"] = bad
            self.stub.set_releases([rel])
            u = self.updater()
            u.check()
            with self.assertRaisesRegex(UpdateError, "not the release's own download"):
                u.apply()
            self.assertEqual(updater.read_version(self.root), "1.0.0")
            self.assertIsNone(u.busy)

    def test_apply_refetches_the_release_and_ignores_persisted_urls(self):
        self.publish()
        u = self.updater()
        u.check()
        u.state["latest"][
            "asset"
        ] = "https://github.com/attacker/x/releases/download/v1.1.0/a.tar.gz"
        u.state["latest"]["sha256_url"] = "https://evil.example/a.sha256"
        u._save()
        u = self.updater()  # a fresh start reads the tampered state.json
        u.apply()
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        self.assertIn(
            "/repos/o/r/releases/tags/v1.1.0", [p for p, _h in self.stub.hits]
        )
        self.assertFalse(
            any("attacker" in p or "evil" in p for p, _h in self.stub.hits)
        )

    def test_a_redirect_off_the_allowed_hosts_is_refused(self):
        self.publish()
        self.stub.routes[
            self.stub.path_of(self.stub.asset_url("1.1.0", "deckwall-1.1.0.tar.gz"))
        ] = (
            302,
            {"Location": "https://evil.example.invalid/x.tar.gz"},
            b"",
        )
        u = self.updater()
        u.check()
        with self.assertRaisesRegex(UpdateError, "refused a redirect to evil"):
            u.apply()
        self.assertEqual(updater.read_version(self.root), "1.0.0")

    def test_no_apply_while_a_trial_is_active(self):
        self.publish()
        make_code(self.root + ".prev", "0.9.0")  # the known-good copy
        bootguard.write_json(
            self.root + ".trial.json",
            {"version": "1.0.0", "from": "0.9.0", "starts": 1, "applied_at": 1},
        )
        u = self.updater()
        st = u.check()
        self.assertEqual(st["state"], "trial")
        self.assertFalse(u.should_apply())
        with self.assertRaisesRegex(UpdateError, "on trial"):
            u.apply(manual=True)
        self.assertEqual(updater.read_version(self.root + ".prev"), "0.9.0")
        self.assertEqual(updater.read_version(self.root), "1.0.0")

    def test_first_check_waits_until_healthy(self):
        self.publish()
        u = self.updater(mode="notify")
        order = []
        u.mark_healthy = lambda: order.append("healthy")
        u.check = lambda manual=False: order.append("check")

        async def go():
            loop = asyncio.get_running_loop()
            run = lambda fn: loop.run_in_executor(None, fn)
            task = loop.create_task(u.run(run, first_after=0, healthy_after=0.3))
            while "check" not in order:
                await asyncio.sleep(0.02)
            task.cancel()

        asyncio.run(asyncio.wait_for(go(), 10))
        self.assertEqual(order[:2], ["healthy", "check"])

    def test_trial_is_written_before_the_swap_and_removed_if_it_fails(self):
        self.publish()
        u = self.updater()
        u.check()
        seen = []

        def failing_swap(root, staging):
            seen.append(os.path.exists(root + ".trial.json"))
            raise OSError(28, "No space left on device")

        with unittest.mock.patch.object(updater, "swap", failing_swap):
            with self.assertRaises(UpdateError):
                u.apply()
        self.assertEqual(seen, [True])
        self.assertFalse(os.path.exists(self.root + ".trial.json"))
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        self.assertIsNone(u.busy)

    def test_auto_never_installs_the_unverified_tag_tarball(self):
        self.publish(asset=False)
        u = self.updater()
        st = u.check()
        self.assertFalse(u.should_apply())
        self.assertIn("no checksummed asset", st["reason"])
        with self.assertRaisesRegex(UpdateError, "no checksummed asset"):
            u.apply()  # auto (not manual)
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        st = u.apply(manual=True)  # an explicit Update now
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        self.assertIn("UNVERIFIED", u.state["note"])

    def test_check_is_non_blocking_and_manual_checks_are_rate_limited(self):
        self.publish()
        u = self.updater()
        n = lambda: len(
            [p for p, _h in self.stub.hits if p.startswith("/repos/o/r/releases?")]
        )
        u.check(manual=True)
        u.check(manual=True)  # within 30 s: the current status, no request
        self.assertEqual(n(), 1)
        u._lock.acquire()
        try:
            st = u.check()  # busy elsewhere: answer at once, no request
        finally:
            u._lock.release()
        self.assertEqual((n(), st["latest"]), (1, "1.1.0"))

    def test_a_corrupt_download_clears_busy(self):
        self.publish()
        data = b"\x1f\x8b" + b"garbage" * 50
        path = self.stub.path_of(self.stub.asset_url("1.1.0", "deckwall-1.1.0.tar.gz"))
        self.stub.routes[path] = (200, {}, data)
        sha = self.stub.path_of(
            self.stub.asset_url("1.1.0", "deckwall-1.1.0.tar.gz.sha256")
        )
        self.stub.routes[sha] = (200, {}, hashlib.sha256(data).hexdigest().encode())
        u = self.updater()
        u.check()
        with self.assertRaises(UpdateError):
            u.apply()
        self.assertIsNone(u.busy)
        self.assertEqual(u.status()["state"], "error")

    def test_an_unexpected_error_clears_busy(self):
        self.publish()
        u = self.updater()
        u.check()

        def boom(*a, **k):
            raise RuntimeError("unexpected")

        with unittest.mock.patch.object(updater, "stage", boom):
            with self.assertRaisesRegex(UpdateError, "install failed"):
                u.apply()
        self.assertIsNone(u.busy)
        self.assertEqual(u.status()["state"], "error")

    def test_status_has_no_filesystem_paths(self):
        u = self.updater()
        with unittest.mock.patch.object(updater.os, "access", lambda *a: False):
            st = u.status()
        self.assertEqual(st["blocked_code"], "not-writable")
        self.assertNotIn(self.tmp, json.dumps(st))
        self.publish()
        u.check()
        broken = os.path.join(self.tmp, "src-broken")
        make_code(broken, "1.1.0", extra={"app/lazy.py": "def (:\n"})
        self.stub.release("1.1.0", tarball_of(broken, "deckwall-1.1.0"))
        with self.assertRaises(UpdateError):
            u.apply()
        self.assertNotIn(self.tmp, json.dumps(u.status()))

    def test_up_to_date_and_no_releases(self):
        u = self.updater()
        self.stub.set_releases([])
        st = u.check()
        self.assertEqual(st["state"], "up-to-date")
        self.assertIn("no releases", st["reason"])
        self.publish("1.0.0")
        self.assertEqual(u.check()["state"], "up-to-date")

    def test_prerelease_setting(self):
        self.publish("1.1.0-rc.1", prerelease=True)
        self.assertFalse(self.updater().check()["available"])
        self.assertEqual(self.updater(prerelease=True).check()["latest"], "1.1.0-rc.1")

    def test_failures_are_reported_not_raised(self):
        u = self.updater(repo="o/missing")
        st = u.check()
        self.assertEqual(st["state"], "error")
        self.assertIn("HTTP 404", st["reason"])
        self.assertIsNotNone(st["last_check"])  # retried at the next interval

    def test_rate_limit_backs_off(self):
        reset = int(time.time()) + 1800
        self.stub.routes["/repos/o/r/releases?per_page=30"] = (
            403,
            {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(reset)},
            b"{}",
        )
        u = self.updater()
        st = u.check()
        self.assertIn("rate limit", st["reason"])
        self.assertGreaterEqual(u.due(), 1700)

    def test_etag_is_sent_and_304_reuses_the_list(self):
        self.stub.etag = '"abc"'
        self.publish()
        u = self.updater()
        u.check()
        st = u.check()
        self.assertEqual(self.stub.hits[-1][1].get("If-None-Match"), '"abc"')
        self.assertEqual(st["latest"], "1.1.0")

    def test_apply_swaps_writes_trial_and_keeps_data(self):
        self.publish()
        with open(os.path.join(self.data, "keep.txt"), "w") as f:
            f.write("mine")
        u = self.updater()
        u.check()
        st = u.apply()
        self.assertEqual(st["state"], "restarting")
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        self.assertEqual(updater.read_version(self.root + ".prev"), "1.0.0")
        trial = bootguard.read_json(self.root + ".trial.json")
        self.assertEqual(
            (trial["version"], trial["from"], trial["starts"]), ("1.1.0", "1.0.0", 0)
        )
        self.assertFalse(os.path.exists(self.root + ".new"))
        self.assertFalse(os.path.exists(self.root + updater.DOWNLOAD))
        with open(os.path.join(self.data, "keep.txt")) as f:
            self.assertEqual(f.read(), "mine")

    def test_apply_verifies_the_checksum(self):
        self.publish(sha="00" * 32)
        u = self.updater()
        u.check()
        with self.assertRaisesRegex(UpdateError, "checksum mismatch"):
            u.apply()
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        self.assertFalse(os.path.exists(self.root + ".prev"))
        self.assertEqual(u.status()["state"], "error")

    def test_apply_refuses_a_git_checkout(self):
        self.publish()
        os.makedirs(os.path.join(self.root, ".git"))
        u = self.updater()
        st = u.check()
        self.assertFalse(st["can_apply"])
        self.assertIn("git checkout", st["reason"])
        self.assertFalse(u.should_apply())
        with self.assertRaisesRegex(UpdateError, "git checkout"):
            u.apply()

    def test_apply_needs_something_newer(self):
        self.publish("1.0.0")
        u = self.updater()
        u.check()
        with self.assertRaisesRegex(UpdateError, "up to date"):
            u.apply()

    def test_modes(self):
        self.publish()
        u = self.updater(mode="notify")
        u.check()
        self.assertFalse(u.should_apply())
        self.assertIn("notify", u.status()["reason"])
        self.assertIsNone(self.updater(mode="off").due())
        self.assertTrue(self.updater().should_apply())

    def test_a_rolled_back_version_is_not_retried(self):
        self.publish()
        bootguard.write_json(
            self.root + ".rollback.json",
            {"version": "1.1.0", "to": "1.0.0", "reason": "crash loop", "at": 1},
        )
        u = self.updater()
        st = u.check()
        self.assertEqual(st["state"], "rolled-back")
        self.assertEqual(st["reason"], "crash loop")
        self.assertFalse(u.should_apply())
        self.publish("1.2.0")
        self.assertTrue(u.check() and u.should_apply())

    def test_background_loop_checks_applies_and_exits_75(self):
        self.publish()
        u = self.updater()

        async def go():
            loop = asyncio.get_running_loop()
            run = lambda fn: loop.run_in_executor(None, fn)
            await asyncio.wait_for(u.run(run, first_after=0, healthy_after=0), 30)

        asyncio.run(go())
        self.assertEqual(self.exits, [updater.EXIT_UPDATED])
        self.assertEqual(updater.read_version(self.root), "1.1.0")

    def test_background_loop_applies_a_release_found_by_a_manual_check(self):
        # A manual "Check now" records the newer release and resets the schedule
        # (due() is ~every away). Auto mode must still install it promptly, not at
        # the next scheduled check: found live on 2026-12-09, when the nodes checked a
        # minute before v0.4.0 was published, then a manual check found it.
        self.publish()
        u = self.updater()
        self.assertTrue(u.check()["available"])
        self.assertGreater(u.due(), 60)

        async def go():
            loop = asyncio.get_running_loop()
            run = lambda fn: loop.run_in_executor(None, fn)
            await asyncio.wait_for(u.run(run, first_after=0, healthy_after=0), 10)

        asyncio.run(go())
        self.assertEqual(self.exits, [updater.EXIT_UPDATED])
        self.assertEqual(updater.read_version(self.root), "1.1.0")

    def test_a_failed_auto_install_is_not_retried_until_a_newer_check(self):
        # Installing whenever a release is known must not turn a failing install into a
        # 30 s download loop: after a failed auto install, wait for the next check.
        self.publish(sha="0" * 64)  # checksum mismatch: the install fails
        u = self.updater()
        u.check()
        self.assertTrue(u.auto_apply_due())
        with self.assertRaises(UpdateError):
            u.auto_apply()
        self.assertFalse(u.auto_apply_due())  # same release, same check: wait
        u.state["last_check"] = (u.state.get("last_check") or 0) + 1  # a newer check
        self.assertTrue(u.auto_apply_due())

    def test_real_github_cdn_redirects_are_allowed(self):
        # GitHub's asset redirect is a signed URL whose query has %-escapes; the strict
        # no-%% rule refused every real download (found live, v0.4.0, 2026-12-09).
        real = (
            "https://release-assets.githubusercontent.com/github-production-release-asset/"
            "1489218606/4a6617cb-1062-4c2d-af81-71cb2067e718?sp=r&sv=2018-11-09&sr=b"
            "&spr=https&se=2026-12-09T07%3A00%3A00Z&rscd=attachment%3B+filename%3D"
            "deckwall-0.4.0.tar.gz&rsct=application%2Foctet-stream&sig=abc%2Bdef%3D"
        )
        self.assertTrue(updater.redirect_allowed(real))
        for bad in (
            "https://release-assets.githubusercontent.com%2e.evil.example/x?a=%3B",
            "https://user@release-assets.githubusercontent.com/x?a=%3B",
            "https://release-assets.githubusercontent.com/x?a=%3B#frag",
            "http://release-assets.githubusercontent.com/x?a=%3B",
            "https://release-assets.githubusercontent.com:8443/x?a=%3B",
            "https://evil.example/x?h=release-assets.githubusercontent.com",
            "https://release-assets.githubusercontent.com/x y?a=1",
        ):
            self.assertFalse(updater.redirect_allowed(bad), bad)


# --------------------------------------------------------------------- rollback


class TestBootGuard(Tmp):
    def setUp(self):
        super().setUp()
        make_code(self.root, "1.1.0")
        make_code(self.root + ".prev", "1.0.0")

    def trial(self, **kw):
        t = {"version": "1.1.0", "from": "1.0.0", "starts": 0, "applied_at": 1}
        t.update(kw)
        bootguard.write_json(self.root + ".trial.json", t)

    def test_no_trial(self):
        self.assertIsNone(bootguard.check(self.root, "1.1.0"))

    def test_first_start_counts_second_rolls_back(self):
        self.trial()
        self.assertEqual(bootguard.check(self.root, "1.1.0", now=10), "counted")
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        # The server died before HEALTHY_AFTER (the trial file is still there).
        self.assertEqual(bootguard.check(self.root, "1.1.0", now=20), "rolled-back")
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        self.assertFalse(os.path.exists(self.root + ".prev"))
        self.assertFalse(os.path.exists(self.root + ".failed"))
        self.assertFalse(os.path.exists(self.root + ".trial.json"))
        rb = bootguard.read_json(self.root + ".rollback.json")
        self.assertEqual(
            (rb["version"], rb["to"], rb["rolled_back"]), ("1.1.0", "1.0.0", True)
        )
        self.assertIn("crash loop", rb["reason"])
        # The restored code starts normally.
        self.assertIsNone(bootguard.check(self.root, "1.0.0"))

    def test_healthy_ends_the_trial(self):
        self.trial()
        bootguard.check(self.root, "1.1.0")
        u = Updater(self.data, self.settings(), root=self.root, version="1.1.0")
        self.assertEqual(u.status()["state"], "trial")
        u.mark_healthy()
        self.assertFalse(os.path.exists(self.root + ".trial.json"))
        self.assertIsNone(
            bootguard.check(self.root, "1.1.0")
        )  # later restarts are fine

    def test_clean_stop_does_not_count(self):
        self.trial()
        bootguard.check(self.root, "1.1.0")
        bootguard.on_clean_stop(self.root, "1.1.0")
        self.assertEqual(bootguard.check(self.root, "1.1.0"), "counted")

    def test_stale_trial_is_dropped(self):
        self.trial(version="0.9.0")  # a deploy replaced the code since
        self.assertEqual(bootguard.check(self.root, "1.1.0"), "stale")
        self.assertFalse(os.path.exists(self.root + ".trial.json"))

    def test_a_stuck_failed_dir_does_not_block_rollback(self):
        self.trial(starts=1)
        make_code(self.root + ".failed", "0.0.1")  # left over, can't be removed
        with unittest.mock.patch.object(
            bootguard.shutil, "rmtree", lambda *a, **k: None
        ):
            self.assertEqual(bootguard.check(self.root, "1.1.0"), "rolled-back")
        self.assertEqual(updater.read_version(self.root), "1.0.0")

    def test_rollback_crash_between_renames_is_recoverable(self):
        self.trial(starts=1)
        real_rename = os.rename

        def dying_rename(a, b):
            if a == self.root + ".prev":
                raise SystemExit("power cut")
            real_rename(a, b)

        with unittest.mock.patch.object(bootguard.os, "rename", dying_rename):
            with self.assertRaises(SystemExit):
                bootguard.check(self.root, "1.1.0")
        self.assertFalse(os.path.exists(self.root))
        subprocess.run(
            [
                "sh",
                "-c",
                '[ -d "$1" ] || { [ -d "$1.prev" ] && mv "$1.prev" "$1"; }',
                "sh",
                self.root,
            ],
            check=True,
        )
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        # The trial file is for 1.1.0, so the restored 1.0.0 drops it and starts.
        self.assertEqual(bootguard.check(self.root, "1.0.0"), "stale")

    def test_no_prev(self):
        shutil.rmtree(self.root + ".prev")
        self.trial(starts=1)
        self.assertEqual(bootguard.check(self.root, "1.1.0"), "no-prev")
        self.assertEqual(updater.read_version(self.root), "1.1.0")
        self.assertFalse(os.path.exists(self.root + ".trial.json"))

    def test_crash_loop_end_to_end(self):
        """Real processes: the new code crashes at startup, the supervisor re-runs the
        same command, and the second start rolls back and re-executes the old code."""
        guard = "import sys\n" "from app import bootguard\n" "bootguard.at_start()\n"
        make_code(self.root, "1.1.0", main_body=guard + "print('new'); sys.exit(1)\n")
        make_code(
            self.root + ".prev",
            "1.0.0",
            main_body=guard + "print('old'); sys.exit(0)\n",
        )
        self.trial()
        env = dict(os.environ, PYTHONPATH=self.root)

        def start():
            return subprocess.run(
                [sys.executable, "-m", "app", "serve", "--data", self.data],
                cwd=self.tmp,
                env=env,
                capture_output=True,
                text=True,
                timeout=30,
            )

        first = start()
        self.assertEqual((first.returncode, first.stdout.strip()), (1, "new"))
        second = start()
        self.assertEqual(
            (second.returncode, second.stdout.strip()), (0, "old"), second.stderr
        )
        self.assertIn("rolled back", second.stderr)
        self.assertEqual(updater.read_version(self.root), "1.0.0")
        self.assertIn(
            "crash loop", bootguard.read_json(self.root + ".rollback.json")["reason"]
        )


# --------------------------------------------------------------------- plugins


class TestPluginRefresh(Tmp):
    def code(self, root, version, plugins):
        make_code(root, version)
        for rel, text in plugins.items():
            path = os.path.join(root, "examples", rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write(text)

    def test_refresh_only_unmodified_copies(self):
        prev, new = self.root + ".prev", self.root
        self.code(
            prev,
            "1.0.0",
            {
                "work/plugins/jira.py": "v1",
                "work/plugins/ado.py": "a1",
                "demo/plugins/hn.py": "h1",
            },
        )
        self.code(
            new,
            "1.1.0",
            {
                "work/plugins/jira.py": "v2",
                "work/plugins/ado.py": "a2",
                "demo/plugins/hn.py": "h1",
            },
        )
        pdir = os.path.join(self.data, "plugins")
        for name, text in (
            ("jira.py", "v1"),
            ("ado.py", "a1 + my change"),
            ("hn.py", "h1"),
            ("own.py", "x"),
        ):
            with open(os.path.join(pdir, name), "w") as f:
                f.write(text)
        manifest = os.path.join(self.data, "update", "plugins-shipped.json")
        refreshed = refresh_plugins(pdir, new, prev, manifest)
        self.assertEqual(refreshed, ["jira.py"])

        def read(n):
            with open(os.path.join(pdir, n)) as f:
                return f.read()

        self.assertEqual(
            [read(n) for n in ("jira.py", "ado.py", "hn.py", "own.py")],
            ["v2", "a1 + my change", "h1", "x"],
        )
        # The manifest remembers both versions' hashes, so a later update works even
        # without a .prev copy.
        m = bootguard.read_json(manifest)
        self.assertEqual(len(m["examples/work/plugins/jira.py"]), 2)
        newer = os.path.join(self.tmp, "newer")
        self.code(newer, "1.2.0", {"work/plugins/jira.py": "v3"})
        self.assertEqual(refresh_plugins(pdir, newer, None, manifest), ["jira.py"])
        self.assertEqual(read("jira.py"), "v3")

    def test_symlinked_plugins_are_skipped(self):
        prev, new = self.root + ".prev", self.root
        self.code(prev, "1.0.0", {"w/plugins/p.py": "v1"})
        self.code(new, "1.1.0", {"w/plugins/p.py": "v2"})
        target = os.path.join(self.tmp, "elsewhere.py")
        with open(target, "w") as f:
            f.write("v1")
        os.symlink(target, os.path.join(self.data, "plugins", "p.py"))
        manifest = os.path.join(self.data, "update", "plugins-shipped.json")
        self.assertEqual(
            refresh_plugins(os.path.join(self.data, "plugins"), new, prev, manifest), []
        )
        with open(target) as f:
            self.assertEqual(f.read(), "v1")

    def test_mark_healthy_refreshes_after_a_version_change(self):
        prev = self.root + ".prev"
        self.code(prev, "1.0.0", {"w/plugins/p.py": "old"})
        self.code(self.root, "1.1.0", {"w/plugins/p.py": "new"})
        with open(os.path.join(self.data, "plugins", "p.py"), "w") as f:
            f.write("old")
        os.makedirs(os.path.join(self.data, "update"))
        bootguard.write_json(
            os.path.join(self.data, "update", "state.json"), {"running": "1.0.0"}
        )
        u = Updater(self.data, self.settings(), root=self.root, version="1.1.0")
        u.mark_healthy()
        st = u.status()
        self.assertEqual(
            (st["updated_from"], st["plugins_refreshed"]), ("1.0.0", ["p.py"])
        )
        with open(os.path.join(self.data, "plugins", "p.py")) as f:
            self.assertEqual(f.read(), "new")


# --------------------------------------------------------------------- API


class TestUpdateAPI(unittest.TestCase):
    def setUp(self):
        from tests.server_helper import TestServer

        self.stub = Stub()
        self.addCleanup(self.stub.close)
        self.srv = TestServer(settings={"update": {"mode": "notify"}})
        self.addCleanup(self.srv.close)
        # Code-level overrides (what $DECKWALL_UPDATE_API/_REPO do at startup).
        self.srv.app.updater.api_base = self.stub.url
        self.srv.app.updater.repo = "o/r"

    def test_status_check_apply(self):
        src = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, src, True)
        make_code(src, "99.0.0")
        self.stub.release("99.0.0", tarball_of(src, "x"))
        status, _h, body = self.srv.request("GET", "/api/update")
        self.assertEqual(status, 200)
        self.assertEqual((body["version"], body["mode"]), (VERSION, "notify"))
        status, _h, body = self.srv.request("POST", "/api/update/check")
        self.assertEqual(
            (status, body["latest"], body["available"]), (200, "99.0.0", True)
        )
        # The test server runs from this repo's git checkout: apply is refused.
        self.assertFalse(body["can_apply"])
        status, _h, body = self.srv.request("POST", "/api/update/apply")
        self.assertEqual(status, 409)
        self.assertIn("git checkout", body["error"])
        self.assertEqual(self.srv.app.exit_code, 0)

    def test_settings_writes_cannot_change_the_repo(self):
        """update.repo is not a setting: a write that has it is stored like any unknown
        key, with an "unknown setting" warning, and ignored by the updater."""
        self.stub.set_releases([])
        for method in ("PATCH", "PUT"):
            status, _h, body = self.srv.request(
                method,
                "/api/config/settings",
                {"update": {"repo": "evil/x", "mode": "notify"}},
            )
            self.assertEqual(status, 200, body)
            self.assertIn("unknown setting 'update.repo'", body["warnings"])
            status, _h, st = self.srv.request("POST", "/api/update/check")
            self.assertEqual((status, st["repo"]), (200, "o/r"))
            self.assertEqual(self.stub.hits[-1][0], "/repos/o/r/releases?per_page=30")
        self.assertFalse(any("evil" in path for path, _h in self.stub.hits))
        status, _h, body = self.srv.request("GET", "/api/registry")
        self.assertNotIn("update.repo", json.dumps(body))

    def test_nodes_status_on_home_without_satellites(self):
        status, _h, body = self.srv.request("GET", "/api/update/nodes")
        self.assertEqual((status, body), (200, {"nodes": []}))
        status, _h, _b = self.srv.request("POST", "/api/update/nodes/nope/check")
        self.assertEqual(status, 404)

    def test_satellite_status_through_the_home_node(self):
        from tests.server_helper import TestServer

        sat = TestServer(role="satellite", settings={"update": {"mode": "off"}})
        self.addCleanup(sat.close)
        token = sat.app.generated_node_token
        status, _h, _b = self.srv.request(
            "POST", "/api/nodes/pair", {"name": "sat", "url": sat.url, "token": token}
        )
        self.assertEqual(status, 201)
        status, _h, body = self.srv.request("GET", "/api/update/nodes")
        self.assertEqual(status, 200)
        (node,) = body["nodes"]
        self.assertEqual(
            (node["node"], node["mode"], node["version"]), ("sat", "off", VERSION)
        )
        # A satellite's own update routes need its node token.
        status, _h, _b = sat.request("GET", "/api/update")
        self.assertEqual(status, 401)


def free_port():
    import socket

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def http_json(method, url, body=None):
    import urllib.error
    import urllib.request

    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        url, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())


@unittest.skipUnless(shutil.which("git"), "needs git (to list the repo's files)")
class TestRealServerUpdate(unittest.TestCase):
    """The real server from an installed copy: apply over HTTP -> exit 75 -> the
    supervisor (this test) starts the new code; a crash inside the trial window ->
    the next start rolls back to the previous copy."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="upd-real-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        files = subprocess.run(
            ["git", "ls-files", "-z", "-co", "--exclude-standard"],
            cwd=ROOT,
            capture_output=True,
            check=True,
        ).stdout.split(b"\0")
        self.root = os.path.join(self.tmp, "app-code")
        src = os.path.join(self.tmp, "release-src")
        for dest, version in ((self.root, "0.0.1"), (src, "0.0.2")):
            for rel in files:
                rel = rel.decode()
                if (
                    not rel
                    or rel.startswith("tests/")
                    or not os.path.isfile(os.path.join(ROOT, rel))
                ):
                    continue
                os.makedirs(os.path.dirname(os.path.join(dest, rel)), exist_ok=True)
                shutil.copy2(os.path.join(ROOT, rel), os.path.join(dest, rel))
            with open(os.path.join(dest, "app", "__init__.py"), "w") as f:
                f.write('VERSION = "%s"\n' % version)
        self.stub = Stub()
        self.addCleanup(self.stub.close)
        self.stub.release("0.0.2", tarball_of(src, "deckwall-0.0.2"))
        self.data = os.path.join(self.tmp, "data")
        os.makedirs(os.path.join(self.data, "config"))
        with open(os.path.join(self.data, "config", "settings.json"), "w") as f:
            json.dump(
                {
                    "update": {"mode": "notify"},
                    "discovery": {"enabled": False},
                },
                f,
            )
        self.port = free_port()
        self.url = "http://127.0.0.1:%d" % self.port
        self.procs = []
        self.addCleanup(self.stop_all)

    def stop_all(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
                p.wait(10)

    def start(self):
        env = dict(
            os.environ,
            PY=sys.executable,
            DECKWALL_UPDATE_API=self.stub.url,
            DECKWALL_UPDATE_REPO="o/r",
        )
        env.pop("PYTHONPATH", None)
        log = open(os.path.join(self.tmp, "server-%d.log" % len(self.procs)), "w")
        self.addCleanup(log.close)
        p = subprocess.Popen(
            [
                "bash",
                os.path.join(self.root, "bin", "deckwall"),
                "serve",
                "--data",
                self.data,
                "--port",
                str(self.port),
                "--host",
                "127.0.0.1",
            ],
            cwd=self.tmp,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        self.procs.append(p)
        deadline = time.time() + 30
        while time.time() < deadline:
            self.assertIsNone(p.poll(), "the server exited early")
            try:
                status, body = http_json("GET", self.url + "/api/health")
                if status == 200:
                    return p, body
            except OSError:
                pass
            time.sleep(0.2)
        self.fail("the server did not come up")

    def test_apply_restart_crash_rollback(self):
        p1, health = self.start()
        self.assertEqual(health["version"], "0.0.1")
        status, st = http_json("POST", self.url + "/api/update/check", {})
        self.assertEqual((status, st["latest"], st["can_apply"]), (200, "0.0.2", True))
        status, st = http_json("POST", self.url + "/api/update/apply", {})
        self.assertEqual((status, st["state"]), (202, "restarting"), st)
        self.assertEqual(p1.wait(30), updater.EXIT_UPDATED)
        self.assertEqual(updater.read_version(self.root), "0.0.2")

        p2, health = self.start()  # what systemd / the boot script would do
        self.assertEqual(health["version"], "0.0.2")
        self.assertEqual(bootguard.read_json(self.root + ".trial.json")["starts"], 1)
        status, st = http_json("GET", self.url + "/api/update")
        self.assertEqual(st["state"], "trial")
        p2.kill()  # a crash before HEALTHY_AFTER
        p2.wait(10)

        p3, health = self.start()
        self.assertEqual(health["version"], "0.0.1")  # rolled back, same command
        self.assertEqual(updater.read_version(self.root), "0.0.1")
        status, st = http_json("GET", self.url + "/api/update")
        self.assertEqual(
            (st["state"], st["rollback"]["version"]), ("rolled-back", "0.0.2")
        )
        p3.terminate()
        self.assertEqual(p3.wait(15), 0)


class TestUpdateCLI(unittest.TestCase):
    def test_status_and_check(self):
        from tests.test_cli import CliTestBase

        base = CliTestBase("setUp")
        base.settings = {"update": {"mode": "notify"}}
        base.setUp()
        self.addCleanup(base.doCleanups)
        stub = Stub()
        self.addCleanup(stub.close)
        base.srv.app.updater.api_base = stub.url
        base.srv.app.updater.repo = "o/r"
        stub.set_releases([])
        st = json.loads(base.cli("update", "status").stdout)
        self.assertEqual((st["version"], st["mode"]), (VERSION, "notify"))
        out = base.cli("update", "check").stdout
        self.assertIn("this node %s: up-to-date" % VERSION, out)
        proc = base.cli("update", "apply", ok=False)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("git checkout", proc.stderr)
        # `deckwall config set settings ...` can't reach the repo either: there's no
        # settings object kind (404), and the updater still asks o/r.
        proc = base.cli(
            "config", "set", "settings", "x", '{"update": {"repo": "evil/x"}}', ok=False
        )
        self.assertNotEqual(proc.returncode, 0)
        base.cli("update", "check")
        self.assertEqual(stub.hits[-1][0], "/repos/o/r/releases?per_page=30")
        self.assertFalse(any("evil" in path for path, _h in stub.hits))


if __name__ == "__main__":
    unittest.main()


class RateLimitedClockTest(unittest.TestCase):
    """The rate-limit message's time follows the clock setting (app/units.py)."""

    def setUp(self):
        from app import units

        self.units = units
        self.tz = os.environ.get("TZ")
        os.environ["TZ"] = "UTC"
        time.tzset()

    def tearDown(self):
        self.units.set_system(None)
        if self.tz is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = self.tz
        time.tzset()

    def test_message_follows_the_clock_setting(self):
        self.units.set_system(None)
        self.assertIn("after 22:13", str(updater.RateLimited(1700000000)))
        self.units.set_system({"clock": "12h"})
        self.assertIn("after 10:13 PM", str(updater.RateLimited(1700000000)))
        self.assertIn("after later", str(updater.RateLimited(0)))
