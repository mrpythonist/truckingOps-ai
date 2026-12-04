import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config';

/**
 * AES-256-GCM field encryption for OAuth tokens (v0.4.0).
 *
 * The key is SHA-256(ENCRYPTION_KEY) — the raw env value is never used
 * directly as a key, and the env value never leaves the server. Ciphertext
 * format: `v1:<iv hex>:<ciphertext hex>:<auth tag hex>`. Plaintext tokens
 * must never be written to the database, logs, or audit details; callers
 * pass the encrypted value to storage and decrypt only in memory when
 * calling a provider.
 */
function key(): Buffer {
  return createHash('sha256').update(config.ENCRYPTION_KEY).digest();
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${ciphertext.toString('hex')}:${tag.toString('hex')}`;
}

export function decryptSecret(value: string): string {
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted value format');
  }
  const iv = Buffer.from(parts[1], 'hex');
  const ciphertext = Buffer.from(parts[2], 'hex');
  const tag = Buffer.from(parts[3], 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** True when a stored value is an encrypted secret (never plaintext). */
export function looksEncrypted(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith('v1:') && value.split(':').length === 4;
}
