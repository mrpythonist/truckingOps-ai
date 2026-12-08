import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.7.0 Custom integration support.                                  */
/*                                                                     */
/* A custom integration is a named connection to a customer system:    */
/* a base URL, an auth type, and a secret *reference* (for example a   */
/* vault path). The platform never stores a secret value for a custom  */
/* integration. The connectivity test performs a real HTTP request     */
/* against the base URL and records the outcome honestly.              */
/* ------------------------------------------------------------------ */

export type AuthType = 'none' | 'api_key' | 'bearer' | 'basic';

export interface CustomIntegrationRow {
  id: string;
  organization_id: string;
  name: string;
  provider_key: string;
  base_url: string;
  auth_type: AuthType;
  secret_ref: string | null;
  status: 'not_tested' | 'ok' | 'failed';
  last_tested_at: string | null;
  last_test_status: 'ok' | 'failed' | null;
  last_test_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS =
  'id, organization_id, name, provider_key, base_url, auth_type, secret_ref, status, last_tested_at, last_test_status, last_test_error, created_by, created_at, updated_at';

const AUTH_TYPES: AuthType[] = ['none', 'api_key', 'bearer', 'basic'];

export async function createIntegration(
  organizationId: string,
  userId: string,
  input: {
    name: string;
    provider_key: string;
    base_url: string;
    auth_type: AuthType;
    secret_ref?: string | null;
  },
): Promise<CustomIntegrationRow> {
  if (input.name.trim().length === 0 || input.name.length > 200) {
    throw validationError('name is required and at most 200 characters');
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(input.provider_key)) {
    throw validationError('provider_key must be lowercase alphanumeric, dashes or underscores, at most 64 characters');
  }
  let url: URL;
  try {
    url = new URL(input.base_url);
  } catch {
    throw validationError('base_url must be a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw validationError('base_url must use http or https');
  }
  if (!AUTH_TYPES.includes(input.auth_type)) {
    throw validationError(`auth_type must be one of: ${AUTH_TYPES.join(', ')}`);
  }
  if (input.secret_ref && input.secret_ref.length > 200) {
    throw validationError('secret_ref is at most 200 characters');
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM custom_integrations WHERE organization_id = $1 AND provider_key = $2`,
    [organizationId, input.provider_key],
  );
  if (existing) throw conflict(`A custom integration with provider_key '${input.provider_key}' already exists`);
  return (await queryOne<CustomIntegrationRow>(
    `INSERT INTO custom_integrations
       (organization_id, name, provider_key, base_url, auth_type, secret_ref, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
    [
      organizationId,
      input.name.trim(),
      input.provider_key,
      input.base_url,
      input.auth_type,
      input.secret_ref ?? null,
      userId,
    ],
  )) as CustomIntegrationRow;
}

export async function listIntegrations(organizationId: string): Promise<CustomIntegrationRow[]> {
  return query<CustomIntegrationRow>(
    `SELECT ${COLUMNS} FROM custom_integrations WHERE organization_id = $1 ORDER BY name`,
    [organizationId],
  );
}

export async function getIntegration(
  organizationId: string,
  integrationId: string,
): Promise<CustomIntegrationRow | null> {
  return queryOne<CustomIntegrationRow>(
    `SELECT ${COLUMNS} FROM custom_integrations WHERE id = $1 AND organization_id = $2`,
    [integrationId, organizationId],
  );
}

export async function deleteIntegration(organizationId: string, integrationId: string): Promise<void> {
  const existing = await getIntegration(organizationId, integrationId);
  if (!existing) throw notFound('Custom integration not found');
  await query(`DELETE FROM custom_integrations WHERE id = $1 AND organization_id = $2`, [
    integrationId,
    organizationId,
  ]);
}

/** Perform a real connectivity check against the integration's base URL. */
export async function testIntegration(
  organizationId: string,
  integrationId: string,
): Promise<{ integration: CustomIntegrationRow; reachable: boolean; status_code: number | null; error: string | null; ms: number }> {
  const integration = await getIntegration(organizationId, integrationId);
  if (!integration) throw notFound('Custom integration not found');
  const started = Date.now();
  let reachable = false;
  let statusCode: number | null = null;
  let error: string | null = null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(integration.base_url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'manual',
    });
    statusCode = res.status;
    reachable = res.status < 500;
    if (!reachable) error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Request failed';
  } finally {
    clearTimeout(timeout);
  }
  const ms = Date.now() - started;
  const updated = (await queryOne<CustomIntegrationRow>(
    `UPDATE custom_integrations
     SET status = $3, last_tested_at = now(), last_test_status = $3, last_test_error = $4, updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING ${COLUMNS}`,
    [integrationId, organizationId, reachable ? 'ok' : 'failed', error],
  )) as CustomIntegrationRow;
  return { integration: updated, reachable, status_code: statusCode, error, ms };
}
