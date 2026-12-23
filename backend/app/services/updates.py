"""Update check against a user-configured JSON feed: {"version": "1.2.3", "url": "...", "notes": "..."}.

This only reports that a newer version exists; downloading and installing is left to the user.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlparse

MAX_BYTES = 64 * 1024


class UpdateError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def version_tuple(v: str) -> tuple[int, ...]:
    m = re.match(r"^\s*v?(\d+(?:\.\d+){0,3})", v or "")
    if not m:
        raise ValueError(f"not a version: {v!r}")
    return tuple(int(x) for x in m.group(1).split("."))


def _http_url(u: str, what: str) -> str:
    p = urlparse(u)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise UpdateError("UPDATE_FEED_INVALID", f"{what} must be an http(s) URL")
    return u


def check(feed_url: str, current: str, timeout: float = 5.0) -> dict[str, Any]:
    _http_url(feed_url, "the update feed")
    req = urllib.request.Request(feed_url, headers={"User-Agent": "tvr-mashup-studio"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 (scheme checked above)
            raw = r.read(MAX_BYTES + 1)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise UpdateError("UPDATE_FEED_UNREACHABLE", f"could not reach the update feed: {e}") from e
    if len(raw) > MAX_BYTES:
        raise UpdateError("UPDATE_FEED_INVALID", "the update feed is too large")
    try:
        feed = json.loads(raw)
        latest = str(feed["version"])
        newer = version_tuple(latest) > version_tuple(current)
    except (ValueError, KeyError, TypeError) as e:
        raise UpdateError("UPDATE_FEED_INVALID", f"the update feed is not valid: {e}") from e
    url = feed.get("url")
    return {
        "available": newer, "current": current, "latest": latest,
        "url": _http_url(url, "the download link") if (newer and url) else None,
        "notes": str(feed.get("notes", ""))[:2000] if newer else "", "checked_at": time.time(),
    }
