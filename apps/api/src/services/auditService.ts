import type { PoolClient } from 'pg';
import { query } from '../db';
import { logger } from '../logger';

export interface AuditEntry {
  organization_id?: string | null;
  user_id?: string | null;
  actor_type: 'user' | 'agent' | 'system' | 'admin';
  actor_id: string;
  action: string;
  subject_type?: string | null;
  subject_id?: string | null;
  details?: Record<string, unknown> | null;
  ip_address?: string | null;
}

/** Append to the audit log. Audit writes must never break the request they record. */
export async function audit(entry: AuditEntry, client?: PoolClient): Promise<void> {
  const sql = `INSERT INTO audit_logs
    (organization_id, user_id, actor_type, actor_id, action, subject_type, subject_id, details, ip_address)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
  const params = [
    entry.organization_id ?? null,
    entry.user_id ?? null,
    entry.actor_type,
    entry.actor_id,
    entry.action,
    entry.subject_type ?? null,
    entry.subject_id ?? null,
    entry.details ? JSON.stringify(entry.details) : null,
    entry.ip_address ?? null,
  ];
  try {
    if (client) await client.query(sql, params);
    else await query(sql, params);
  } catch (err) {
    logger.error({ err, action: entry.action }, 'Failed to write audit log entry');
  }
}
