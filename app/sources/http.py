"""``http`` sources and the shared HTTP helper (actions, ``ctx.http_json``)."""

import asyncio
import http.client
import json
import socket
import urllib.error
import urllib.request

from app.sources import SourceError, timeout_of

ERROR_BODY_CHARS = 300
MAX_RESPONSE_BYTES = 10 * 1024 * 1024


def _decode(data, headers):
    charset = headers.get_content_charset() or "utf-8"
    try:
        return data.decode(charset, errors="replace")
    except LookupError:
        return data.decode("utf-8", errors="replace")


def _parse(text, ctype, strict_json):
    try:
        return json.loads(text)
    except ValueError:
        if strict_json or "json" in ctype:
            raise SourceError("invalid JSON response")
        return text


def _blocking(method, url, headers, body, timeout, strict_json):
    headers = {str(k): str(v) for k, v in (headers or {}).items()}
    data = None
    if isinstance(body, (dict, list)):
        data = json.dumps(body).encode("utf-8")
        if not any(k.lower() == "content-type" for k in headers):
            headers["Content-Type"] = "application/json"
    elif body is not None:
        data = str(body).encode("utf-8")
    try:
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read(MAX_RESPONSE_BYTES + 1)
            if len(data) > MAX_RESPONSE_BYTES:
                raise SourceError("response too large")
            text = _decode(data, resp.headers)
            ctype = resp.headers.get_content_type()
    except urllib.error.HTTPError as e:
        snippet = _decode(e.read(4096), e.headers)[:ERROR_BODY_CHARS]
        raise SourceError("HTTP %d: %s" % (e.code, snippet))
    except urllib.error.URLError as e:
        raise SourceError("request failed: %s" % (e.reason,))
    except (socket.timeout, TimeoutError):
        raise SourceError("request timed out after %gs" % timeout)
    # These messages can quote the URL (which may hold a secret), so keep only
    # the exception type.
    except http.client.HTTPException as e:
        raise SourceError("request failed: %s" % type(e).__name__)
    except ValueError:
        raise SourceError("request failed: invalid URL")
    except OSError as e:
        raise SourceError("request failed: %s" % (e.strerror or type(e).__name__))
    return _parse(text, ctype, strict_json)


async def request(spec, src=None, strict_json=False):
    """Perform an already-rendered ``{method, url, headers, body, timeout}``."""
    if not spec.get("url"):
        raise SourceError("request.url is required")
    timeout = timeout_of(src, spec)
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        None,
        _blocking,
        (spec.get("method") or "GET").upper(),
        spec["url"],
        spec.get("headers"),
        spec.get("body"),
        timeout,
        strict_json,
    )


async def fetch(src, ctx):
    return await request(src.get("request") or {}, src)
