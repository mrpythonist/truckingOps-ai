/**
 * Customer support center (v0.9.4): knowledge base, customer
 * feedback, and public service incidents.
 *
 * No content is seeded or faked. KB articles are written by a
 * Platform Admin and published only when ready; incidents exist
 * only when a real service problem is recorded — an empty status
 * page means "no incident recorded", never "all systems operational".
 * Feedback is a customer's own words: its status is set by an admin,
 * and a declined item keeps its admin note so the customer sees why.
 */
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

export const KB_CATEGORIES = [
  'general',
  'onboarding',
  'integration',
  'billing',
  'incident',
  'feedback',
] as const;
export type KbCategory = (typeof KB_CATEGORIES)[number];

export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const FEEDBACK_STATUSES = ['new', 'reviewed', 'planned', 'shipped', 'declined'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export interface KbArticleRow {
  id: string;
  slug: string;
  title: string;
  body: string;
  category: KbCategory;
  status: 'draft' | 'published';
  created_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FeedbackRow {
  id: string;
  organization_id: string;
  user_id: string | null;
  type: 'feature_request' | 'bug_report' | 'general';
  subject: string;
  body: string;
  status: FeedbackStatus;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface IncidentRow {
  id: string;
  title: string;
  description: string;
  status: IncidentStatus;
  severity: 'minor' | 'major' | 'critical';
  started_at: string;
  resolved_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface IncidentUpdateRow {
  id: string;
  incident_id: string;
  body: string;
  status_at_time: IncidentStatus;
  created_by: string | null;
  created_at: string;
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

export async function createKbArticle(
  userId: string,
  input: { title: string; body: string; category?: string; slug?: string },
): Promise<KbArticleRow> {
  if (input.category && !(KB_CATEGORIES as readonly string[]).includes(input.category))
    throw validationError(`Unknown KB category: ${input.category}`);
  const slug = input.slug ?? slugify(input.title);
  if (!slug)
    throw validationError('A slug is required (derive it from a title with letters or digits)');
  const existing = await queryOne<{ id: string }>(`SELECT id FROM kb_articles WHERE slug = $1`, [
    slug,
  ]);
  if (existing) throw conflict(`A KB article already uses slug "${slug}"`);
  const row = await queryOne<KbArticleRow>(
    `INSERT INTO kb_articles (slug, title, body, category, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [slug, input.title, input.body, input.category ?? 'general', userId],
  );
  return row!;
}

export async function updateKbArticle(
  articleId: string,
  input: { title?: string; body?: string; category?: string },
): Promise<KbArticleRow> {
  const article = await queryOne<KbArticleRow>(`SELECT * FROM kb_articles WHERE id = $1`, [
    articleId,
  ]);
  if (!article) throw notFound('KB article not found');
  if (input.category && !(KB_CATEGORIES as readonly string[]).includes(input.category))
    throw validationError(`Unknown KB category: ${input.category}`);
  const row = await queryOne<KbArticleRow>(
    `UPDATE kb_articles SET title = COALESCE($2, title), body = COALESCE($3, body),
            category = COALESCE($4, category), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [articleId, input.title ?? null, input.body ?? null, input.category ?? null],
  );
  return row!;
}

export async function setKbArticleStatus(
  articleId: string,
  status: 'draft' | 'published',
): Promise<KbArticleRow> {
  const row = await queryOne<KbArticleRow>(
    `UPDATE kb_articles SET status = $2,
            published_at = CASE WHEN $2 = 'published' THEN COALESCE(published_at, now()) ELSE published_at END,
            updated_at = now() WHERE id = $1 RETURNING *`,
    [articleId, status],
  );
  if (!row) throw notFound('KB article not found');
  return row;
}

export async function listKbArticles(
  publishedOnly: boolean,
  category?: string,
): Promise<KbArticleRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (publishedOnly) {
    conditions.push(`status = 'published'`);
  }
  if (category) {
    if (!(KB_CATEGORIES as readonly string[]).includes(category))
      throw validationError(`Unknown KB category: ${category}`);
    params.push(category);
    conditions.push(`category = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return query<KbArticleRow>(`SELECT * FROM kb_articles ${where} ORDER BY category, title`, params);
}

export async function getPublishedKbArticle(slug: string): Promise<KbArticleRow> {
  const row = await queryOne<KbArticleRow>(
    `SELECT * FROM kb_articles WHERE slug = $1 AND status = 'published'`,
    [slug],
  );
  if (!row) throw notFound('KB article not found');
  return row;
}

export async function createFeedback(
  organizationId: string,
  userId: string,
  input: { type: string; subject: string; body: string },
): Promise<FeedbackRow> {
  if (!['feature_request', 'bug_report', 'general'].includes(input.type))
    throw validationError(`Unknown feedback type: ${input.type}`);
  const row = await queryOne<FeedbackRow>(
    `INSERT INTO customer_feedback (organization_id, user_id, type, subject, body)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [organizationId, userId, input.type, input.subject, input.body],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'feedback.create',
    subject_type: 'customer_feedback',
    subject_id: row!.id,
    details: { type: input.type, subject: input.subject },
  });
  return row!;
}

export async function listFeedback(organizationId: string | null): Promise<FeedbackRow[]> {
  if (organizationId) {
    return query<FeedbackRow>(
      `SELECT * FROM customer_feedback WHERE organization_id = $1 ORDER BY created_at DESC`,
      [organizationId],
    );
  }
  return query<FeedbackRow>(`SELECT * FROM customer_feedback ORDER BY created_at DESC`, []);
}

export async function setFeedbackStatus(
  feedbackId: string,
  status: string,
  adminNote?: string,
): Promise<FeedbackRow> {
  if (!(FEEDBACK_STATUSES as readonly string[]).includes(status))
    throw validationError(`Unknown feedback status: ${status}`);
  const row = await queryOne<FeedbackRow>(
    `UPDATE customer_feedback SET status = $2, admin_note = COALESCE($3, admin_note),
            updated_at = now() WHERE id = $1 RETURNING *`,
    [feedbackId, status, adminNote ?? null],
  );
  if (!row) throw notFound('Feedback not found');
  return row;
}

export async function createIncident(
  userId: string,
  input: { title: string; description: string; severity?: string },
): Promise<IncidentRow> {
  if (input.severity && !['minor', 'major', 'critical'].includes(input.severity))
    throw validationError(`Unknown severity: ${input.severity}`);
  const row = await queryOne<IncidentRow>(
    `INSERT INTO service_incidents (title, description, severity, created_by)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [input.title, input.description, input.severity ?? 'minor', userId],
  );
  return row!;
}

export async function updateIncident(
  incidentId: string,
  input: { status?: string; severity?: string; title?: string; description?: string },
): Promise<IncidentRow> {
  if (input.status && !(INCIDENT_STATUSES as readonly string[]).includes(input.status))
    throw validationError(`Unknown incident status: ${input.status}`);
  if (input.severity && !['minor', 'major', 'critical'].includes(input.severity))
    throw validationError(`Unknown severity: ${input.severity}`);
  const row = await queryOne<IncidentRow>(
    `UPDATE service_incidents SET status = COALESCE($2, status),
            severity = COALESCE($3, severity), title = COALESCE($4, title),
            description = COALESCE($5, description),
            resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, now())
                               WHEN $2 IS NOT NULL THEN NULL ELSE resolved_at END,
            updated_at = now() WHERE id = $1 RETURNING *`,
    [
      incidentId,
      input.status ?? null,
      input.severity ?? null,
      input.title ?? null,
      input.description ?? null,
    ],
  );
  if (!row) throw notFound('Service incident not found');
  return row;
}

export async function addIncidentUpdate(
  userId: string,
  incidentId: string,
  body: string,
): Promise<IncidentUpdateRow> {
  const incident = await queryOne<{ status: IncidentStatus }>(
    `SELECT status FROM service_incidents WHERE id = $1`,
    [incidentId],
  );
  if (!incident) throw notFound('Service incident not found');
  const row = await queryOne<IncidentUpdateRow>(
    `INSERT INTO service_incident_updates (incident_id, body, status_at_time, created_by)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [incidentId, body, incident.status, userId],
  );
  return row!;
}

export async function listIncidents(): Promise<IncidentRow[]> {
  return query<IncidentRow>(`SELECT * FROM service_incidents ORDER BY started_at DESC`, []);
}

export async function getIncidentWithUpdates(
  incidentId: string,
): Promise<{ incident: IncidentRow; updates: IncidentUpdateRow[] }> {
  const incident = await queryOne<IncidentRow>(`SELECT * FROM service_incidents WHERE id = $1`, [
    incidentId,
  ]);
  if (!incident) throw notFound('Service incident not found');
  const updates = await query<IncidentUpdateRow>(
    `SELECT * FROM service_incident_updates WHERE incident_id = $1 ORDER BY created_at`,
    [incidentId],
  );
  return { incident, updates };
}
