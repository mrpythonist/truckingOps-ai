import { authenticator } from 'otplib';
import { z } from 'zod';
import { query, queryOne, withTransaction } from '../db';
import { conflict, forbidden, notFound, rateLimited, unauthorized, validationError } from '../errors';
import { audit } from './auditService';
import { emailVerificationEmail, passwordResetEmail, sendEmail } from './emailService';
import {
  consumeSingleUseToken,
  hashPassword,
  issueRefreshToken,
  issueSingleUseToken,
  revokeAllRefreshTokens,
  revokeRefreshToken,
  signAccessToken,
  verifyPassword,
  findRefreshToken,
} from './tokenService';
import type { AuthRequestUser } from '../types';

/**
 * Failed-login lockout (v0.9.6). Five consecutive password failures lock
 * the account for 15 minutes; a successful login resets the counter.
 * TOTP failures do not count: a TOTP code is 6 digits in a 30-second
 * window, already throttled by the per-account auth rate limit, and
 * counting window-flip flakes would lock accounts that typed a correct
 * code at the wrong second.
 */
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export const registerSchema = z.object({
  organization_name: z.string().min(1).max(200),
  email: z.string().email().max(255),
  password: z.string().min(12).max(128),
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  mc_number: z.string().max(20).optional(),
  dot_number: z.string().max(20).optional(),
});

export const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
  totp_code: z.string().length(6).optional(),
});

export const passwordResetRequestSchema = z.object({
  email: z.string().email().max(255),
});

export const passwordResetSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(12).max(128),
});

export interface UserRow {
  id: string;
  organization_id: string;
  email: string;
  password_hash: string;
  first_name: string | null;
  last_name: string | null;
  role_id: string;
  role_name: string;
  status: string;
  email_verified_at: string | null;
  totp_enabled: boolean;
  totp_secret: string | null;
  failed_login_attempts: number;
  locked_until: string | null;
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  return queryOne<UserRow>(
    `SELECT u.id, u.organization_id, u.email, u.password_hash, u.first_name, u.last_name,
            u.role_id, r.name AS role_name, u.status, u.email_verified_at,
            u.totp_enabled, u.totp_secret, u.failed_login_attempts, u.locked_until
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.email = $1 AND u.deleted_at IS NULL`,
    [email],
  );
}

export async function loadPermissions(roleId: string): Promise<string[]> {
  const row = await queryOne<{ perms: string[] }>(
    `SELECT COALESCE(array_agg(p.key), '{}') AS perms
     FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = $1`,
    [roleId],
  );
  return row?.perms ?? [];
}

export function toAuthUser(row: UserRow, permissions: string[]): AuthRequestUser {
  return {
    id: row.id,
    organization_id: row.organization_id,
    email: row.email,
    role_id: row.role_id,
    role_name: row.role_name,
    permissions,
    email_verified_at: row.email_verified_at,
    totp_enabled: row.totp_enabled,
    is_platform_admin: row.role_name === 'Platform Admin',
  };
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in_seconds: number;
}

export async function issueTokenPair(user: AuthRequestUser): Promise<TokenPair> {
  const { config } = await import('../config');
  return {
    access_token: signAccessToken(user),
    refresh_token: await issueRefreshToken(user.id),
    token_type: 'Bearer',
    expires_in_seconds: config.JWT_ACCESS_TTL_MINUTES * 60,
  };
}

/**
 * Register: creates the organization and its first Owner user in one
 * transaction, issues a verification token, and returns tokens. The
 * organization is created with status active and onboarding pending.
 */
export async function register(
  input: z.infer<typeof registerSchema>,
  ip: string | undefined,
): Promise<{
  user: AuthRequestUser;
  tokens: TokenPair;
  verification_token: string;
}> {
  const existing = await findUserByEmail(input.email);
  if (existing) throw conflict('An account with this email already exists');
  const passwordHash = await hashPassword(input.password);
  const result = await withTransaction(async (client) => {
    const org = await client.query(
      `INSERT INTO organizations (name, mc_number, dot_number) VALUES ($1, $2, $3) RETURNING id`,
      [input.organization_name, input.mc_number ?? null, input.dot_number ?? null],
    );
    const organizationId = org.rows[0].id as string;
    const role = await client.query(
      `SELECT id FROM roles WHERE organization_id IS NULL AND name = 'Owner'`,
    );
    const user = await client.query(
      `INSERT INTO users (organization_id, email, password_hash, first_name, last_name, role_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        organizationId,
        input.email,
        passwordHash,
        input.first_name,
        input.last_name,
        role.rows[0].id,
      ],
    );
    return { organizationId, userId: user.rows[0].id as string };
  });
  const userRow = await queryOne<UserRow>(
    `SELECT u.id, u.organization_id, u.email, u.password_hash, u.first_name, u.last_name,
            u.role_id, r.name AS role_name, u.status, u.email_verified_at,
            u.totp_enabled, u.totp_secret, u.failed_login_attempts, u.locked_until
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
    [result.userId],
  );
  if (!userRow) throw new Error('Registration succeeded but the user could not be loaded');
  const permissions = await loadPermissions(userRow.role_id);
  const user = toAuthUser(userRow, permissions);
  const tokens = await issueTokenPair(user);
  const verificationToken = await issueSingleUseToken(
    'email_verification_tokens',
    user.id,
    24 * 60 * 60 * 1000,
  );
  await sendEmail(
    emailVerificationEmail(
      user.email,
      `http://localhost:3001/v1/auth/verify-email?token=${verificationToken}`,
    ),
  );
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.register',
    subject_type: 'organization',
    subject_id: user.organization_id,
    ip_address: ip,
  });
  return { user, tokens, verification_token: verificationToken };
}

/** Login: password check, then TOTP step-up when the user has MFA enabled. */
export async function login(
  input: z.infer<typeof loginSchema>,
  ip: string | undefined,
): Promise<{
  user: AuthRequestUser;
  tokens?: TokenPair;
  mfa_required?: boolean;
}> {
  const userRow = await findUserByEmail(input.email);
  if (!userRow) throw unauthorized('Invalid email or password');
  if (userRow.status === 'suspended') throw unauthorized('Your account is suspended');
  if (userRow.locked_until && new Date(userRow.locked_until).getTime() > Date.now()) {
    await audit({
      organization_id: userRow.organization_id,
      user_id: userRow.id,
      actor_type: 'user',
      actor_id: userRow.id,
      action: 'auth.login.locked',
      ip_address: ip,
    });
    throw rateLimited(
      `Account locked after repeated failed sign-ins. Try again after ${userRow.locked_until}.`,
    );
  }
  const passwordOk = await verifyPassword(input.password, userRow.password_hash);
  if (!passwordOk) {
    const attempts = (userRow.failed_login_attempts ?? 0) + 1;
    if (attempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
      const lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
      await query(
        `UPDATE users SET failed_login_attempts = 0, locked_until = $1, updated_at = now() WHERE id = $2`,
        [lockedUntil, userRow.id],
      );
      await audit({
        organization_id: userRow.organization_id,
        user_id: userRow.id,
        actor_type: 'user',
        actor_id: userRow.id,
        action: 'auth.login.locked',
        details: { attempts, locked_until: lockedUntil },
        ip_address: ip,
      });
    } else {
      await query(
        `UPDATE users SET failed_login_attempts = $1, updated_at = now() WHERE id = $2`,
        [attempts, userRow.id],
      );
      await audit({
        organization_id: userRow.organization_id,
        user_id: userRow.id,
        actor_type: 'user',
        actor_id: userRow.id,
        action: 'auth.login.failed',
        details: { attempts },
        ip_address: ip,
      });
    }
    throw unauthorized('Invalid email or password');
  }
  // MFA hardening (v0.3.2, Phase 1 carry-over): Platform Admin accounts
  // must have MFA enabled before they can sign in. MFA is set up while
  // the account is still an Owner (the setup flow needs a signed-in
  // session); the account is promoted to Platform Admin only after MFA
  // is enabled. See docs/PERMISSION_MATRIX.md.
  if (userRow.role_name === 'Platform Admin' && !userRow.totp_enabled) {
    throw forbidden(
      'MFA setup is required for Platform Admin accounts. Enable MFA before this account is used.',
    );
  }
  if (userRow.totp_enabled) {
    if (!input.totp_code) {
      return {
        user: toAuthUser(userRow, await loadPermissions(userRow.role_id)),
        mfa_required: true,
      };
    }
    const valid = authenticator.check(input.totp_code, userRow.totp_secret ?? '');
    if (!valid) throw unauthorized('Invalid authenticator code');
  }
  const permissions = await loadPermissions(userRow.role_id);
  const user = toAuthUser(userRow, permissions);
  await query(
    `UPDATE users SET last_login_at = now(), failed_login_attempts = 0, locked_until = NULL WHERE id = $1`,
    [user.id],
  );
  const tokens = await issueTokenPair(user);
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.login',
    ip_address: ip,
  });
  return { user, tokens };
}

/** Refresh: validates the stored refresh token, revokes it, issues a rotated pair. */
export async function refresh(refreshToken: string, ip: string | undefined): Promise<TokenPair> {
  const stored = await findRefreshToken(refreshToken);
  if (!stored) throw unauthorized('Invalid or expired refresh token');
  if (stored.revoked_at) {
    // Reuse of a revoked refresh token: the token was already rotated or
    // revoked, so this presentation means the token was stolen or a
    // client replayed it. Revoke the whole token family for the user so
    // a stolen token cannot be used again, and audit the event. A
    // normal client never presents a revoked token twice.
    await revokeAllRefreshTokens(stored.user_id);
    const orgRow = await queryOne<{ organization_id: string }>(
      `SELECT organization_id FROM users WHERE id = $1`,
      [stored.user_id],
    );
    await audit({
      organization_id: orgRow?.organization_id ?? null,
      user_id: stored.user_id,
      actor_type: 'user',
      actor_id: stored.user_id,
      action: 'auth.refresh.reuse_detected',
      ip_address: ip,
    });
    throw unauthorized('Invalid or expired refresh token');
  }
  if (new Date(stored.expires_at).getTime() < Date.now())
    throw unauthorized('Refresh token expired');
  await revokeRefreshToken(stored.id);
  const userRow = await queryOne<UserRow>(
    `SELECT u.id, u.organization_id, u.email, u.password_hash, u.first_name, u.last_name,
            u.role_id, r.name AS role_name, u.status, u.email_verified_at,
            u.totp_enabled, u.totp_secret, u.failed_login_attempts, u.locked_until
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND u.deleted_at IS NULL`,
    [stored.user_id],
  );
  if (!userRow || userRow.status === 'suspended')
    throw unauthorized('Session user is no longer active');
  const user = toAuthUser(userRow, await loadPermissions(userRow.role_id));
  const tokens = await issueTokenPair(user);
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.refresh',
    ip_address: ip,
  });
  return tokens;
}

export async function logout(
  refreshToken: string | undefined,
  user: AuthRequestUser,
  ip: string | undefined,
): Promise<void> {
  if (refreshToken) {
    const stored = await findRefreshToken(refreshToken);
    if (stored) await revokeRefreshToken(stored.id);
  }
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.logout',
    ip_address: ip,
  });
}

export async function requestPasswordReset(email: string): Promise<{ reset_token: string | null }> {
  const userRow = await findUserByEmail(email);
  // Always return the same shape so the endpoint does not reveal whether
  // the email exists. The token is returned only in log/email mode for
  // development; in production it goes out by email only.
  if (!userRow) return { reset_token: null };
  const token = await issueSingleUseToken('password_reset_tokens', userRow.id, 60 * 60 * 1000);
  await sendEmail(
    passwordResetEmail(
      userRow.email,
      `http://localhost:3001/v1/auth/password/reset?token=${token}`,
    ),
  );
  await audit({
    organization_id: userRow.organization_id,
    user_id: userRow.id,
    actor_type: 'user',
    actor_id: userRow.id,
    action: 'auth.password_reset.request',
  });
  return { reset_token: token };
}

export async function resetPassword(
  token: string,
  password: string,
  ip: string | undefined,
): Promise<void> {
  const userId = await consumeSingleUseToken('password_reset_tokens', token);
  if (!userId) throw validationError('Reset token is invalid or expired');
  await query(`UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2`, [
    await hashPassword(password),
    userId,
  ]);
  await revokeAllRefreshTokens(userId);
  const userRow = await queryOne<{ organization_id: string }>(
    `SELECT organization_id FROM users WHERE id = $1`,
    [userId],
  );
  await audit({
    organization_id: userRow?.organization_id ?? null,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'auth.password_reset.complete',
    ip_address: ip,
  });
}

export async function verifyEmail(token: string): Promise<void> {
  const userId = await consumeSingleUseToken('email_verification_tokens', token);
  if (!userId) throw validationError('Verification token is invalid or expired');
  await query(`UPDATE users SET email_verified_at = now(), updated_at = now() WHERE id = $1`, [
    userId,
  ]);
  const userRow = await queryOne<{ organization_id: string }>(
    `SELECT organization_id FROM users WHERE id = $1`,
    [userId],
  );
  await audit({
    organization_id: userRow?.organization_id ?? null,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'auth.email_verified',
  });
}

/** MFA setup: returns the TOTP secret and otpauth URL; enabling requires a valid code. */
export async function setupMfa(
  user: AuthRequestUser,
): Promise<{ secret: string; otpauth_url: string }> {
  const secret = authenticator.generateSecret();
  await query(`UPDATE users SET totp_secret = $1, updated_at = now() WHERE id = $2`, [
    secret,
    user.id,
  ]);
  return {
    secret,
    otpauth_url: authenticator.keyuri(user.email, 'TruckingOps AI', secret),
  };
}

export async function enableMfa(user: AuthRequestUser, code: string): Promise<void> {
  const row = await queryOne<{ totp_secret: string | null }>(
    `SELECT totp_secret FROM users WHERE id = $1`,
    [user.id],
  );
  if (!row?.totp_secret) throw validationError('Run MFA setup first');
  if (!authenticator.check(code, row.totp_secret))
    throw validationError('Invalid authenticator code');
  await query(`UPDATE users SET totp_enabled = TRUE, updated_at = now() WHERE id = $1`, [user.id]);
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.mfa.enabled',
  });
}

export async function disableMfa(user: AuthRequestUser, password: string): Promise<void> {
  const row = await queryOne<{ password_hash: string }>(
    `SELECT password_hash FROM users WHERE id = $1`,
    [user.id],
  );
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    throw unauthorized('Password is incorrect');
  }
  await query(
    `UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, updated_at = now() WHERE id = $1`,
    [user.id],
  );
  await audit({
    organization_id: user.organization_id,
    user_id: user.id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.mfa.disabled',
  });
}

export async function getMe(user: AuthRequestUser): Promise<{
  user: {
    id: string;
    email: string;
    role: string;
    organization_id: string;
    permissions: string[];
    email_verified_at: string | null;
    totp_enabled: boolean;
    is_platform_admin: boolean;
  };
  organization: Record<string, unknown> | null;
}> {
  const org = await queryOne<Record<string, unknown>>(
    `SELECT id, name, legal_name, mc_number, dot_number, timezone, status, onboarding_status
     FROM organizations WHERE id = $1`,
    [user.organization_id],
  );
  if (!org) throw notFound('Organization not found');
  return {
    user: {
      id: user.id,
      email: user.email,
      role: user.role_name,
      organization_id: user.organization_id,
      permissions: user.permissions,
      email_verified_at: user.email_verified_at,
      totp_enabled: user.totp_enabled,
      is_platform_admin: user.is_platform_admin,
    },
    organization: org,
  };
}
