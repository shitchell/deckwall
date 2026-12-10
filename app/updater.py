"""Self-update from GitHub releases: check, download, verify, stage, swap, restart.

The code dir (``ROOT``, e.g. ``~/deckwall-app``, the dir holding ``app/`` and
``bin/``) is replaced as a whole; the data dir is never touched, except
``DATA/plugins/`` copies that are byte-identical to a shipped copy (see
``refresh_plugins``) and this module's own state in ``DATA/update/``.

- **Check**: ``GET {api}/repos/{repo}/releases`` (unauthenticated, ``User-Agent:
  deckwall/<version>``, ETag-cached), pick the highest semver release (drafts never;
  prereleases only with ``update.prerelease``), compare it with ``VERSION``.
- **Apply**: re-fetch the release from the API, download its ``.tar.gz`` asset and the
  same release's ``.sha256`` (both pinned to ``github.com/<repo>/releases/download/
  <tag>/``), verify, extract to ``ROOT.new``, sanity-check it (``bin/deckwall``, the
  version, ``compileall`` and ``python -m app --help`` with this interpreter), write the
  trial file, move ``ROOT`` to ``ROOT.prev`` and ``ROOT.new`` to ``ROOT``, and ask the
  server to exit with ``EXIT_UPDATED``. systemd's ``Restart=on-failure`` and the
  tablet's boot supervisor both restart it. No install while a trial is running. Only a
  manual "Update now" may fall back to the unverified tag tarball.
- **Rollback** after a crash loop happens at the next start, in ``app/bootguard.py``.
- **Refusals**: a git checkout (``ROOT/.git`` exists, file or dir) or a code dir whose
  parent isn't writable is never replaced; the status says why.

Blocking methods (``check``, ``apply``, ``mark_healthy``) belong in the executor.
"""

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import zlib
import time
import urllib.error
import urllib.parse
import urllib.request

from app import VERSION, bootguard, units
from app.config import parse_duration

log = logging.getLogger(__name__)

API_BASE = "https://api.github.com"
# The update source is pinned in code. Only the machine itself can change it, through
# the environment ($DECKWALL_UPDATE_REPO, $DECKWALL_UPDATE_API), read once at startup;
# no setting or API route can, since whoever picks the repo picks the code installed.
DEFAULT_REPO = "shitchell/deckwall"
# Downloads are pinned to the repo and tag, not just a host: the asset and its .sha256
# must start with https://github.com/<repo>/releases/download/<tag>/ (compared
# case-insensitively) and name one file; the tag tarball must be exactly
# https://api.github.com/repos/<repo>/tarball/<tag>. GitHub's CDN hosts are allowed
# only as redirect targets, https on port 443. With an overridden API base (a local
# mirror or the tests' stub), the same paths are pinned on that base's origin, and
# redirects may also stay on it.
DOWNLOAD_BASE = "https://github.com"
CDN_HOSTS = (
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "codeload.github.com",
)
EXIT_UPDATED = 75  # EX_TEMPFAIL: "restart me"; any non-zero restarts under systemd
MODES = ("auto", "notify", "off")
FIRST_CHECK_AFTER = 60.0  # seconds after start, and never before the healthy mark
MANUAL_CHECK_EVERY = 30.0  # seconds between manual checks (POST /api/update/check)
MAX_MEMBERS = 5000  # entries in a release tarball
MAX_EXTRACT_BYTES = 200 * 1024 * 1024  # total size of its files
MIN_EVERY = 600.0  # never poll GitHub more often than every 10 min
API_TIMEOUT = 20.0
DOWNLOAD_TIMEOUT = 120.0
MAX_API_BYTES = 2 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
SANITY_TIMEOUT = 60
MANIFEST_KEEP = 20  # shipped hashes remembered per plugin file
NEW = ".new"
DOWNLOAD = ".download.tar.gz"

_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_SEMVER_RE = re.compile(
    r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)
_VERSION_LINE_RE = re.compile(r"""^VERSION\s*=\s*["']([^"']+)["']""", re.M)
_SHA_RE = re.compile(r"\b([0-9a-fA-F]{64})\b")
_PAX_TYPES = (tarfile.XGLTYPE, tarfile.XHDTYPE)
_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")  # one asset file name
_TAG_RE = re.compile(r"^v?\d+\.\d+\.\d+[0-9A-Za-z.+-]*$")


class UpdateError(Exception):
    """A failed check or apply; the message is safe to show."""


# ---------------------------------------------------------------- versions


def parse_version(s):
    """``(major, minor, patch, pre)`` for ``X.Y.Z[-pre][+build]`` (a leading ``v`` is
    fine), with ``pre`` a tuple of identifiers (``()`` for a release); else None."""
    m = _SEMVER_RE.match(s.strip()) if isinstance(s, str) else None
    if not m:
        return None
    pre = tuple(m.group(4).split(".")) if m.group(4) else ()
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), pre


def version_key(s):
    """A sort key that orders versions by semver precedence (unparseable: None)."""
    v = parse_version(s)
    if v is None:
        return None
    major, minor, patch, pre = v
    if not pre:
        return (major, minor, patch, 1, ())
    ids = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre)
    return (major, minor, patch, 0, ids)


def compare(a, b):
    """-1, 0 or 1 as semver ``a`` is older than, equal to or newer than ``b``."""
    ka, kb = version_key(a), version_key(b)
    if ka is None or kb is None:
        raise ValueError("not a version: %r" % (a if ka is None else b,))
    return (ka > kb) - (ka < kb)


def is_newer(candidate, current):
    try:
        return compare(candidate, current) > 0
    except ValueError:
        return False


# ---------------------------------------------------------------- releases


def select_release(releases, prerelease=False):
    """The highest-versioned usable release in a GitHub ``/releases`` list, or None.
    Drafts and non-semver tags are skipped; prereleases (GitHub's flag, or a semver
    ``-pre`` part) only count when ``prerelease`` is true."""
    best, best_key = None, None
    for r in releases if isinstance(releases, list) else []:
        if not isinstance(r, dict) or r.get("draft"):
            continue
        tag = r.get("tag_name")
        v = parse_version(tag)
        if v is None:
            continue
        if not prerelease and (r.get("prerelease") or v[3]):
            continue
        key = version_key(tag)
        if best_key is None or key > best_key:
            best, best_key = r, key
    return best


def release_info(rel):
    """The fields of a GitHub release that the updater uses."""
    tag = rel.get("tag_name") or ""
    version = tag[1:] if tag.startswith("v") else tag
    assets = [a for a in rel.get("assets") or [] if isinstance(a, dict)]
    by_name = {a.get("name"): a for a in assets}
    tarball = None
    for a in assets:
        name = a.get("name") or ""
        if name.endswith(".tar.gz") and a.get("browser_download_url"):
            if tarball is None or version in name:
                tarball = a
    sha = by_name.get(tarball.get("name") + ".sha256") if tarball else None
    return {
        "version": version,
        "tag": tag,
        "name": rel.get("name") or tag,
        "url": rel.get("html_url"),
        "published": rel.get("published_at"),
        "prerelease": bool(rel.get("prerelease")),
        "asset": tarball.get("browser_download_url") if tarball else None,
        "asset_name": tarball.get("name") if tarball else None,
        "sha256_url": sha.get("browser_download_url") if sha else None,
        "tarball_url": rel.get("tarball_url"),
    }


def parse_sha256(text):
    """The hex digest from a ``sha256sum``-style line (first 64-hex token)."""
    m = _SHA_RE.search(text or "")
    if not m:
        raise UpdateError("checksum file has no SHA-256")
    return m.group(1).lower()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------- HTTP


class RateLimited(UpdateError):
    def __init__(self, reset):
        self.reset = reset
        when = units.format("time", reset) if reset else "later"  # the clock setting
        super().__init__("GitHub rate limit reached; next check after %s" % when)


def _headers(extra=None):
    h = {"User-Agent": "deckwall/%s" % VERSION}
    h.update(extra or {})
    return h


def _split(url, query_escapes=False):
    """``urlsplit(url)`` for a clean absolute URL (no userinfo, backslashes, spaces,
    ``%``-escapes or fragments), else None. With ``query_escapes``, ``%``-escapes (and
    ``@``) are allowed in the query only: GitHub's CDN redirects are signed URLs whose
    query is percent-encoded, while scheme, host, port and path stay strict."""
    if not isinstance(url, str):
        return None
    head, sep, query = url.partition("?")
    if re.search(r"[\s\\%#@]", head if query_escapes else url):
        return None
    if query_escapes and re.search(r"[\s\\#]", query):
        return None
    try:
        parts = urllib.parse.urlsplit(url)
        parts.port  # raises ValueError for a bad port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username is not None or parts.password is not None:
        return None
    return parts


def _overridden(api_base):
    return bool(api_base) and api_base.rstrip("/") != API_BASE


def _same_origin(parts, base):
    b = urllib.parse.urlsplit(base)
    return (parts.scheme, parts.netloc.lower()) == (b.scheme, b.netloc.lower())


def _download_base(api_base):
    if _overridden(api_base):
        b = urllib.parse.urlsplit(api_base)
        return "%s://%s" % (b.scheme, b.netloc)
    return DOWNLOAD_BASE


def asset_allowed(url, repo, tag, api_base=API_BASE):
    """True when ``url`` is one file under the release's own download path:
    ``https://github.com/<repo>/releases/download/<tag>/<file>`` (case-insensitive)."""
    if _split(url) is None or "?" in url:
        return False
    prefix = "%s/%s/releases/download/%s/" % (_download_base(api_base), repo, tag)
    if not url.lower().startswith(prefix.lower()):
        return False
    rest = url[len(prefix) :]
    return bool(_FILE_RE.match(rest)) and ".." not in rest


def tarball_allowed(url, repo, tag, api_base=API_BASE):
    """True when ``url`` is exactly the repo's tag tarball on the API."""
    if _split(url) is None:
        return False
    want = "%s/repos/%s/tarball/%s" % (api_base.rstrip("/"), repo, tag)
    return url.lower() == want.lower()


def redirect_allowed(url, api_base=API_BASE):
    """True for a redirect target: https on port 443 on one of ``CDN_HOSTS``, or the
    overridden API base's own origin."""
    parts = _split(url, query_escapes=True)
    if parts is None:
        return False
    if (
        parts.scheme == "https"
        and parts.port in (None, 443)
        and parts.hostname.lower() in CDN_HOSTS
    ):
        return True
    return _overridden(api_base) and _same_origin(parts, api_base)


def api_redirect_allowed(url, api_base=API_BASE):
    """The API answers may only redirect within the API's own origin."""
    parts = _split(url)
    return parts is not None and _same_origin(parts, api_base)


class _GuardedRedirects(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to an allowed URL."""

    def __init__(self, allow):
        self.allow = allow

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not self.allow(newurl):
            raise UpdateError(
                "refused a redirect to %s (not an allowed download host)"
                % (urllib.parse.urlsplit(newurl).netloc or "?")
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def http_get(
    url, headers=None, timeout=API_TIMEOUT, limit=MAX_API_BYTES, dest=None, allow=None
):
    """GET ``url`` with the same plain urllib client (and default SSL context) as the
    ``http`` source. Returns ``(status, headers, body)``; with ``dest`` the body is
    streamed to that file and ``body`` is None. 304 is returned, not raised. Raises
    ``RateLimited`` or ``UpdateError`` (messages never quote the URL's query).
    The caller vets ``url`` itself; ``allow(url)`` must accept every redirect target
    (no redirect is followed without it)."""
    req = urllib.request.Request(url, headers=_headers(headers))
    handlers = [_GuardedRedirects(allow or (lambda u: False))]
    try:
        resp = urllib.request.build_opener(*handlers).open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        if e.code == 304:
            return 304, e.headers, b""
        if e.code in (403, 429) and e.headers.get("X-RateLimit-Remaining") == "0":
            try:
                reset = int(e.headers.get("X-RateLimit-Reset") or 0)
            except ValueError:
                reset = 0
            raise RateLimited(reset or time.time() + 3600)
        raise UpdateError(
            "HTTP %d from %s" % (e.code, urllib.parse.urlsplit(url).netloc)
        )
    except urllib.error.URLError as e:
        raise UpdateError("request failed: %s" % (e.reason,))
    except (OSError, ValueError) as e:
        raise UpdateError(
            "request failed: %s" % (getattr(e, "strerror", None) or type(e).__name__,)
        )
    with resp:
        try:
            if dest is None:
                body = resp.read(limit + 1)
                if len(body) > limit:
                    raise UpdateError("response too large")
                return resp.status, resp.headers, body
            total = 0
            with open(dest, "wb") as f:
                for chunk in iter(lambda: resp.read(1 << 16), b""):
                    total += len(chunk)
                    if total > limit:
                        raise UpdateError("download too large")
                    f.write(chunk)
            return resp.status, resp.headers, None
        except (OSError, ValueError) as e:
            if isinstance(e, UpdateError):
                raise
            raise UpdateError(
                "download failed: %s"
                % (getattr(e, "strerror", None) or type(e).__name__,)
            )


# ---------------------------------------------------------------- staging


def read_version(root):
    """``VERSION`` from ``root/app/__init__.py`` (read as text, not imported)."""
    try:
        with open(os.path.join(root, "app", "__init__.py"), encoding="utf-8") as f:
            m = _VERSION_LINE_RE.search(f.read())
    except OSError:
        return None
    return m.group(1) if m else None


def safe_extract(tar_path, dest, top=None):
    """Extract a ``.tar.gz`` into ``dest``, dropping its single top-level dir (``top``
    when given, e.g. ``deckwall-1.2.3``; the tag tarball's is GitHub's own). Every
    entry must sit under that dir. Only regular files and dirs are allowed; absolute
    paths, ``..``, links and devices are refused, as are more than ``MAX_MEMBERS``
    entries or ``MAX_EXTRACT_BYTES`` of files. A corrupt archive is an UpdateError."""
    try:
        with tarfile.open(tar_path, "r:gz") as tf:
            _extract(tf, dest, top)
    except UpdateError:
        raise
    except (tarfile.TarError, EOFError, zlib.error) as e:
        raise UpdateError("the download is not a valid tarball (%s)" % type(e).__name__)
    except OSError as e:
        raise UpdateError("extracting failed: %s" % (e.strerror or type(e).__name__))


def _extract(tf, dest, top):
    members, total = [], 0
    for m in tf:
        if m.type in _PAX_TYPES:
            continue
        members.append(m)
        if len(members) > MAX_MEMBERS:
            raise UpdateError("the archive has too many entries (> %d)" % MAX_MEMBERS)
        if m.isfile():
            total += m.size
            if total > MAX_EXTRACT_BYTES:
                raise UpdateError(
                    "the archive is too large (> %d MB)" % (MAX_EXTRACT_BYTES >> 20)
                )
    names = []
    for m in members:
        name = m.name
        if name.startswith("/") or "\0" in name or "\\" in name:
            raise UpdateError("unsafe path in archive: %r" % name)
        if name.startswith("./"):
            name = name[2:]
        names.append(name.rstrip("/"))
    tops = {n.split("/", 1)[0] for n in names if n}
    if len(tops) != 1:
        raise UpdateError("the archive must have one top-level dir")
    found = tops.pop()
    if top is not None and found != top:
        raise UpdateError("unexpected top-level dir %r (want %r)" % (found, top))
    if found in ("", ".", ".."):
        raise UpdateError("unsafe path in archive: %r" % found)
    strip = found + "/"
    for m, name in zip(members, names):
        if name == found:
            if not m.isdir():
                raise UpdateError("the archive's top-level entry is not a dir")
            continue
        name = name[len(strip) :]
        parts = name.split("/")
        if ".." in parts or "" in parts or "." in parts:
            raise UpdateError("unsafe path in archive: %r" % name)
        target = os.path.join(dest, *parts)
        if m.isdir():
            os.makedirs(target, exist_ok=True)
        elif m.isfile():
            os.makedirs(os.path.dirname(target), exist_ok=True)
            src = tf.extractfile(m)
            with src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
            os.chmod(target, 0o755 if m.mode & 0o111 else 0o644)
        elif m.issym() or m.islnk():
            raise UpdateError("links are not allowed in the archive: %r" % name)
        else:
            raise UpdateError("unsupported entry in archive: %r" % name)


def _run_check(argv, staging, what):
    """Run one sanity command for ``staging``; UpdateError with its last output line
    (paths replaced) when it fails."""
    env = dict(os.environ, PYTHONPATH=staging)
    env.pop("PYTHONHOME", None)
    try:
        done = subprocess.run(
            argv,
            cwd=staging,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=SANITY_TIMEOUT,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise UpdateError("could not test the new code (%s)" % type(e).__name__)
    if done.returncode == 0:
        return
    text = done.stdout.decode("utf-8", "replace")
    log.warning("update sanity check (%s) failed:\n%s", what, text[-4000:])
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    last = lines[-1] if lines else "exit status %d" % done.returncode
    last = last.replace(staging + os.sep, "").replace(staging, "<release>")
    raise UpdateError("the new code fails %s: %s" % (what, last[:200]))


def sanity_check(staging, expected, python=None):
    """Raise UpdateError unless ``staging`` looks like a runnable deckwall of version
    ``expected`` for this interpreter: ``bin/deckwall``, the version, every ``.py``
    compiles (``compileall``, so ``app/__main__.py`` and lazily imported modules
    too), the core modules import from the staging dir, and ``python -m app --help``
    runs."""
    if not os.path.isfile(os.path.join(staging, "bin", "deckwall")):
        raise UpdateError("the release has no bin/deckwall")
    found = read_version(staging)
    if found != expected:
        raise UpdateError(
            "the release says it is version %s, expected %s" % (found, expected)
        )
    py = python or sys.executable
    _run_check([py, "-m", "compileall", "-q", staging], staging, "to compile")
    code = (
        "import os, sys, app, app.bootguard, app.cli, app.server; "
        "sys.exit(0 if os.path.realpath(app.__file__).startswith("
        "os.path.realpath(sys.argv[1]) + os.sep) else 3)"
    )
    _run_check([py, "-c", code, staging], staging, "to import with this Python")
    _run_check([py, "-m", "app", "--help"], staging, "to run (python -m app --help)")
    os.chmod(os.path.join(staging, "bin", "deckwall"), 0o755)


def stage(tar_path, root, expected, python=None, top=None):
    """Extract and check a release next to ``root``; returns the staging dir."""
    staging = root + NEW
    shutil.rmtree(staging, ignore_errors=True)
    os.makedirs(staging)
    try:
        safe_extract(tar_path, staging, top)
        sanity_check(staging, expected, python)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return staging


def swap(root, staging):
    """``root`` -> ``root.prev``, ``staging`` -> ``root``.

    The renames are ordered for recovery: an older ``root.prev`` is first renamed away
    whole (``root.prev.old.<pid>``, deleted at the end), so ``root.prev`` is never a
    half-deleted copy; a crash between the two main renames leaves no ``root`` and a
    complete ``root.prev``, which ``[ -d APP ] || mv APP.prev APP`` restores."""
    prev = root + bootguard.PREV
    for stale in _old_prevs(root):
        shutil.rmtree(stale, ignore_errors=True)  # left by an earlier crash
    trash = None
    if os.path.lexists(prev):
        trash = "%s.old.%d" % (prev, os.getpid())
        os.rename(prev, trash)
    os.rename(root, prev)
    try:
        os.rename(staging, root)
    except OSError:
        os.rename(prev, root)
        if trash:
            os.rename(trash, prev)
        raise
    if trash:
        shutil.rmtree(trash, ignore_errors=True)


def _old_prevs(root):
    parent, base = os.path.split(root)
    want = base + bootguard.PREV + ".old."
    try:
        return [
            os.path.join(parent, n) for n in os.listdir(parent) if n.startswith(want)
        ]
    except OSError:
        return []


REFUSALS = {
    "git-checkout": "this copy is a git checkout; update it with git "
    "(or install a copy, see docs/deploy.md)",
    "not-writable": "the code dir or its parent dir is not writable",
}


def refusal_code(root):
    """Why ``root`` must not be replaced (a ``REFUSALS`` key), or None."""
    if os.path.exists(os.path.join(root, ".git")):
        return "git-checkout"
    parent = os.path.dirname(root)
    if not (os.access(root, os.W_OK) and os.access(parent, os.W_OK | os.X_OK)):
        return "not-writable"
    return None


def refusal(root):
    """The message for ``refusal_code(root)`` (no paths: it is shown unauthenticated),
    or None."""
    code = refusal_code(root)
    return REFUSALS[code] if code else None


# ---------------------------------------------------------------- plugins


def shipped_plugins(code_root):
    """``{"examples/<x>/plugins/<file>.py": path}`` for the plugin examples in a copy."""
    out = {}
    base = os.path.join(code_root, "examples")
    try:
        examples = sorted(os.listdir(base))
    except OSError:
        return out
    for ex in examples:
        pdir = os.path.join(base, ex, "plugins")
        try:
            files = sorted(os.listdir(pdir))
        except OSError:
            continue
        for name in files:
            path = os.path.join(pdir, name)
            if name.endswith(".py") and os.path.isfile(path):
                out["examples/%s/plugins/%s" % (ex, name)] = path
    return out


def record_shipped(manifest, code_root):
    """Add ``code_root``'s shipped plugin hashes to ``manifest`` (in place)."""
    if not code_root:
        return manifest
    for key, path in shipped_plugins(code_root).items():
        try:
            digest = sha256_file(path)
        except OSError:
            continue
        hashes = manifest.setdefault(key, [])
        if digest not in hashes:
            hashes.append(digest)
            del hashes[:-MANIFEST_KEEP]
    return manifest


def refresh_plugins(plugins_dir, code_root, prev_root, manifest_path):
    """Replace each ``plugins_dir/*.py`` that is byte-identical to a copy some version
    shipped (in the manifest, or in ``prev_root``) with ``code_root``'s copy of the
    same example file, when that differs. Locally changed copies are never touched.
    Records ``code_root``'s hashes in the manifest. Returns the refreshed file names."""
    manifest = bootguard.read_json(manifest_path) or {}
    manifest = {k: list(v) for k, v in manifest.items() if isinstance(v, list)}
    record_shipped(manifest, prev_root)
    new = shipped_plugins(code_root)
    refreshed = []
    try:
        installed = sorted(os.listdir(plugins_dir))
    except OSError:
        installed = []
    for name in installed:
        path = os.path.join(plugins_dir, name)
        if not name.endswith(".py") or os.path.islink(path) or not os.path.isfile(path):
            continue
        try:
            have = sha256_file(path)
        except OSError:
            continue
        for key, hashes in sorted(manifest.items()):
            if key.rsplit("/", 1)[-1] != name or have not in hashes or key not in new:
                continue
            if sha256_file(new[key]) == have:
                break  # already the shipped copy
            tmp = path + ".update-tmp"
            shutil.copyfile(new[key], tmp)
            os.replace(tmp, path)
            refreshed.append(name)
            break
    record_shipped(manifest, code_root)
    os.makedirs(os.path.dirname(manifest_path), exist_ok=True)
    bootguard.write_json(manifest_path, manifest)
    return refreshed


# ---------------------------------------------------------------- the updater


class Updater:
    """One node's update state. ``settings`` is a callable returning the effective
    settings; ``request_exit(code)`` asks the server to exit (it restarts)."""

    def __init__(
        self,
        data_dir,
        settings,
        root=None,
        version=VERSION,
        api_base=None,
        repo=None,
        python=None,
        request_exit=None,
        clock=time.time,
    ):
        self.data_dir = data_dir
        self.settings = settings
        self.root = os.path.abspath(root or bootguard.app_root())
        self.version = version
        # Read once, here; never from settings (see DEFAULT_REPO).
        # $DECKWALL_UPDATE_API: another GitHub API base (a mirror, or a test stub).
        api_base = api_base or os.environ.get("DECKWALL_UPDATE_API") or API_BASE
        self.api_base = api_base.rstrip("/")
        repo = repo or os.environ.get("DECKWALL_UPDATE_REPO") or DEFAULT_REPO
        if not _REPO_RE.match(repo):
            log.warning("ignoring DECKWALL_UPDATE_REPO (not owner/name)")
            repo = DEFAULT_REPO
        self.repo = repo
        self.python = python or sys.executable
        self.request_exit = request_exit or (lambda code: None)
        self.clock = clock
        self.state_dir = os.path.join(data_dir, "update")
        self.state_path = os.path.join(self.state_dir, "state.json")
        self.manifest_path = os.path.join(self.state_dir, "plugins-shipped.json")
        self._lock = threading.Lock()  # one check/apply at a time
        self._last_manual = None  # clock() of the last manual check
        self.busy = None  # "checking" | "downloading" | "installing" | "restarting"
        self.error = None
        self.state = bootguard.read_json(self.state_path) or {}
        self._task = None

    # --- settings / state ------------------------------------------------

    def conf(self):
        """``(mode, every_seconds, prerelease)`` with bad values defaulted. (The repo
        is not a setting: ``self.repo``.)"""
        u = (self.settings() or {}).get("update") or {}
        mode = u.get("mode") if u.get("mode") in MODES else "auto"
        try:
            every = max(parse_duration(u.get("every", "6h")), MIN_EVERY)
        except ValueError:
            every = 6 * 3600.0
        return mode, every, bool(u.get("prerelease"))

    def _save(self):
        try:
            os.makedirs(self.state_dir, exist_ok=True)
            bootguard.write_json(self.state_path, self.state)
        except OSError:
            log.exception("cannot save the update state")

    def rollback_record(self):
        return bootguard.read_json(self.root + bootguard.ROLLBACK)

    def latest(self):
        """The newest release seen for ``self.repo`` ({} when none, or when it was
        seen for another repo before an override changed)."""
        latest = self.state.get("latest") or {}
        return latest if latest.get("repo") == self.repo else {}

    def redirect_ok(self, url):
        return redirect_allowed(url, self.api_base)

    def verified(self, latest):
        """True when a release has a pinned ``.tar.gz`` asset and its ``.sha256``."""
        tag = latest.get("tag") or ""
        return bool(
            asset_allowed(latest.get("asset"), self.repo, tag, self.api_base)
            and asset_allowed(latest.get("sha256_url"), self.repo, tag, self.api_base)
        )

    def _safe(self, msg):
        """``msg`` without this machine's paths (status is an unauthenticated read)."""
        msg = str(msg)
        for p in sorted(
            {os.path.dirname(self.root), self.root, os.path.expanduser("~")},
            key=len,
            reverse=True,
        ):
            if p and p != os.sep:
                msg = msg.replace(p, "\u2026")
        return msg

    def _fail(self, msg):
        self.error = self._safe(msg)
        self.busy = None
        return UpdateError(self.error)

    def trial(self):
        t = bootguard.read_json(self.root + bootguard.TRIAL)
        return t if t and t.get("version") == self.version else None

    def status(self):
        mode, every, pre = self.conf()
        repo = self.repo
        latest = self.latest()
        available = bool(latest.get("version")) and is_newer(
            latest["version"], self.version
        )
        blocked_code = refusal_code(self.root)
        blocked = REFUSALS[blocked_code] if blocked_code else None
        rb = self.rollback_record()
        trial = self.trial()
        unverified = available and not self.verified(latest)
        if self.busy:
            state = self.busy
        elif self.error:
            state = "error"
        elif trial:
            state = "trial"
        elif rb and rb.get("version") == latest.get("version") and available:
            state = "rolled-back"
        elif available:
            state = "available"
        elif self.state.get("last_check"):
            state = "up-to-date"
        else:
            state = "unchecked"
        if state == "error":
            reason = self.error
        elif state == "rolled-back":
            reason = rb.get("reason")
        elif state == "trial":
            reason = (
                "updated from %s and on trial until it has served %d s; "
                "no other update installs until then"
                % (trial.get("from"), bootguard.HEALTHY_AFTER)
            )
        elif available and blocked:
            reason = "can't update itself: " + blocked
        elif available and mode != "auto":
            reason = "update.mode is %s" % mode
        elif unverified:
            reason = (
                "%s has no checksummed asset (.tar.gz + .sha256): not installed "
                "automatically; Update now installs GitHub's tag tarball UNVERIFIED"
                % latest.get("tag")
            )
        else:
            reason = self.state.get("note")
        last = self.state.get("last_check")
        return {
            "version": self.version,
            "latest": latest.get("version"),
            "latest_url": latest.get("url"),
            "mode": mode,
            "repo": repo,
            "prerelease": pre,
            "last_check": last,
            "next_check": (last + every) if (last and mode != "off") else None,
            "state": state,
            "reason": reason,
            "available": available,
            "can_apply": blocked is None,
            "blocked": blocked,
            "blocked_code": blocked_code,
            "verified": bool(latest) and not unverified,
            "rollback": rb,
            "updated_from": self.state.get("updated_from"),
            "plugins_refreshed": self.state.get("plugins_refreshed") or [],
        }

    # --- check -----------------------------------------------------------

    def check(self, manual=False):
        """Ask GitHub for the newest release (blocking). Returns ``status()``. Never
        waits: while a check or install runs, it returns the current status, and
        ``manual`` checks (the API) run at most every ``MANUAL_CHECK_EVERY`` s."""
        now = self.clock()
        if (
            manual
            and self._last_manual is not None
            and now - self._last_manual < MANUAL_CHECK_EVERY
        ):
            return self.status()
        if not self._lock.acquire(blocking=False):
            return self.status()
        try:
            if manual:
                self._last_manual = now
            self.busy = "checking"
            try:
                self._check()
                self.error = None
            except RateLimited as e:
                self.state["rate_reset"] = e.reset
                self.error = str(e)
            except UpdateError as e:
                self.error = self._safe(e)
            except Exception as e:
                log.exception("update check failed")
                self.error = "check failed (%s)" % type(e).__name__
            finally:
                self.busy = None
                self.state["last_check"] = self.clock()
                self._save()
        finally:
            self._lock.release()
        if self.error:
            log.warning("update check failed: %s", self.error)
        return self.status()

    def _check(self):
        _mode, _every, pre = self.conf()
        repo = self.repo
        url = "%s/repos/%s/releases?per_page=30" % (self.api_base, repo)
        extra = {"Accept": "application/vnd.github+json"}
        cache = self.state.get("cache") or {}
        if cache.get("url") == url and cache.get("etag"):
            extra["If-None-Match"] = cache["etag"]
        status, headers, body = http_get(
            url, extra, allow=lambda u: api_redirect_allowed(u, self.api_base)
        )
        if status == 304:
            releases = cache.get("releases") or []
        else:
            try:
                releases = json.loads(body.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                raise UpdateError("GitHub sent invalid JSON")
            if not isinstance(releases, list):
                raise UpdateError("GitHub sent an unexpected answer")
            slim = [
                {
                    k: r.get(k)
                    for k in (
                        "tag_name",
                        "name",
                        "draft",
                        "prerelease",
                        "html_url",
                        "published_at",
                        "tarball_url",
                    )
                }
                for r in releases
                if isinstance(r, dict)
            ]
            for s, r in zip(slim, [r for r in releases if isinstance(r, dict)]):
                s["assets"] = [
                    {
                        "name": a.get("name"),
                        "browser_download_url": a.get("browser_download_url"),
                    }
                    for a in r.get("assets") or []
                    if isinstance(a, dict)
                ]
            releases = slim
            etag = headers.get("ETag")
            self.state["cache"] = (
                {"url": url, "etag": etag, "releases": slim} if etag else {}
            )
        self.state.pop("rate_reset", None)
        rel = select_release(releases, pre)
        self.state["latest"] = dict(release_info(rel), repo=repo) if rel else None
        self.state["note"] = None if rel else "no releases in %s yet" % repo

    # --- apply -----------------------------------------------------------

    def apply(self, force=False, manual=False):
        """Download, verify, stage and swap in the latest release (blocking). Returns
        the status; on success its state is ``restarting`` and the caller should
        restart the server (exit ``EXIT_UPDATED``). Raises UpdateError.

        ``manual`` is an explicit "Update now": only then may a release without a
        checksummed asset be installed from GitHub's tag tarball (unverified)."""
        if not self._lock.acquire(blocking=False):
            raise UpdateError("an update check or install is already running")
        try:
            code = refusal_code(self.root)
            if code:
                log.warning("update refused (%s): %s", code, self.root)
                raise UpdateError("can't update itself: " + REFUSALS[code])
            if self.trial():
                raise UpdateError(
                    "%s is on trial (not yet healthy); no update installs until it "
                    "has served %d s" % (self.version, bootguard.HEALTHY_AFTER)
                )
            latest = self.latest()
            tag = latest.get("tag") or ""
            if not latest.get("version") or not _TAG_RE.match(tag):
                raise UpdateError("no release known yet; check first")
            if not is_newer(latest["version"], self.version) and not force:
                raise UpdateError("already up to date (%s)" % self.version)
            self.error = None
            try:
                self._apply(tag, manual)
            except UpdateError as e:
                raise self._fail(e)
            except OSError as e:
                log.exception("update install failed")
                raise self._fail(
                    "install failed: %s" % (e.strerror or type(e).__name__)
                )
            except Exception as e:
                log.exception("update install failed")
                raise self._fail("install failed (%s)" % type(e).__name__)
        finally:
            self._lock.release()
        return self.status()

    def _fetch_release(self, tag):
        """The release ``tag`` as the API describes it now (never the persisted URLs)."""
        url = "%s/repos/%s/releases/tags/%s" % (
            self.api_base,
            self.repo,
            urllib.parse.quote(tag, safe=""),
        )
        _s, _h, body = http_get(
            url,
            {"Accept": "application/vnd.github+json"},
            allow=lambda u: api_redirect_allowed(u, self.api_base),
        )
        try:
            rel = json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise UpdateError("GitHub sent invalid JSON")
        pre = self.conf()[2]
        if not isinstance(rel, dict) or rel.get("tag_name") != tag:
            raise UpdateError("GitHub's answer is not release %s" % tag)
        if select_release([rel], pre) is None:
            raise UpdateError("release %s is a draft or an unwanted prerelease" % tag)
        return release_info(rel)

    def _apply(self, tag, manual):
        self.busy = "downloading"
        info = self._fetch_release(tag)
        version = info["version"]
        if version != self.latest().get("version"):
            raise UpdateError("release %s changed since the check; check again" % tag)
        tar_path = self.root + DOWNLOAD
        try:
            if info["asset"] or info["sha256_url"]:
                for key in ("asset", "sha256_url"):
                    if not asset_allowed(info[key], self.repo, tag, self.api_base):
                        raise UpdateError(
                            "the release's %s is not the release's own download "
                            "(github.com/%s/releases/download/%s/...)"
                            % (
                                "tarball" if key == "asset" else ".sha256",
                                self.repo,
                                tag,
                            )
                        )
                http_get(
                    info["asset"],
                    {"Accept": "application/octet-stream"},
                    timeout=DOWNLOAD_TIMEOUT,
                    limit=MAX_DOWNLOAD_BYTES,
                    dest=tar_path,
                    allow=self.redirect_ok,
                )
                # The .sha256 of the same release, pinned the same way.
                _s, _h, body = http_get(
                    info["sha256_url"], limit=4096, allow=self.redirect_ok
                )
                want = parse_sha256(body.decode("utf-8", "replace"))
                if sha256_file(tar_path) != want:
                    raise UpdateError("checksum mismatch: the download is corrupt")
                note, top = None, "deckwall-%s" % version
            elif manual:
                url = "%s/repos/%s/tarball/%s" % (self.api_base, self.repo, tag)
                if not tarball_allowed(url, self.repo, tag, self.api_base):
                    raise UpdateError("not an allowed tag tarball URL")
                http_get(
                    url,
                    timeout=DOWNLOAD_TIMEOUT,
                    limit=MAX_DOWNLOAD_BYTES,
                    dest=tar_path,
                    allow=self.redirect_ok,
                )
                note = (
                    "UNVERIFIED: %s had no checksummed asset, so GitHub's tag tarball "
                    "was installed without a checksum (by an explicit Update now)" % tag
                )
                top = None
                log.warning(note)
            else:
                raise UpdateError(
                    "%s has no checksummed asset (.tar.gz + .sha256); auto mode "
                    "never installs an unverified release" % tag
                )
            self.busy = "installing"
            staging = stage(tar_path, self.root, version, self.python, top)
        finally:
            try:
                os.remove(tar_path)
            except OSError:
                pass
        # The trial file goes first: if the swap then fails it is removed, and if the
        # process dies in between, the old code drops it (another version's trial).
        trial_path = self.root + bootguard.TRIAL
        bootguard.write_json(
            trial_path,
            {
                "version": version,
                "from": self.version,
                "starts": 0,
                "applied_at": self.clock(),
            },
        )
        try:
            swap(self.root, staging)
        except Exception:
            bootguard.remove(trial_path)
            shutil.rmtree(staging, ignore_errors=True)
            raise
        self.state["note"] = note
        self.state["updated_from"] = None
        self._save()
        self.busy = "restarting"
        log.info("installed %s (was %s); restarting", version, self.version)

    # --- after a start ---------------------------------------------------

    def mark_healthy(self):
        """Called once the server has served for ``HEALTHY_AFTER`` s (blocking): end
        the trial, and after a version change refresh shipped plugin copies."""
        trial = self.trial()
        if trial is not None:
            try:
                os.remove(self.root + bootguard.TRIAL)
            except OSError:
                pass
            log.info("update to %s is healthy", self.version)
        ran = self.state.get("running")
        if ran != self.version:
            if ran:
                self.state["updated_from"] = ran
            prev = self.root + bootguard.PREV
            try:
                refreshed = refresh_plugins(
                    os.path.join(self.data_dir, "plugins"),
                    self.root,
                    prev if os.path.isdir(prev) else None,
                    self.manifest_path,
                )
            except OSError:
                log.exception("plugin refresh failed")
                refreshed = []
            if ran:
                self.state["plugins_refreshed"] = refreshed
            if refreshed:
                log.info("refreshed shipped plugins: %s", ", ".join(refreshed))
            self.state["running"] = self.version
            self._save()

    def on_clean_stop(self):
        try:
            bootguard.on_clean_stop(self.root, self.version)
        except OSError:
            pass

    # --- background ------------------------------------------------------

    def due(self, now=None):
        """Seconds until the next scheduled check (0 = now), or None when off."""
        mode, every, _pre = self.conf()
        if mode == "off":
            return None
        now = self.clock() if now is None else now
        wait = 0.0
        last = self.state.get("last_check")
        if last:
            wait = max(0.0, last + every - now)
        reset = self.state.get("rate_reset")
        if reset:
            wait = max(wait, reset - now)
        return wait

    def should_apply(self):
        """True when ``auto`` mode should install the known latest release now."""
        mode = self.conf()[0]
        st = self.status()
        if mode != "auto" or not st["available"] or not st["can_apply"]:
            return False
        if st["state"] == "trial" or not st["verified"]:
            return False
        rb = st["rollback"]
        return not (rb and rb.get("version") == st["latest"])  # never re-try a bad one

    def auto_apply_due(self):
        """True when the loop should install now: ``should_apply()``, except right after
        an automatic install of the same release failed; that waits for a newer check
        (scheduled or manual), so a failing install isn't retried every loop pass."""
        if not self.should_apply():
            return False
        failed = getattr(self, "_auto_failed", None)
        return failed != (self.status()["latest"], self.state.get("last_check"))

    def auto_apply(self):
        """``apply()`` for the loop, remembering a failure (see ``auto_apply_due``)."""
        try:
            return self.apply()
        except Exception:
            self._auto_failed = (self.status()["latest"], self.state.get("last_check"))
            raise

    async def run(
        self, executor_run, first_after=FIRST_CHECK_AFTER, healthy_after=None
    ):
        """The background loop: mark healthy, then check (and maybe apply) on schedule.
        ``executor_run(fn)`` runs blocking work off the loop."""
        healthy_after = (
            bootguard.HEALTHY_AFTER if healthy_after is None else healthy_after
        )
        # Never check (or install) before this run is healthy: an install during a
        # trial would replace the known-good APP.prev with the unproven version.
        first_after = max(first_after, healthy_after)
        loop = asyncio.get_running_loop()
        started = loop.time()
        healthy = False
        await asyncio.sleep(min(first_after, healthy_after))
        while True:
            try:
                if not healthy and loop.time() - started >= healthy_after:
                    healthy = True
                    await executor_run(self.mark_healthy)
                ready = loop.time() - started >= first_after
                wait = self.due()
                if ready and wait is not None and wait <= 0:
                    await executor_run(self.check)
                # Not only after a scheduled check: a manual "Check now" records the
                # release and resets the schedule, and auto mode should still install
                # it promptly (should_apply is cheap: it reads the known status).
                if ready and self.auto_apply_due():
                    await executor_run(self.auto_apply)
                    self.request_exit(EXIT_UPDATED)
                    return
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("update loop iteration failed")
            await asyncio.sleep(5.0 if not healthy else 30.0)
