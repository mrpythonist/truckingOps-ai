"""Invoice agent (Phase 5): deterministic invoice checks.

The Python mirror of the TypeScript invoice services. Pure functions
only: no database, no HTTP, no LLM. The agent graph that runs these
checks lands in v0.6.3; v0.6.1 ships the rate comparison, v0.6.2 the
readiness check.
"""
