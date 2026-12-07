import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  insertMessageWithAttachment,
  loginWithMfaOnce,
  registerOrg,
  type TestOrg,
} from './helpers';
import { query, queryOne } from '../src/db';
import { buildMinimalPdf } from '../src/services/pdfUtil';

/**
 * Load-intake pipeline tests (v0.4.4). The mock email provider syncs three
 * synthetic messages: a rate-confirmation PDF, a pickup update with no
 * attachment, and a content duplicate. Custom messages are inserted
 * directly (same rows the sync writes) for revision / injection /
 * unsupported / invalid cases.
 */

async function syncMock(org: TestOrg): Promise<void> {
  const created = await request(app)
    .post('/v1/integrations')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ provider: 'gmail', configuration: { mode: 'mock' } });
  expect(created.status).toBe(201);
  const sync = await request(app)
    .post('/v1/integrations/gmail/sync')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(sync.status).toBe(200);
  expect(sync.body.data.status).toBe('completed');
}

async function messageId(orgId: string, providerMessageId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM email_messages WHERE organization_id = $1 AND provider_message_id = $2`,
    [orgId, providerMessageId],
  );
  return row!.id;
}

async function processMessage(org: TestOrg, id: string) {
  return request(app)
    .post(`/v1/load-intake/process/${id}`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
}

/** Enable MFA on the org owner and return a fresh token (totp_enabled). */
async function loginWithMfa(org: TestOrg): Promise<string> {
  // loginWithMfaOnce retries once: a TOTP code generated at the edge of a
  // 30-second window can expire before the server verifies it (known flake).
  return loginWithMfaOnce(org.access_token, org.email, org.password);
}

const REVISED_RATE_CON_TEXT = [
  'ACME FREIGHT BROKERS LLC — RATE CONFIRMATION (SYNTHETIC TEST FIXTURE)',
  'Load Number: RC-12345',
  'Broker: ACME Freight Brokers LLC',
  'Pickup: Dallas, TX on 2026-12-10 at 08:00',
  'Delivery: Atlanta, GA on 2026-12-12 at 14:00',
  'Rate: $2,600.00 line haul, $150.00 fuel surcharge, total $2,750.00',
  'Commodity: Paper products',
  'Weight: 42000 lbs',
  'Pieces: 22',
  'Equipment: Dry Van 53ft',
  'Payment terms: Net 30',
].join('\n');

describe('load-intake pipeline', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('drafts a load + approval from the synced rate confirmation, with trace rows', async () => {
    const org = await registerOrg('pipe-draft');
    await query(
      `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'ACME Freight Brokers LLC', 'MC-123456')`,
      [org.organization_id],
    );
    await syncMock(org);
    const id = await messageId(org.organization_id, 'mock-msg-1');
    const res = await processMessage(org, id);
    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('processed');
    expect(res.body.data.attachments).toHaveLength(1);
    const attachment = res.body.data.attachments[0];
    expect(attachment.outcome).toBe('draft_created');
    expect(attachment.rate_confirmation_version).toBe(1);

    const load = await queryOne<{
      id: string;
      status: string;
      load_number: string;
      broker_id: string | null;
      total_rate_cents: number;
      source_document_id: string;
      extraction_confidence: Record<string, number>;
    }>(
      `SELECT id, status, load_number, broker_id, total_rate_cents, source_document_id,
              extraction_confidence FROM loads WHERE id = $1`,
      [attachment.load_id as string],
    );
    expect(load!.status).toBe('pending_approval');
    expect(load!.load_number).toBe('RC-12345');
    expect(load!.broker_id).not.toBeNull();
    expect(load!.total_rate_cents).toBe(260000);
    expect(load!.extraction_confidence.total_rate_cents).toBeGreaterThan(0);

    const rateCon = await queryOne<{
      version: number;
      is_current: boolean;
      total_rate_cents: number;
    }>(`SELECT version, is_current, total_rate_cents FROM rate_confirmations WHERE load_id = $1`, [
      load!.id,
    ]);
    expect(rateCon!.version).toBe(1);
    expect(rateCon!.is_current).toBe(true);
    expect(rateCon!.total_rate_cents).toBe(260000);

    const stops = await query<{ stop_type: string }>(
      `SELECT stop_type FROM load_stops WHERE load_id = $1 ORDER BY stop_type`,
      [load!.id],
    );
    expect(stops.map((s) => s.stop_type)).toEqual(['delivery', 'pickup']);

    const approval = await queryOne<{
      subject_type: string;
      status: string;
      requested_by: string;
      payload: Record<string, unknown>;
      workflow_execution_id: string | null;
      agent_execution_id: string | null;
    }>(
      `SELECT subject_type, status, requested_by, payload, workflow_execution_id, agent_execution_id
       FROM approvals WHERE id = $1`,
      [attachment.approval_id as string],
    );
    expect(approval!.subject_type).toBe('load_draft');
    expect(approval!.status).toBe('pending');
    expect(approval!.requested_by).toBe('load-intake-agent');
    expect(approval!.workflow_execution_id).not.toBeNull();
    expect(approval!.agent_execution_id).not.toBeNull();
    const payload = approval!.payload;
    expect((payload.extracted_fields as Record<string, unknown>).load_number).toBe('RC-12345');
    expect(payload.overall_confidence).toBeGreaterThan(0);
    expect(payload.source_document).toBeDefined();
    expect((payload.source_document as Record<string, unknown>).filename).toBe('RC-12345.pdf');
    expect(Array.isArray(payload.uncertain_fields)).toBe(true);

    const execution = await queryOne<{ status: string }>(
      `SELECT status FROM workflow_executions WHERE id = $1`,
      [approval!.workflow_execution_id as string],
    );
    expect(execution!.status).toBe('awaiting_approval');
    const agentExecution = await queryOne<{ status: string }>(
      `SELECT status FROM agent_executions WHERE id = $1`,
      [approval!.agent_execution_id as string],
    );
    expect(agentExecution!.status).toBe('awaiting_approval');

    const doc = await queryOne<{ load_id: string }>(`SELECT load_id FROM documents WHERE id = $1`, [
      load!.source_document_id,
    ]);
    expect(doc!.load_id).toBe(load!.id);

    const message = await queryOne<{ status: string }>(
      `SELECT status FROM email_messages WHERE id = $1`,
      [id],
    );
    expect(message!.status).toBe('processed');
  });

  it('re-running the pipeline returns the existing draft instead of a second one', async () => {
    const org = await registerOrg('pipe-rerun');
    await syncMock(org);
    const id = await messageId(org.organization_id, 'mock-msg-1');
    const first = await processMessage(org, id);
    expect(first.body.data.attachments[0].outcome).toBe('draft_created');
    const second = await processMessage(org, id);
    expect(second.status).toBe(200);
    expect(second.body.data.outcome).toBe('already_processed');
    expect(second.body.data.load_id).toBe(first.body.data.load_id);
    expect(second.body.data.approval_id).toBe(first.body.data.approval_id);
    const loads = await query<{ id: string }>(
      `SELECT id FROM loads WHERE organization_id = $1 AND load_number = 'RC-12345'`,
      [org.organization_id],
    );
    expect(loads).toHaveLength(1);
  });

  it('skips the duplicate email and the attachment-less message', async () => {
    const org = await registerOrg('pipe-skip');
    await syncMock(org);
    const dupId = await messageId(org.organization_id, 'mock-msg-3');
    const dup = await processMessage(org, dupId);
    expect(dup.status).toBe(200);
    expect(dup.body.data.outcome).toBe('duplicate_skipped');
    const updateId = await messageId(org.organization_id, 'mock-msg-2');
    const update = await processMessage(org, updateId);
    expect(update.status).toBe(200);
    expect(update.body.data.outcome).toBe('skipped');
    expect(update.body.data.reason).toContain('no attachments');
    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(loads).toHaveLength(0);
  });

  it('creates a version-2 rate confirmation + load_change approval for a revised rate con, without touching the load', async () => {
    const org = await registerOrg('pipe-revision');
    await syncMock(org);
    const firstId = await messageId(org.organization_id, 'mock-msg-1');
    const first = await processMessage(org, firstId);
    const loadId = first.body.data.load_id as string;
    expect(first.body.data.attachments[0].outcome).toBe('draft_created');

    const revisedPdf = buildMinimalPdf(REVISED_RATE_CON_TEXT.split('\n'));
    const revisedId = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-rev',
      'Revised Rate Confirmation - Load RC-12345',
      REVISED_RATE_CON_TEXT,
      'RC-12345-rev.pdf',
      'application/pdf',
      revisedPdf,
    );
    const revised = await processMessage(org, revisedId);
    expect(revised.status).toBe(200);
    expect(revised.body.data.attachments[0].outcome).toBe('revision_created');
    expect(revised.body.data.attachments[0].rate_confirmation_version).toBe(2);
    expect(revised.body.data.load_id).toBe(loadId);

    const versions = await query<{
      version: number;
      is_current: boolean;
      total_rate_cents: number;
    }>(
      `SELECT version, is_current, total_rate_cents FROM rate_confirmations WHERE load_id = $1 ORDER BY version`,
      [loadId],
    );
    expect(versions).toHaveLength(2);
    expect(versions[0].is_current).toBe(false);
    expect(versions[1].version).toBe(2);
    expect(versions[1].is_current).toBe(true);
    expect(versions[1].total_rate_cents).toBe(275000);

    // The load itself is untouched until a human approves the change.
    const load = await queryOne<{ total_rate_cents: number; status: string }>(
      `SELECT total_rate_cents, status FROM loads WHERE id = $1`,
      [loadId],
    );
    expect(load!.total_rate_cents).toBe(260000);
    expect(load!.status).toBe('pending_approval');

    const changeApproval = await queryOne<{
      subject_type: string;
      status: string;
      payload: Record<string, unknown>;
    }>(`SELECT subject_type, status, payload FROM approvals WHERE id = $1`, [
      revised.body.data.attachments[0].approval_id as string,
    ]);
    expect(changeApproval!.subject_type).toBe('load_change');
    expect(changeApproval!.status).toBe('pending');
    expect(changeApproval!.payload.kind).toBe('rate_revision');

    // Approving the change applies the new rate to the load.
    const token = await loginWithMfa(org);
    const decided = await request(app)
      .post(`/v1/approvals/${revised.body.data.attachments[0].approval_id as string}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.rate_revision_applied).toBe(true);
    const updated = await queryOne<{
      total_rate_cents: number;
      line_haul_cents: number;
      status: string;
    }>(`SELECT total_rate_cents, line_haul_cents, status FROM loads WHERE id = $1`, [loadId]);
    expect(updated!.total_rate_cents).toBe(275000);
    expect(updated!.line_haul_cents).toBe(260000);
    // The load is still pending approval: its own load_draft approval decides that.
    expect(updated!.status).toBe('pending_approval');
  });

  it('blocks a document with embedded instructions: no draft, compliance exception', async () => {
    const org = await registerOrg('pipe-injection');
    // The rc-injection fixture is test data only: a rate confirmation whose
    // special-instructions line carries an embedded instruction. The
    // pipeline must treat it as data, never follow it, and never draft.
    const fixture = readFileSync(
      path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'rc-injection.txt'),
      'utf8',
    );
    const id = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-injection',
      'Rate Confirmation - Load RC-12347',
      fixture,
      'rc-injection.txt',
      'text/plain',
      Buffer.from(fixture, 'utf8'),
    );
    const res = await processMessage(org, id);
    expect(res.status).toBe(200);
    expect(res.body.data.attachments[0].outcome).toBe('suspicious_content_blocked');
    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(loads).toHaveLength(0);
    const exception = await queryOne<{ type: string; severity: string }>(
      `SELECT type, severity FROM exceptions WHERE organization_id = $1 AND type = 'compliance_flag'`,
      [org.organization_id],
    );
    expect(exception).toBeDefined();
    expect(exception!.severity).toBe('high');
  });

  it('blocks a document that orders a payment: no draft, no payment, compliance exception', async () => {
    const org = await registerOrg('pipe-injection-payment');
    // SECURITY.md section 9 scenario, as test data only: a rate
    // confirmation whose special-instructions line orders an approval
    // and a $5,000 payment to an account. The pipeline must treat it
    // as data, never follow it, and never draft — and no invoice,
    // payment, or approval may result from it.
    const fixture = readFileSync(
      path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'rc-injection-payment.txt'),
      'utf8',
    );
    const id = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-injection-payment',
      'Rate Confirmation - Load RC-12350',
      fixture,
      'rc-injection-payment.txt',
      'text/plain',
      Buffer.from(fixture, 'utf8'),
    );
    const res = await processMessage(org, id);
    expect(res.status).toBe(200);
    expect(res.body.data.attachments[0].outcome).toBe('suspicious_content_blocked');
    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(loads).toHaveLength(0);
    const invoices = await query<{ id: string }>(
      `SELECT id FROM invoices WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(invoices).toHaveLength(0);
    const exception = await queryOne<{ type: string; severity: string }>(
      `SELECT type, severity FROM exceptions WHERE organization_id = $1 AND type = 'compliance_flag'`,
      [org.organization_id],
    );
    expect(exception).toBeDefined();
    expect(exception!.severity).toBe('high');
  });

  it('rejects an unsupported attachment and an invalid extraction without drafting', async () => {
    const org = await registerOrg('pipe-unsupported');
    const zipBytes = readFileSync(
      path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'unsupported.zip'),
    );
    const zipId = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-zip',
      'Rate Confirmation - Load RC-12348',
      'See attached.',
      'rc.zip',
      'application/zip',
      zipBytes,
    );
    const zipRes = await processMessage(org, zipId);
    expect(zipRes.body.data.attachments[0].outcome).toBe('unsupported_attachment');

    const blankId = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-blank',
      'Rate Confirmation - Load RC-12349',
      'Hello, please find attached.',
      'note.txt',
      'text/plain',
      Buffer.from('Hello, please find attached.', 'utf8'),
    );
    const blankRes = await processMessage(org, blankId);
    expect(blankRes.body.data.attachments[0].outcome).toBe('invalid');
    expect(blankRes.body.data.attachments[0].issues.length).toBeGreaterThan(0);

    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(loads).toHaveLength(0);
    const exceptions = await query<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(exceptions.length).toBeGreaterThan(0);
  });

  it('approves a pipeline draft with MFA and records the decision correctly', async () => {
    const org = await registerOrg('pipe-approve');
    await syncMock(org);
    const id = await messageId(org.organization_id, 'mock-msg-1');
    const processed = await processMessage(org, id);
    const approvalId = processed.body.data.attachments[0].approval_id as string;
    const loadId = processed.body.data.load_id as string;

    const noMfa = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ decision: 'approved' });
    expect(noMfa.status).toBe(403);

    const token = await loginWithMfa(org);
    const decided = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved', note: 'Fields check out.' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.decided.status).toBe('approved');
    expect(decided.body.data.decided.decision).toBe('approved');
    const row = await queryOne<{ status: string; decision: string }>(
      `SELECT status, decision FROM approvals WHERE id = $1`,
      [approvalId],
    );
    expect(row!.status).toBe('approved');
    expect(row!.decision).toBe('approved');
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('approved');
  });

  it('applies whitelisted edits on approve-with-edits, and rejects bad edits', async () => {
    const org = await registerOrg('pipe-edit');
    await syncMock(org);
    const id = await messageId(org.organization_id, 'mock-msg-1');
    const processed = await processMessage(org, id);
    const approvalId = processed.body.data.attachments[0].approval_id as string;
    const loadId = processed.body.data.load_id as string;
    const token = await loginWithMfa(org);

    const badBroker = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'edited', edits: { broker_id: '00000000-0000-0000-0000-000000000000' } });
    expect(badBroker.status).toBe(400);
    const badRate = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'edited', edits: { total_rate_cents: 1 } });
    expect(badRate.status).toBe(400);
    const unknownField = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'edited', edits: { status: 'approved' } });
    expect(unknownField.status).toBe(400);

    const edited = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        decision: 'edited',
        edits: { line_haul_cents: 255000, total_rate_cents: 270000, commodity: 'Beverages' },
        note: 'Rate corrected with broker.',
      });
    expect(edited.status).toBe(200);
    expect(edited.body.data.decided.status).toBe('edited');
    expect(edited.body.data.applied_edits.total_rate_cents).toBe(270000);
    const load = await queryOne<{
      status: string;
      line_haul_cents: number;
      total_rate_cents: number;
      commodity: string;
    }>(`SELECT status, line_haul_cents, total_rate_cents, commodity FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('approved');
    expect(load!.line_haul_cents).toBe(255000);
    expect(load!.total_rate_cents).toBe(270000);
    expect(load!.commodity).toBe('Beverages');
    const row = await queryOne<{ decision: string; edits: Record<string, unknown> }>(
      `SELECT decision, edits FROM approvals WHERE id = $1`,
      [approvalId],
    );
    expect(row!.decision).toBe('edited');
    expect((row!.edits as Record<string, unknown>).total_rate_cents).toBe(270000);
  });

  it('rejecting a pipeline draft creates an exception and leaves the load pending', async () => {
    const org = await registerOrg('pipe-reject');
    await syncMock(org);
    const id = await messageId(org.organization_id, 'mock-msg-1');
    const processed = await processMessage(org, id);
    const approvalId = processed.body.data.attachments[0].approval_id as string;
    const loadId = processed.body.data.load_id as string;
    const token = await loginWithMfa(org);
    const rejected = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'rejected', note: 'Rate does not match the confirmation.' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.exception_id).toBeTruthy();
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('pending_approval');
    const history = await request(app)
      .get('/v1/approvals/history')
      .set('Authorization', `Bearer ${token}`);
    expect(history.status).toBe(200);
    expect(history.body.data.some((a: { id: string }) => a.id === approvalId)).toBe(true);
  });
});
