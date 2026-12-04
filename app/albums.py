"""Photo albums: one folder per album under a root directory.

Originals are never modified. Screen-size and thumbnail copies are generated with
ImageMagick (``magick``, or ``convert`` as a fallback) into a cache directory, keyed by
album/path, file mtime, size name and the resize settings. Without ImageMagick, or when
it fails, callers get the original file.

All album names and album-relative paths are validated lexically: no ``..``, no
absolute paths, no control characters, no backslashes, no empty or hidden
(dot-prefixed) components. Resolved paths must also stay inside the root, so symlinks
pointing outside it are refused (or skipped when listing). Hidden files and folders
are never listed, so the cache can live inside the root.

ImageMagick is always told the coder explicitly (``jpeg:/path``), derived from the
file extension, so a file whose content is something else (e.g. an SVG named
``x.jpg``, which could pull in other local files) fails to decode instead of being
rendered. Uploads are also checked against the declared type's magic number.

Every method is synchronous and may block on disk or a subprocess; async callers
should run them in an executor.
"""

import collections
import hashlib
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
import zipfile

from app.config import DEFAULT_SETTINGS

# extension -> ImageMagick coder (always passed explicitly; see module docstring)
CODERS = {
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".png": "png",
    ".gif": "gif",
    ".webp": "webp",
    ".bmp": "bmp",
}
PHOTO_EXTS = frozenset(CODERS)
SIZES = ("screen", "thumb", "orig")
_RESIZE_TIMEOUT = 120
_NEGATIVE_TTL = 600  # seconds a failed resize is remembered before retrying
MAX_FAILED = 1024  # failed resize keys remembered (oldest dropped first)
_ZIP_CHUNK = 256 * 1024
_UNSAFE_CHARS = re.compile(r'[\x00-\x1f\x7f/\\:*?"<>|]')
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
_BIDI_CHARS = re.compile("[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]")


class AlbumError(Exception):
    """Base error; ``status`` is the HTTP status the API should answer with."""

    status = 400


class InvalidName(AlbumError):
    status = 400


class NotFound(AlbumError):
    status = 404


class Exists(AlbumError):
    status = 409


class NotEmpty(AlbumError):
    status = 409


def find_tool():
    """Return the ImageMagick command prefix (``["magick"]``/``["convert"]``) or None."""
    for name in ("magick", "convert"):
        if shutil.which(name):
            return [name]
    return None


def is_photo(filename):
    return os.path.splitext(filename)[1].lower() in PHOTO_EXTS


def matches_magic(ext, data):
    """True when ``data`` starts with the magic number for photo extension ``ext``."""
    coder = CODERS.get(ext.lower())
    head = bytes(data[:12])
    if coder == "jpeg":
        return head[:3] == b"\xff\xd8\xff"
    if coder == "png":
        return head[:8] == b"\x89PNG\r\n\x1a\n"
    if coder == "gif":
        return head[:6] in (b"GIF87a", b"GIF89a")
    if coder == "webp":
        return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    if coder == "bmp":
        return head[:2] == b"BM"
    return False


def _check_segment(seg, what):
    if not isinstance(seg, str) or not seg:
        raise InvalidName("empty %s" % what)
    if _CONTROL_CHARS.search(seg) or "/" in seg or "\\" in seg:
        raise InvalidName("invalid character in %s: %r" % (what, seg))
    if seg.startswith("."):
        raise InvalidName("%s may not start with '.': %r" % (what, seg))
    if len(seg.encode("utf-8")) > 255:
        raise InvalidName("%s too long" % what)


def check_name(name):
    """Validate an album name (a single path component)."""
    _check_segment(name, "album name")
    return name


def check_rel(rel):
    """Validate an album-relative photo path (``/``-separated components)."""
    if not isinstance(rel, str) or not rel:
        raise InvalidName("empty path")
    if rel.startswith("/"):
        raise InvalidName("absolute path not allowed: %r" % rel)
    for seg in rel.split("/"):
        _check_segment(seg, "path component")
    return rel


def sanitize_filename(filename):
    """Reduce an uploaded filename to a safe basename with a photo extension."""
    base = re.split(r"[/\\]", filename or "")[-1]
    base = _BIDI_CHARS.sub("", base).rstrip()
    base = _UNSAFE_CHARS.sub("_", base)
    if "." in base:
        stem, ext = base.rsplit(".", 1)
        ext = "." + ext
    else:
        stem, ext = base, ""
    if ext.lower() not in PHOTO_EXTS:
        raise InvalidName("not a photo file type: %r" % filename)
    stem = stem.strip(" .")
    while len(stem.encode("utf-8")) > 200:
        stem = stem[:-1]
    return (stem or "photo") + ext


def jpeg_size(path):
    """Return (width, height) from a JPEG's SOF header, or None if unreadable."""
    try:
        with open(path, "rb") as f:
            if f.read(2) != b"\xff\xd8":
                return None
            while True:
                byte = f.read(1)
                while byte == b"\xff":  # fill bytes before a marker
                    byte = f.read(1)
                if not byte:
                    return None
                marker = byte[0]
                if marker in (0x01, 0xD8) or 0xD0 <= marker <= 0xD7:
                    continue  # standalone markers carry no length
                seg = f.read(2)
                if len(seg) < 2:
                    return None
                length = int.from_bytes(seg, "big")
                if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                    sof = f.read(5)
                    if len(sof) < 5:
                        return None
                    return int.from_bytes(sof[3:5], "big"), int.from_bytes(
                        sof[1:3], "big"
                    )
                if marker == 0xDA or length < 2:
                    return None
                f.seek(length - 2, 1)
    except OSError:
        return None


class _ChunkSink:
    """A write-only, unseekable file object that collects written bytes."""

    def __init__(self):
        self.parts = []

    def write(self, b):
        self.parts.append(bytes(b))
        return len(b)

    def flush(self):
        pass

    def drain(self):
        data = b"".join(self.parts)
        self.parts = []
        return data


class Albums:
    # Shared by every instance: at most two ImageMagick processes at once, and one
    # lock stripe per cache key so concurrent requests for a key resize it once.
    _resize_slots = threading.BoundedSemaphore(2)
    _key_locks = [threading.Lock() for _ in range(64)]

    def __init__(self, root, cache_dir, settings_getter, emit):
        self.root = root
        self.cache_dir = cache_dir
        self.settings_getter = settings_getter
        self.emit = emit
        self.tool = find_tool()
        self._last_scan = None
        self._scan_lock = threading.Lock()
        # cache key -> monotonic time until which we don't retry; oldest first
        self._failed = collections.OrderedDict()
        self._failed_lock = threading.Lock()

    # -- paths -----------------------------------------------------------------

    def _inside_root(self, path):
        root = os.path.realpath(self.root)
        return os.path.realpath(path).startswith(root + os.sep)

    def _album_dir(self, name, must_exist=True):
        path = os.path.join(self.root, check_name(name))
        if os.path.lexists(path) and not self._inside_root(path):
            raise InvalidName("album resolves outside the albums root: %r" % name)
        if must_exist and not os.path.isdir(path):
            raise NotFound("no such album: %r" % name)
        return path

    def _photo_path(self, name, rel):
        album = self._album_dir(name)
        path = os.path.join(album, *check_rel(rel).split("/"))
        if os.path.lexists(path) and not self._inside_root(path):
            raise InvalidName("photo resolves outside the albums root: %r" % rel)
        if not os.path.isfile(path):
            raise NotFound("no such photo: %r in %r" % (rel, name))
        return path

    def _walk(self, album_dir, recursive):
        """Yield (rel, abs_path, stat) for photos, skipping hidden entries."""
        for dirpath, dirnames, filenames in os.walk(album_dir):
            dirnames[:] = (
                sorted(d for d in dirnames if not d.startswith("."))
                if recursive
                else []
            )
            for fn in sorted(filenames):
                if fn.startswith(".") or not is_photo(fn):
                    continue
                path = os.path.join(dirpath, fn)
                if os.path.islink(path) and not self._inside_root(path):
                    continue
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                rel = os.path.relpath(path, album_dir).replace(os.sep, "/")
                yield rel, path, st

    # -- albums ----------------------------------------------------------------

    def list_albums(self):
        if not os.path.isdir(self.root):
            return []
        out = []
        for entry in sorted(os.scandir(self.root), key=lambda e: e.name):
            if entry.name.startswith(".") or not entry.is_dir():
                continue
            if not self._inside_root(entry.path):
                continue
            count = 0
            mtime = entry.stat().st_mtime
            for _rel, _path, st in self._walk(entry.path, recursive=True):
                count += 1
                mtime = max(mtime, st.st_mtime)
            out.append({"name": entry.name, "count": count, "mtime": float(mtime)})
        return out

    def create(self, name):
        path = self._album_dir(name, must_exist=False)
        os.makedirs(self.root, exist_ok=True)
        try:
            os.mkdir(path)
        except FileExistsError:
            raise Exists("album exists: %r" % name)

    def rename(self, old, new):
        src = self._album_dir(old)
        dst = self._album_dir(new, must_exist=False)
        if os.path.lexists(dst):
            raise Exists("album exists: %r" % new)
        os.rename(src, dst)

    def delete(self, name, force=False):
        path = self._album_dir(name)
        if os.path.islink(path):
            raise InvalidName("album is a symlink; remove it by hand: %r" % name)
        if os.listdir(path) and not force:
            raise NotEmpty("album not empty: %r" % name)
        shutil.rmtree(path)

    # -- photos ----------------------------------------------------------------

    def list_photos(self, name, recursive=False):
        album = self._album_dir(name)
        photos = [
            {
                "path": rel,
                "name": rel.rsplit("/", 1)[-1],
                "size": st.st_size,
                "mtime": float(st.st_mtime),
            }
            for rel, _path, st in self._walk(album, recursive)
        ]
        return sorted(photos, key=lambda p: p["path"])

    def add_photo(self, name, filename, data):
        album = self._album_dir(name)
        safe = sanitize_filename(filename)
        stem, ext = os.path.splitext(safe)
        if not matches_magic(ext, data):
            raise InvalidName("content is not a %s file: %r" % (ext, filename))
        tmp = os.path.join(album, ".upload-%s" % uuid.uuid4().hex)
        with open(tmp, "xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        try:
            candidate, n = safe, 1
            while True:
                dst = os.path.join(album, candidate)
                try:
                    os.link(tmp, dst)  # atomic, and fails if dst exists
                    break
                except FileExistsError:
                    pass
                except (OSError, AttributeError):
                    # No hard links: a FAT-formatted SD card raises OSError, and
                    # Android's Python (Termux) has no os.link at all
                    # (AttributeError). Rename instead.
                    if not os.path.lexists(dst):
                        os.rename(tmp, dst)
                        break
                n += 1
                candidate = "%s (%d)%s" % (stem, n, ext)
        finally:
            try:
                os.remove(tmp)
            except FileNotFoundError:
                pass
        return candidate

    def delete_photo(self, name, rel):
        os.remove(self._photo_path(name, rel))

    # -- media -----------------------------------------------------------------

    def _resize_settings(self):
        settings = self.settings_getter() or {}
        conf = dict(DEFAULT_SETTINGS["albums"])
        conf.update(
            {k: v for k, v in (settings.get("albums") or {}).items() if v is not None}
        )
        return conf

    def media_path(self, name, rel, size="screen"):
        """Path to serve for a photo at ``size`` (screen | thumb | orig)."""
        path = self._photo_path(name, rel)
        if size not in SIZES:
            raise InvalidName("unknown size: %r" % size)
        if size == "orig" or not self.tool:
            return path
        conf = self._resize_settings()
        maxpx = int(conf["screenMax"] if size == "screen" else conf["thumbMax"])
        quality = int(conf["quality"])
        st = os.stat(path)
        key = "%s/%s|%d|%s|%d|%d" % (name, rel, st.st_mtime_ns, size, maxpx, quality)
        ext = os.path.splitext(path)[1].lower()
        coder_in = CODERS[ext]
        # BMP copies would be huge; write them as JPEG.
        out_ext, coder_out = (".jpg", "jpeg") if coder_in == "bmp" else (ext, coder_in)
        digest = hashlib.sha1(key.encode("utf-8")).hexdigest()
        out = os.path.join(self.cache_dir, digest + out_ext)
        if os.path.isfile(out):
            return out
        if self._recently_failed(key):
            return path
        with self._key_locks[int(digest[:8], 16) % len(self._key_locks)]:
            if os.path.isfile(out):
                return out
            if self._recently_failed(key):
                return path
            if not self._resize(
                path, coder_in, out, out_ext, coder_out, maxpx, quality
            ):
                self._mark_failed(key)
                return path
        return out

    def _mark_failed(self, key):
        """Remember a failed resize: drop expired entries, then cap at MAX_FAILED."""
        now = time.monotonic()
        with self._failed_lock:
            for k in [k for k, until in self._failed.items() if until <= now]:
                del self._failed[k]
            self._failed.pop(key, None)  # re-inserted below as the newest
            self._failed[key] = now + _NEGATIVE_TTL
            while len(self._failed) > MAX_FAILED:
                self._failed.popitem(last=False)

    def _recently_failed(self, key):
        with self._failed_lock:
            until = self._failed.get(key)
        return until is not None and until > time.monotonic()

    def _resize(self, path, coder_in, out, out_ext, coder_out, maxpx, quality):
        """Run ImageMagick into a temp file, then move it to ``out``. True on success."""
        os.makedirs(self.cache_dir, exist_ok=True)
        tmp = os.path.join(self.cache_dir, ".tmp-%s%s" % (uuid.uuid4().hex, out_ext))
        cmd = list(self.tool)
        dims = jpeg_size(path) if coder_in == "jpeg" else None
        if dims and min(dims) >= 2 * maxpx:
            # Lets libjpeg decode at reduced scale: much faster on big photos. Only
            # when both sides exceed the hint: libjpeg-turbo scales UP (to 2x) to meet
            # a hint larger than the image, which would enlarge small photos.
            cmd += ["-define", "jpeg:size=%dx%d" % (2 * maxpx, 2 * maxpx)]
        cmd += [
            coder_in + ":" + path,
            "-auto-orient",
            "-resize",
            "%dx%d>" % (maxpx, maxpx),
            "-quality",
            str(quality),
            "-strip",
            # ImageMagick expands %d etc. in output names; %% is a literal %.
            coder_out + ":" + tmp.replace("%", "%%"),
        ]
        try:
            with self._resize_slots:
                subprocess.run(
                    cmd,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=_RESIZE_TIMEOUT,
                    check=True,
                )
            if not os.path.isfile(tmp) or os.path.getsize(tmp) == 0:
                raise OSError("resize produced no output")
            os.replace(tmp, out)
            return True
        except (OSError, subprocess.SubprocessError):
            try:
                os.remove(tmp)
            except OSError:
                pass
            return False

    # -- zip -------------------------------------------------------------------

    def zip_iter(self, name):
        """Yield a zip (stored, not deflated) of every photo in the album, recursively."""
        album = self._album_dir(name)
        return self._zip_gen(album)

    def _zip_gen(self, album):
        sink = _ChunkSink()
        with zipfile.ZipFile(sink, "w", zipfile.ZIP_STORED) as zf:
            for rel, path, _st in self._walk(album, recursive=True):
                try:
                    info = zipfile.ZipInfo.from_file(path, rel, strict_timestamps=False)
                    src = open(path, "rb")
                except OSError:
                    continue  # vanished since the walk
                info.compress_type = zipfile.ZIP_STORED
                with src, zf.open(info, "w") as dst:
                    while True:
                        buf = src.read(_ZIP_CHUNK)
                        if not buf:
                            break
                        dst.write(buf)
                        data = sink.drain()
                        if data:
                            yield data
                data = sink.drain()
                if data:
                    yield data
        data = sink.drain()
        if data:
            yield data

    # -- scan ------------------------------------------------------------------

    def _snapshot(self):
        snap = set()
        for album in self.list_albums():
            album_dir = os.path.join(self.root, album["name"])
            for rel, _path, _st in self._walk(album_dir, recursive=True):
                snap.add((album["name"], rel))
        return snap

    def scan(self):
        """Diff photos against the previous scan; emit album.added / album.removed.

        The first scan only records a baseline. Returns ``{"added", "removed"}`` as
        lists of ``{"album", "path"}`` sorted by album then path.
        """
        with self._scan_lock:
            snap = self._snapshot()
            prev, self._last_scan = self._last_scan, snap
        if prev is None:
            return {"added": [], "removed": []}
        added = [{"album": a, "path": p} for a, p in sorted(snap - prev)]
        removed = [{"album": a, "path": p} for a, p in sorted(prev - snap)]
        if self.emit:
            for ev in added:
                self.emit("album.added", **ev)
            for ev in removed:
                self.emit("album.removed", **ev)
        return {"added": added, "removed": removed}
