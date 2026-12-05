-- 021_document_classification.down.sql
-- Reverses 021_document_classification.sql. Classification rows are
-- deleted; documents.type keeps its last classified value (the down
-- migration does not attempt to reconstruct the upload-time hint).

DROP TABLE IF EXISTS document_classifications;
