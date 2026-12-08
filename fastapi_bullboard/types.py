from __future__ import annotations

from enum import Enum
from typing import Any

from pydantic import BaseModel


class JobStatus(str, Enum):
    waiting = "waiting"
    active = "active"
    completed = "completed"
    failed = "failed"
    delayed = "delayed"
    paused = "paused"
    waiting_children = "waiting-children"


class JobCounts(BaseModel):
    waiting: int = 0
    active: int = 0
    completed: int = 0
    failed: int = 0
    delayed: int = 0
    paused: int = 0
    waiting_children: int = 0


class QueueJob(BaseModel):
    id: str
    name: str
    data: dict[str, Any]
    status: JobStatus
    progress: int | float
    attempts_made: int
    timestamp: int              # job created at (epoch ms)
    processed_on: int | None    # when a worker picked it up
    finished_on: int | None     # when it completed/failed
    failed_reason: str | None
    stacktrace: list[str]
    opts: dict[str, Any]
    returnvalue: Any = None      # what the worker returned (completed jobs)
    delay: int = 0               # ms after `timestamp` that a delayed job becomes runnable

    model_config = {"populate_by_name": True}


class QueueInfo(BaseModel):
    name: str
    display_name: str
    description: str
    counts: JobCounts
    is_paused: bool
    read_only: bool
    workers: int


class JobsPage(BaseModel):
    """Paginated list of jobs for a queue."""
    queue: QueueInfo
    jobs: list[QueueJob]
    status: JobStatus
    page: int
    page_size: int


class ActionResponse(BaseModel):
    """Generic success response for write operations."""
    ok: bool = True
    message: str = "Done"


class RedisStats(BaseModel):
    """Basic Redis server info."""
    version: str
    mode: str
    os: str
    uptime_days: int
    used_memory_human: str
    connected_clients: int
    blocked_clients: int
    total_commands_processed: int
