"""Tests for app.albums: album folders, photos, cached resizes, zip streaming, scans.

Real images are generated per run with ImageMagick into a temp dir (no committed
binaries). Tests that need a real resize skip when ImageMagick is absent.
"""

import io
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
import zipfile
from unittest import mock

from app import albums as albums_mod
from app.albums import (
    AlbumError,
    Albums,
    Exists,
    InvalidName,
    NotEmpty,
    NotFound,
)

TOOL = albums_mod.find_tool()


def magick_version():
    """(major, minor, patch) of the ImageMagick in use, or None."""
    if not TOOL:
        return None
    try:
        out = subprocess.run(
            [TOOL[0], "-version"], capture_output=True, text=True, timeout=10
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.search(r"ImageMagick (\d+)\.(\d+)\.(\d+)", out)
    return tuple(int(x) for x in m.groups()) if m else None


MAGIC = {
    "jpg": b"\xff\xd8\xff\xe0",
    "jpeg": b"\xff\xd8\xff\xe0",
    "png": b"\x89PNG\r\n\x1a\n",
    "gif": b"GIF89a",
    "webp": b"RIFF\x00\x00\x00\x00WEBP",
    "bmp": b"BM",
}


def fake(filename, tag=b""):
    """Bytes that pass the magic-number check for ``filename``'s extension."""
    return MAGIC[filename.rsplit(".", 1)[-1].lower().strip()] + tag


def svg_including(path):
    """An SVG document that embeds another local file via a file:// href."""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        'xmlns:xlink="http://www.w3.org/1999/xlink" width="400" height="300">'
        '<image xlink:href="file://%s" width="400" height="300"/></svg>' % path
    ).encode()


def magick_cmd(*args):
    """Run an ImageMagick command with whichever entry point is installed."""
    if TOOL is None:
        raise unittest.SkipTest("ImageMagick not installed")
    return subprocess.run(
        list(TOOL) + list(args), check=True, stdout=subprocess.PIPE
    ).stdout


def identify(path):
    """Return (width, height) of an image file."""
    if TOOL == ["magick"]:
        cmd = ["magick", "identify"]
    else:
        cmd = ["identify"]
    out = subprocess.run(
        cmd + ["-format", "%w %h", path], check=True, stdout=subprocess.PIPE
    ).stdout
    w, h = out.decode().split()
    return int(w), int(h)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="albums-test-")
        self.root = os.path.join(self.tmp, "albums")
        self.cache = os.path.join(self.tmp, "cache")
        self.settings = {"albums": {"screenMax": 1280, "thumbMax": 320, "quality": 85}}
        self.events = []
        self.a = Albums(
            self.root,
            self.cache,
            lambda: self.settings,
            lambda type, **data: self.events.append(dict(data, type=type)),
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def cache_files(self):
        return sorted(os.listdir(self.cache)) if os.path.isdir(self.cache) else []

    def wrapper_tool(self, fail=False, delay=0.0):
        """A fake ImageMagick that logs each argv line, then runs the real one."""
        log = os.path.join(self.tmp, "tool.log")
        script = os.path.join(self.tmp, "tool.sh")
        tail = "exit 1" if fail else 'exec %s "$@"' % " ".join(TOOL or ["false"])
        with open(script, "w") as f:
            f.write(
                "#!/bin/sh\nprintf '%%s\\n' \"$*\" >> '%s'\nsleep %s\n%s\n"
                % (log, delay, tail)
            )
        os.chmod(script, 0o755)
        self.a.tool = [script]
        return log

    def tool_calls(self, log):
        if not os.path.exists(log):
            return []
        with open(log) as f:
            return f.read().splitlines()

    def put(self, album, rel, data=b"x"):
        """Write a file straight into the album folder (like an SD-card copy)."""
        path = os.path.join(self.root, album, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return path


class TestAlbumCrud(Base):
    def test_list_albums_empty_when_root_missing(self):
        self.assertEqual(self.a.list_albums(), [])

    def test_create_and_list(self):
        self.a.create("photos")
        self.a.create("Trip 2026")
        self.put("photos", "a.jpg")
        self.put("photos", "b.png")
        self.put("photos", "notes.txt")
        self.put("photos", "sub/c.jpg")
        got = self.a.list_albums()
        self.assertEqual([x["name"] for x in got], ["Trip 2026", "photos"])
        by = {x["name"]: x for x in got}
        self.assertEqual(by["photos"]["count"], 3)  # recursive, images only
        self.assertEqual(by["Trip 2026"]["count"], 0)
        self.assertIsInstance(by["photos"]["mtime"], float)

    def test_hidden_dirs_and_files_ignored(self):
        self.a.create("photos")
        os.makedirs(os.path.join(self.root, ".cache"))
        self.put("photos", ".hidden.jpg")
        self.put("photos", ".thumbs/x.jpg")
        self.assertEqual([x["name"] for x in self.a.list_albums()], ["photos"])
        self.assertEqual(self.a.list_photos("photos", recursive=True), [])

    def test_create_existing_raises(self):
        self.a.create("photos")
        with self.assertRaises(Exists):
            self.a.create("photos")

    def test_rename(self):
        self.a.create("old")
        self.put("old", "a.jpg")
        self.a.rename("old", "new")
        self.assertEqual([x["name"] for x in self.a.list_albums()], ["new"])
        self.assertEqual([p["path"] for p in self.a.list_photos("new")], ["a.jpg"])

    def test_rename_errors(self):
        self.a.create("a")
        self.a.create("b")
        with self.assertRaises(NotFound):
            self.a.rename("missing", "c")
        with self.assertRaises(Exists):
            self.a.rename("a", "b")

    def test_delete_empty(self):
        self.a.create("a")
        self.a.delete("a")
        self.assertEqual(self.a.list_albums(), [])

    def test_delete_non_empty_requires_force(self):
        self.a.create("a")
        self.put("a", "x.jpg")
        with self.assertRaises(NotEmpty):
            self.a.delete("a")
        self.a.delete("a", force=True)
        self.assertEqual(self.a.list_albums(), [])

    def test_delete_missing(self):
        with self.assertRaises(NotFound):
            self.a.delete("nope")

    def test_errors_carry_http_status(self):
        self.assertEqual(InvalidName("x").status, 400)
        self.assertEqual(NotFound("x").status, 404)
        self.assertEqual(Exists("x").status, 409)
        self.assertEqual(NotEmpty("x").status, 409)
        self.assertTrue(issubclass(NotFound, AlbumError))


class TestPhotos(Base):
    def setUp(self):
        super().setUp()
        self.a.create("photos")

    def test_list_photos_flat_and_recursive(self):
        self.put("photos", "b.jpg")
        self.put("photos", "A.JPEG")
        self.put("photos", "readme.md")
        self.put("photos", "2025/c.webp")
        flat = self.a.list_photos("photos")
        self.assertEqual([p["path"] for p in flat], ["A.JPEG", "b.jpg"])
        rec = self.a.list_photos("photos", recursive=True)
        self.assertEqual([p["path"] for p in rec], ["2025/c.webp", "A.JPEG", "b.jpg"])
        p = rec[0]
        self.assertEqual(p["name"], "c.webp")
        self.assertEqual(p["size"], 1)
        self.assertIsInstance(p["mtime"], float)

    def test_list_photos_missing_album(self):
        with self.assertRaises(NotFound):
            self.a.list_photos("nope")

    def test_add_photo(self):
        rel = self.a.add_photo("photos", "beach.jpg", fake("x.jpg", b"data"))
        self.assertEqual(rel, "beach.jpg")
        with open(os.path.join(self.root, "photos", "beach.jpg"), "rb") as f:
            self.assertEqual(f.read(), fake("x.jpg", b"data"))
        # The upload went through a hidden temp file that is gone now.
        self.assertEqual(os.listdir(os.path.join(self.root, "photos")), ["beach.jpg"])

    def test_add_photo_dedupes(self):
        for i, want in enumerate(["a.jpg", "a (2).jpg", "a (3).jpg"]):
            got = self.a.add_photo("photos", "a.jpg", fake("a.jpg", b"%d" % i))
            self.assertEqual(got, want)
        with open(os.path.join(self.root, "photos", "a.jpg"), "rb") as f:
            self.assertEqual(f.read(), fake("a.jpg", b"0"))
        self.assertEqual(len(os.listdir(os.path.join(self.root, "photos"))), 3)

    def test_add_photo_when_os_has_no_link(self):
        # Android's Python (Termux) has no os.link at all; found on the K88.
        real = getattr(os, "link", None)
        if real is not None:
            del os.link
        try:
            self.assertEqual(
                self.a.add_photo("photos", "a.jpg", fake("a.jpg")), "a.jpg"
            )
            self.assertEqual(
                self.a.add_photo("photos", "a.jpg", fake("a.jpg")), "a (2).jpg"
            )
        finally:
            if real is not None:
                os.link = real

    def test_add_photo_without_hard_links(self):
        # e.g. a FAT-formatted SD card: os.link fails, rename is used instead.
        with mock.patch(
            "app.albums.os.link", side_effect=PermissionError("no"), create=True
        ):
            self.assertEqual(
                self.a.add_photo("photos", "a.jpg", fake("a.jpg")), "a.jpg"
            )
            self.assertEqual(
                self.a.add_photo("photos", "a.jpg", fake("a.jpg")), "a (2).jpg"
            )
        self.assertEqual(
            sorted(os.listdir(os.path.join(self.root, "photos"))),
            ["a (2).jpg", "a.jpg"],
        )

    def test_add_photo_checks_magic_number(self):
        ok = ["a.jpg", "b.JPEG", "c.png", "d.gif", "e.webp", "f.bmp"]
        for name in ok:
            with self.subTest(name=name):
                self.assertEqual(self.a.add_photo("photos", name, fake(name)), name)
        bad = {
            "svg.jpg": svg_including("/etc/passwd"),
            "png-as.jpg": fake("x.png"),
            "jpg-as.png": fake("x.jpg"),
            "empty.gif": b"",
            "riff.webp": b"RIFF\x00\x00\x00\x00WAVE",
        }
        for name, data in bad.items():
            with self.subTest(name=name), self.assertRaises(InvalidName):
                self.a.add_photo("photos", name, data)
        self.assertEqual(len(os.listdir(os.path.join(self.root, "photos"))), len(ok))

    def test_add_photo_sanitises_filename(self):
        cases = {
            "../../etc/evil.jpg": "evil.jpg",
            "C:\\Users\\me\\pic.png": "pic.png",
            "..hidden.jpg": "hidden.jpg",
            "we<i>rd:na*me?.jpg": "we_i_rd_na_me_.jpg",
            "tab\there.jpg": "tab_here.jpg",
            ".jpg": "photo.jpg",
            "trailing.jpg  ": "trailing.jpg",
            "space .png\t": "space.png",
            "bi\u202edi\u2066x\u200f.jpg": "bidix.jpg",
        }
        for given, want in cases.items():
            with self.subTest(given=given):
                self.assertEqual(self.a.add_photo("photos", given, fake(want)), want)
        for p in self.a.list_photos("photos"):
            self.assertTrue(
                os.path.isfile(os.path.join(self.root, "photos", p["path"]))
            )

    def test_add_photo_rejects_non_image(self):
        for bad in ["script.sh", "noext", "x.jpg.exe", "evil\u202egpj.exe"]:
            with self.subTest(bad=bad), self.assertRaises(InvalidName):
                self.a.add_photo("photos", bad, fake("x.jpg"))

    def test_add_photo_missing_album(self):
        with self.assertRaises(NotFound):
            self.a.add_photo("nope", "a.jpg", fake("a.jpg"))

    def test_delete_photo(self):
        self.put("photos", "sub/a.jpg")
        self.a.delete_photo("photos", "sub/a.jpg")
        self.assertEqual(self.a.list_photos("photos", recursive=True), [])
        with self.assertRaises(NotFound):
            self.a.delete_photo("photos", "sub/a.jpg")


class TestTraversal(Base):
    BAD_NAMES = [
        "",
        ".",
        "..",
        "../x",
        "a/b",
        "/abs",
        "a\x00b",
        ".hidden",
        "a\\b",
        "new\nline",
        "tab\tx",
        "del\x7f",
    ]
    BAD_RELS = [
        "",
        "../x.jpg",
        "a/../../x.jpg",
        "/etc/passwd",
        "a\x00.jpg",
        "a//b.jpg",
        "./a.jpg",
        ".cache/a.jpg",
        "a\\..\\b.jpg",
    ]

    def setUp(self):
        super().setUp()
        self.a.create("photos")
        self.put("photos", "ok.jpg")
        # A file outside the root that a traversal would reach.
        with open(os.path.join(self.tmp, "x.jpg"), "wb") as f:
            f.write(b"secret")

    def test_bad_album_names_rejected_everywhere(self):
        calls = [
            lambda n: self.a.create(n),
            lambda n: self.a.rename(n, "z"),
            lambda n: self.a.rename("photos", n),
            lambda n: self.a.delete(n, force=True),
            lambda n: self.a.list_photos(n),
            lambda n: self.a.add_photo(n, "a.jpg", fake("a.jpg")),
            lambda n: self.a.delete_photo(n, "ok.jpg"),
            lambda n: self.a.media_path(n, "ok.jpg", "orig"),
            lambda n: list(self.a.zip_iter(n)),
        ]
        for name in self.BAD_NAMES:
            for i, call in enumerate(calls):
                with self.subTest(name=name, call=i), self.assertRaises(InvalidName):
                    call(name)
        self.assertTrue(os.path.exists(os.path.join(self.tmp, "x.jpg")))

    def test_bad_rel_paths_rejected(self):
        for rel in self.BAD_RELS:
            with self.subTest(rel=rel):
                with self.assertRaises(InvalidName):
                    self.a.media_path("photos", rel, "orig")
                with self.assertRaises(InvalidName):
                    self.a.delete_photo("photos", rel)
        self.assertTrue(os.path.exists(os.path.join(self.tmp, "x.jpg")))


class TestSymlinks(Base):
    def setUp(self):
        super().setUp()
        self.a.create("photos")
        self.put("photos", "ok.jpg")
        self.outside = os.path.join(self.tmp, "outside")
        os.makedirs(self.outside)
        with open(os.path.join(self.outside, "secret.jpg"), "wb") as f:
            f.write(b"secret")

    def test_album_symlink_outside_root_refused(self):
        os.symlink(self.outside, os.path.join(self.root, "escape"))
        self.assertEqual([x["name"] for x in self.a.list_albums()], ["photos"])
        for call in [
            lambda: self.a.list_photos("escape"),
            lambda: self.a.media_path("escape", "secret.jpg", "orig"),
            lambda: self.a.delete_photo("escape", "secret.jpg"),
            lambda: self.a.add_photo("escape", "a.jpg", fake("a.jpg")),
            lambda: list(self.a.zip_iter("escape")),
            lambda: self.a.delete("escape", force=True),
            lambda: self.a.rename("escape", "other"),
        ]:
            with self.assertRaises(InvalidName):
                call()
        self.assertEqual(os.listdir(self.outside), ["secret.jpg"])

    def test_delete_symlinked_album_inside_root_refused(self):
        os.symlink(os.path.join(self.root, "photos"), os.path.join(self.root, "alias"))
        with self.assertRaises(InvalidName):
            self.a.delete("alias", force=True)
        self.assertTrue(os.path.isfile(os.path.join(self.root, "photos", "ok.jpg")))

    def test_photo_symlink_outside_root_skipped_and_refused(self):
        link = os.path.join(self.root, "photos", "leak.jpg")
        os.symlink(os.path.join(self.outside, "secret.jpg"), link)
        self.assertEqual(
            [p["path"] for p in self.a.list_photos("photos", recursive=True)],
            ["ok.jpg"],
        )
        self.assertEqual(self.a.list_albums()[0]["count"], 1)
        with self.assertRaises(InvalidName):
            self.a.media_path("photos", "leak.jpg", "orig")
        names = zipfile.ZipFile(
            io.BytesIO(b"".join(self.a.zip_iter("photos")))
        ).namelist()
        self.assertEqual(names, ["ok.jpg"])

    def test_photo_symlink_inside_root_allowed(self):
        self.a.create("other")
        os.symlink(
            os.path.join(self.root, "photos", "ok.jpg"),
            os.path.join(self.root, "other", "shared.jpg"),
        )
        self.assertEqual(
            [p["path"] for p in self.a.list_photos("other")], ["shared.jpg"]
        )


class TestMedia(Base):
    def setUp(self):
        super().setUp()
        self.a.create("photos")

    def test_orig_returns_original(self):
        path = self.put("photos", "a.jpg")
        self.assertEqual(self.a.media_path("photos", "a.jpg", "orig"), path)

    def test_missing_photo(self):
        with self.assertRaises(NotFound):
            self.a.media_path("photos", "nope.jpg", "screen")

    def test_bad_size(self):
        self.put("photos", "a.jpg")
        with self.assertRaises(InvalidName):
            self.a.media_path("photos", "a.jpg", "huge")

    def test_no_tool_returns_original(self):
        path = self.put("photos", "a.jpg", b"not really a jpeg")
        self.a.tool = None
        self.assertEqual(self.a.media_path("photos", "a.jpg", "screen"), path)

    def test_tool_failure_returns_original(self):
        if TOOL is None:
            self.skipTest("ImageMagick not installed")
        path = self.put("photos", "a.jpg", b"not really a jpeg")
        self.assertEqual(self.a.media_path("photos", "a.jpg", "screen"), path)
        self.assertEqual(self.cache_files(), [])  # no output, no temp files

    def test_failure_is_remembered_for_ten_minutes(self):
        path = self.put("photos", "a.jpg", b"broken")
        log = self.wrapper_tool(fail=True)
        self.assertEqual(self.a.media_path("photos", "a.jpg", "screen"), path)
        self.assertEqual(self.a.media_path("photos", "a.jpg", "screen"), path)
        self.assertEqual(len(self.tool_calls(log)), 1)
        # A different size is a different key and is tried on its own.
        self.a.media_path("photos", "a.jpg", "thumb")
        self.assertEqual(len(self.tool_calls(log)), 2)
        later = time.monotonic() + 601
        with mock.patch("app.albums.time.monotonic", return_value=later):
            self.a.media_path("photos", "a.jpg", "screen")
        self.assertEqual(len(self.tool_calls(log)), 3)
        self.assertEqual(self.cache_files(), [])


@unittest.skipIf(TOOL is None, "ImageMagick not installed")
class TestResize(Base):
    @classmethod
    def setUpClass(cls):
        cls.fixtures = tempfile.mkdtemp(prefix="albums-fixtures-")
        cls.big_jpg = os.path.join(cls.fixtures, "big.jpg")
        cls.small_jpg = os.path.join(cls.fixtures, "small.jpg")
        cls.png = os.path.join(cls.fixtures, "tall.png")
        magick_cmd("-size", "2000x1500", "plasma:", "-quality", "95", cls.big_jpg)
        magick_cmd("-size", "200x150", "plasma:", "-quality", "95", cls.small_jpg)
        magick_cmd("-size", "600x1600", "gradient:red-blue", cls.png)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.fixtures, ignore_errors=True)

    def add(self, src, rel):
        dst = os.path.join(self.root, "photos", rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy(src, dst)
        return dst

    def test_screen_resize_is_smaller(self):
        orig = self.add(self.big_jpg, "big.jpg")
        out = self.a.media_path("photos", "big.jpg", "screen")
        self.assertNotEqual(out, orig)
        self.assertTrue(out.startswith(self.cache + os.sep))
        self.assertLess(os.path.getsize(out), os.path.getsize(orig))
        self.assertEqual(identify(out), (1280, 960))
        self.assertEqual(identify(orig), (2000, 1500))  # original untouched

    def test_thumb_resize(self):
        self.add(self.big_jpg, "big.jpg")
        out = self.a.media_path("photos", "big.jpg", "thumb")
        self.assertEqual(identify(out), (320, 240))

    def test_png_portrait_bounded_by_height(self):
        self.add(self.png, "sub/tall.png")
        out = self.a.media_path("photos", "sub/tall.png", "screen")
        self.assertTrue(out.endswith(".png"))
        self.assertEqual(identify(out), (480, 1280))

    def test_never_enlarges(self):
        self.add(self.small_jpg, "small.jpg")
        out = self.a.media_path("photos", "small.jpg", "screen")
        self.assertEqual(identify(out), (200, 150))

    def test_cache_reused(self):
        self.add(self.big_jpg, "big.jpg")
        out1 = self.a.media_path("photos", "big.jpg", "screen")
        m1 = os.stat(out1).st_mtime_ns
        self.a.tool = ["false"]  # would fail if invoked again
        out2 = self.a.media_path("photos", "big.jpg", "screen")
        self.assertEqual(out1, out2)
        self.assertEqual(os.stat(out2).st_mtime_ns, m1)

    def test_cache_key_changes_with_settings_and_mtime(self):
        orig = self.add(self.big_jpg, "big.jpg")
        out1 = self.a.media_path("photos", "big.jpg", "screen")
        self.settings["albums"]["screenMax"] = 640
        out2 = self.a.media_path("photos", "big.jpg", "screen")
        self.assertNotEqual(out1, out2)
        self.assertEqual(identify(out2), (640, 480))
        st = os.stat(orig)
        os.utime(orig, ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
        out3 = self.a.media_path("photos", "big.jpg", "screen")
        self.assertNotEqual(out2, out3)

    def test_disguised_svg_is_not_rendered(self):
        # Copied onto the SD card directly, so add_photo's sniffing never saw it.
        path = self.put("photos", "x.jpg", svg_including(self.big_jpg))
        self.assertEqual(self.a.media_path("photos", "x.jpg", "screen"), path)
        self.assertEqual(self.cache_files(), [])

    def test_coder_prefix_and_reduced_decode_passed(self):
        self.add(self.big_jpg, "big.jpg")
        self.add(self.small_jpg, "small.jpg")
        self.add(self.png, "tall.png")
        log = self.wrapper_tool()
        self.a.media_path("photos", "big.jpg", "thumb")  # 2000x1500 >= 2*320
        self.a.media_path("photos", "big.jpg", "screen")  # 1500 < 2*1280
        self.a.media_path("photos", "small.jpg", "thumb")  # 150 < 2*320
        self.a.media_path("photos", "tall.png", "thumb")
        big_thumb, big_screen, small_thumb, png_call = self.tool_calls(log)
        src = os.path.join(self.root, "photos")
        self.assertIn("-define jpeg:size=640x640 jpeg:%s/big.jpg" % src, big_thumb)
        self.assertIn(" jpeg:%s/" % self.cache, big_thumb)
        self.assertNotIn("jpeg:size", big_screen)
        self.assertIn("jpeg:%s/big.jpg" % src, big_screen)
        self.assertNotIn("jpeg:size", small_thumb)
        self.assertIn("png:%s/tall.png" % src, png_call)
        self.assertNotIn("jpeg:size", png_call)

    def test_jpeg_size(self):
        self.assertEqual(albums_mod.jpeg_size(self.big_jpg), (2000, 1500))
        self.assertEqual(albums_mod.jpeg_size(self.png), None)
        exif = os.path.join(self.tmp, "exif.jpg")
        magick_cmd(
            self.small_jpg, "-set", "comment", "x" * 5000, "-orient", "RightTop", exif
        )
        self.assertEqual(albums_mod.jpeg_size(exif), (200, 150))

    def test_odd_filenames_resize(self):
        for name in ["a[1].jpg", "c[64x64].jpg", "p%d.jpg", "jpg:x.jpg"]:
            with self.subTest(name=name):
                orig = self.add(self.big_jpg, name)
                out = self.a.media_path("photos", name, "thumb")
                self.assertNotEqual(out, orig)
                self.assertEqual(identify(out), (320, 240))

    @unittest.skipIf(
        (magick_version() or (99,)) < (7, 1),
        "ImageMagick < 7.1 ignores %% escapes in output paths (resize falls back to the original)",
    )
    def test_percent_in_cache_dir(self):
        self.a.cache_dir = os.path.join(self.tmp, "c%dache")
        self.add(self.big_jpg, "big.jpg")
        out = self.a.media_path("photos", "big.jpg", "thumb")
        self.assertTrue(out.startswith(self.a.cache_dir + os.sep))
        self.assertEqual(identify(out), (320, 240))

    def test_bmp_copies_are_jpeg(self):
        bmp = os.path.join(self.tmp, "in.bmp")
        magick_cmd(self.big_jpg, bmp)
        self.add(bmp, "pic.bmp")
        out = self.a.media_path("photos", "pic.bmp", "screen")
        self.assertTrue(out.endswith(".jpg"))
        with open(out, "rb") as f:
            self.assertEqual(f.read(3), b"\xff\xd8\xff")
        self.assertEqual(identify(out), (1280, 960))

    def test_concurrent_requests_resize_once(self):
        self.add(self.big_jpg, "big.jpg")
        log = self.wrapper_tool(delay=0.3)
        results, errors = [], []

        def fetch():
            try:
                results.append(self.a.media_path("photos", "big.jpg", "screen"))
            except Exception as e:  # pragma: no cover - surfaced below
                errors.append(e)

        threads = [threading.Thread(target=fetch) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        self.assertEqual(errors, [])
        self.assertEqual(len(results), 6)
        self.assertEqual(len(set(results)), 1)
        self.assertEqual(len(self.tool_calls(log)), 1)
        self.assertEqual(identify(results[0]), (1280, 960))

    def test_at_most_two_resizes_at_once(self):
        names = ["p%d.jpg" % i for i in range(5)]
        for n in names:
            self.add(self.big_jpg, n)
        # Each run records its start and end; count the peak overlap afterwards.
        log = os.path.join(self.tmp, "spans.log")
        script = os.path.join(self.tmp, "span.sh")
        with open(script, "w") as f:
            f.write(
                "#!/bin/sh\necho \"+ $$\" >> '%s'\nsleep 0.2\n"
                "echo \"- $$\" >> '%s'\nexit 1\n" % (log, log)
            )
        os.chmod(script, 0o755)
        self.a.tool = [script]
        threads = [
            threading.Thread(target=self.a.media_path, args=("photos", n, "screen"))
            for n in names
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        live = peak = 0
        with open(log) as f:
            for line in f:
                live += 1 if line.startswith("+") else -1
                peak = max(peak, live)
        self.assertEqual(peak, 2)

    def test_missing_settings_fall_back_to_defaults(self):
        self.settings = {}
        self.add(self.big_jpg, "big.jpg")
        out = self.a.media_path("photos", "big.jpg", "screen")
        self.assertEqual(identify(out), (1280, 960))


class TestNegativeCache(Base):
    def test_failed_cache_is_capped_oldest_evicted(self):
        cap = albums_mod.MAX_FAILED
        self.assertEqual(cap, 1024)
        for i in range(cap + 50):
            self.a._mark_failed("k%d" % i)
        self.assertEqual(len(self.a._failed), cap)
        self.assertFalse(self.a._recently_failed("k0"))
        self.assertFalse(self.a._recently_failed("k49"))
        self.assertTrue(self.a._recently_failed("k50"))
        self.assertTrue(self.a._recently_failed("k%d" % (cap + 49)))

    def test_refailing_a_key_makes_it_newest(self):
        cap = albums_mod.MAX_FAILED
        for i in range(cap):
            self.a._mark_failed("k%d" % i)
        self.a._mark_failed("k0")  # re-fail: now the newest
        self.a._mark_failed("extra")
        self.assertTrue(self.a._recently_failed("k0"))
        self.assertFalse(self.a._recently_failed("k1"))
        self.assertEqual(len(self.a._failed), cap)

    def test_expired_entries_are_dropped(self):
        with mock.patch.object(albums_mod, "_NEGATIVE_TTL", -1):
            self.a._mark_failed("old")
        self.a._mark_failed("new")
        self.assertNotIn("old", self.a._failed)
        self.assertIn("new", self.a._failed)


class TestZip(Base):
    def test_zip_roundtrip_stored(self):
        self.a.create("photos")
        self.put("photos", "a.jpg", b"A" * 5000)
        self.put("photos", "sub/b.png", b"B" * 70000)
        self.put("photos", "notes.txt", b"skip me")
        chunks = list(self.a.zip_iter("photos"))
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(isinstance(c, bytes) for c in chunks))
        zf = zipfile.ZipFile(io.BytesIO(b"".join(chunks)))
        self.assertEqual(sorted(zf.namelist()), ["a.jpg", "sub/b.png"])
        self.assertEqual(zf.read("a.jpg"), b"A" * 5000)
        self.assertEqual(zf.read("sub/b.png"), b"B" * 70000)
        for info in zf.infolist():
            self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
        self.assertIsNone(zf.testzip())

    def test_zip_handles_epoch_mtime(self):
        self.a.create("photos")
        path = self.put("photos", "old.jpg", b"O" * 100)
        os.utime(path, (0, 0))  # before 1980: zip can't store it as-is
        zf = zipfile.ZipFile(io.BytesIO(b"".join(self.a.zip_iter("photos"))))
        self.assertEqual(zf.read("old.jpg"), b"O" * 100)
        self.assertEqual(zf.getinfo("old.jpg").date_time[0], 1980)

    def test_zip_skips_files_that_vanish(self):
        self.a.create("photos")
        self.put("photos", "a.jpg", b"A")
        gone = self.put("photos", "b.jpg", b"B")
        real_walk = self.a._walk

        def walk_then_delete(album_dir, recursive):
            entries = list(real_walk(album_dir, recursive))
            os.remove(gone)
            return iter(entries)

        self.a._walk = walk_then_delete
        zf = zipfile.ZipFile(io.BytesIO(b"".join(self.a.zip_iter("photos"))))
        self.assertEqual(zf.namelist(), ["a.jpg"])

    def test_zip_empty_album(self):
        self.a.create("empty")
        zf = zipfile.ZipFile(io.BytesIO(b"".join(self.a.zip_iter("empty"))))
        self.assertEqual(zf.namelist(), [])

    def test_zip_missing_album(self):
        with self.assertRaises(NotFound):
            list(self.a.zip_iter("nope"))


class TestScan(Base):
    def test_first_scan_is_baseline(self):
        self.a.create("photos")
        self.put("photos", "a.jpg")
        self.assertEqual(self.a.scan(), {"added": [], "removed": []})
        self.assertEqual(self.events, [])

    def test_scan_emits_added_and_removed(self):
        self.a.create("photos")
        self.put("photos", "a.jpg")
        self.put("photos", "gone.jpg")
        self.a.scan()
        self.put("photos", "sub/new.jpg")
        self.put("photos", "ignored.txt")
        os.remove(os.path.join(self.root, "photos", "gone.jpg"))
        self.a.create("other")
        self.put("other", "x.png")
        diff = self.a.scan()
        self.assertEqual(
            diff["added"],
            [
                {"album": "other", "path": "x.png"},
                {"album": "photos", "path": "sub/new.jpg"},
            ],
        )
        self.assertEqual(diff["removed"], [{"album": "photos", "path": "gone.jpg"}])
        self.assertEqual(
            self.events,
            [
                {"type": "album.added", "album": "other", "path": "x.png"},
                {"type": "album.added", "album": "photos", "path": "sub/new.jpg"},
                {"type": "album.removed", "album": "photos", "path": "gone.jpg"},
            ],
        )
        self.events.clear()
        self.assertEqual(self.a.scan(), {"added": [], "removed": []})
        self.assertEqual(self.events, [])

    def test_scan_sees_api_changes(self):
        self.a.create("photos")
        self.a.scan()
        self.a.add_photo("photos", "u.jpg", fake("u.jpg"))
        self.assertEqual(self.a.scan()["added"], [{"album": "photos", "path": "u.jpg"}])
        self.a.delete("photos", force=True)
        self.assertEqual(
            self.a.scan()["removed"], [{"album": "photos", "path": "u.jpg"}]
        )

    def test_emit_optional(self):
        a = Albums(self.root, self.cache, lambda: {}, None)
        a.create("p")
        a.scan()
        self.put("p", "a.jpg")
        self.assertEqual(len(a.scan()["added"]), 1)


if __name__ == "__main__":
    unittest.main()
