"""SQLite persistence: tracks, jobs, cache index."""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
  track_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  title TEXT,
  source_path TEXT,
  wav_path TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  loudness TEXT NOT NULL DEFAULT '{}',
  analysis TEXT,
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_sha ON tracks(sha256);
CREATE TABLE IF NOT EXISTS jobs (
  job_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  error_code TEXT,
  artifacts TEXT NOT NULL DEFAULT '[]',
  params TEXT NOT NULL DEFAULT '{}',
  track_id TEXT,
  project_id TEXT,
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  created REAL NOT NULL
);
"""


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(SCHEMA)
            cols = {r["name"] for r in self._conn.execute("PRAGMA table_info(jobs)")}
            if "resumed_by" not in cols:  # interrupted jobs that were re-run or dismissed
                self._conn.execute("ALTER TABLE jobs ADD COLUMN resumed_by TEXT")
            if "owner_pid" not in cols:  # migration for databases created before owner tracking
                self._conn.execute("ALTER TABLE jobs ADD COLUMN owner_pid INTEGER")

    def execute(self, sql: str, args: tuple = ()) -> None:
        with self._lock:
            self._conn.execute(sql, args)

    def query(self, sql: str, args: tuple = ()) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    def one(self, sql: str, args: tuple = ()) -> dict[str, Any] | None:
        rows = self.query(sql, args)
        return rows[0] if rows else None

    # ---- tracks
    def insert_track(self, t: dict[str, Any]) -> None:
        self.execute(
            "INSERT INTO tracks(track_id,project_id,sha256,title,source_path,wav_path,metadata,loudness,created)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (t["track_id"], t["project_id"], t["sha256"], t.get("title"), t.get("source_path"),
             t["wav_path"], json.dumps(t.get("metadata", {})), json.dumps(t.get("loudness", {})), time.time()),
        )

    def get_track(self, track_id: str) -> dict[str, Any] | None:
        r = self.one("SELECT * FROM tracks WHERE track_id=?", (track_id,))
        return _decode_track(r) if r else None

    def list_tracks(self, project_id: str | None = None) -> list[dict[str, Any]]:
        if project_id:
            rows = self.query("SELECT * FROM tracks WHERE project_id=? ORDER BY created", (project_id,))
        else:
            rows = self.query("SELECT * FROM tracks ORDER BY created")
        return [_decode_track(r) for r in rows]

    def set_analysis(self, track_id: str, analysis: dict[str, Any]) -> None:
        self.execute("UPDATE tracks SET analysis=? WHERE track_id=?", (json.dumps(analysis), track_id))

    # ---- jobs
    def insert_job(self, j: dict[str, Any]) -> None:
        now = time.time()
        self.execute(
            "INSERT INTO jobs(job_id,type,status,progress,message,params,track_id,project_id,created,updated,owner_pid)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (j["job_id"], j["type"], "queued", 0.0, "queued", json.dumps(j.get("params", {}), default=str),
             j.get("track_id"), j.get("project_id"), now, now, os.getpid()),
        )

    def update_job(self, job_id: str, **fields: Any) -> None:
        if "artifacts" in fields:
            fields["artifacts"] = json.dumps(fields["artifacts"])
        fields["updated"] = time.time()
        cols = ", ".join(f"{k}=?" for k in fields)
        self.execute(f"UPDATE jobs SET {cols} WHERE job_id=?", (*fields.values(), job_id))

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        r = self.one("SELECT * FROM jobs WHERE job_id=?", (job_id,))
        if r:
            r["artifacts"] = json.loads(r["artifacts"])
            r["params"] = json.loads(r["params"])
        return r

    def fail_stale_jobs(self) -> None:
        """Fail jobs whose owning process is gone. Jobs owned by a live process (e.g. a CLI run
        alongside the sidecar) must be left alone."""
        for r in self.query("SELECT job_id, owner_pid FROM jobs WHERE status IN ('queued','running')"):
            if r["owner_pid"] and r["owner_pid"] != os.getpid() and _pid_alive(r["owner_pid"]):
                continue
            self.execute(
                "UPDATE jobs SET status='failed', error_code='SIDECAR_RESTART', message='owner process exited'"
                " WHERE job_id=?", (r["job_id"],))

    def has_active_jobs(self) -> bool:
        return bool(self.query("SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1"))

    def find_track_by_sha(self, sha256: str) -> dict[str, Any] | None:
        r = self.one("SELECT * FROM tracks WHERE sha256=? ORDER BY created LIMIT 1", (sha256,))
        return _decode_track(r) if r else None

    def update_track_source(self, track_id: str, source_path: str) -> None:
        self.execute("UPDATE tracks SET source_path=? WHERE track_id=?", (source_path, track_id))

    def list_interrupted(self) -> list[dict[str, Any]]:
        rows = self.query("SELECT job_id FROM jobs WHERE error_code='SIDECAR_RESTART' AND resumed_by IS NULL ORDER BY created")
        return [j for j in (self.get_job(r["job_id"]) for r in rows) if j]

    def mark_resumed(self, job_id: str, by: str) -> None:
        self.execute("UPDATE jobs SET resumed_by=? WHERE job_id=?", (by, job_id))

    # ---- cache
    def cache_get(self, key: str) -> dict[str, Any] | None:
        r = self.one("SELECT * FROM cache WHERE key=?", (key,))
        return json.loads(r["value"]) if r else None

    def cache_put(self, key: str, kind: str, value: dict[str, Any]) -> None:
        self.execute(
            "INSERT OR REPLACE INTO cache(key,kind,value,created) VALUES(?,?,?,?)",
            (key, kind, json.dumps(value), time.time()),
        )


def _decode_track(r: dict[str, Any]) -> dict[str, Any]:
    r["metadata"] = json.loads(r["metadata"])
    r["loudness"] = json.loads(r["loudness"])
    r["analysis"] = json.loads(r["analysis"]) if r["analysis"] else None
    return r


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True
