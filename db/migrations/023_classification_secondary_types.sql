-- 023_classification_secondary_types.sql
-- v0.5.3 fix for a v0.5.1 gap: the classifier computes `secondary_types`
-- (other types that cleared the threshold — a signed BOL carries `pod`),
-- but the pipeline never persisted them, so the matcher could not use
-- them and the API never returned them. Existing rows keep an empty
-- array; re-classifying a document fills it in.
ALTER TABLE document_classifications
  ADD COLUMN secondary_types TEXT[] NOT NULL DEFAULT '{}';
