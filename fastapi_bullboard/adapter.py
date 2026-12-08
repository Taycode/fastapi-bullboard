from __future__ import annotations

import json

from typing import TYPE_CHECKING

from bullmq import Job, Queue
from fastapi import HTTPException

from .types import ActionResponse, JobCounts, JobStatus, QueueInfo, QueueJob

if TYPE_CHECKING:
    pass

# Map bullmq job status strings → our JobStatus enum
_STATUS_MAP: dict[str, JobStatus] = {
    "waiting": JobStatus.waiting,
    "active": JobStatus.active,
    "completed": JobStatus.completed,
    "failed": JobStatus.failed,
    "delayed": JobStatus.delayed,
    "paused": JobStatus.paused,
    "waiting-children": JobStatus.waiting_children,
}

# Statuses that support pagination via getJobs()
LISTABLE_STATUSES = [
    JobStatus.waiting,
    JobStatus.active,
    JobStatus.completed,
    JobStatus.failed,
    JobStatus.delayed,
    JobStatus.paused,
    JobStatus.waiting_children,
]


def _clean_failed_reason(reason: str | None) -> str | None:
    """
    The Python bullmq worker stores the failure message JSON-encoded ('"boom"'),
    the Node worker stores it plain ('boom'). Show both the same way.
    """
    if not reason:
        return reason
    try:
        decoded = json.loads(reason)
    except ValueError:
        return reason
    return decoded if isinstance(decoded, str) else reason


def _serialize_job(job: Job, status: JobStatus) -> QueueJob:
    """Convert a bullmq Job object to our QueueJob model."""
    return QueueJob(
        id=str(job.id),
        name=job.name,
        data=job.data or {},
        status=status,
        progress=job.progress if job.progress is not None else 0,
        attempts_made=job.attemptsMade or 0,
        timestamp=job.timestamp or 0,
        processed_on=job.processedOn,
        finished_on=job.finishedOn,
        failed_reason=_clean_failed_reason(getattr(job, "failedReason", None)),
        stacktrace=job.stacktrace if hasattr(job, "stacktrace") and job.stacktrace else [],
        opts=job.opts or {},
        returnvalue=getattr(job, "returnvalue", None),
        delay=getattr(job, "delay", 0) or 0,
    )


class BullMQAdapter:
    """
    Wraps a bullmq.Queue instance and exposes clean async methods
    for the dashboard API to consume.

    Args:
        queue:        A bullmq.Queue instance.
        read_only:    If True, all write operations will raise HTTP 403.
        description:  Short description shown in the UI.
        display_name: Override the queue name shown in the UI.
    """

    def __init__(
        self,
        queue: Queue,
        *,
        read_only: bool = False,
        description: str = "",
        display_name: str = "",
    ) -> None:
        self.queue = queue
        self.read_only = read_only
        self.description = description
        self.display_name = display_name or queue.name

    # ------------------------------------------------------------------ #
    #  Properties
    # ------------------------------------------------------------------ #

    @property
    def name(self) -> str:
        return self.queue.name

    # ------------------------------------------------------------------ #
    #  Read methods
    # ------------------------------------------------------------------ #

    async def get_job_counts(self) -> JobCounts:
        raw = await self.queue.getJobCounts(
            "waiting", "active", "completed", "failed", "delayed", "paused", "waiting-children"
        )
        return JobCounts(
            waiting=raw.get("waiting", 0),
            active=raw.get("active", 0),
            completed=raw.get("completed", 0),
            failed=raw.get("failed", 0),
            delayed=raw.get("delayed", 0),
            paused=raw.get("paused", 0),
            waiting_children=raw.get("waiting-children", 0),
        )

    async def get_info(self) -> QueueInfo:
        counts = await self.get_job_counts()
        paused = await self.queue.isPaused()
        workers = await self.queue.get_workers_count()
        return QueueInfo(
            name=self.name,
            display_name=self.display_name,
            description=self.description,
            counts=counts,
            is_paused=paused,
            read_only=self.read_only,
            workers=workers,
        )

    async def get_jobs(
        self,
        statuses: list[JobStatus],
        start: int = 0,
        end: int = 19,
    ) -> list[QueueJob]:
        status_strings = [s.value for s in statuses]
        try:
            raw_jobs: list[Job] = await self.queue.getJobs(status_strings, start, end)
        except ValueError:
            # bullmq raises ValueError("Set of Tasks/Futures is empty")
            # when there are no jobs in the requested statuses
            return []
        result = []
        for job in raw_jobs:
            job_status = await self._resolve_job_status(job)
            result.append(_serialize_job(job, job_status))
        return result

    async def get_job(self, job_id: str) -> QueueJob | None:
        job: Job | None = await Job.fromId(self.queue, job_id)
        if job is None:
            return None
        status = await self._resolve_job_status(job)
        return _serialize_job(job, status)

    async def get_job_logs(self, job_id: str) -> list[str]:
        result = await self.queue.getJobLogs(job_id)
        return result.get("logs", [])

    async def is_paused(self) -> bool:
        return await self.queue.isPaused()

    async def get_workers_count(self) -> int:
        return await self.queue.get_workers_count()

    # ------------------------------------------------------------------ #
    #  Write methods
    # ------------------------------------------------------------------ #

    async def pause(self) -> ActionResponse:
        self._assert_writable()
        await self.queue.pause()
        return ActionResponse(message="Queue paused")

    async def resume(self) -> ActionResponse:
        self._assert_writable()
        await self.queue.resume()
        return ActionResponse(message="Queue resumed")

    async def empty(self) -> ActionResponse:
        self._assert_writable()
        await self.queue.drain()
        return ActionResponse(message="Queue drained")

    async def clean(self, status: str, grace_ms: int = 0, limit: int = 1000) -> ActionResponse:
        self._assert_writable()
        await self.queue.clean(grace_ms, limit, status)
        return ActionResponse(message=f"Cleaned {status} jobs")

    async def retry_job(self, job_id: str) -> ActionResponse:
        self._assert_writable()
        job: Job | None = await Job.fromId(self.queue, job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job {job_id!r} not found")
        await job.retry()
        return ActionResponse(message=f"Job {job_id} queued for retry")

    async def retry_all(self) -> ActionResponse:
        self._assert_writable()
        await self.queue.retryJobs({"state": "failed"})
        return ActionResponse(message="All failed jobs queued for retry")

    # ------------------------------------------------------------------ #
    #  Internal helpers
    # ------------------------------------------------------------------ #

    def _assert_writable(self) -> None:
        if self.read_only:
            raise HTTPException(
                status_code=403,
                detail=f"Queue {self.name!r} is in read-only mode",
            )

    async def _resolve_job_status(self, job: Job) -> JobStatus:
        """Ask BullMQ for the current state of a job."""
        try:
            state: str = await self.queue.getJobState(job.id)
            return _STATUS_MAP.get(state, JobStatus.waiting)
        except Exception:
            return JobStatus.waiting
