"""
End-to-end tests against a real Redis (REDIS_URL, default redis://localhost:6379).

Each test uses its own uniquely named queues and deletes their keys afterwards.
"""

from __future__ import annotations

import asyncio
import os
import uuid

import httpx
import pytest
import redis.asyncio as aioredis
from bullmq import Queue, Worker
from fastapi import Depends, FastAPI, Header, HTTPException

from fastapi_bullboard import BullBoard, BullMQAdapter

REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379")
MOUNT = "/admin/queues"


@pytest.fixture
async def queues():
    """A writable and a read-only queue with unique names; cleaned up after."""
    suffix = uuid.uuid4().hex[:8]
    q = Queue(f"test-{suffix}", {"connection": REDIS_URL})
    ro = Queue(f"test-ro-{suffix}", {"connection": REDIS_URL})
    yield q, ro
    await q.close()
    await ro.close()
    r = aioredis.from_url(REDIS_URL)
    async for key in r.scan_iter(f"bull:test-*{suffix}*"):
        await r.delete(key)
    await r.aclose()


def make_client(board: BullBoard) -> httpx.AsyncClient:
    app = FastAPI()
    app.mount(MOUNT, board.app)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def run_worker_until(queue: Queue, expected: int) -> None:
    """Process jobs; jobs named 'boom' fail. Stops once `expected` jobs finished."""
    finished = asyncio.Event()
    seen = 0

    async def process(job, token):
        nonlocal seen
        seen += 1
        if seen >= expected:
            asyncio.get_running_loop().call_later(0.3, finished.set)
        if job.name == "boom":
            raise RuntimeError("it broke")
        await job.log("did the thing")
        return {"ok": True}

    worker = Worker(queue.name, process, {"connection": REDIS_URL})
    await asyncio.wait_for(finished.wait(), 10)
    await worker.close()


async def test_lists_queues_with_counts(queues):
    q, ro = queues
    await q.add("a", {"n": 1})
    await q.add("b", {"n": 2})
    board = BullBoard([BullMQAdapter(q, description="mine"), BullMQAdapter(ro, read_only=True)])

    async with make_client(board) as c:
        res = await c.get(f"{MOUNT}/api/queues")

    assert res.status_code == 200
    by_name = {info["name"]: info for info in res.json()}
    assert by_name[q.name]["counts"]["waiting"] == 2
    assert by_name[q.name]["description"] == "mine"
    assert by_name[ro.name]["read_only"] is True


async def test_completed_and_failed_jobs_then_retry(queues):
    q, _ = queues
    await q.add("ok", {"x": 1})
    failed = await q.add("boom", {"x": 2})
    await run_worker_until(q, expected=2)
    board = BullBoard([BullMQAdapter(q)])

    async with make_client(board) as c:
        completed = (await c.get(f"{MOUNT}/api/queues/{q.name}?status=completed")).json()
        failed_page = (await c.get(f"{MOUNT}/api/queues/{q.name}?status=failed")).json()
        job = (await c.get(f"{MOUNT}/api/queues/{q.name}/{failed.id}")).json()
        retry = await c.post(f"{MOUNT}/api/queues/{q.name}/{failed.id}/retry")
        after = (await c.get(f"{MOUNT}/api/queues/{q.name}?status=waiting")).json()

    assert [j["name"] for j in completed["jobs"]] == ["ok"]
    assert [j["name"] for j in failed_page["jobs"]] == ["boom"]
    assert job["failed_reason"] == "it broke"
    assert retry.status_code == 200
    assert [j["id"] for j in after["jobs"]] == [failed.id]


async def test_job_logs(queues):
    q, _ = queues
    job = await q.add("ok", {})
    await run_worker_until(q, expected=1)
    board = BullBoard([BullMQAdapter(q)])

    async with make_client(board) as c:
        res = await c.get(f"{MOUNT}/api/queues/{q.name}/{job.id}/logs")

    assert res.json()["logs"] == ["did the thing"]


async def test_pause_resume(queues):
    q, _ = queues
    board = BullBoard([BullMQAdapter(q)])

    async with make_client(board) as c:
        await c.post(f"{MOUNT}/api/queues/{q.name}/pause")
        assert await q.isPaused() is True
        await c.post(f"{MOUNT}/api/queues/{q.name}/resume")
        assert await q.isPaused() is False


async def test_read_only_queue_refuses_writes(queues):
    _, ro = queues
    board = BullBoard([BullMQAdapter(ro, read_only=True)])

    async with make_client(board) as c:
        for action in ("pause", "resume", "empty", "retry-all", "clean/completed"):
            res = await c.post(f"{MOUNT}/api/queues/{ro.name}/{action}")
            assert res.status_code == 403, action


async def test_unknown_queue_is_404(queues):
    q, _ = queues
    async with make_client(BullBoard([BullMQAdapter(q)])) as c:
        res = await c.get(f"{MOUNT}/api/queues/nope")
    assert res.status_code == 404


@pytest.mark.parametrize("page", ["/", "/queue/emails", "/queue/emails/42"])
async def test_assets_resolve_from_any_page_depth(queues, page):
    """Regression: relative asset paths broke when opening a deep link."""
    q, _ = queues
    async with make_client(BullBoard([BullMQAdapter(q)])) as c:
        html = (await c.get(f"{MOUNT}{page}")).text
        js = await c.get(f"{MOUNT}/static/app.js")

    assert f'src="{MOUNT}/static/app.js"' in html
    assert f'href="{MOUNT}/static/main.css"' in html
    assert js.status_code == 200
    assert "javascript" in js.headers["content-type"]


async def test_dependencies_protect_pages_and_api(queues):
    q, _ = queues

    def require_token(x_token: str | None = Header(default=None)):
        if x_token != "secret":
            raise HTTPException(status_code=401)

    board = BullBoard([BullMQAdapter(q)], dependencies=[Depends(require_token)])

    async with make_client(board) as c:
        assert (await c.get(f"{MOUNT}/")).status_code == 401
        assert (await c.get(f"{MOUNT}/api/queues")).status_code == 401
        assert (await c.post(f"{MOUNT}/api/queues/{q.name}/empty")).status_code == 401
        ok = await c.get(f"{MOUNT}/api/queues", headers={"x-token": "secret"})
        assert ok.status_code == 200


@pytest.mark.parametrize(
    "stored, shown",
    [
        ('"it broke"', "it broke"),  # Python worker: JSON-encoded
        ("it broke", "it broke"),  # Node worker: plain
        ('{"code": 1}', '{"code": 1}'),  # JSON but not a string: leave as-is
        (None, None),
    ],
)
def test_failed_reason_from_python_and_node_workers(stored, shown):
    from fastapi_bullboard.adapter import _clean_failed_reason

    assert _clean_failed_reason(stored) == shown
