"""WebSocket progress hub (FR-16). Worker threads publish; the event loop fans out."""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import WebSocket


class ProgressHub:
    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)

    def publish(self, event: dict[str, Any]) -> None:
        """Thread-safe; called from worker threads."""
        if self._loop and self._clients and not self._loop.is_closed():
            asyncio.run_coroutine_threadsafe(self._broadcast(event), self._loop)

    async def _broadcast(self, event: dict[str, Any]) -> None:
        for ws in list(self._clients):
            try:
                await ws.send_json(event)
            except Exception:
                self._clients.discard(ws)
