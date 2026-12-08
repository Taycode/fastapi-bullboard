from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import HTMLResponse

from .adapter import BullMQAdapter
from .sse import events_endpoint
from .types import ActionResponse, JobStatus, JobsPage, QueueInfo, RedisStats


def _get_board(request: Request):
    """Helper to pull the BullBoard instance off app state."""
    return request.app.state.board


def _get_adapter(request: Request, queue_name: str) -> BullMQAdapter:
    """Look up a queue adapter by name, raise 404 if not found."""
    board = _get_board(request)
    adapter = board.get_queue(queue_name)
    if adapter is None:
        raise HTTPException(status_code=404, detail=f"Queue {queue_name!r} not found")
    return adapter


def build_router() -> APIRouter:
    router = APIRouter()

    # ------------------------------------------------------------------ #
    #  UI entry point — serves the dashboard HTML
    # ------------------------------------------------------------------ #

    @router.get("/", response_class=HTMLResponse, include_in_schema=False)
    @router.get("/queue/{queue_name}", response_class=HTMLResponse, include_in_schema=False)
    @router.get("/queue/{queue_name}/{job_id}", response_class=HTMLResponse, include_in_schema=False)
    async def dashboard(request: Request):
        templates = request.app.state.templates
        return templates.TemplateResponse(
            request,
            "index.html",
            {
                "title": request.app.state.title,
                # Where the board is mounted (e.g. "/admin/queues"), so asset and API
                # URLs work no matter how deep the page URL is.
                "base": request.scope.get("root_path", "").rstrip("/"),
            },
        )

    # ------------------------------------------------------------------ #
    #  SSE — live updates
    # ------------------------------------------------------------------ #

    @router.get("/api/events", include_in_schema=False)
    async def sse(request: Request):
        return await events_endpoint(request)

    # ------------------------------------------------------------------ #
    #  Queues — read
    # ------------------------------------------------------------------ #

    @router.get("/api/queues", response_model=list[QueueInfo])
    async def list_queues(request: Request):
        """Return all registered queues with their current job counts."""
        board = _get_board(request)
        import asyncio
        return await asyncio.gather(*[a.get_info() for a in board.get_all_queues()])

    @router.get("/api/queues/{queue_name}", response_model=JobsPage)
    async def get_queue(
        request: Request,
        queue_name: str,
        status: JobStatus = JobStatus.waiting,
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=20, ge=1, le=100),
    ):
        """Return a single queue's info + a paginated list of jobs by status."""
        adapter = _get_adapter(request, queue_name)
        start = (page - 1) * page_size
        end = start + page_size - 1

        info, jobs = await _gather(
            adapter.get_info(),
            adapter.get_jobs([status], start, end),
        )
        return JobsPage(queue=info, jobs=jobs, status=status, page=page, page_size=page_size)

    @router.get("/api/queues/{queue_name}/{job_id}")
    async def get_job(request: Request, queue_name: str, job_id: str):
        """Return a single job's full detail."""
        adapter = _get_adapter(request, queue_name)
        job = await adapter.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job {job_id!r} not found")
        return job

    @router.get("/api/queues/{queue_name}/{job_id}/logs")
    async def get_job_logs(request: Request, queue_name: str, job_id: str):
        """Return the log lines for a specific job."""
        adapter = _get_adapter(request, queue_name)
        logs = await adapter.get_job_logs(job_id)
        return {"job_id": job_id, "logs": logs}

    # ------------------------------------------------------------------ #
    #  Queues — write
    # ------------------------------------------------------------------ #

    @router.post("/api/queues/{queue_name}/pause", response_model=ActionResponse)
    async def pause_queue(request: Request, queue_name: str):
        return await _get_adapter(request, queue_name).pause()

    @router.post("/api/queues/{queue_name}/resume", response_model=ActionResponse)
    async def resume_queue(request: Request, queue_name: str):
        return await _get_adapter(request, queue_name).resume()

    @router.post("/api/queues/{queue_name}/empty", response_model=ActionResponse)
    async def empty_queue(request: Request, queue_name: str):
        return await _get_adapter(request, queue_name).empty()

    @router.post("/api/queues/{queue_name}/clean/{status}", response_model=ActionResponse)
    async def clean_queue(
        request: Request,
        queue_name: str,
        status: str,
        grace_ms: int = Query(default=0, ge=0),
        limit: int = Query(default=1000, ge=1),
    ):
        return await _get_adapter(request, queue_name).clean(status, grace_ms, limit)

    @router.post("/api/queues/{queue_name}/retry-all", response_model=ActionResponse)
    async def retry_all(request: Request, queue_name: str):
        return await _get_adapter(request, queue_name).retry_all()

    @router.post("/api/queues/{queue_name}/{job_id}/retry", response_model=ActionResponse)
    async def retry_job(request: Request, queue_name: str, job_id: str):
        return await _get_adapter(request, queue_name).retry_job(job_id)

    # ------------------------------------------------------------------ #
    #  Stats
    # ------------------------------------------------------------------ #

    @router.get("/api/stats", response_model=RedisStats)
    async def redis_stats(request: Request):
        """Return basic Redis server info."""
        board = _get_board(request)
        adapters = board.get_all_queues()
        if not adapters:
            raise HTTPException(status_code=503, detail="No queues registered")

        # Use the first adapter's Redis connection to get server info
        client = adapters[0].queue.client
        info: dict = await client.info()

        return RedisStats(
            version=info.get("redis_version", "unknown"),
            mode=info.get("redis_mode", "standalone"),
            os=info.get("os", "unknown"),
            uptime_days=info.get("uptime_in_days", 0),
            used_memory_human=info.get("used_memory_human", "0B"),
            connected_clients=info.get("connected_clients", 0),
            blocked_clients=info.get("blocked_clients", 0),
            total_commands_processed=info.get("total_commands_processed", 0),
        )

    return router


# ------------------------------------------------------------------ #
#  Internal helper
# ------------------------------------------------------------------ #

async def _gather(*coros):
    """Run multiple coroutines concurrently and return results in order."""
    import asyncio
    return await asyncio.gather(*coros)
