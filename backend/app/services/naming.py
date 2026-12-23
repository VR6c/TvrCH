"""Export file naming templates, e.g. "{title_a} x {title_b} [{bpm}bpm {key}]"."""
from __future__ import annotations

import re
import time
from typing import Callable

PLACEHOLDERS = ("title_a", "title_b", "bpm", "key", "camelot", "date", "time", "format")
DEFAULT_TEMPLATE = "{title_a} x {title_b} [{bpm}bpm {key}]"
_TOKEN = re.compile(r"\{(\w*)\}")
_BAD = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def validate_template(template: str) -> None:
    """Raise ValueError for unknown placeholders or stray braces."""
    for m in _TOKEN.finditer(template):
        if m.group(1) not in PLACEHOLDERS:
            raise ValueError(f"unknown placeholder {{{m.group(1)}}}; use {', '.join('{' + p + '}' for p in PLACEHOLDERS)}")
    if "{" in _TOKEN.sub("", template) or "}" in _TOKEN.sub("", template):
        raise ValueError("unbalanced braces in the name template")


def safe_filename(text: str, limit: int = 80) -> str:
    """A name that is safe on macOS, Windows and Linux and cannot climb out of a folder."""
    s = _BAD.sub(" ", text).replace("..", ".")
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s[:limit].rstrip(" .")


def render_name(template: str, values: dict[str, str]) -> str:
    validate_template(template)
    return safe_filename(_TOKEN.sub(lambda m: str(values.get(m.group(1), "")), template))


def sample_values() -> dict[str, str]:
    return {"title_a": "Collect Money", "title_b": "Night Drive", "bpm": "140", "key": "Em", "camelot": "9A",
            "date": time.strftime("%Y-%m-%d"), "time": time.strftime("%H%M"), "format": "wav24"}


def unique(name: str, exists: Callable[[str], bool]) -> str:
    """name, or "name (2)", "name (3)"... so an earlier export is never overwritten."""
    if not exists(name):
        return name
    n = 2
    while exists(f"{name} ({n})"):
        n += 1
    return f"{name} ({n})"
