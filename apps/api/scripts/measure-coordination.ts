/**
 * Measure agent coordination (v0.8.4).
 *
 * Runs 12 synthetic coordination scenarios through the real API (test
 * database) and scores each stage against its expected outcome:
 * duplicate prevention, atomic claims, handoff lifecycle, stale-version
 * conflicts, exception routing, workflow recovery, and history
 * completeness. Nothing here is a real customer workflow; every
 * fixture is synthetic and labelled as such by the test data itself.
 *
 * Run: npm run measure:coordination --workspace=@truckingops/api
 * Writes: docs/coordination-measurements.json (machine-readable)
 * Prints: a Markdown summary for docs/COORDINATION_MEASUREMENTS.md
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const OUT_PATH = path.join(repoRoot, 'docs', 'coordination-measurements.json');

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

function check(name: string, expected: string, actual: string): Check {
  return { name, expected, actual, pass: expected === actual };
}

async function main(): Promise<void> {
  const helpers = await import('../tests/helpers');
  const { app, closeTestResources, registerOrg, uniqueEmail } = helpers;
  const request = (await import('supertest')).default;
  const { query, queryOne } = await import('../src/db');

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
  const get = (token: string, url: string) =>
    request(app).get(url).set('Authorization', `Bearer ${token}`);

  const SAFETY_ROLE_ID = '00000000-0000-0000-0000-000000000004';

  async function makeSafetyUser(org: { access_token: string }): Promise<string> {
    const email = uniqueEmail('safety');
    const created = await post(org.access_token, '/v1/users', {
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'Safety',
      last_name: 'User',
      role: 'Safety',
    });
    if (created.status !== 201) throw new Error(`safety user create failed: ${created.status}`);
    return created.body.user.id as string;
  }

  async function seedFailedExecution(orgId: string): Promise<string> {
    // Reuse the seeded load_intake workflow: inserting a throwaway workflow
    // row here pollutes the shared workflows catalog (the migrations and
    // workflows tests assert exactly 7 seeded definitions).
    const workflow = await queryOne<{ id: string }>(
      `SELECT id FROM workflows WHERE key = 'load_intake'`,
    );
    const execution = await queryOne<{ id: string }>(
      `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at, ended_at)
       VALUES ($1, $2, 'failed', now(), now()) RETURNING id`,
      [orgId, workflow!.id],
    );
    return execution!.id;
  }

  async function seedException(orgId: string, type: string): Promise<string> {
    const row = await queryOne<{ id: string }>(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, $2, 'high', 'open', $3) RETURNING id`,
      [orgId, type, `Test ${type}`],
    );
    return row!.id;
  }

  const subjectId = randomUUID();

  // 1. Duplicate prevention: same dedupe key twice -> one task.
  {
    const org = await registerOrg('meas-coord-dup');
    const body = {
      agent: 'payment_followup',
      subject_type: 'invoice',
      subject_id: subjectId,
      dedupe_key: `payment_followup:invoice:${subjectId}:send-reminder`,
    };
    const first = await post(org.access_token, '/v1/coordination/tasks', body);
    const second = await post(org.access_token, '/v1/coordination/tasks', body);
    const listed = await get(org.access_token, '/v1/coordination/tasks');
    record('duplicate-prevention-same-key', [
      check('first create http', '201', String(first.status)),
      check('second create http', '200', String(second.status)),
      check('second create reports not created', 'false', String(second.body.created)),
      check('same task id', first.body.data.id as string, second.body.data.id as string),
      check('one row stored', '1', String(listed.body.data.length)),
    ]);
  }

  // 2. Different dedupe keys -> different tasks.
  {
    const org = await registerOrg('meas-coord-keys');
    const base = {
      agent: 'payment_followup',
      subject_type: 'invoice',
      subject_id: subjectId,
    };
    await post(org.access_token, '/v1/coordination/tasks', { ...base, dedupe_key: 'key-a' });
    await post(org.access_token, '/v1/coordination/tasks', { ...base, dedupe_key: 'key-b' });
    const listed = await get(org.access_token, '/v1/coordination/tasks');
    record('duplicate-prevention-different-keys', [
      check('two rows stored', '2', String(listed.body.data.length)),
    ]);
  }

  // 3. Atomic claim: exactly one claimer wins.
  {
    const org = await registerOrg('meas-coord-claim');
    const created = await post(org.access_token, '/v1/coordination/tasks', {
      agent: 'compliance_monitoring',
      subject_type: 'driver',
      subject_id: subjectId,
      dedupe_key: `claim-${randomUUID()}`,
    });
    const id = created.body.data.id as string;
    const first = await post(org.access_token, `/v1/coordination/tasks/${id}/claim`);
    const second = await post(org.access_token, `/v1/coordination/tasks/${id}/claim`);
    record('atomic-claim', [
      check('first claim http', '200', String(first.status)),
      check('first claim status', 'claimed', first.body.data.status as string),
      check('second claim refused', '409', String(second.status)),
      check('claimer recorded', org.user_id as string, first.body.data.claimed_by as string),
    ]);
  }

  // 4. Task lifecycle: claimed -> completed; terminal states refuse moves.
  {
    const org = await registerOrg('meas-coord-task-life');
    const created = await post(org.access_token, '/v1/coordination/tasks', {
      agent: 'ops_intelligence',
      subject_type: 'load',
      subject_id: subjectId,
      dedupe_key: `life-${randomUUID()}`,
    });
    const id = created.body.data.id as string;
    const early = await post(org.access_token, `/v1/coordination/tasks/${id}/complete`);
    await post(org.access_token, `/v1/coordination/tasks/${id}/claim`);
    const done = await post(org.access_token, `/v1/coordination/tasks/${id}/complete`);
    const again = await post(org.access_token, `/v1/coordination/tasks/${id}/fail`);
    record('task-lifecycle', [
      check('complete from pending refused', '409', String(early.status)),
      check('complete from claimed ok', '200', String(done.status)),
      check('completed status', 'completed', done.body.data.status as string),
      check('move after terminal refused', '409', String(again.status)),
    ]);
  }

  // 5. Handoff lifecycle: pending -> accepted -> completed.
  {
    const org = await registerOrg('meas-coord-handoff');
    const created = await post(org.access_token, '/v1/coordination/handoffs', {
      from_agent: 'load_intake',
      to_agent: 'document_agent',
      subject_type: 'load',
      subject_id: subjectId,
      payload: { rate_con_id: 'rc-1' },
    });
    const id = created.body.data.id as string;
    const accepted = await post(org.access_token, `/v1/coordination/handoffs/${id}/accept`);
    const completed = await post(org.access_token, `/v1/coordination/handoffs/${id}/complete`);
    const again = await post(org.access_token, `/v1/coordination/handoffs/${id}/fail`);
    record('handoff-lifecycle', [
      check('created pending', 'pending', created.body.data.status as string),
      check('accepted', 'accepted', accepted.body.data.status as string),
      check('completed', 'completed', completed.body.data.status as string),
      check('move after terminal refused', '409', String(again.status)),
    ]);
  }

  // 6. Handoff validation: bad moves and bad agents refused.
  {
    const org = await registerOrg('meas-coord-handoff-bad');
    const created = await post(org.access_token, '/v1/coordination/handoffs', {
      from_agent: 'load_intake',
      to_agent: 'document_agent',
      subject_type: 'load',
      subject_id: subjectId,
    });
    const id = created.body.data.id as string;
    const skip = await post(org.access_token, `/v1/coordination/handoffs/${id}/complete`);
    const unknown = await post(org.access_token, '/v1/coordination/handoffs', {
      from_agent: 'load_intake',
      to_agent: 'not_an_agent',
      subject_type: 'load',
      subject_id: subjectId,
    });
    const same = await post(org.access_token, '/v1/coordination/handoffs', {
      from_agent: 'load_intake',
      to_agent: 'load_intake',
      subject_type: 'load',
      subject_id: subjectId,
    });
    record('handoff-validation', [
      check('complete from pending refused', '409', String(skip.status)),
      check('unknown agent refused', '400', String(unknown.status)),
      check('same-agent handoff refused', '400', String(same.status)),
    ]);
  }

  // 7. Stale-version conflict: the stored value is untouched.
  {
    const org = await registerOrg('meas-coord-stale');
    const key = `stage-${randomUUID()}`;
    await post(org.access_token, '/v1/coordination/state', {
      subject_type: 'load',
      subject_id: subjectId,
      state_key: key,
      state_value: { stage: 'extracted' },
    });
    const second = await post(org.access_token, '/v1/coordination/state', {
      subject_type: 'load',
      subject_id: subjectId,
      state_key: key,
      state_value: { stage: 'validated' },
      expected_version: 1,
    });
    const stale = await post(org.access_token, '/v1/coordination/state', {
      subject_type: 'load',
      subject_id: subjectId,
      state_key: key,
      state_value: { stage: 'overwritten' },
      expected_version: 1,
    });
    const got = await get(
      org.access_token,
      `/v1/coordination/state?subject_type=load&subject_id=${subjectId}&state_key=${key}`,
    );
    record('stale-version-conflict', [
      check('second write version', '2', String(second.body.data.version)),
      check('stale write refused', '409', String(stale.status)),
      check('stored value untouched', 'validated', got.body.data[0].state_value.stage as string),
      check('stored version unchanged', '2', String(got.body.data[0].version)),
    ]);
  }

  // 8. Unconditional writes increment the version each time.
  {
    const org = await registerOrg('meas-coord-version');
    const key = `counter-${randomUUID()}`;
    const first = await post(org.access_token, '/v1/coordination/state', {
      subject_type: 'invoice',
      subject_id: subjectId,
      state_key: key,
      state_value: { n: 1 },
    });
    const second = await post(org.access_token, '/v1/coordination/state', {
      subject_type: 'invoice',
      subject_id: subjectId,
      state_key: key,
      state_value: { n: 2 },
    });
    record('state-versioning', [
      check('first version', '1', String(first.body.data.version)),
      check('second version', '2', String(second.body.data.version)),
    ]);
  }

  // 9. Exception routing by role assigns the first active holder.
  {
    const org = await registerOrg('meas-coord-route-role');
    const safetyId = await makeSafetyUser(org);
    await post(org.access_token, '/v1/coordination/exception-routes', {
      exception_type: 'rate_mismatch',
      role_id: SAFETY_ROLE_ID,
    });
    const exceptionId = await seedException(org.organization_id, 'rate_mismatch');
    const routed = await post(org.access_token, `/v1/coordination/exceptions/${exceptionId}/route`);
    record('exception-routing-role', [
      check('route found', 'rate_mismatch', routed.body.data.route.exception_type as string),
      check(
        'assigned to the Safety user',
        safetyId,
        routed.body.data.exception.assigned_to as string,
      ),
    ]);
  }

  // 10. Default route fallback; no route at all stays unassigned.
  {
    const org = await registerOrg('meas-coord-route-default');
    const safetyId = await makeSafetyUser(org);
    await post(org.access_token, '/v1/coordination/exception-routes', {
      exception_type: 'default',
      role_id: SAFETY_ROLE_ID,
      is_default: true,
    });
    const otherId = await seedException(org.organization_id, 'missing_document');
    const fallback = await post(org.access_token, `/v1/coordination/exceptions/${otherId}/route`);
    const noRouteOrg = await registerOrg('meas-coord-route-none');
    const lonelyId = await seedException(noRouteOrg.organization_id, 'rate_mismatch');
    const none = await post(
      noRouteOrg.access_token,
      `/v1/coordination/exceptions/${lonelyId}/route`,
    );
    record('exception-routing-default-and-none', [
      check('fallback route is the default', 'true', String(fallback.body.data.route.is_default)),
      check(
        'fallback assigns the Safety user',
        safetyId,
        fallback.body.data.exception.assigned_to as string,
      ),
      check('no route returns null', 'null', String(none.body.data.route)),
      check('no route leaves unassigned', 'null', String(none.body.data.exception.assigned_to)),
    ]);
  }

  // 11. Recovery: new execution linked to the failed one; original stays failed.
  {
    const org = await registerOrg('meas-coord-recover');
    const failedId = await seedFailedExecution(org.organization_id);
    const recovered = await post(
      org.access_token,
      `/v1/coordination/workflow-executions/${failedId}/recover`,
    );
    const original = await get(
      org.access_token,
      `/v1/coordination/workflow-executions/${failedId}`,
    );
    const again = await post(
      org.access_token,
      `/v1/coordination/workflow-executions/${recovered.body.data.id}/recover`,
    );
    record('workflow-recovery', [
      check('recovery http', '201', String(recovered.status)),
      check('new execution running', 'running', recovered.body.data.status as string),
      check('linked to the failed one', failedId, recovered.body.data.recovered_from_id as string),
      check('original stays failed', 'failed', original.body.data.status as string),
      check('recovering a running execution refused', '409', String(again.status)),
    ]);
  }

  // 12. History completeness + cross-tenant isolation.
  {
    const org = await registerOrg('meas-coord-history');
    const failedId = await seedFailedExecution(org.organization_id);
    await post(org.access_token, `/v1/coordination/workflow-executions/${failedId}/recover`);
    const listed = await get(org.access_token, '/v1/coordination/workflow-executions');
    const one = await get(org.access_token, `/v1/coordination/workflow-executions/${failedId}`);
    const other = await registerOrg('meas-coord-history-other');
    const foreign = await get(other.access_token, '/v1/coordination/workflow-executions');
    record('history-completeness', [
      check('both executions listed', '2', String(listed.body.data.length)),
      check('recovered execution first', failedId, listed.body.data[0].recovered_from_id as string),
      check(
        'single execution carries agent executions',
        'yes',
        Array.isArray(one.body.data.agent_executions) ? 'yes' : 'no',
      ),
      check('other tenant sees none', '0', String(foreign.body.data.length)),
    ]);
  }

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
    `# Coordination measurements — ${totalPassed}/${totalChecks} checks correct (${accuracy.toFixed(1)}%)`,
    '',
    `Generated ${output.generated_at} by \`npm run measure:coordination\` (v0.8.4).`,
    '12 synthetic scenarios through the real API (test database).',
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
