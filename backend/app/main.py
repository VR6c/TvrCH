from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.hub import ProgressHub
from app.api.routes import router, ws_router
from app.core.config import Settings, load_settings
from app.core.db import Database
from app.core.fsutil import sweep_orphans
from app.core.logging import get_logger, setup_logging
from app.workers.handlers import HANDLERS
from app.workers.queue import JobManager

log = get_logger("main")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    settings.ensure_dirs()
    setup_logging(settings.log_dir)
    db = Database(settings.db_path)
    hub = ProgressHub()
    jobs = JobManager(settings, db, HANDLERS)
    if not db.has_active_jobs():  # a live CLI run elsewhere may own partial files
        for p in sweep_orphans(settings.projects_root):
            log.warning("removed orphaned partial artifact %s", p)
    jobs.listeners.append(hub.publish)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        hub.bind_loop(asyncio.get_running_loop())
        yield
        jobs.shutdown()

    app = FastAPI(title="TVR-Mashup Studio", version="0.1.0", lifespan=lifespan)
    app.state.settings, app.state.db, app.state.hub, app.state.jobs = settings, db, hub, jobs
    app.state.peaks = {}
    # The renderer origin is http://localhost:5173 (dev) or file:// (prod); every route is token-gated and
    # the server only listens on 127.0.0.1, so a permissive origin list does not widen exposure.
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    app.include_router(router)
    app.include_router(ws_router)

    @app.get("/healthz")
    def healthz():
        return {"ok": True}

    return app


def run() -> None:
    import uvicorn

    s = load_settings()
    # Electron reads this line from stdout to learn the session token (NFR-05).
    print(f"TVR_READY host={s.host} port={s.port} token={s.token}", flush=True)
    uvicorn.run(create_app(s), host=s.host, port=s.port, log_level="warning")


if __name__ == "__main__":
    run()
