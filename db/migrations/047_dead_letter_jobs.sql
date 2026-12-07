-- v0.9.7 Reliability Engineering (Phase 9).
--
-- Dead-letter queue backing table. BullMQ has no native DLQ: when a
-- job exhausts its attempts the worker records it here instead of
-- letting it vanish from the failed set (which is capped at 1000 and
-- carries no payload). A Platform Admin lists pending entries, retries
-- one (re-enqueues the original type + payload and marks this row
-- retried) or discards it. The payload is the job data as queued;
-- organization_id is NULL when the job carried none (system jobs).

CREATE TABLE dead_letter_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations (id) ON DELETE SET NULL,
  job_type TEXT NOT NULL,
  job_id TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retried', 'discarded')),
  failed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  retried_at TIMESTAMPTZ,
  retried_job_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dead_letter_jobs_status_idx ON dead_letter_jobs (status);
CREATE INDEX dead_letter_jobs_organization_id_idx ON dead_letter_jobs (organization_id);
CREATE INDEX dead_letter_jobs_failed_at_idx ON dead_letter_jobs (failed_at);
