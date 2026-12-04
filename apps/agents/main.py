"""TruckingOps AI agent service.

Phase 1 skeleton only: health endpoint, configuration, structured logging
and the model abstraction layer. Agent graphs ship in Phase 2+; this
service must not claim any agent exists until its graph and tests do.
"""

from __future__ import annotations

import os
from typing import Any

import structlog
from fastapi import FastAPI

logger = structlog.get_logger("truckingops-agents")

app = FastAPI(title="TruckingOps AI Agent Service", version="0.2.0")


@app.get("/health")
async def health() -> dict[str, Any]:
    """Liveness check. Does not claim any agent or integration is ready."""
    return {
        "status": "ok",
        "service": "agents",
        "version": "0.2.0",
        "agents": [],  # No agent graph is implemented in Phase 1.
        "llm_configured": bool(os.environ.get("LLM_API_KEY")),
    }


@app.get("/agents")
async def list_agents() -> dict[str, Any]:
    """Agent catalog. Empty until Phase 2 implements the first graph."""
    return {"data": []}
