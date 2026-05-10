# fastapi-bullboard

> A BullMQ queue monitoring dashboard for FastAPI — mountable, real-time, and beautiful.

[![PyPI version](https://badge.fury.io/py/fastapi-bullboard.svg)](https://pypi.org/project/fastapi-bullboard/)
[![Python](https://img.shields.io/pypi/pyversions/fastapi-bullboard)](https://pypi.org/project/fastapi-bullboard/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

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
- 🌙 Beautiful dark-mode UI

---

## `BullMQAdapter` Options

| Option | Type | Default | Description |
|---|---|---|---|
| `read_only` | `bool` | `False` | Disables all write operations for this queue |
| `description` | `str` | `""` | Short description shown in the UI |
| `display_name` | `str` | queue name | Override the displayed name in the UI |

---

## Auth

`fastapi-bullboard` does not include built-in authentication — this is intentional.
Protect the mounted route using your existing FastAPI middleware or dependencies:

```python
from fastapi import Depends
from your_app.auth import require_admin

# Option: use a middleware on the parent app
# Option: wrap the mount with a dependency (see FastAPI docs)
```

---

## License

MIT © 2025
