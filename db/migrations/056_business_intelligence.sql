-- v1.5.0 Advanced Business Intelligence (Phase 11).
--
-- Frozen BI snapshots. Every figure in a snapshot is computed from
-- the tenant's own rows at generation time (loads, invoices, billing
-- invoices, approvals, documents, exceptions, usage records) and the
-- snapshot is the frozen result for one kind and period — the same
-- pattern as the operations-intelligence reports. A forecast is a
-- least-squares projection over past paid-invoice weeks, labelled a
-- projection with its basis and confidence; it is never a guarantee.
-- Rates are null when the denominator is zero, and a report with no
-- data says so instead of reporting a zero that looks measured.

CREATE TABLE bi_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('customer_kpi', 'trend', 'revenue_forecast', 'cost_analysis', 'exception_trends', 'recommendations')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  payload JSONB NOT NULL,
  generated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX bi_snapshots_organization_id_idx ON bi_snapshots (organization_id);
CREATE INDEX bi_snapshots_kind_idx ON bi_snapshots (organization_id, kind, created_at DESC);
