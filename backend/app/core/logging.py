"""Structured JSON logs with job_id / track_id correlation (NFR-07)."""
from __future__ import annotations

import contextvars
import json
import logging
import logging.handlers
from pathlib import Path

job_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("job_id", default=None)
track_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("track_id", default=None)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            "job_id": job_id_var.get(),
            "track_id": track_id_var.get(),
        }
        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)
        return json.dumps(payload)


def setup_logging(log_dir: Path, level: int = logging.INFO) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger("tvr")
    if getattr(root, "_tvr_configured", False):
        return
    root.setLevel(level)
    fmt = JsonFormatter()
    fileh = logging.handlers.RotatingFileHandler(log_dir / "tvr.log", maxBytes=5_000_000, backupCount=5)
    fileh.setFormatter(fmt)
    stream = logging.StreamHandler()
    stream.setFormatter(fmt)
    root.addHandler(fileh)
    root.addHandler(stream)
    root._tvr_configured = True  # type: ignore[attr-defined]


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(f"tvr.{name}")
