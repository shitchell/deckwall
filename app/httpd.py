"""A small asyncio HTTP/1.1 server: routing, JSON, multipart, static files, streaming, SSE.

Python 3.8, stdlib only. Request bodies are read whole (``Content-Length`` only, capped
by ``max_body``); responses may be fixed-length, chunked (``Response.stream``) or an
SSE stream (``SSE``).
"""

import asyncio
import codecs
import email.utils
import inspect
import json
import logging
import mimetypes
import os
import re
import time
from http import HTTPStatus
from urllib.parse import parse_qs, quote, unquote

log = logging.getLogger(__name__)

MAX_HEADERS = 100
HEADER_TIMEOUT = 30.0  # whole request head (stray CRLFs, request line, headers)
BODY_TIMEOUT = 30.0  # max stall between body reads
BODY_CHUNK = 64 * 1024
IDLE_TIMEOUT = 75.0
SSE_PING = 15.0
FILE_CHUNK = 64 * 1024
LINGER_TIMEOUT = 2.0
LINGER_MAX = 16 * 1024 * 1024
MAX_CONNECTIONS = 64  # concurrent connections; further ones get a 503 and are closed


class HTTPError(Exception):
    """Raise from a handler (or ``Request.json``/``form``) to send a JSON error."""

    def __init__(self, status, message, details=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.details = details

    def response(self):
        return error_response(self.status, self.message, self.details)


def error_response(status, message, details=None):
    body = {"error": message}
    if details is not None:
        body["details"] = details
    return Response.json(body, status=status)


def _reason(status):
    try:
        return HTTPStatus(status).phrase
    except ValueError:
        return "Unknown"


# --------------------------------------------------------------------------- request


def parse_cookies(header):
    cookies = {}
    for part in header.split(";"):
        name, sep, value = part.strip().partition("=")
        if not sep or not name:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        cookies[name.strip()] = value
    return cookies


def _header_params(value):
    """Split ``type; a=b; c="d"`` into (type, {a: b, c: d}). Handles quoted values."""
    parts = []
    buf = ""
    quoted = False
    escape = False
    for ch in value:
        if escape:
            buf += ch
            escape = False
        elif ch == "\\" and quoted:
            buf += ch
            escape = True
        elif ch == '"':
            quoted = not quoted
            buf += ch
        elif ch == ";" and not quoted:
            parts.append(buf)
            buf = ""
        else:
            buf += ch
    parts.append(buf)
    main = parts[0].strip().lower()
    params = {}
    for p in parts[1:]:
        k, sep, v = p.strip().partition("=")
        if not sep:
            continue
        k = k.strip().lower()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] == '"':
            v = v[1:-1].replace('\\"', '"').replace("\\\\", "\\")
        params[k] = v
    return main, params


def safe_filename(name):
    """Basename only, control characters stripped; empty or dot-only names become "upload"."""
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(c for c in base if ord(c) >= 32 and ord(c) != 127).strip()
    if base in ("", ".", ".."):
        return "upload"
    return base


def parse_multipart(body, content_type):
    """multipart/form-data -> {"fields": {name: str}, "files": [{field, filename, safe_filename, content_type, data}]}.

    Works by index on the single body buffer and slices each part's data exactly once,
    so peak memory stays near twice the body size.
    """
    ctype, params = _header_params(content_type or "")
    if ctype != "multipart/form-data":
        raise HTTPError(400, "expected multipart/form-data")
    boundary = params.get("boundary")
    if not boundary:
        raise HTTPError(400, "multipart boundary missing")
    try:
        delim = b"--" + boundary.encode("latin-1")
    except UnicodeEncodeError:
        raise HTTPError(400, "bad multipart boundary")
    sep_delim = b"\r\n" + delim
    fields = {}
    files = []
    pos = body.find(delim)
    if pos < 0:
        raise HTTPError(400, "malformed multipart body")
    pos += len(delim)
    while True:
        if body[pos : pos + 2] == b"--":
            break  # closing delimiter
        if body[pos : pos + 2] != b"\r\n":
            raise HTTPError(400, "malformed multipart body")
        pos += 2
        end = body.find(sep_delim, pos)
        if end < 0:
            raise HTTPError(400, "malformed multipart body")
        head_end = body.find(b"\r\n\r\n", pos, end)
        if head_end < 0:
            raise HTTPError(400, "malformed multipart part")
        head = body[pos:head_end]
        data_start = head_end + 4
        part_end = end
        pos = end + len(sep_delim)
        headers = {}
        for line in head.decode("utf-8", "replace").split("\r\n"):
            k, _, v = line.partition(":")
            headers[k.strip().lower()] = v.strip()
        _, disp = _header_params(headers.get("content-disposition", ""))
        name = disp.get("name")
        if name is None:
            continue
        filename = disp.get("filename")
        if "filename*" in disp:
            enc, _, rest = disp["filename*"].partition("''")
            try:
                codecs.lookup(enc or "utf-8")
                filename = unquote(rest, encoding=enc or "utf-8", errors="replace")
            except LookupError:
                raise HTTPError(400, "unknown filename* encoding")
        data = body[data_start:part_end]
        if filename is None:
            fields[name] = data.decode("utf-8", "replace")
        else:
            files.append(
                {
                    "field": name,
                    "filename": filename,
                    "safe_filename": safe_filename(filename),
                    "content_type": headers.get(
                        "content-type", "application/octet-stream"
                    ),
                    "data": data,
                }
            )
    return {"fields": fields, "files": files}


def canonical_path(path):
    """Collapse repeated slashes and drop a trailing slash (except for "/").

    Returns ``(path, had_trailing_slash)``. Percent-escapes are left alone: route
    literals match raw segments, so hooks and routing always agree on ``req.path``.
    """
    path = re.sub("/+", "/", path) or "/"
    if len(path) > 1 and path.endswith("/"):
        return path[:-1], True
    return path, False


class Request:
    """``path`` is canonical (see ``canonical_path``); ``trailing_slash`` records whether the
    raw path had one. ``query`` holds first values only; ``headers`` keys are lower-case;
    ``client`` is (host, port); ``local`` is the (host, port) of this server's own
    socket that the request arrived on (the address the client reached it at).
    """

    def __init__(
        self,
        method,
        path,
        query,
        headers,
        body,
        client,
        version="HTTP/1.1",
        trailing_slash=False,
        query_string="",
        local=None,
    ):
        self.method = method
        self.path = path
        self.trailing_slash = trailing_slash
        self.query_string = query_string
        self.query = query
        self.headers = headers
        self.body = body
        self.client = client
        self.local = local or ("", 0)
        self.version = version
        self.cookies = parse_cookies(headers.get("cookie", ""))
        self.params = {}

    def json(self):
        try:
            return json.loads(self.body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            raise HTTPError(400, "invalid JSON body: %s" % e)

    def form(self):
        """Parse a multipart/form-data body (400 if it isn't one).

        Filenames are UNTRUSTED client input (they may contain ``../`` or control
        characters). ``filename`` is the raw value; use ``safe_filename`` (basename only,
        control characters stripped, never empty) for anything touching the filesystem.
        """
        return parse_multipart(self.body, self.headers.get("content-type", ""))


# -------------------------------------------------------------------------- response


def check_header(name, value):
    """Raise ValueError unless ``name: value`` is safe to write (no CR/LF/NUL, Latin-1 only)."""
    for part in (name, value):
        if not isinstance(part, str):
            raise ValueError("header names and values must be str: %r" % (part,))
        if "\r" in part or "\n" in part or "\0" in part:
            raise ValueError("CR, LF or NUL in header %r" % name)
        try:
            part.encode("latin-1")
        except UnicodeEncodeError:
            raise ValueError("non-Latin-1 characters in header %r" % name)
    if not name or ":" in name or " " in name:
        raise ValueError("bad header name %r" % name)


def content_disposition(filename, inline=False):
    """A Content-Disposition value safe for any filename: ASCII fallback plus RFC 5987 ``filename*``."""
    fallback = "".join(
        c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in filename
    )
    return "%s; filename=\"%s\"; filename*=UTF-8''%s" % (
        "inline" if inline else "attachment",
        fallback or "download",
        quote(filename, safe=""),
    )


class _FileBody:
    def __init__(self, path, size):
        self.path = path
        self.size = size


class Response:
    """``body`` is bytes, a file (``Response.file``) or an async iterator of bytes (chunked)."""

    def __init__(self, status=200, body=b"", headers=None):
        self.status = status
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.body = body
        if headers is None:
            headers = []
        elif isinstance(headers, dict):
            headers = list(headers.items())
        self.headers = list(headers)
        for k, v in self.headers:
            check_header(k, v)
        self.mtime = None  # set by Response.file; enables If-Modified-Since -> 304

    def header(self, name):
        name = name.lower()
        for k, v in self.headers:
            if k.lower() == name:
                return v
        return None

    def set_header(self, name, value):
        check_header(name, value)
        self.headers = [(k, v) for k, v in self.headers if k.lower() != name.lower()]
        self.headers.append((name, value))

    def set_cookie(
        self,
        name,
        value,
        max_age=None,
        path="/",
        httponly=True,
        samesite="Lax",
        secure=False,
    ):
        if any(c in value for c in ' ;,"\\') or value == "":
            value = '"%s"' % value.replace("\\", "\\\\").replace('"', '\\"')
        parts = ["%s=%s" % (name, value), "Path=%s" % path]
        if max_age is not None:
            parts.append("Max-Age=%d" % max_age)
        if httponly:
            parts.append("HttpOnly")
        if samesite:
            parts.append("SameSite=%s" % samesite)
        if secure:
            parts.append("Secure")
        cookie = "; ".join(parts)
        check_header("Set-Cookie", cookie)
        self.headers.append(("Set-Cookie", cookie))

    @classmethod
    def json(cls, obj, status=200, headers=None):
        resp = cls(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), headers)
        resp.set_header("Content-Type", "application/json; charset=utf-8")
        return resp

    @classmethod
    def text(
        cls, text, status=200, content_type="text/plain; charset=utf-8", headers=None
    ):
        resp = cls(status, text.encode("utf-8"), headers)
        resp.set_header("Content-Type", content_type)
        return resp

    @classmethod
    def file(cls, path, content_type=None, headers=None):
        try:
            st = os.stat(path)
        except OSError:
            return error_response(404, "not found")
        if not os.path.isfile(path):
            return error_response(404, "not found")
        resp = cls(200, _FileBody(path, st.st_size), headers)
        resp.set_header("Content-Type", content_type or guess_type(path))
        resp.set_header(
            "Last-Modified", email.utils.formatdate(st.st_mtime, usegmt=True)
        )
        resp.set_header("Cache-Control", "no-cache")
        resp.mtime = int(st.st_mtime)
        return resp

    @classmethod
    def stream(
        cls, aiter, content_type="application/octet-stream", status=200, headers=None
    ):
        resp = cls(status, aiter, headers)
        resp.set_header("Content-Type", content_type)
        return resp


def format_sse(event, id, data):
    """One SSE frame. Non-string data is JSON-encoded; multi-line data becomes several data: lines."""
    if isinstance(data, bytes):
        data = data.decode("utf-8")
    elif not isinstance(data, str):
        data = json.dumps(data, ensure_ascii=False)
    out = []
    if id is not None:
        out.append("id: %s" % id)
    if event is not None:
        out.append("event: %s" % event)
    for line in data.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        out.append("data: %s" % line)
    return ("\n".join(out) + "\n\n").encode("utf-8")


class SSE(Response):
    """A text/event-stream response over an async iterator of ``(event_name, id, data)``."""

    def __init__(self, aiter, ping=None, headers=None):
        super().__init__(200, b"", headers)
        self.events = aiter
        self.ping = ping
        self.set_header("Content-Type", "text/event-stream; charset=utf-8")
        self.set_header("Cache-Control", "no-cache")
        self.set_header("X-Accel-Buffering", "no")


_MIME_OVERRIDES = {".js": "text/javascript", ".mjs": "text/javascript"}


def guess_type(path):
    ext = os.path.splitext(path)[1].lower()
    ctype = (
        _MIME_OVERRIDES.get(ext)
        or mimetypes.guess_type(path)[0]
        or "application/octet-stream"
    )
    if ctype.startswith("text/") or ctype in ("application/json", "image/svg+xml"):
        ctype += "; charset=utf-8"
    return ctype


# ---------------------------------------------------------------------------- router


class Router:
    """Routes ``(method, pattern)`` to ``async def handler(req) -> Response``.

    Pattern segments are literals, ``{name}`` (one segment) or a trailing ``{name...}``
    (one or more segments, joined with ``/``). Values are URL-decoded per segment.
    ``before`` hooks run first, in order; the first to return a Response short-circuits.
    HEAD falls back to the GET handler.
    """

    def __init__(self):
        self.routes = []
        self.hooks = []
        self.mounts = []

    def add(self, method, pattern, handler):
        segs = [s for s in pattern.strip("/").split("/") if s != ""]
        compiled = []
        for i, s in enumerate(segs):
            if s.startswith("{") and s.endswith("...}"):
                if i != len(segs) - 1:
                    raise ValueError("{name...} must be the last segment: %r" % pattern)
                compiled.append(("rest", s[1:-4]))
            elif s.startswith("{") and s.endswith("}"):
                compiled.append(("param", s[1:-1]))
            else:
                compiled.append(("lit", s))
        self.routes.append((method.upper(), compiled, handler))
        return handler

    def before(self, hook):
        """Register ``hook(req) -> Response | None`` (sync or async). Usable as a decorator."""
        self.hooks.append(hook)
        return hook

    def mount_static(self, prefix, directory):
        """Serve files under ``directory`` at ``prefix`` (GET/HEAD); blocks traversal and symlink escapes."""
        base = prefix.rstrip("/")
        self.mounts.append((base, os.path.realpath(directory)))

    @staticmethod
    def _match(compiled, segs):
        params = {}
        for i, (kind, val) in enumerate(compiled):
            if kind == "rest":
                rest = segs[i:]
                if not rest or any(s == "" for s in rest):
                    return None
                params[val] = "/".join(unquote(s) for s in rest)
                return params
            if i >= len(segs):
                return None
            if kind == "lit":
                if segs[i] != val:
                    return None
            else:
                if segs[i] == "":
                    return None
                params[val] = unquote(segs[i])
        return params if len(segs) == len(compiled) else None

    async def dispatch(self, req):
        for hook in self.hooks:
            result = hook(req)
            if inspect.isawaitable(result):
                result = await result
            if result is not None:
                return result

        segs = req.path.strip("/").split("/") if req.path.strip("/") else []
        allowed = set()
        want = "GET" if req.method == "HEAD" else req.method
        for method, compiled, handler in self.routes:
            params = self._match(compiled, segs)
            if params is None:
                continue
            if method == req.method or method == want:
                req.params = params
                return await handler(req)
            allowed.add(method)
        if allowed:
            if "GET" in allowed:
                allowed.add("HEAD")
            resp = error_response(405, "method not allowed")
            resp.set_header("Allow", ", ".join(sorted(allowed)))
            return resp

        for base, root in self.mounts:
            if req.path == base or req.path.startswith(base + "/") or base == "":
                if req.method not in ("GET", "HEAD"):
                    resp = error_response(405, "method not allowed")
                    resp.set_header("Allow", "GET, HEAD")
                    return resp
                return self._static(req, root, req.path[len(base) :])
        return error_response(404, "not found")

    @staticmethod
    def _static(req, root, rel):
        parts = []
        for raw in rel.split("/"):
            seg = unquote(raw)
            if seg in ("", "."):
                continue
            if seg == ".." or "/" in seg or "\\" in seg or "\x00" in seg:
                return error_response(404, "not found")
            parts.append(seg)
        target = os.path.realpath(os.path.join(root, *parts))
        if target != root and not target.startswith(root + os.sep):
            return error_response(404, "not found")
        if os.path.isdir(target):
            if not req.trailing_slash and req.path != "/":
                location = req.path + "/"
                if req.query_string:
                    location += "?" + req.query_string
                return Response(301, b"", {"Location": location})
            target = os.path.join(target, "index.html")
        elif req.trailing_slash:
            return error_response(404, "not found")
        return Response.file(target)


# ---------------------------------------------------------------------------- server


class _BadRequest(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class Server:
    """Serves a Router. ``await start(host, port)``; ``port`` is the bound port; ``await close()``."""

    def __init__(
        self,
        router,
        max_body=200 * 1024 * 1024,
        sse_ping=SSE_PING,
        idle_timeout=IDLE_TIMEOUT,
        header_timeout=HEADER_TIMEOUT,
        body_timeout=BODY_TIMEOUT,
        max_connections=MAX_CONNECTIONS,
    ):
        self.router = router
        self.max_connections = max_connections
        self.max_body = max_body
        self.sse_ping = sse_ping
        self.idle_timeout = idle_timeout
        self.header_timeout = header_timeout
        self.body_timeout = body_timeout
        self.port = None
        self._server = None
        self._tasks = set()
        self._rejecting = set()  # over-cap connections being answered with a 503

    async def start(self, host="0.0.0.0", port=0):
        self._server = await asyncio.start_server(self._on_connect, host, port)
        self.port = self._server.sockets[0].getsockname()[1]
        return self.port

    async def close(self):
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
        tasks = list(self._tasks) + list(self._rejecting)
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _on_connect(self, reader, writer):
        task = asyncio.current_task()
        if len(self._tasks) >= self.max_connections:
            await self._reject(task, reader, writer)
            return
        self._tasks.add(task)
        try:
            await self._serve_connection(reader, writer)
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        except asyncio.CancelledError:
            pass
        except Exception:
            log.exception("connection handler failed")
        finally:
            self._tasks.discard(task)
            try:
                writer.close()
            except Exception:
                pass

    async def _reject(self, task, reader, writer):
        """Answer 503 without reading the request, then close (the linger keeps the
        unread request from turning the close into a RST that loses the reply)."""
        self._rejecting.add(task)
        try:
            resp = error_response(503, "server busy: too many connections")
            resp.set_header("Retry-After", "5")
            await self._write_simple(writer, resp, close=True)
            await self._linger(reader, writer)
        except (ConnectionError, OSError, asyncio.CancelledError):
            pass
        finally:
            self._rejecting.discard(task)
            try:
                writer.close()
            except Exception:
                pass

    async def _serve_connection(self, reader, writer):
        peer = writer.get_extra_info("peername") or ("", 0)
        client = (peer[0], peer[1])
        own = writer.get_extra_info("sockname") or ("", 0)
        local = (own[0], own[1])
        first = True
        while True:
            try:
                head = await self._read_head(
                    reader, self.header_timeout if first else self.idle_timeout
                )
            except _BadRequest as e:
                await self._write_simple(
                    writer, error_response(e.status, e.message), close=True
                )
                return
            if head is None:
                return
            first = False
            method, target, version, headers = head
            keep_alive = self._keep_alive(version, headers)

            if "transfer-encoding" in headers:
                await self._write_simple(
                    writer,
                    error_response(
                        411,
                        "chunked request bodies are not supported; send Content-Length",
                    ),
                    close=True,
                )
                return
            raw_length = headers.get("content-length", "0")
            if not re.fullmatch("[0-9]+", raw_length):
                await self._write_simple(
                    writer, error_response(400, "bad Content-Length"), close=True
                )
                return
            length = int(raw_length)
            if length > self.max_body:
                await self._write_simple(
                    writer,
                    error_response(
                        413, "request body too large", {"max_bytes": self.max_body}
                    ),
                    close=True,
                )
                await self._linger(reader, writer)
                return
            if length and headers.get("expect", "").lower() == "100-continue":
                writer.write(b"HTTP/1.1 100 Continue\r\n\r\n")
                await writer.drain()
            body = await self._read_body(reader, length)
            if body is None:
                return  # stalled client

            path, _, qs = target.partition("?")
            path, trailing = canonical_path(path)
            query = {k: v[0] for k, v in parse_qs(qs, keep_blank_values=True).items()}
            req = Request(
                method,
                path,
                query,
                headers,
                body,
                client,
                version,
                trailing_slash=trailing,
                query_string=qs,
                local=local,
            )
            started = time.monotonic()
            resp = await self._handle(req)
            resp = self._conditional(req, resp)
            if isinstance(resp, SSE) or (
                not isinstance(resp.body, (bytes, _FileBody)) and version == "HTTP/1.0"
            ):
                keep_alive = False
            await self._write_response(writer, reader, req, resp, keep_alive)
            log.debug(
                "%s %s -> %d (%.1f ms)",
                method,
                path,
                resp.status,
                (time.monotonic() - started) * 1000,
            )
            if not keep_alive:
                return

    async def _read_body(self, reader, length):
        """Read exactly ``length`` bytes, or None if no progress for ``body_timeout``."""
        if not length:
            return b""
        buf = bytearray()
        while len(buf) < length:
            try:
                chunk = await asyncio.wait_for(
                    reader.read(min(BODY_CHUNK, length - len(buf))), self.body_timeout
                )
            except asyncio.TimeoutError:
                return None
            if not chunk:
                raise asyncio.IncompleteReadError(bytes(), length)
            buf += chunk
        body = bytes(buf)
        del buf
        return body

    async def _read_head(self, reader, timeout):
        """Read the request head within one ``timeout`` deadline. None means close quietly."""
        loop = asyncio.get_event_loop()
        deadline = loop.time() + timeout

        async def readline(too_long):
            left = deadline - loop.time()
            if left <= 0:
                raise asyncio.TimeoutError
            try:
                return await asyncio.wait_for(reader.readline(), left)
            except (ValueError, asyncio.LimitOverrunError):
                raise _BadRequest(431, too_long)

        try:
            line = await readline("request line too long")
            while line in (b"\r\n", b"\n"):  # tolerate stray CRLF between requests
                line = await readline("request line too long")
            if not line:
                return None
            return await self._parse_head(line, readline)
        except asyncio.TimeoutError:
            return None

    @staticmethod
    async def _parse_head(line, readline):
        parts = line.decode("latin-1").strip().split(" ")
        if (
            len(parts) != 3
            or not parts[2].startswith("HTTP/1.")
            or not parts[1].startswith("/")
        ):
            raise _BadRequest(400, "malformed request line")
        method, target, version = parts
        headers = {}
        for _ in range(MAX_HEADERS + 1):
            hline = await readline("header line too long")
            if hline in (b"\r\n", b"\n", b""):
                return method.upper(), target, version, headers
            k, sep, v = hline.decode("latin-1").partition(":")
            if not sep:
                raise _BadRequest(400, "malformed header")
            k = k.strip().lower()
            v = v.strip()
            headers[k] = headers[k] + ", " + v if k in headers else v
        raise _BadRequest(431, "too many headers")

    @staticmethod
    def _keep_alive(version, headers):
        conn = headers.get("connection", "").lower()
        if version == "HTTP/1.0":
            return "keep-alive" in conn
        return "close" not in conn

    async def _handle(self, req):
        try:
            resp = await self.router.dispatch(req)
            if not isinstance(resp, Response):
                raise TypeError(
                    "handler returned %r, not a Response" % type(resp).__name__
                )
            for k, v in resp.headers:
                check_header(k, v)
            return resp
        except HTTPError as e:
            return e.response()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("handler error: %s %s", req.method, req.path)
            return error_response(500, "internal server error")

    @staticmethod
    def _conditional(req, resp):
        ims = req.headers.get("if-modified-since")
        if resp.status != 200 or resp.mtime is None or not ims:
            return resp
        try:
            when = email.utils.parsedate_to_datetime(ims).timestamp()
        except (TypeError, ValueError, IndexError):
            return resp
        if resp.mtime <= when:
            keep = [
                (k, v)
                for k, v in resp.headers
                if k.lower() in ("last-modified", "cache-control")
            ]
            return Response(304, b"", keep)
        return resp

    @staticmethod
    def _head_bytes(status, headers):
        lines = ["HTTP/1.1 %d %s" % (status, _reason(status))]
        lines += ["%s: %s" % (k, v) for k, v in headers]
        return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")

    def _base_headers(self, resp, keep_alive):
        headers = [
            (k, v)
            for k, v in resp.headers
            if k.lower() not in ("content-length", "transfer-encoding", "connection")
        ]
        headers.append(("Date", email.utils.formatdate(usegmt=True)))
        headers.append(("Connection", "keep-alive" if keep_alive else "close"))
        return headers

    async def _write_simple(self, writer, resp, close):
        headers = self._base_headers(resp, not close)
        headers.append(("Content-Length", str(len(resp.body))))
        writer.write(self._head_bytes(resp.status, headers) + resp.body)
        await writer.drain()

    async def _linger(self, reader, writer):
        """Half-close and discard what the client is still sending, so the 413 isn't lost to a RST."""
        try:
            if writer.can_write_eof():
                writer.write_eof()
            deadline = time.monotonic() + LINGER_TIMEOUT
            seen = 0
            while seen < LINGER_MAX:
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                chunk = await asyncio.wait_for(reader.read(65536), left)
                if not chunk:
                    break
                seen += len(chunk)
        except (asyncio.TimeoutError, ConnectionError, OSError):
            pass

    async def _write_response(self, writer, reader, req, resp, keep_alive):
        head_only = req.method == "HEAD" or resp.status in (204, 304)
        headers = self._base_headers(resp, keep_alive)
        body = resp.body

        if isinstance(resp, SSE):
            writer.write(self._head_bytes(resp.status, headers))
            await writer.drain()
            if not head_only:
                await self._write_sse(writer, reader, resp)
            else:
                await _aclose(resp.events)
            return

        if isinstance(body, bytes):
            if resp.status != 304:
                headers.append(("Content-Length", str(len(body))))
            writer.write(
                self._head_bytes(resp.status, headers) + (b"" if head_only else body)
            )
            await writer.drain()
            return

        if isinstance(body, _FileBody):
            headers.append(("Content-Length", str(body.size)))
            writer.write(self._head_bytes(resp.status, headers))
            if not head_only:
                with open(body.path, "rb") as f:
                    while True:
                        chunk = f.read(FILE_CHUNK)
                        if not chunk:
                            break
                        writer.write(chunk)
                        await writer.drain()
            await writer.drain()
            return

        # async iterator: chunked on HTTP/1.1, raw-until-close on HTTP/1.0
        chunked = req.version != "HTTP/1.0"
        if chunked:
            headers.append(("Transfer-Encoding", "chunked"))
        writer.write(self._head_bytes(resp.status, headers))
        await writer.drain()
        if head_only:
            await _aclose(body)
            return
        try:
            async for chunk in body:
                if not chunk:
                    continue
                if chunked:
                    writer.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                else:
                    writer.write(chunk)
                await writer.drain()
            if chunked:
                writer.write(b"0\r\n\r\n")
                await writer.drain()
        finally:
            await _aclose(body)

    async def _write_sse(self, writer, reader, resp):
        ping = resp.ping if resp.ping is not None else self.sse_ping
        events = resp.events.__aiter__()
        # Watching the reader is how a client disconnect is noticed while no event is due.
        eof = asyncio.ensure_future(reader.read(1))
        nxt = None
        try:
            while True:
                if nxt is None:
                    nxt = asyncio.ensure_future(events.__anext__())
                done, _ = await asyncio.wait(
                    {nxt, eof}, timeout=ping, return_when=asyncio.FIRST_COMPLETED
                )
                if eof in done:
                    return  # client went away (or sent data on an SSE connection)
                if nxt in done:
                    try:
                        event, id, data = nxt.result()
                    except StopAsyncIteration:
                        return
                    finally:
                        nxt = None
                    writer.write(format_sse(event, id, data))
                else:
                    writer.write(b": ping\n\n")
                await writer.drain()
        finally:
            for fut in (nxt, eof):
                if fut is None:
                    continue
                if fut.done():
                    if not fut.cancelled():
                        fut.exception()  # mark retrieved: no "never retrieved" warning
                    continue
                fut.cancel()
                try:
                    await fut
                except BaseException:
                    pass
            await _aclose(events)


async def _aclose(it):
    aclose = getattr(it, "aclose", None)
    if aclose is None:
        aclose = getattr(it, "close", None)
    if aclose is None:
        return
    try:
        result = aclose()
        if inspect.isawaitable(result):
            await result
    except Exception:
        log.debug("closing stream iterator failed", exc_info=True)
