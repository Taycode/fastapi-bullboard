from __future__ import annotations

from pathlib import Path
from typing import Any, Sequence

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from .adapter import BullMQAdapter

# Resolve paths relative to this file so they work after pip install
_HERE = Path(__file__).parent
_STATIC_DIR = _HERE / "static"
_TEMPLATES_DIR = _HERE / "templates"


class BullBoard:
    """
    Central registry for BullMQ queue adapters.

    Creates a mountable FastAPI sub-app that serves:
      - REST API  →  /api/...
      - SSE stream → /api/events
      - Dashboard UI → /

    Usage:
        board = BullBoard(
            queues=[
                BullMQAdapter(Queue("emails"), description="Email jobs"),
                BullMQAdapter(Queue("payments"), read_only=True),
            ],
            title="My App Queues",
            dependencies=[Depends(require_admin)],  # optional auth
        )
        app.mount("/admin/queues", board.app)
    """

    def __init__(
        self,
        queues: list[BullMQAdapter] | None = None,
        *,
        title: str = "BullMQ Dashboard",
        dependencies: Sequence[Any] | None = None,
    ) -> None:
        self._queues: dict[str, BullMQAdapter] = {}
        self.title = title
        # FastAPI dependencies (e.g. [Depends(require_admin)]) run before every
        # dashboard page and API call. app.mount() can't take dependencies itself.
        self.dependencies = list(dependencies or [])

        for adapter in queues or []:
            self.add_queue(adapter)

        # Build the mountable sub-app after all queues are registered
        self.app = self._build_app()

    # ------------------------------------------------------------------ #
    #  Registry management
    # ------------------------------------------------------------------ #

    def add_queue(self, adapter: BullMQAdapter) -> None:
        """Register a queue adapter. Replaces any existing adapter with the same name."""
        self._queues[adapter.name] = adapter

    def remove_queue(self, name: str) -> None:
        """Unregister a queue by name. Silently ignores unknown names."""
        self._queues.pop(name, None)

    def get_queue(self, name: str) -> BullMQAdapter | None:
        """Look up an adapter by queue name. Returns None if not found."""
        return self._queues.get(name)

    def get_all_queues(self) -> list[BullMQAdapter]:
        """Return all registered adapters in registration order."""
        return list(self._queues.values())

    # ------------------------------------------------------------------ #
    #  Internal — build the FastAPI sub-app
    # ------------------------------------------------------------------ #

    def _build_app(self) -> FastAPI:
        # Import here to avoid circular imports
        from .router import build_router

        sub_app = FastAPI(
            title=self.title,
            docs_url=None,   # hide Swagger UI — this is a dashboard, not an API explorer
            redoc_url=None,
        )

        # Make the board accessible from within route handlers via request.app.state
        sub_app.state.board = self
        sub_app.state.title = self.title
        sub_app.state.templates = Jinja2Templates(directory=str(_TEMPLATES_DIR))

        # Mount static files (CSS, JS)
        sub_app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")

        # Include the API + UI router
        sub_app.include_router(build_router(), dependencies=self.dependencies)

        return sub_app
