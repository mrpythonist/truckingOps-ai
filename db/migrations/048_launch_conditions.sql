-- v1.0.0 Commercial Launch (Phase 10).
--
-- Launch-readiness gate, machine-readable. The 9 GO conditions from
-- docs/PRODUCTION_READINESS.md ("What must be true before GO") are
-- stored as rows here instead of living only in a document, so the
-- launch verdict is computed from recorded decisions, not from a
-- feeling. A Platform Admin records each decision through the
-- commercial API; the verdict is GO only when every condition is
-- 'met' or 'waived' (a waiver needs a recorded reason and is
-- audited). All nine rows start 'open': the platform is NO-GO until
-- Aqib records the decisions. No production facts are asserted by
-- this seed — the rows describe what must be true, not what is true.

CREATE TABLE launch_conditions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'met', 'waived', 'blocked')),
  evidence TEXT,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX launch_conditions_status_idx ON launch_conditions (status);

INSERT INTO launch_conditions (key, title, description) VALUES
  ('production_host', 'Production host and managed database',
   'A production host + managed Postgres 16 + Redis 7 exist, with backups and point-in-time recovery enabled.'),
  ('production_secrets', 'Production secrets in a secret store',
   'Production secrets are created in a secret store (never in the repo) and injected as env vars; ENCRYPTION_KEY and JWT_SECRET are production-only values.'),
  ('domain_tls', 'Domain and TLS',
   'A domain + TLS are live; redirect URIs point at it; QBO_API_BASE_URL points at production (plus a production QuickBooks app review).'),
  ('storage_scanner', 'S3 storage and ClamAV scanning',
   'Storage is S3 (or equivalent) and the malware scanner is ClamAV (STORAGE_BACKEND=s3, MALWARE_SCANNER=clamav). Until then, documents stay quarantined.'),
  ('alerting', 'Alerting and error tracking',
   'An alerting/error-tracking provider is wired, or a deliberate decision to run without one for the pilot, with a named person watching /health.'),
  ('ci_workflows', 'CI workflows live and green',
   'The CI workflows are added via the GitHub web UI and green on main; the deploy workflow has run its build job successfully.'),
  ('pilot_customer', 'Pilot customer exists',
   'A pilot customer exists and the acceptance items are actually exercised (v0.9.8 production acceptance testing).'),
  ('lawyer_review', 'Lawyer review of legal pages',
   'The four legal pages (privacy, terms, service agreement, DPA) have had lawyer review.'),
  ('gmail_casa_qbo', 'Gmail CASA and QuickBooks production review',
   'Gmail verification / CASA assessment is complete before any live Gmail integration, and the QuickBooks Online production review is complete before any live QuickBooks connection.');
