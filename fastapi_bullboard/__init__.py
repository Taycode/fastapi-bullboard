# fastapi-bullboard
# Public API — import these in your FastAPI app

from .board import BullBoard
from .adapter import BullMQAdapter

__all__ = ["BullBoard", "BullMQAdapter"]
from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("fastapi-bullboard")
except PackageNotFoundError:  # running from a source checkout without installing
    __version__ = "0.0.0"
