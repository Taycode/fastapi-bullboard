from __future__ import annotations

import asyncio
import json

from fastapi import Request
from fastapi.responses import StreamingResponse

from .adapter import BullMQAdapter
from .board import BullBoard


async def _counts_payload(board: BullBoard) -> dict:
    """Gather job counts for all queues concurrently."""
    async def fetch(adapter: BullMQAdapter):
        counts = await adapter.get_job_counts()
        return adapter.name, counts.model_dump()

    results = await asyncio.gather(*[fetch(a) for a in board.get_all_queues()])
    return dict(results)


async def _sse_generator(board: BullBoard):
    """
    Async generator that yields SSE-formatted job count updates every 2 seconds.
    The browser JS listens on this to update counts in real time without polling.
    """
    while True:
        try:
            payload = await _counts_payload(board)
            yield f"data: {json.dumps(payload)}\n\n"
        except Exception as exc:
            # Send an error event so the client knows something went wrong
            yield f"event: error\ndata: {json.dumps({'error': str(exc)})}\n\n"
        await asyncio.sleep(2)


async def events_endpoint(request: Request) -> StreamingResponse:
    """
    GET /api/events
    Server-Sent Events stream — pushes live job counts every 2 seconds.
    """
    board: BullBoard = request.app.state.board

    return StreamingResponse(
        _sse_generator(board),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",   # disable Nginx buffering for SSE
            "Connection": "keep-alive",
        },
    )
