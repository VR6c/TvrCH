"""SQLite-backed job queue with a concurrency cap for heavy jobs (spec section 8)."""
from __future__ import annotations

import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from app.core.config import Settings
from app.core.db import Database
from app.core.logging import get_logger, job_id_var, track_id_var

log = get_logger("queue")

HEAVY_TYPES = {"separate", "render"}
TERMINAL = {"completed", "failed", "canceled"}


class JobError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class Canceled(Exception):
    pass


class JobContext:
    def __init__(self, manager: "JobManager", job_id: str, cancel_event: threading.Event):
        self._m, self.job_id, self._cancel = manager, job_id, cancel_event
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self.final_message: str | None = None  # shown instead of "done" when the job completes

    @property
    def settings(self) -> Settings:
        return self._m.settings

    @property
    def db(self) -> Database:
        return self._m.db

    def progress(self, fraction: float, message: str = "") -> None:
        self._m._update(self.job_id, progress=max(0.0, min(1.0, fraction)), message=message)

    def check_cancel(self) -> None:
        if self._cancel.is_set():
            raise Canceled()

    def register_proc(self, proc: subprocess.Popen | None) -> None:
        with self._lock:
            self._proc = proc
        if proc is not None and self._cancel.is_set():
            proc.terminate()

    def terminate_proc(self) -> None:
        with self._lock:
            if self._proc and self._proc.poll() is None:
                self._proc.terminate()


Handler = Callable[[JobContext, dict[str, Any]], list[str]]


class JobManager:
    def __init__(self, settings: Settings, db: Database, handlers: dict[str, Handler]):
        self.settings, self.db, self.handlers = settings, db, handlers
        self._heavy = ThreadPoolExecutor(settings.heavy_concurrency, thread_name_prefix="tvr-heavy")
        self._light = ThreadPoolExecutor(settings.light_concurrency, thread_name_prefix="tvr-light")
        self._cancels: dict[str, threading.Event] = {}
        self._ctxs: dict[str, JobContext] = {}
        self._lock = threading.Lock()
        self.listeners: list[Callable[[dict[str, Any]], None]] = []
        db.fail_stale_jobs()

    # ---- events
    def _emit(self, job_id: str) -> None:
        job = self.db.get_job(job_id)
        if not job:
            return
        event = {k: job[k] for k in ("job_id", "type", "status", "progress", "message", "error_code",
                                     "artifacts", "track_id", "project_id")}
        event["stage"] = job["message"]
        for cb in list(self.listeners):
            try:
                cb(event)
            except Exception:
                log.exception("listener failed")

    def _update(self, job_id: str, **fields: Any) -> None:
        self.db.update_job(job_id, **fields)
        self._emit(job_id)

    # ---- public
    def submit(self, type_: str, params: dict[str, Any], track_id: str | None = None,
               project_id: str | None = None) -> dict[str, Any]:
        if type_ not in self.handlers:
            raise ValueError(f"unknown job type {type_}")
        job_id = uuid.uuid4().hex[:16]
        self.db.insert_job({"job_id": job_id, "type": type_, "params": params,
                            "track_id": track_id, "project_id": project_id})
        with self._lock:
            self._cancels[job_id] = threading.Event()
        pool = self._heavy if type_ in HEAVY_TYPES else self._light
        pool.submit(self._run, job_id, type_, params)
        self._emit(job_id)
        return self.db.get_job(job_id)  # type: ignore[return-value]

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job or job["status"] in TERMINAL:
            return job
        with self._lock:
            ev = self._cancels.get(job_id)
            ctx = self._ctxs.get(job_id)
        if ev:
            ev.set()
        if ctx:
            ctx.terminate_proc()
        if job["status"] == "queued":
            self._update(job_id, status="canceled", message="canceled before start")
        return self.db.get_job(job_id)

    def wait(self, job_id: str, timeout: float = 60.0) -> dict[str, Any]:
        end = time.time() + timeout
        while time.time() < end:
            job = self.db.get_job(job_id)
            if job and job["status"] in TERMINAL:
                return job
            time.sleep(0.02)
        raise TimeoutError(job_id)

    def shutdown(self) -> None:
        for ev in list(self._cancels.values()):
            ev.set()
        for ctx in list(self._ctxs.values()):
            ctx.terminate_proc()
        self._heavy.shutdown(wait=False, cancel_futures=True)
        self._light.shutdown(wait=False, cancel_futures=True)

    # ---- worker body
    def _run(self, job_id: str, type_: str, params: dict[str, Any]) -> None:
        job_id_var.set(job_id)
        track_id_var.set(params.get("track_id"))
        ev = self._cancels[job_id]
        if ev.is_set() or (self.db.get_job(job_id) or {}).get("status") == "canceled":
            self._update(job_id, status="canceled", message="canceled before start")
            return
        ctx = JobContext(self, job_id, ev)
        with self._lock:
            self._ctxs[job_id] = ctx
        self._update(job_id, status="running", message="starting")
        try:
            artifacts = self.handlers[type_](ctx, params)
            ctx.check_cancel()
            self._update(job_id, status="completed", progress=1.0, message=ctx.final_message or "done", artifacts=artifacts)
        except Canceled:
            self._update(job_id, status="canceled", message="canceled")
        except JobError as e:
            log.error("job failed: %s", e)
            self._update(job_id, status="failed", error_code=e.code, message=str(e))
        except Exception as e:  # services raise their own coded errors
            code = getattr(e, "code", "INTERNAL_ERROR")
            log.exception("job crashed")
            self._update(job_id, status="failed", error_code=code, message=str(e))
        finally:
            with self._lock:
                self._ctxs.pop(job_id, None)
                self._cancels.pop(job_id, None)
