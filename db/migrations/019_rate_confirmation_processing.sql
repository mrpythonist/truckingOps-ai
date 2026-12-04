-- 019_rate_confirmation_processing.sql
-- Rate confirmation processing (v0.4.1): link loads to the source
-- document they were extracted from, keep the extraction confidence on
-- the load for the approval screen, and register the first load-intake
-- agent version (graph: classify -> extract -> validate -> draft).

ALTER TABLE loads
  ADD COLUMN source_document_id UUID REFERENCES documents (id) ON DELETE SET NULL,
  ADD COLUMN extraction_confidence JSONB;

CREATE INDEX loads_source_document_id_idx ON loads (source_document_id);

-- The load-intake agent version shipped with v0.4.1. The graph itself
-- lives in apps/agents/load_intake; this row is the released-version
-- record the agent management screens read.
INSERT INTO agent_versions (agent_id, version, graph_definition, model, prompt_version, is_current, released_at)
SELECT id, '0.4.1',
  '{"nodes": ["classify", "extract", "validate", "draft"], "checkpointer": "memory", "extraction": "rules-based", "llm": "unconfigured"}'::jsonb,
  NULL, NULL, TRUE, now()
FROM agents WHERE key = 'load_intake';
