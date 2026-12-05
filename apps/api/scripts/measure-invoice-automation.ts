/**
 * Measure invoice automation accuracy (v0.6.6).
 *
 * Runs 16 synthetic invoice scenarios through the real API (test
 * database, stub QuickBooks server) and scores each stage against
 * its expected verdict: draft totals, rate-check verdict, readiness
 * verdict, the submit-for-approval gate, and the channel/policy
 * outcome. Nothing here is a real customer invoice; every fixture is
 * synthetic and labelled as such by the test data itself.
 *
 * Run: npm run measure:invoice-automation --workspace=@truckingops/api
 * Writes: docs/invoice-automation-measurements.json (machine-readable)
 * Prints: a Markdown summary for docs/INVOICE_AUTOMATION_MEASUREMENTS.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const OUT_PATH = path.join(repoRoot, 'docs', 'invoice-automation-measurements.json');

/** Load the local .env (same approach as tests/setup.ts). */
function loadDotEnv(): void {
  const envPath = path.join(repoRoot, '.env');
  const content = readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq);
    const value = trimmed.slice(eq + 1);
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv();
process.env.NODE_ENV = 'test';
process.env.EMAIL_MODE = 'log';
process.env.QUEUE_ENABLED = 'false';
// Same as tests/setup.ts: the script registers many organizations from
// one IP; raise only the per-IP registration cap.
process.env.RATE_LIMIT_REGISTER_MAX = '1000';

interface Check {
  name: string;
  expected: string;
  actual: string;
  pass: boolean;
}

interface ScenarioResult {
  name: string;
  checks: Check[];
  passed: number;
  total: number;
}

const BASE_ITEMS = [
  { description: 'Line haul', category: 'line_haul', amount_cents: 245000 },
  { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
  { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
];

function check(name: string, expected: string, actual: string): Check {
  return { name, expected, actual, pass: expected === actual };
}

async function main(): Promise<void> {
  const helpers = await import('../tests/helpers');
  const {
    app,
    closeTestResources,
    connectQbo,
    decideSubmissionApproval,
    loginWithMfaOnce,
    makeApprovedInvoice,
    registerOrg,
    seedDeliveredLoad,
    seedMatchedDoc,
    uniqueEmail,
  } = helpers;
  const { startQboStub, setQboTestEnv, clearQboTestEnv } = await import('../tests/qboStub');
  const request = (await import('supertest')).default;
  const { query, queryOne } = await import('../src/db');

  const qbo = await startQboStub();
  setQboTestEnv(qbo.base);

  const results: ScenarioResult[] = [];
  const record = (name: string, checks: Check[]): void => {
    results.push({
      name,
      checks,
      passed: checks.filter((c) => c.pass).length,
      total: checks.length,
    });
  };

  const post = (token: string, url: string, body: unknown = {}) =>
    request(app).post(url).set('Authorization', `Bearer ${token}`).send(body);

  async function newInvoice(
    org: { organization_id: string; access_token: string },
    loadId: string,
    lineItems?: Array<Record<string, unknown>>,
  ): Promise<string> {
    const res = await post(
      org.access_token,
      '/v1/invoices',
      lineItems ? { load_id: loadId, line_items: lineItems } : { load_id: loadId },
    );
    if (res.status !== 201) throw new Error(`invoice create failed: ${JSON.stringify(res.body)}`);
    return res.body.data.id as string;
  }

  async function rateCheck(org: { access_token: string }, invoiceId: string) {
    const res = await post(org.access_token, `/v1/invoices/${invoiceId}/rate-check`);
    return res.body.data as {
      check: { status: string };
      discrepancies: Array<{ id: string; type: string }>;
    };
  }

  async function readiness(org: { access_token: string }, invoiceId: string) {
    const res = await post(org.access_token, `/v1/invoices/${invoiceId}/readiness`);
    return res.body.data as {
      readiness: { status: string };
      gaps: Array<{ type: string }>;
    };
  }

  async function trySubmit(org: { access_token: string }, invoiceId: string): Promise<number> {
    const res = await post(org.access_token, `/v1/invoices/${invoiceId}/submit-for-approval`);
    return res.status;
  }

  // 1. Correct rate, full packet.
  {
    const org = await registerOrg('meas-correct');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId);
    const invoice = await queryOne<{ total_cents: number }>(
      `SELECT total_cents FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    const rc = await rateCheck(org, invoiceId);
    const rd = await readiness(org, invoiceId);
    const submit = await trySubmit(org, invoiceId);
    record('correct-full-packet', [
      check('draft total', '270000', String(invoice!.total_cents)),
      check('rate verdict', 'match', rc.check.status),
      check('readiness verdict', 'ready', rd.readiness.status),
      check('submit gate', '200', String(submit)),
    ]);
  }

  // 2. Wrong line haul: blocked, then corrected and allowed.
  {
    const org = await registerOrg('meas-wronghaul');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId, [
      { description: 'Line haul', category: 'line_haul', amount_cents: 246000 },
      { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
      { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
    ]);
    const first = await rateCheck(org, invoiceId);
    const blocked = await trySubmit(org, invoiceId);
    const edited = await request(app)
      .patch(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ line_items: BASE_ITEMS });
    if (edited.status !== 200) throw new Error(`edit failed: ${JSON.stringify(edited.body)}`);
    const second = await rateCheck(org, invoiceId);
    await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('wrong-line-haul-then-corrected', [
      check('first rate verdict', 'mismatch', first.check.status),
      check(
        'first discrepancy',
        'line_haul_mismatch,total_mismatch',
        first.discrepancies
          .map((d) => d.type)
          .sort()
          .join(','),
      ),
      check('submit blocked', '409', String(blocked)),
      check('second rate verdict', 'match', second.check.status),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  // 3. Extra detention with no receipt.
  {
    const org = await registerOrg('meas-detention');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId, [
      ...BASE_ITEMS,
      { description: 'Detention (2h)', category: 'detention', amount_cents: 15000 },
    ]);
    const rc = await rateCheck(org, invoiceId);
    const blocked = await trySubmit(org, invoiceId);
    record('extra-detention-no-receipt', [
      check('rate verdict', 'mismatch', rc.check.status),
      check(
        'discrepancy types',
        'accessorial_mismatch,extra_charge_unverified,total_mismatch',
        rc.discrepancies
          .map((d) => d.type)
          .sort()
          .join(','),
      ),
      check('submit blocked', '409', String(blocked)),
    ]);
  }

  // 4. Extra detention with a receipt: warning gone, money still differs;
  // resolving the remaining discrepancies with notes unblocks submission.
  {
    const org = await registerOrg('meas-detention-proof');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const proof = await seedMatchedDoc(org.organization_id, loadId, 'other');
    const invoiceId = await newInvoice(org, loadId, [
      ...BASE_ITEMS,
      {
        description: 'Detention (2h)',
        category: 'detention',
        amount_cents: 15000,
        supporting_document_id: proof,
      },
    ]);
    const rc = await rateCheck(org, invoiceId);
    for (const d of rc.discrepancies) {
      const resolved = await post(
        org.access_token,
        `/v1/invoices/${invoiceId}/rate-discrepancies/${d.id}/resolve`,
        { note: 'Broker confirmed the detention by phone; receipt attached.' },
      );
      if (resolved.status !== 200)
        throw new Error(`resolve failed: ${JSON.stringify(resolved.body)}`);
    }
    await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('extra-detention-with-receipt', [
      check('rate verdict', 'mismatch', rc.check.status),
      check(
        'discrepancy types',
        'accessorial_mismatch,total_mismatch',
        rc.discrepancies
          .map((d) => d.type)
          .sort()
          .join(','),
      ),
      check('submit allowed after resolve', '200', String(allowed)),
    ]);
  }

  // 5. Deduction with no proof.
  {
    const org = await registerOrg('meas-deduction');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId, [
      ...BASE_ITEMS,
      { description: 'Late delivery deduction', category: 'other', amount_cents: -5000 },
    ]);
    const rc = await rateCheck(org, invoiceId);
    const blocked = await trySubmit(org, invoiceId);
    record('deduction-no-proof', [
      check('rate verdict', 'mismatch', rc.check.status),
      check(
        'discrepancy types',
        'deduction_unverified,total_mismatch',
        rc.discrepancies
          .map((d) => d.type)
          .sort()
          .join(','),
      ),
      check('submit blocked', '409', String(blocked)),
    ]);
  }

  // 6. Deduction with proof: the proven deduction explains the lower total.
  {
    const org = await registerOrg('meas-deduction-proof');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const proof = await seedMatchedDoc(org.organization_id, loadId, 'other');
    const invoiceId = await newInvoice(org, loadId, [
      ...BASE_ITEMS,
      {
        description: 'Late delivery deduction',
        category: 'other',
        amount_cents: -5000,
        supporting_document_id: proof,
      },
    ]);
    const rc = await rateCheck(org, invoiceId);
    await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('deduction-with-proof', [
      check('rate verdict', 'match', rc.check.status),
      check('discrepancies', '', rc.discrepancies.map((d) => d.type).join(',')),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  // 7. Missing POD: blocked, then unblocked once the POD is matched.
  {
    const org = await registerOrg('meas-pod');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId);
    await rateCheck(org, invoiceId);
    const first = await readiness(org, invoiceId);
    const blocked = await trySubmit(org, invoiceId);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    const second = await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('missing-pod-then-added', [
      check('first readiness', 'blocked', first.readiness.status),
      check('first gap', 'missing_pod', first.gaps.map((g) => g.type).join(',')),
      check('submit blocked', '409', String(blocked)),
      check('second readiness', 'ready', second.readiness.status),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  // 8. Missing BOL.
  {
    const org = await registerOrg('meas-bol');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    const invoiceId = await newInvoice(org, loadId);
    await rateCheck(org, invoiceId);
    const rd = await readiness(org, invoiceId);
    const blocked = await trySubmit(org, invoiceId);
    record('missing-bol', [
      check('readiness', 'blocked', rd.readiness.status),
      check('gap', 'missing_bol', rd.gaps.map((g) => g.type).join(',')),
      check('submit blocked', '409', String(blocked)),
    ]);
  }

  // 9. Signed BOL serves as the POD.
  {
    const org = await registerOrg('meas-bolpod');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'bol', ['pod']);
    const invoiceId = await newInvoice(org, loadId);
    await rateCheck(org, invoiceId);
    const rd = await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('signed-bol-as-pod', [
      check('readiness', 'ready', rd.readiness.status),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  // 10. Missing billing email is a warning only: submit is allowed.
  {
    const org = await registerOrg('meas-noemail');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE rate_confirmations SET billing_email = NULL WHERE load_id = $1`, [loadId]);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId);
    await rateCheck(org, invoiceId);
    const rd = await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('missing-billing-email', [
      check('readiness', 'ready', rd.readiness.status),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  // 11. Duplicate invoice for the same load.
  {
    const org = await registerOrg('meas-dup');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const first = await newInvoice(org, loadId);
    const second = await post(org.access_token, '/v1/invoices', { load_id: loadId });
    const voided = await post(org.access_token, `/v1/invoices/${first}/void`, {
      note: 'Re-issue',
    });
    const third = await post(org.access_token, '/v1/invoices', { load_id: loadId });
    record('duplicate-invoice', [
      check('first create', '201', '201'),
      check('second create', '409', String(second.status)),
      check('void', '200', String(voided.status)),
      check('re-create after void', '201', String(third.status)),
    ]);
  }

  // 12. QuickBooks sync is duplicate-safe end to end.
  {
    const org = await registerOrg('meas-qbo');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await post(org.access_token, `/v1/invoices/${invoiceId}/submissions`, {
      channel: 'quickbooks',
    });
    const before = qbo.invoicePosts();
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    const again = await post(org.access_token, `/v1/accounting/quickbooks/sync/${invoiceId}`);
    record('qbo-sync-duplicate-safe', [
      check('submission executed', 'submitted', decided.body.data.submission_execution.status),
      check('qbo invoices created', String(before + 1), String(qbo.invoicePosts())),
      check('re-sync is duplicate', 'true', String(again.body.data.duplicate)),
      check('qbo invoices still', String(before + 1), String(qbo.invoicePosts())),
    ]);
  }

  // 13. QuickBooks failure at approval time, then retry.
  {
    const org = await registerOrg('meas-qbo-fail');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await post(org.access_token, `/v1/invoices/${invoiceId}/submissions`, {
      channel: 'quickbooks',
    });
    qbo.setFailNextInvoice(true);
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    const submission = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM invoice_submissions WHERE invoice_id = $1`,
      [invoiceId],
    );
    const retried = await post(
      org.access_token,
      `/v1/invoices/${invoiceId}/submissions/${submission!.id}/retry`,
    );
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    record('qbo-failure-retry', [
      check('execution failed', 'failed', decided.body.data.submission_execution.status),
      check('submission failed', 'failed', submission!.status),
      check('retry submitted', 'submitted', retried.body.data.status),
      check('invoice submitted', 'submitted', invoice!.status),
    ]);
  }

  // 14. Manual submission records the outside reference.
  {
    const org = await registerOrg('meas-manual');
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await post(org.access_token, `/v1/invoices/${invoiceId}/submissions`, {
      channel: 'manual',
      external_reference: 'Emailed by hand 2026-12-05',
    });
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    const invoice = await queryOne<{ status: string; submitted_via: string | null }>(
      `SELECT status, submitted_via FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    record('manual-submission', [
      check('execution', 'submitted', decided.body.data.submission_execution.status),
      check('invoice submitted', 'submitted', invoice!.status),
      check('submitted via', 'manual', invoice!.submitted_via ?? ''),
    ]);
  }

  // 15. Financial approval policy: the required role decides, others cannot.
  {
    const org = await registerOrg('meas-policy');
    const clerkEmail = uniqueEmail('clerk');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: clerkEmail,
        password: 'correct-horse-battery-staple-1',
        first_name: 'Clerk',
        last_name: 'Ar',
        role: 'Office/AR Clerk',
      });
    if (created.status !== 201) throw new Error('clerk create failed');
    const clerkLogin = await request(app)
      .post('/v1/auth/login')
      .send({ email: clerkEmail, password: 'correct-horse-battery-staple-1' });
    const clerkToken = clerkLogin.body.tokens.access_token as string;
    const clerkMfa = await loginWithMfaOnce(
      clerkToken,
      clerkEmail,
      'correct-horse-battery-staple-1',
    );
    const role = await queryOne<{ id: string }>(
      `SELECT id FROM roles WHERE organization_id IS NULL AND name = 'Office/AR Clerk'`,
    );
    const policy = await post(org.access_token, '/v1/approval-policies', {
      subject_type: 'invoice_submission',
      required_role_id: role!.id,
    });
    if (policy.status !== 201)
      throw new Error(`policy create failed: ${JSON.stringify(policy.body)}`);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await post(org.access_token, `/v1/invoices/${invoiceId}/submissions`, {
      channel: 'manual',
      external_reference: 'REF-MEAS-1',
    });
    const ownerDecide = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    const clerkDecide = await decideSubmissionApproval(clerkMfa, invoiceId, 'approved');
    record('financial-approval-policy', [
      check('owner refused', '403', String(ownerDecide.status)),
      check('clerk approved', '200', String(clerkDecide.status)),
      check('clerk execution', 'submitted', clerkDecide.body.data.submission_execution.status),
    ]);
  }

  // 16. Readiness re-check supersedes a blocked run (v0.6.6 stale-gap fix).
  {
    const org = await registerOrg('meas-reready');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const invoiceId = await newInvoice(org, loadId);
    await rateCheck(org, invoiceId);
    const first = await readiness(org, invoiceId);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    const second = await readiness(org, invoiceId);
    const allowed = await trySubmit(org, invoiceId);
    record('readiness-recheck-supersedes', [
      check('first readiness', 'blocked', first.readiness.status),
      check('second readiness', 'ready', second.readiness.status),
      check('submit allowed', '200', String(allowed)),
    ]);
  }

  qbo.close();
  clearQboTestEnv();
  await closeTestResources();

  const totalPassed = results.reduce((sum, r) => sum + r.passed, 0);
  const totalChecks = results.reduce((sum, r) => sum + r.total, 0);
  const accuracy = totalChecks > 0 ? (100 * totalPassed) / totalChecks : 0;
  const failed = results.flatMap((r) =>
    r.checks
      .filter((c) => !c.pass)
      .map((c) => `${r.name}: ${c.name} (expected ${c.expected}, got ${c.actual})`),
  );
  const output = {
    generated_at: new Date().toISOString(),
    scenarios: results.length,
    checks: totalChecks,
    passed: totalPassed,
    accuracy_percent: Number(accuracy.toFixed(1)),
    failed,
    results,
  };
  writeFileSync(OUT_PATH, `${JSON.stringify(output, null, 2)}\n`);

  const lines: string[] = [
    `# Invoice automation measurements — ${totalPassed}/${totalChecks} checks correct (${accuracy.toFixed(1)}%)`,
    '',
    `Generated ${output.generated_at} by \`npm run measure:invoice-automation\` (v0.6.6).`,
    '16 synthetic scenarios through the real API (test database, stub QuickBooks server).',
    '',
    '| Scenario | Checks |',
    '| --- | --- |',
    ...results.map((r) => `| ${r.name} | ${r.passed}/${r.total} |`),
    '',
    failed.length > 0
      ? `## Failures\n\n${failed.map((f) => `- ${f}`).join('\n')}\n`
      : '## Failures\n\nNone.\n',
  ];
  console.log(lines.join('\n'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
