import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { authenticator } from 'otplib';
import { app, closeTestResources, registerOrg, uniqueEmail } from './helpers';

describe('authentication', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('registers an organization and its first owner, and returns tokens', async () => {
    const org = await registerOrg('auth-register');
    expect(org.organization_id).toBeTruthy();
    expect(org.access_token).toBeTruthy();
    expect(org.refresh_token).toBeTruthy();
  });

  it('rejects registration with a short password', async () => {
    const res = await request(app)
      .post('/v1/auth/register')
      .send({
        organization_name: 'Short Pass Carrier',
        email: uniqueEmail('shortpass'),
        password: 'short',
        first_name: 'A',
        last_name: 'B',
      });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a duplicate email', async () => {
    const org = await registerOrg('auth-dup');
    const res = await request(app).post('/v1/auth/register').send({
      organization_name: 'Another Carrier',
      email: org.email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'A',
      last_name: 'B',
    });
    expect(res.status).toBe(409);
  });

  it('logs in with the right password and rejects the wrong one', async () => {
    const org = await registerOrg('auth-login');
    const ok = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'correct-horse-battery-staple-1' });
    expect(ok.status).toBe(200);
    expect(ok.body.tokens.access_token).toBeTruthy();

    const bad = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'wrong-password-here' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('UNAUTHORIZED');
  });

  it('returns the current user and organization on /auth/me', async () => {
    const org = await registerOrg('auth-me');
    const res = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(org.email);
    expect(res.body.user.role).toBe('Owner');
    expect(res.body.organization.id).toBe(org.organization_id);
  });

  it('rejects /auth/me without a token', async () => {
    const res = await request(app).get('/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('rotates the refresh token: the old one stops working', async () => {
    const org = await registerOrg('auth-refresh');
    const rotated = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: org.refresh_token });
    expect(rotated.status).toBe(200);
    expect(rotated.body.tokens.refresh_token).not.toBe(org.refresh_token);

    const replay = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: org.refresh_token });
    expect(replay.status).toBe(401);
  });

  it('logs out and the refresh token stops working', async () => {
    const org = await registerOrg('auth-logout');
    const out = await request(app)
      .post('/v1/auth/logout')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ refresh_token: org.refresh_token });
    expect(out.status).toBe(200);
    const replay = await request(app)
      .post('/v1/auth/refresh')
      .send({ refresh_token: org.refresh_token });
    expect(replay.status).toBe(401);
  });

  it('completes a password reset and the old password stops working', async () => {
    const org = await registerOrg('auth-reset');
    const reqRes = await request(app)
      .post('/v1/auth/password/reset-request')
      .send({ email: org.email });
    expect(reqRes.status).toBe(200);
    const token = reqRes.body.reset_token as string;
    expect(token).toBeTruthy();

    const reset = await request(app)
      .post('/v1/auth/password/reset')
      .send({ token, password: 'new-correct-horse-battery-2' });
    expect(reset.status).toBe(200);

    const oldLogin = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'correct-horse-battery-staple-1' });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'new-correct-horse-battery-2' });
    expect(newLogin.status).toBe(200);
  });

  it('does not reveal whether a reset email exists', async () => {
    const res = await request(app)
      .post('/v1/auth/password/reset-request')
      .send({ email: uniqueEmail('nobody') });
    expect(res.status).toBe(200);
    expect(res.body.reset_token).toBeNull();
  });

  it('verifies email with the issued token', async () => {
    const org = await registerOrg('auth-verify');
    const meBefore = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(meBefore.body.user.email_verified_at).toBeNull();

    // Register returns the token in development log mode; use a fresh
    // verification by requesting a new one through the register response
    // is not possible here, so verify via a second registration token.
    const second = await request(app)
      .post('/v1/auth/register')
      .send({
        organization_name: 'Verify Carrier',
        email: uniqueEmail('verify'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'V',
        last_name: 'C',
      });
    const token = second.body.verification_token as string;
    const verify = await request(app).post('/v1/auth/verify-email').send({ token });
    expect(verify.status).toBe(200);

    const meAfter = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${second.body.tokens.access_token}`);
    expect(meAfter.body.user.email_verified_at).not.toBeNull();
  });

  it('requires an authenticator code after MFA is enabled', async () => {
    const org = await registerOrg('auth-mfa');
    const setup = await request(app)
      .post('/v1/auth/mfa/setup')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toBeTruthy();

    const badEnable = await request(app)
      .post('/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ code: '000000' });
    expect(badEnable.status).toBe(400);

    const code = authenticator.generate(setup.body.secret as string);
    const enable = await request(app)
      .post('/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ code });
    expect(enable.status).toBe(200);

    const noCode = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'correct-horse-battery-staple-1' });
    expect(noCode.status).toBe(200);
    expect(noCode.body.mfa_required).toBe(true);

    const withCode = await request(app)
      .post('/v1/auth/login')
      .send({
        email: org.email,
        password: 'correct-horse-battery-staple-1',
        totp_code: authenticator.generate(setup.body.secret as string),
      });
    expect(withCode.status).toBe(200);
    expect(withCode.body.tokens.access_token).toBeTruthy();
  });
});
