-- 004_documents.down.sql
ALTER TABLE rate_confirmations DROP CONSTRAINT IF EXISTS rate_confirmations_document_id_fk;
DROP TABLE IF EXISTS document_extractions;
DROP TABLE IF EXISTS documents;
