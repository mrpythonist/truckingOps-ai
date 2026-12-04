import request from 'supertest';
import { createApp } from '../src/app';
import { closePool } from '../src/db';
import { closeRedis } from '../src/redis';
import { closeQueue } from '../src/services/queue';

export const app = createApp();

let counter = 0;
export function uniqueEmail(prefix = 'test'): string {
  counter += 1;
  return `${prefix}+${Date.now()}-${counter}@example.test`;
}

export interface TestOrg {
  organization_id: string;
  user_id: string;
  email: string;
  access_token: string;
  refresh_token: string;
}

/** Register a fresh organization and return its owner tokens. */
export async function registerOrg(prefix = 'test'): Promise<TestOrg> {
  const email = uniqueEmail(prefix);
  const res = await request(app)
    .post('/v1/auth/register')
    .send({
      organization_name: `Test Carrier ${prefix}`,
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'Test',
      last_name: 'Owner',
    });
  if (res.status !== 201)
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    organization_id: res.body.user.organization_id,
    user_id: res.body.user.id,
    email,
    access_token: res.body.tokens.access_token,
    refresh_token: res.body.tokens.refresh_token,
  };
}

export async function closeTestResources(): Promise<void> {
  // Each test file gets a fresh module registry, so these may already be
  // closed; never let teardown hide a test failure.
  await closeQueue().catch(() => undefined);
  await closePool().catch(() => undefined);
  await closeRedis().catch(() => undefined);
}
