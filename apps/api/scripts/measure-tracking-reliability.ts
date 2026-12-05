/**
 * Measure tracking and communication reliability (v0.7.5).
 *
 * Runs 12 synthetic reliability scenarios through the real API (test
 * database, stub Samsara server) and scores each stage against its
 * expected verdict: sync-run outcome, connection status, positions
 * stored, alert type and severity, dispatch authorization. Nothing
 * here is a real customer load; every fixture is synthetic and
 * labelled as such by the test data itself.
 *
 * Run: npm run measure:tracking-reliability --workspace=@truckingops/api
 * Writes: docs/tracking-reliability-measurements.json (machine-readable)
 * Prints: a Markdown summary for docs/TRACKING_RELIABILITY_MEASUREMENTS.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const OUT_PATH = path.join(repoRoot, 'docs', 'tracking-reliability-measurements.json');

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
  const { app, closeTestResources, registerOrg, seedDeliveredLoad, uniqueEmail } = helpers;
  const { startTrackingStub } = await import('../tests/trackingStub');
  const request = (await import('supertest')).default;
  const { query, queryOne } = await import('../src/db');

  const stub = await startTrackingStub();
  process.env.SAMSARA_API_BASE_URL = stub.base;
  process.env.MOTIVE_API_BASE_URL = stub.base;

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

  async function connectAndSync(org: { access_token: string }): Promise<number> {
    await post(org.access_token, '/v1/tracking/connections/samsara/connect', {
      api_key: 'stub-tracking-token',
    });
    const res = await post(org.access_token, '/v1/tracking/connections/samsara/sync');
    return res.status;
  }

  async function seedTrackedLoad(status = 'in_transit'): Promise<{
    org: Awaited<ReturnType<typeof registerOrg>>;
    loadId: string;
  }> {
    const org = await registerOrg(`meas-rel-${status}-${Date.now()}`);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = $2 WHERE id = $1`, [loadId, status]);
    const syncStatus = await connectAndSync(org);
    if (syncStatus !== 200) throw new Error(`seed sync failed: ${syncStatus}`);
    return { org, loadId };
  }

  async function link(org: { access_token: string }, loadId: string): Promise<number> {
    const res = await post(org.access_token, `/v1/loads/${loadId}/tracking/link`, {
      vehicle_external_id: 'veh-samsara-1',
    });
    return res.status;
  }

  async function evaluate(
    org: { access_token: string },
    loadId: string,
  ): Promise<{
    tracking_status: string;
    eta_usable: boolean;
    alerts: Array<{ type: string; severity: string }>;
  }> {
    const res = await post(org.access_token, `/v1/loads/${loadId}/tracking/evaluate`);
    if (res.status !== 200) throw new Error(`evaluate failed: ${JSON.stringify(res.body)}`);
    return res.body.data as {
      tracking_status: string;
      eta_usable: boolean;
      alerts: Array<{ type: string; severity: string }>;
    };
  }

  async function agePositions(orgId: string, minutes: number): Promise<void> {
    await query(
      `UPDATE tracking_positions SET recorded_at = now() - ($2 || ' minutes')::interval WHERE organization_id = $1`,
      [orgId, String(minutes)],
    );
  }

  async function connectionStatus(orgId: string): Promise<string> {
    const row = await queryOne<{ status: string }>(
      `SELECT status FROM tracking_connections WHERE organization_id = $1`,
      [orgId],
    );
    return row!.status;
  }

  const defaultVehicles = [
    {
      id: 'veh-samsara-1',
      name: 'Unit 101',
      location: {
        latitude: 32.7767,
        longitude: -96.797,
        heading: 90,
        speed: 55,
        time: new Date().toISOString(),
      },
    },
    {
      id: 'veh-samsara-2',
      name: 'Unit 102',
      location: {
        latitude: 33.0198,
        longitude: -96.6989,
        heading: 180,
        speed: 0,
        time: new Date().toISOString(),
      },
    },
  ];

  // 1. Missing GPS data: empty provider response.
  {
    const org = await registerOrg('meas-rel-empty');
    await post(org.access_token, '/v1/tracking/connections/samsara/connect', {
      api_key: 'stub-tracking-token',
    });
    stub.setVehicles([]);
    const res = await post(org.access_token, '/v1/tracking/connections/samsara/sync');
    stub.setVehicles(defaultVehicles);
    record('missing-gps-empty-response', [
      check('sync http', '200', String(res.status)),
      check('run status', 'succeeded', res.body.data.status as string),
      check('positions stored', '0', String(res.body.data.positions_stored)),
      check('connection stays connected', 'connected', await connectionStatus(org.organization_id)),
    ]);
  }

  // 2. Missing GPS data: linked load with no positions.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await query(`DELETE FROM tracking_positions WHERE organization_id = $1`, [org.organization_id]);
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'no_data');
    record('missing-gps-no-data-alert', [
      check('tracking status', 'exception', result.tracking_status),
      check('no_data alert raised', 'yes', alert ? 'yes' : 'no'),
      check(
        'no delay invented',
        'no',
        result.alerts.some((a) => a.type === 'delay') ? 'yes' : 'no',
      ),
    ]);
  }

  // 3. Delayed updates: 45-minute-old position, past provider ETA.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 45);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    await query(
      `UPDATE load_tracking SET eta_at = $2, eta_source = 'provider' WHERE organization_id = $1 AND load_id = $3`,
      [org.organization_id, pastEta, loadId],
    );
    const result = await evaluate(org, loadId);
    record('delayed-updates-eta-stale', [
      check('eta usable', 'false', String(result.eta_usable)),
      check(
        'eta_stale raised',
        'yes',
        result.alerts.some((a) => a.type === 'eta_stale') ? 'yes' : 'no',
      ),
      check(
        'no delay from stale data',
        'no',
        result.alerts.some((a) => a.type === 'delay') ? 'yes' : 'no',
      ),
    ]);
  }

  // 4. Delayed updates: 90-minute-old position, warning missing check-in.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'missing_checkin');
    record('delayed-updates-missing-checkin-warning', [
      check('missing_checkin raised', 'yes', alert ? 'yes' : 'no'),
      check('severity', 'warning', alert?.severity ?? 'none'),
    ]);
  }

  // 5. Incorrect ETA: past manual ETA, fresh position, warning delay.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    await post(org.access_token, `/v1/loads/${loadId}/tracking/eta`, { eta_at: pastEta });
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'delay');
    record('incorrect-eta-delay-warning', [
      check('eta usable', 'true', String(result.eta_usable)),
      check('delay raised', 'yes', alert ? 'yes' : 'no'),
      check('severity', 'warning', alert?.severity ?? 'none'),
    ]);
  }

  // 6. Incorrect ETA: 150 minutes past, critical delay.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const pastEta = new Date(Date.now() - 150 * 60000).toISOString();
    await post(org.access_token, `/v1/loads/${loadId}/tracking/eta`, { eta_at: pastEta });
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'delay');
    record('incorrect-eta-delay-critical', [
      check('delay raised', 'yes', alert ? 'yes' : 'no'),
      check('severity', 'critical', alert?.severity ?? 'none'),
    ]);
  }

  // 7. Communication failure: provider 500.
  {
    const org = await registerOrg('meas-rel-500');
    await post(org.access_token, '/v1/tracking/connections/samsara/connect', {
      api_key: 'stub-tracking-token',
    });
    stub.setFailNext(500);
    const res = await post(org.access_token, '/v1/tracking/connections/samsara/sync');
    record('provider-500', [
      check('run status', 'failed', res.body.data.status as string),
      check('connection stays connected', 'connected', await connectionStatus(org.organization_id)),
    ]);
  }

  // 8. Communication failure: provider 401.
  {
    const org = await registerOrg('meas-rel-401');
    await post(org.access_token, '/v1/tracking/connections/samsara/connect', {
      api_key: 'stub-tracking-token',
    });
    stub.setFailNext(401);
    const res = await post(org.access_token, '/v1/tracking/connections/samsara/sync');
    record('provider-401', [
      check('run status', 'failed', res.body.data.status as string),
      check('connection needs reauth', 'needs_reauth', await connectionStatus(org.organization_id)),
    ]);
  }

  // 9. Communication failure: provider 429.
  {
    const org = await registerOrg('meas-rel-429');
    await post(org.access_token, '/v1/tracking/connections/samsara/connect', {
      api_key: 'stub-tracking-token',
    });
    stub.setFailNext(429);
    const res = await post(org.access_token, '/v1/tracking/connections/samsara/sync');
    record('provider-429', [
      check('run status', 'failed', res.body.data.status as string),
      check('connection stays connected', 'connected', await connectionStatus(org.organization_id)),
    ]);
  }

  // 10. Duplicate events: sync twice, evaluate twice.
  {
    const org = await registerOrg('meas-rel-dupe');
    await connectAndSync(org);
    await connectAndSync(org);
    const positions = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_positions WHERE organization_id = $1`,
      [org.organization_id],
    );
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = 'in_transit' WHERE id = $1`, [loadId]);
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    await evaluate(org, loadId);
    const second = await evaluate(org, loadId);
    const alerts = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_alerts WHERE organization_id = $1 AND load_id = $2 AND type = 'missing_checkin'`,
      [org.organization_id, loadId],
    );
    record('duplicate-events-deduped', [
      check('positions after two syncs', '2', positions[0].n),
      check('alerts after two evaluations', '1', second.alerts.length.toString()),
      check('alert rows in database', '1', alerts[0].n),
    ]);
  }

  // 11. Unauthorized dispatch actions.
  {
    const org = await registerOrg('meas-rel-dsp');
    const driver = await queryOne<{ id: string }>(
      `INSERT INTO drivers (organization_id, first_name, last_name, status) VALUES ($1, 'Ada', 'Driver', 'active') RETURNING id`,
      [org.organization_id],
    );
    const truck = await queryOne<{ id: string }>(
      `INSERT INTO trucks (organization_id, unit_number, status) VALUES ($1, '101', 'active') RETURNING id`,
      [org.organization_id],
    );
    const trailer = await queryOne<{ id: string }>(
      `INSERT INTO trailers (organization_id, unit_number, trailer_type, status) VALUES ($1, 'T-1', 'dry van', 'active') RETURNING id`,
      [org.organization_id],
    );
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = 'approved' WHERE id = $1`, [loadId]);
    const email = uniqueEmail('safety');
    const created = await post(org.access_token, '/v1/users', {
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'Safety',
      last_name: 'User',
      role: 'Safety',
    });
    if (created.status !== 201)
      throw new Error(`safety user create failed: ${JSON.stringify(created.body)}`);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email, password: 'correct-horse-battery-staple-1' });
    const safetyToken = login.body.tokens.access_token as string;
    const forbidden = await post(safetyToken, '/v1/dispatch/assignments', {
      load_id: loadId,
      driver_id: driver!.id,
      truck_id: truck!.id,
      trailer_id: trailer!.id,
    });
    const anon = await request(app).post('/v1/dispatch/assignments').send({
      load_id: loadId,
      driver_id: driver!.id,
      truck_id: truck!.id,
      trailer_id: trailer!.id,
    });
    const allowed = await post(org.access_token, '/v1/dispatch/assignments', {
      load_id: loadId,
      driver_id: driver!.id,
      truck_id: truck!.id,
      trailer_id: trailer!.id,
    });
    const other = await registerOrg('meas-rel-dsp-other');
    const cross = await request(app)
      .get(`/v1/dispatch/assignments/${allowed.body.data.id}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    record('unauthorized-dispatch-blocked', [
      check('Safety user refused', '403', String(forbidden.status)),
      check('unauthenticated refused', '401', String(anon.status)),
      check('Owner can create', '201', String(allowed.status)),
      check('cross-tenant read is 404', '404', String(cross.status)),
    ]);
  }

  // 12. Escalation policies: critical missing check-in, delivery resolves.
  {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 300);
    const critical = await evaluate(org, loadId);
    const alert = critical.alerts.find((a) => a.type === 'missing_checkin');
    await query(`UPDATE loads SET status = 'delivered' WHERE id = $1`, [loadId]);
    const delivered = await evaluate(org, loadId);
    const rows = await query<{ status: string }>(
      `SELECT status FROM tracking_alerts WHERE organization_id = $1 AND load_id = $2`,
      [org.organization_id, loadId],
    );
    record('escalation-policies', [
      check('300-minute missing check-in is critical', 'critical', alert?.severity ?? 'none'),
      check('delivered load has no open alerts', '0', String(delivered.alerts.length)),
      check('delivered load tracking status', 'delivered', delivered.tracking_status),
      check(
        'all alerts resolved',
        'yes',
        rows.every((r) => r.status === 'resolved') ? 'yes' : 'no',
      ),
      check(
        'no delay without an ETA',
        'no',
        delivered.alerts.some((a) => a.type === 'delay') ? 'yes' : 'no',
      ),
    ]);
  }

  stub.close();
  delete process.env.SAMSARA_API_BASE_URL;
  delete process.env.MOTIVE_API_BASE_URL;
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
    `# Tracking reliability measurements — ${totalPassed}/${totalChecks} checks correct (${accuracy.toFixed(1)}%)`,
    '',
    `Generated ${output.generated_at} by \`npm run measure:tracking-reliability\` (v0.7.5).`,
    '12 synthetic scenarios through the real API (test database, stub Samsara server).',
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
