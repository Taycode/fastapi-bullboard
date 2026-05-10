"""
fastapi-bullboard example app.

Run with:
    uvicorn example.main:app --reload

Then:
    - Seed jobs:       POST http://localhost:8000/seed
    - Dashboard API:   http://localhost:8000/admin/queues/api/queues
    - Live SSE:        http://localhost:8000/admin/queues/api/events
"""

import sys
import os

# Allow running from the repo root without installing the package
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi import FastAPI
from bullmq import Queue

from fastapi_bullboard import BullBoard, BullMQAdapter

REDIS_URL = "redis://localhost:6379"

app = FastAPI(title="fastapi-bullboard demo")

# ------------------------------------------------------------------ #
#  Queues
# ------------------------------------------------------------------ #

email_queue = Queue("email_notifications", {"connection": REDIS_URL})
payment_queue = Queue("payments", {"connection": REDIS_URL})
cron_queue = Queue("cron_jobs", {"connection": REDIS_URL})

# ------------------------------------------------------------------ #
#  Board — mount at /admin/queues
# ------------------------------------------------------------------ #

board = BullBoard(
    queues=[
        BullMQAdapter(email_queue, description="Transactional emails"),
        BullMQAdapter(
            payment_queue,
            description="Payment processing",
            read_only=True,   # write operations will return 403
        ),
        BullMQAdapter(cron_queue, description="Scheduled jobs"),
    ],
    title="Demo App — Queue Monitor",
)

app.mount("/admin/queues", board.app)

# ------------------------------------------------------------------ #
#  Seed route — adds dummy jobs so there's data to inspect
# ------------------------------------------------------------------ #

@app.post("/seed", summary="Seed queues with dummy jobs")
async def seed():
    """
    Adds a handful of jobs across all queues.
    Call this once after booting so the dashboard has real data to show.
    """
    # Email jobs
    j1 = await email_queue.add("send-welcome", {
        "to": "alice@example.com",
        "template": "welcome",
        "name": "Alice",
    })
    j2 = await email_queue.add("send-reset", {
        "to": "bob@example.com",
        "template": "password-reset",
        "expires_in": 3600,
    })
    j3 = await email_queue.add("send-invoice", {
        "to": "carol@example.com",
        "invoice_id": "INV-2025-001",
        "amount": 15000,
    })

    # Payment job (read-only queue — we seed directly, board can't write)
    j4 = await payment_queue.add("process-payment", {
        "amount": 5000,
        "currency": "NGN",
        "ref": "TXN-001",
        "provider": "paystack",
    })

    # Cron jobs
    j5 = await cron_queue.add("daily-report", {
        "report": "summary",
        "date": "2025-05-10",
        "recipients": ["admin@example.com"],
    })
    j6 = await cron_queue.add("cleanup-expired-sessions", {
        "older_than_days": 7,
    })

    return {
        "seeded": True,
        "jobs": {
            "email_notifications": [j1.id, j2.id, j3.id],
            "payments": [j4.id],
            "cron_jobs": [j5.id, j6.id],
        },
    }
