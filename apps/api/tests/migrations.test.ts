import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '../src/db';
import { closeTestResources } from './helpers';

describe('migrations and seed data', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('all fifty-nine migrations are applied', async () => {
    const rows = await query<{ version: string }>(
      `SELECT version FROM schema_migrations ORDER BY version`,
    );
    expect(rows.map((r) => r.version)).toEqual([
      '001',
      '002',
      '003',
      '004',
      '005',
      '006',
      '007',
      '008',
      '009',
      '010',
      '011',
      '012',
      '013',
      '014',
      '015',
      '016',
      '017',
      '018',
      '019',
      '020',
      '021',
      '022',
      '023',
      '024',
      '025',
      '026',
      '027',
      '028',
      '029',
      '030',
      '031',
      '032',
      '033',
      '034',
      '035',
      '036',
      '037',
      '038',
      '039',
      '040',
      '041',
      '042',
      '043',
      '044',
      '045',
      '046',
      '047',
      '048',
      '049',
      '050',
      '051',
      '052',
      '053',
      '054',
      '055',
      '056',
      '057',
      '058',
      '059',
    ]);
  });

  it('every table from DATABASE_SCHEMA.md exists', async () => {
    const expected = [
      'organizations',
      'users',
      'roles',
      'permissions',
      'role_permissions',
      'refresh_tokens',
      'email_verification_tokens',
      'password_reset_tokens',
      'idempotency_keys',
      'audit_logs',
      'fleets',
      'trucks',
      'trailers',
      'drivers',
      'brokers',
      'customers',
      'loads',
      'load_stops',
      'rate_confirmations',
      'documents',
      'document_extractions',
      'document_versions',
      'document_retention_policies',
      'document_classifications',
      'document_matches',
      'document_discrepancies',
      'document_collection_tasks',
      'invoices',
      'invoice_line_items',
      'invoice_number_sequences',
      'invoice_history',
      'invoice_rate_checks',
      'invoice_rate_discrepancies',
      'invoice_readiness',
      'invoice_readiness_gaps',
      'invoice_templates',
      'accounting_connections',
      'accounting_customer_mappings',
      'accounting_sync_runs',
      'accounting_invoice_syncs',
      'invoice_submissions',
      'invoice_submission_attempts',
      'payments',
      'payment_followups',
      'compliance_documents',
      'compliance_tasks',
      'compliance_evaluations',
      'operations_reports',
      'assistant_queries',
      'shared_workflow_state',
      'agent_handoffs',
      'agent_tasks',
      'exception_routes',
      'integrations',
      'integration_credentials',
      'agents',
      'agent_versions',
      'agent_executions',
      'workflows',
      'workflow_executions',
      'approvals',
      'exceptions',
      'notifications',
      'subscriptions',
      'usage_records',
      'contact_requests',
      'organization_agents',
      'workflow_schedules',
      'approval_policies',
      'notification_preferences',
      'support_tickets',
      'support_ticket_messages',
      'internal_notes',
      'email_messages',
      'email_attachments',
      'email_sync_runs',
      'tracking_connections',
      'tracking_sync_runs',
      'tracking_positions',
      'tracking_events',
      'load_tracking',
      'tracking_alerts',
      'dispatch_assignments',
      'dispatch_assignment_events',
      'broker_communications',
      'driver_communication_preferences',
      'driver_messages',
      'message_templates',
      'onboarding_checklists',
      'onboarding_checklist_items',
      'user_invitations',
      'service_configs',
      'supervision_assignments',
      'sla_events',
      'pricing_plans',
      'billing_invoices',
      'billing_invoice_lines',
      'billing_payments',
      'cost_rates',
      'usage_limits',
      'cost_alerts',
      'kb_articles',
      'customer_feedback',
      'service_incidents',
      'service_incident_updates',
      'dead_letter_jobs',
      'launch_conditions',
      'prospects',
      'prospect_interactions',
      'pilot_measurements',
      'pricing_decisions',
      'agent_templates',
      'agent_template_versions',
      'agent_deployments',
      'integration_adapters',
      'integration_sync_runs',
      'integration_onboarding_steps',
      'dispatch_profiles',
      'dispatch_conflicts',
      'voice_workflows',
      'voice_calls',
      'bi_snapshots',
      'supervision_queues',
      'workload_routes',
      'health_monitors',
      'cost_budgets',
      'onboarding_targets',
      'enterprise_settings',
      'custom_integrations',
      'enterprise_onboarding_plans',
      'compliance_assessments',
      'products',
      'organization_products',
      'tenant_quotas',
      'orchestrations',
      'orchestration_runs',
      'usage_price_tiers',
    ];
    const rows = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = new Set(rows.map((r) => r.table_name));
    for (const table of expected) {
      expect(names.has(table), `missing table ${table}`).toBe(true);
    }
  });

  it('seeds the five platform roles, all permission keys, eight agents and seven workflows', async () => {
    const roles = await query<{ name: string }>(
      `SELECT name FROM roles WHERE organization_id IS NULL`,
    );
    expect(roles.map((r) => r.name).sort()).toEqual([
      'Dispatcher',
      'Office/AR Clerk',
      'Owner',
      'Platform Admin',
      'Safety',
    ]);
    const perms = await query<{ key: string }>(`SELECT key FROM permissions`);
    // 47 at the Phase 6 v0.7.2 close; migration 034 adds
    // communications:view and communications:manage. Migration 035
    // (v0.7.4) reuses those permissions — no new permissions.
    // Migration 036 (v0.8.0) adds payments:manage only: payments:view
    // predates it (seeded by migration 001 for the Office/AR Clerk).
    // Migration 037 (v0.8.1) adds compliance:manage only:
    // compliance:view predates it (seeded by migration 001).
    // Migration 038 (v0.8.2) adds intelligence:view + intelligence:generate.
    // Migration 039 (v0.8.3) adds assistant:ask.
    // Migration 040 (v0.8.4) adds coordination:view + coordination:manage.
    // Migration 041 (v0.9.0) adds onboarding:view + onboarding:manage.
    // Migration 042 (v0.9.1) adds service:view + service:manage.
    // Migration 043 (v0.9.2) adds billing:view + billing:manage.
    // Migration 044 (v0.9.3) adds usage:view + usage:manage.
    // Migration 045 (v0.9.4) adds no permissions (admin-only management).
    // Migrations 046 (v0.9.6) and 047 (v0.9.7) add no permissions.
    // Migrations 048-051 (v1.0.0-v1.0.3) add no permissions (admin-only
    // management via requirePlatformAdmin).
    expect(perms.length).toBe(66);
    const agents = await query<{ key: string }>(`SELECT key FROM agents`);
    expect(agents.length).toBe(8);
    const workflows = await query<{ key: string }>(`SELECT key FROM workflows`);
    expect(workflows.length).toBe(7);
  });

  it('the audit log is append-only: UPDATE and DELETE are rejected by the database', async () => {
    const inserted = await query<{ id: string }>(
      `INSERT INTO audit_logs (actor_type, actor_id, action) VALUES ('system', 'test', 'test.append_only') RETURNING id`,
    );
    const id = inserted[0].id;
    await expect(
      pool.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [id]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM audit_logs WHERE id = $1`, [id])).rejects.toThrow(
      /append-only/,
    );
    await pool.query(`DROP TRIGGER audit_logs_no_update ON audit_logs`);
    await pool.query(`DELETE FROM audit_logs WHERE id = $1`, [id]);
    await pool.query(
      `CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
       FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation()`,
    );
  });

  it('a load and its stops are created atomically: a failing stop rolls everything back', async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name) VALUES ('Atomic Carrier') RETURNING id`,
    );
    const orgId = org[0].id;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const load = await client.query(
        `INSERT INTO loads (organization_id, idempotency_key) VALUES ($1, $2) RETURNING id`,
        [orgId, `atomic-${Date.now()}`],
      );
      const loadId = load.rows[0].id as string;
      await client.query(
        `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, address)
         VALUES ($1, $2, 'pickup', 1, '{"city": "Dallas"}')`,
        [orgId, loadId],
      );
      // Second stop violates the unique (load_id, stop_type, sequence) constraint.
      await client.query(
        `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, address)
         VALUES ($1, $2, 'pickup', 1, '{"city": "Fort Worth"}')`,
        [orgId, loadId],
      );
      await client.query('COMMIT');
      throw new Error('second stop should have failed');
    } catch (err) {
      if ((err as Error).message === 'second stop should have failed') throw err;
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      orgId,
    ]);
    expect(loads).toEqual([]);
    await query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  });
});
