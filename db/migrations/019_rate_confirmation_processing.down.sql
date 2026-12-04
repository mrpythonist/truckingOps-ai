ALTER TABLE loads DROP COLUMN extraction_confidence;
ALTER TABLE loads DROP COLUMN source_document_id;
DELETE FROM agent_versions WHERE version = '0.4.1' AND agent_id IN (
  SELECT id FROM agents WHERE key = 'load_intake'
);
