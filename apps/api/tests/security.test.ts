import jwt from 'jsonwebtoken';
import pino from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { query, queryOne } from '../src/db';
import { REDACTED_PATHS } from '../src/logger';
import {
  signWebhookPayload,
  verifyWebhookSignature,
} from '../src/services/webhookSignature';
import { PLATFORM_VERSION } from '../src/version';
import { app, closeTestResources, registerOrg, uniqueEmail } from './helpers';

describe('security audit (v0.9.6)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('locks the account after five consecutive failed password logins', async () => {
    const org = await registerOrg('security-lockout');
    const wrong = { email: org.email, password: 'WrongPassword999!' };
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/v1/auth/login').send(wrong);
      expect(res.status).toBe(401);
    }
    // The sixth attempt — even with the correct password — is locked out.
    const locked = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: org.password });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('RATE_LIMITED');
    const row = await queryOne<{ failed_login_attempts: number; locked_until: string | null }>(
      `SELECT failed_login_attempts, locked_until FROM users WHERE id = $1`,
      [org.user_id],
    );
    expect(row?.locked_until).toBeTruthy();
    // Unlock manually (as an operator would after the lock expires) and
    // the correct password works again.
    await query(`UPDATE users SET locked_until = NULL WHERE id = $1`, [org.user_id]);
    const ok = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: org.password });
    expect(ok.status).toBe(200);
    const after = await queryOne<{ failed_login_attempts: number; locked_until: string | null }>(
      `SELECT failed_login_attempts, locked_until FROM users WHERE id = $1`,
      [org.user_id],
    );
    expect(after?.failed_login_attempts).toBe(0);
    expect(after?.locked_until).toBeNull();
  });

  it('resets the failure counter on a successful login before the lockout', async () => {
    const org = await registerOrg('security-counter');
    await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'WrongPassword999!' });
    await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'WrongPassword999!' });
    const ok = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: org.password });
    expect(ok.status).toBe(200);
    const row = await queryOne<{ failed_login_attempts: number }>(
      `SELECT failed_login_attempts FROM users WHERE id = $1`,
      [org.user_id],
    );
    expect(row?.failed_login_attempts).toBe(0);
  });

  it('detects refresh-token reuse and revokes the whole token family', async () => {
    const org = await registerOrg('security-reuse');
    const rotated = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: org.refresh_token });
    expect(rotated.status).toBe(200);
    const newRefresh = rotated.body.tokens.refresh_token as string;
    expect(newRefresh).not.toBe(org.refresh_token);
    // Presenting the already-rotated (revoked) token is a reuse: 401,
    // and the new token from the same family is revoked with it.
    const reuse = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: org.refresh_token });
    expect(reuse.status).toBe(401);
    const afterReuse = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: newRefresh });
    expect(afterReuse.status).toBe(401);
    // Two reuse events: one for the rotated token, one for the new token
    // presented after the family was revoked. Both presentations are
    // reuse of a revoked token, and both are audited.
    const events = await query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE user_id = $1 AND action = 'auth.refresh.reuse_detected'`,
      [org.user_id],
    );
    expect(events.length).toBe(2);
  });

  it('rejects access tokens that do not use HS256', async () => {
    const org = await registerOrg('security-alg');
    // A token signed with the wrong secret.
    const wrongSecret = jwt.sign(
      { sub: org.user_id, org: org.organization_id, role: 'Owner', perms: [], totp: false, type: 'access' },
      'a-completely-different-secret',
      { algorithm: 'HS256', expiresIn: '15m' },
    );
    const wrongRes = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${wrongSecret}`);
    expect(wrongRes.status).toBe(401);
    // A token naming another algorithm (HS384) signed with our secret.
    const otherAlg = jwt.sign(
      { sub: org.user_id, org: org.organization_id, role: 'Owner', perms: [], totp: false, type: 'access' },
      config.JWT_SECRET,
      { algorithm: 'HS384', expiresIn: '15m' },
    );
    const otherRes = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${otherAlg}`);
    expect(otherRes.status).toBe(401);
  });

  it('never returns password hashes or TOTP secrets in auth responses', async () => {
    const org = await registerOrg('security-exposure');
    const me = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).not.toContain('password_hash');
    expect(JSON.stringify(me.body)).not.toContain('totp_secret');
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: org.password });
    expect(login.status).toBe(200);
    expect(JSON.stringify(login.body)).not.toContain('password_hash');
    expect(JSON.stringify(login.body)).not.toContain('totp_secret');
  });

  it('redacts credentials from log output', async () => {
    let captured = '';
    const stream = { write: (line: string) => { captured += line; } };
    const testLogger = pino({ redact: { paths: REDACTED_PATHS, censor: '[Redacted]' } }, stream);
    testLogger.info(
      {
        password: 'SuperSecret123!',
        nested: { access_token: 'tok-abc', refresh_token: 'tok-def' },
        authorization: 'Bearer tok-ghi',
        email: uniqueEmail('redact'),
      },
      'login attempt',
    );
    expect(captured).not.toContain('SuperSecret123!');
    expect(captured).not.toContain('tok-abc');
    expect(captured).not.toContain('tok-def');
    expect(captured).not.toContain('tok-ghi');
    expect(captured).toContain('[Redacted]');
    expect(captured).toContain('login attempt');
  });

  it('verifies webhook signatures and rejects tampered, stale, or unsigned payloads', async () => {
    const secret = 'whsec-test-secret';
    const rawBody = '{"type":"invoice.paid","id":"evt_123"}';
    const now = Math.floor(Date.now() / 1000);
    const header = signWebhookPayload(secret, now, rawBody);
    expect(verifyWebhookSignature({ secret, rawBody, signatureHeader: header })).toBe(true);
    expect(
      verifyWebhookSignature({
        secret,
        rawBody: '{"type":"invoice.paid","id":"evt_999"}',
        signatureHeader: header,
      }),
    ).toBe(false);
    expect(verifyWebhookSignature({ secret: 'wrong-secret', rawBody, signatureHeader: header })).toBe(
      false,
    );
    const stale = signWebhookPayload(secret, now - 3600, rawBody);
    expect(verifyWebhookSignature({ secret, rawBody, signatureHeader: stale })).toBe(false);
    expect(verifyWebhookSignature({ secret, rawBody, signatureHeader: undefined })).toBe(false);
    expect(
      verifyWebhookSignature({ secret, rawBody, signatureHeader: 'not-a-signature' }),
    ).toBe(false);
  });

  it('reports the platform version, migration count, and queue depth on /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(PLATFORM_VERSION);
    expect(res.body.version).toBe('1.0.5');
    expect(res.body.migrations_applied).toBe(51);
    expect(res.body.dependencies.postgres).toBe('ok');
    expect(res.body.dependencies.redis).toBe('ok');
    expect(res.body.queue).toMatchObject({ waiting: expect.any(Number) });
    expect(res.body.uptime_seconds).toEqual(expect.any(Number));
  });
});
