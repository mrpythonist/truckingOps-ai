-- 010_indexes_review.down.sql
DROP INDEX IF EXISTS agent_executions_org_status_started_idx;
DROP INDEX IF EXISTS invoices_org_status_due_idx;
DROP INDEX IF EXISTS audit_logs_org_created_idx;
DROP INDEX IF EXISTS exceptions_org_status_created_idx;
DROP INDEX IF EXISTS approvals_org_status_created_idx;
DROP INDEX IF EXISTS loads_org_status_created_idx;
