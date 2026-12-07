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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Append to the audit log. Audit writes must never break the request they record. */
export async function audit(entry: AuditEntry, client?: PoolClient): Promise<void> {
  const sql = `INSERT INTO audit_logs
    (organization_id, user_id, actor_type, actor_id, action, subject_type, subject_id, details, ip_address)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
  // audit_logs.subject_id is a UUID column, but not every caller has a
  // UUID to give it: BullMQ job ids are numeric strings, and admin
  // list-view audits pass the literal 'list'. A non-UUID subject used
  // to fail the whole insert, so the event was silently lost and only
  // an error log remained. Store NULL for the column and keep the
  // original value in details, so the event is always recorded.
  const subjectIsUuid =
    typeof entry.subject_id === 'string' && UUID_RE.test(entry.subject_id);
  let details: Record<string, unknown> | null = entry.details
    ? { ...entry.details }
    : null;
  if (entry.subject_id && !subjectIsUuid) {
    details = { ...(details ?? {}), subject_ref: entry.subject_id };
  }
  const params = [
    entry.organization_id ?? null,
    entry.user_id ?? null,
    entry.actor_type,
    entry.actor_id,
    entry.action,
    entry.subject_type ?? null,
    subjectIsUuid ? entry.subject_id : null,
    details ? JSON.stringify(details) : null,
    entry.ip_address ?? null,
  ];
  try {
    if (client) await client.query(sql, params);
    else await query(sql, params);
  } catch (err) {
    logger.error({ err, action: entry.action }, 'Failed to write audit log entry');
  }
}
