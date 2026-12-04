-- 010_indexes_review.sql
-- Index review after Phase 1 testing. These composite indexes support the
-- list queries the API and dashboard actually run (tenant + status +
-- recency), which the per-column indexes in 001-009 do not cover alone.
-- Verified against the query patterns in apps/api (dashboard counts,
-- approval queues, exception lists, audit history).

CREATE INDEX loads_org_status_created_idx ON loads (organization_id, status, created_at DESC);
CREATE INDEX approvals_org_status_created_idx ON approvals (organization_id, status, created_at DESC);
CREATE INDEX exceptions_org_status_created_idx ON exceptions (organization_id, status, created_at DESC);
CREATE INDEX audit_logs_org_created_idx ON audit_logs (organization_id, created_at DESC);
CREATE INDEX invoices_org_status_due_idx ON invoices (organization_id, status, due_date);
CREATE INDEX agent_executions_org_status_started_idx ON agent_executions (organization_id, status, started_at DESC);
