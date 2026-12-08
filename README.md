# fastapi-bullboard

> A BullMQ queue monitoring dashboard for FastAPI — mountable, real-time, and beautiful.

[![PyPI version](https://badge.fury.io/py/fastapi-bullboard.svg)](https://pypi.org/project/fastapi-bullboard/)
[![Python](https://img.shields.io/pypi/pyversions/fastapi-bullboard)](https://pypi.org/project/fastapi-bullboard/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

![A queue's failed jobs with the error shown in each row, and one job's details open beside the list](https://raw.githubusercontent.com/Taycode/fastapi-bullboard/master/docs/screenshot.png)

---

## What is this?

`fastapi-bullboard` is a drop-in monitoring dashboard for [BullMQ](https://docs.bullmq.io/python/introduction) queues, built for [FastAPI](https://fastapi.tiangolo.com/). Mount it into any existing FastAPI app and get instant visibility into your queues and jobs.

Built on top of the official [`bullmq`](https://pypi.org/project/bullmq/) Python package.

---

## Install

```bash
pip install fastapi-bullboard
```

---

## Quick Start

```python
from fastapi import FastAPI
from fastapi_bullboard import BullBoard, BullMQAdapter
from bullmq import Queue

app = FastAPI()

board = BullBoard(
    queues=[
        BullMQAdapter(Queue("emails"), description="Email notifications"),
        BullMQAdapter(Queue("payments"), read_only=True),
        BullMQAdapter(Queue("cron_jobs")),
    ],
    title="My App Queues",
)

app.mount("/admin/queues", board.app)
```

Then visit `http://localhost:8000/admin/queues` to see the dashboard.

---

## Features

- 📊 Real-time job counts per queue (waiting, active, completed, failed, delayed)
- 🔍 Inspect individual job data and stack traces
- 🔄 Retry failed jobs (single or all)
- 🧹 Clean completed/failed jobs
- ⏸️ Pause and resume queues
- 📡 Live updates via Server-Sent Events (SSE)
- 🔒 Read-only mode per queue
- 🌗 Light and dark themes (follows your system)
- 🔗 Every view has a URL: share a link straight to a failed job
- ⌨️ Keyboard: `/` filter queues, `j`/`k` move through jobs, `Enter` open, `Esc` close, `r` retry

---

## `BullMQAdapter` Options

| Option | Type | Default | Description |
|---|---|---|---|
| `read_only` | `bool` | `False` | Disables all write operations for this queue |
| `description` | `str` | `""` | Short description shown in the UI |
| `display_name` | `str` | queue name | Override the displayed name in the UI |

---

## Auth

The dashboard can pause, empty and clean queues, so don't expose it without auth.
There's no built-in login; pass your own FastAPI dependencies and they run before
every dashboard page and API call:

```python
from fastapi import Depends, HTTPException
from fastapi.security import HTTPBasic, HTTPBasicCredentials
import secrets

security = HTTPBasic()

def require_admin(creds: HTTPBasicCredentials = Depends(security)):
    ok = secrets.compare_digest(creds.username, "admin") and secrets.compare_digest(
        creds.password, "change-me"
    )
    if not ok:
        raise HTTPException(401, headers={"WWW-Authenticate": "Basic"})

board = BullBoard(
    queues=[BullMQAdapter(Queue("emails"))],
    dependencies=[Depends(require_admin)],
)
app.mount("/admin/queues", board.app)
```

Any dependency works: a session check, an API key header, your existing `get_current_user`.
For read-only access to a sensitive queue, also pass `read_only=True` on its adapter.

---

## Works with Node.js producers and workers

BullMQ's Python and Node.js libraries share the same Redis format, so the board shows
queues filled by a Node service too. Jobs added from Node can be processed by a Python
worker and vice versa. Use the same queue name and the same `prefix` (default `bull`)
on both sides; job data travels as JSON.

---

## Compatibility

Tested with Python 3.10–3.13, `bullmq` >= 2.19.3 and `fastapi` >= 0.108.

---

## Development

Tests run against a real Redis (`REDIS_URL`, default `redis://localhost:6379`):

```bash
pip install -e ".[dev]"
pytest
```

---

## License

MIT © 2026 Abdulmateen Tairu. See [LICENSE](LICENSE).
