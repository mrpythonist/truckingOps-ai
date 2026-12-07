import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { query, queryOne } from '../db';
import { unauthorized } from '../errors';

export interface AccessTokenPayload {
  sub: string;
  org: string;
  role: string;
  perms: string[];
  totp: boolean;
  type: 'access';
}

const BCRYPT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signAccessToken(user: {
  id: string;
  organization_id: string;
  role_name: string;
  permissions: string[];
  totp_enabled: boolean;
}): string {
  const payload: AccessTokenPayload = {
    sub: user.id,
    org: user.organization_id,
    role: user.role_name,
    perms: user.permissions,
    totp: user.totp_enabled,
    type: 'access',
  };
  return jwt.sign(payload, config.JWT_SECRET, { expiresIn: `${config.JWT_ACCESS_TTL_MINUTES}m` });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    // Pin the algorithm: the token must be HS256 signed with our secret.
    // Without this, a token naming another algorithm is accepted on the
    // strength of its header alone (algorithm-confusion class).
    const decoded = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as AccessTokenPayload;
    if (decoded.type !== 'access') throw new Error('wrong token type');
    return decoded;
  } catch {
    throw unauthorized('Invalid or expired session token');
  }
}

/** Opaque refresh token: random value, SHA-256 hash stored in the DB. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function issueRefreshToken(userId: string): Promise<string> {
  const token = randomBytes(48).toString('hex');
  const expiresAt = new Date(Date.now() + config.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000);
  await query(`INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`, [
    userId,
    hashToken(token),
    expiresAt.toISOString(),
  ]);
  return token;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
}

export async function findRefreshToken(token: string): Promise<RefreshTokenRow | null> {
  return queryOne<RefreshTokenRow>(
    `SELECT id, user_id, token_hash, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1`,
    [hashToken(token)],
  );
}

export async function revokeRefreshToken(id: string): Promise<void> {
  await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, [id]);
}

export async function revokeAllRefreshTokens(userId: string): Promise<void> {
  await query(
    `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
}

/** Single-use token for email verification (24h) and password reset (1h). */
export async function issueSingleUseToken(
  table: 'email_verification_tokens' | 'password_reset_tokens',
  userId: string,
  ttlMs: number,
): Promise<string> {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ttlMs);
  await query(`INSERT INTO ${table} (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`, [
    userId,
    hashToken(token),
    expiresAt.toISOString(),
  ]);
  return token;
}

export async function consumeSingleUseToken(
  table: 'email_verification_tokens' | 'password_reset_tokens',
  token: string,
): Promise<string | null> {
  const row = await queryOne<{
    id: string;
    user_id: string;
    expires_at: string;
    used_at: string | null;
  }>(`SELECT id, user_id, expires_at, used_at FROM ${table} WHERE token_hash = $1`, [
    hashToken(token),
  ]);
  if (!row || row.used_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  await query(`UPDATE ${table} SET used_at = now() WHERE id = $1`, [row.id]);
  return row.user_id;
}
