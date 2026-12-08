import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { queryOne } from '../src/db';
import { app, closeTestResources, registerOrg } from './helpers';

describe('multi-product agentic operations platform (Phase 11, v2.0.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('product catalog: seven products, enterprise off by default, enable/disable/config', async () => {
    const org = await registerOrg('plat-products');

    const catalog = await request(app)
      .get('/v1/platform/products/catalog')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(catalog.status).toBe(200);
    expect(catalog.body.products).toHaveLength(7);
    expect(catalog.body.products.map((p: { key: string }) => p.key).sort()).toEqual([
      'business_intelligence',
      'dispatch_operations',
      'enterprise',
      'load_to_invoice',
      'managed_operations',
      'tms_ecosystem',
      'voice_operations',
    ]);

    const products = await request(app)
      .get('/v1/platform/products')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(products.status).toBe(200);
    const byKey = new Map(products.body.products.map((p: { key: string }) => [p.key, p]));
    expect(byKey.get('enterprise')?.enabled).toBe(false);
    expect(byKey.get('load_to_invoice')?.enabled).toBe(true);
    expect(byKey.get('business_intelligence')?.enabled).toBe(true);

    const disabled = await request(app)
      .post('/v1/platform/products/load_to_invoice/disable')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(disabled.status).toBe(200);
    expect(disabled.body.product.enabled).toBe(false);

    const configured = await request(app)
      .patch('/v1/platform/products/load_to_invoice/config')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ config: { default_payment_terms_days: 21 } });
    expect(configured.status).toBe(200);
    expect(configured.body.product.config).toEqual({ default_payment_terms_days: 21 });
    expect(configured.body.product.enabled).toBe(false);

    const enabled = await request(app)
      .post('/v1/platform/products/load_to_invoice/enable')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(enabled.body.product.enabled).toBe(true);
    expect(enabled.body.product.config).toEqual({ default_payment_terms_days: 21 });

    const unknown = await request(app)
      .post('/v1/platform/products/not_a_product/enable')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unknown.status).toBe(404);

    const anon = await request(app).get('/v1/platform/products');
    expect(anon.status).toBe(401);
  });

  it('quotas: live counts against limits, custom limits respected, over-limit reported honestly', async () => {
    const org = await registerOrg('plat-quotas');

    const report = await request(app)
      .get('/v1/platform/quotas/report')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(report.status).toBe(200);
    expect(report.body.quotas).toHaveLength(5);
    const byResource = new Map(report.body.quotas.map((q: { resource: string }) => [q.resource, q]));
    expect(byResource.get('agents')).toMatchObject({ limit: 50, used: 0, over_limit: false, custom: false });
    expect(byResource.get('users')).toMatchObject({ limit: 25, used: 1, over_limit: false });
    expect(byResource.get('integrations')).toMatchObject({ limit: 20, used: 0, over_limit: false });
    expect(byResource.get('workflows_monthly')).toMatchObject({ limit: 1000, used: 0, over_limit: false });
    expect(byResource.get('storage_gb')).toMatchObject({ limit: 100, used: 0, over_limit: false });

    // A zero user quota is honestly over the limit: the org has 1 user.
    const setZero = await request(app)
      .put('/v1/platform/quotas/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ limit: 0 });
    expect(setZero.status).toBe(200);
    expect(setZero.body.quota).toMatchObject({ resource: 'users', limit: 0, custom: true });

    const over = await request(app)
      .get('/v1/platform/quotas/report')
      .set('Authorization', `Bearer ${org.access_token}`);
    const users = over.body.quotas.find((q: { resource: string }) => q.resource === 'users');
    expect(users.over_limit).toBe(true);
    expect(users.percent_used).toBe(100);

    const badResource = await request(app)
      .put('/v1/platform/quotas/not_a_resource')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ limit: 5 });
    expect(badResource.status).toBe(404);

    const negative = await request(app)
      .put('/v1/platform/quotas/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ limit: -1 });
    expect(negative.status).toBe(400);
  });

  it('orchestrations: validation, disabled-product guard, run executes real computations', async () => {
    const org = await registerOrg('plat-orch');

    const badProduct = await request(app)
      .post('/v1/platform/orchestrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Bad', steps: [{ product_key: 'nope', action: 'bi.kpi' }] });
    expect(badProduct.status).toBe(400);

    const badAction = await request(app)
      .post('/v1/platform/orchestrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Bad', steps: [{ product_key: 'business_intelligence', action: 'managed.health' }] });
    expect(badAction.status).toBe(400);

    const noSteps = await request(app)
      .post('/v1/platform/orchestrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Empty', steps: [] });
    expect(noSteps.status).toBe(400);

    const created = await request(app)
      .post('/v1/platform/orchestrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        name: 'Morning briefing',
        steps: [
          { product_key: 'business_intelligence', action: 'bi.kpi' },
          { product_key: 'managed_operations', action: 'managed.budgets' },
          { product_key: 'load_to_invoice', action: 'billing.preview' },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body.orchestration.steps).toHaveLength(3);

    const run = await request(app)
      .post(`/v1/platform/orchestrations/${created.body.orchestration.id}/run`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(run.status).toBe(201);
    expect(run.body.run.status).toBe('completed');
    expect(run.body.run.results).toHaveLength(3);
    expect(run.body.run.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    // The KPI step really computed the org's figures: an empty org has none.
    expect(run.body.run.results[0].data.loads_total).toBe(0);
    expect(run.body.run.results[0].data.revenue_cents).toBe(0);

    const runs = await request(app)
      .get(`/v1/platform/orchestrations/${created.body.orchestration.id}/runs`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(runs.body.runs).toHaveLength(1);

    // An orchestration using a disabled product cannot run.
    const ent = await request(app)
      .post('/v1/platform/orchestrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        name: 'Enterprise check',
        steps: [{ product_key: 'enterprise', action: 'enterprise.posture' }],
      });
    expect(ent.status).toBe(201);
    const blocked = await request(app)
      .post(`/v1/platform/orchestrations/${ent.body.orchestration.id}/run`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toMatch(/disabled for this organization/);

    // Enable enterprise, and the same orchestration runs.
    await request(app)
      .post('/v1/platform/products/enterprise/enable')
      .set('Authorization', `Bearer ${org.access_token}`);
    const allowed = await request(app)
      .post(`/v1/platform/orchestrations/${ent.body.orchestration.id}/run`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(allowed.status).toBe(201);
    expect(allowed.body.run.status).toBe('completed');
    expect(allowed.body.run.results[0].data.users_total).toBe(1);

    const deleted = await request(app)
      .delete(`/v1/platform/orchestrations/${ent.body.orchestration.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(deleted.status).toBe(204);
  });

  it('tiered pricing preview: flat vs tiered from real usage, unpriced metrics stay unknown', async () => {
    const org = await registerOrg('plat-pricing');

    const empty = await request(app)
      .get('/v1/platform/billing/price-preview')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(empty.status).toBe(200);
    expect(empty.body.flat_total_cents).toBe(0);
    expect(empty.body.tiered_total_cents).toBe(0);
    expect(empty.body.cost_known).toBe(true);

    // 1,500 agent executions this month: flat 1,500 x 50 = 75,000.
    // Tiered: 1,001 x 50 + 499 x 40 = 50,050 + 19,960 = 70,010.
    await queryOne(
      `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
       VALUES ($1, 'agent_execution', 1500, now())`,
      [org.organization_id],
    );
    // llm_tokens has no flat cost rate in the test database, but it has
    // tiers: 10 x 1 = 10. The flat total is therefore unknown, while the
    // tiered total is still computable.
    await queryOne(
      `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
       VALUES ($1, 'llm_tokens', 10, now())`,
      [org.organization_id],
    );

    const preview = await request(app)
      .get('/v1/platform/billing/price-preview')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(preview.status).toBe(200);
    const byMetric = new Map(preview.body.metrics.map((m: { metric: string }) => [m.metric, m]));
    expect(byMetric.get('agent_execution')).toMatchObject({
      quantity: 1500,
      flat_cost_cents: 75000,
      tiered_cost_cents: 70010,
    });
    expect(byMetric.get('agent_execution')?.tiers_applied).toHaveLength(2);
    expect(byMetric.get('llm_tokens')).toMatchObject({
      quantity: 10,
      flat_cost_cents: null,
      tiered_cost_cents: 10,
    });
    expect(preview.body.flat_total_cents).toBeNull();
    expect(preview.body.tiered_total_cents).toBe(70020);
    expect(preview.body.cost_known).toBe(false);
    expect(preview.body.unpriced_metrics).toContain('llm_tokens');
  });

  it('platform overview consolidates products, quotas, pricing, health, budgets, KPIs, and posture', async () => {
    const org = await registerOrg('plat-overview');
    const overview = await request(app)
      .get('/v1/platform/overview')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(overview.status).toBe(200);
    expect(overview.body.organization_id).toBe(org.organization_id);
    expect(overview.body.products).toHaveLength(7);
    expect(overview.body.quotas).toHaveLength(5);
    expect(overview.body.price_preview.flat_total_cents).toBe(0);
    expect(overview.body.health).toHaveLength(5);
    expect(overview.body.budgets).toEqual([]);
    expect(overview.body.kpi.loads_total).toBe(0);
    expect(overview.body.kpi.revenue_cents).toBe(0);
    expect(overview.body.posture.users_total).toBe(1);
    expect(overview.body.posture.users_without_mfa).toBe(1);
  });
});
