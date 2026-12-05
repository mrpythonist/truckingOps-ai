"""Load Tracking agent (Phase 6, v0.7.1, Agent F): deterministic tracking checks.

The Python mirror of the TypeScript load-tracking service
(`apps/api/src/services/loadTrackingService.ts`). Pure functions only:
no database, no HTTP, no LLM. The graph that runs these checks is in
graph.py; this module ships the detection rules both use.
"""
