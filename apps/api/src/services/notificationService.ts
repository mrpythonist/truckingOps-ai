import { query, queryOne } from '../db';
import { logger } from '../logger';
import { sendEmail } from './emailService';

/**
 * In-app notifications (v0.3.4 creator; the read API, preferences, and
 * email hook land in v0.3.5). A notification is a row in `notifications`:
 * organization-scoped, optionally addressed to one user (NULL = every
 * user in the organization sees it when listing).
 *
 * Email (v0.3.5): when a notification is addressed to one user and that
 * user has email on (preference default: on), the same message is passed
 * to sendEmail. With EMAIL_MODE=log nothing is actually sent — the
 * message is logged only. Org-wide notifications (user_id NULL) are
 * in-app only; there is no single recipient to email.
 */
export interface CreateNotificationInput {
  organization_id: string;
  user_id?: string | null;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
}

export async function createNotification(input: CreateNotificationInput): Promise<string> {
  const row = await query<{ id: string }>(
    `INSERT INTO notifications (organization_id, user_id, type, title, body, link)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      input.organization_id,
      input.user_id ?? null,
      input.type,
      input.title,
      input.body ?? null,
      input.link ?? null,
    ],
  );
  const id = row[0]?.id as string;
  logger.info({ notification_id: id, type: input.type }, 'Notification created');
  if (input.user_id) {
    const recipient = await queryOne<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [
      input.user_id,
    ]);
    if (recipient?.email) {
      const prefs = await queryOne<{
        email_enabled: boolean;
        types: Record<string, { email?: boolean }>;
      }>(
        `SELECT email_enabled, types FROM notification_preferences
         WHERE user_id = $1 AND organization_id = $2`,
        [input.user_id, input.organization_id],
      );
      const typeOverride = prefs?.types?.[input.type]?.email;
      const emailOn = (prefs?.email_enabled ?? true) && typeOverride !== false;
      if (emailOn) {
        await sendEmail({
          to: recipient.email,
          subject: input.title,
          body: `${input.title}\n\n${input.body ?? ''}${input.link ? `\n\nOpen: ${input.link}` : ''}`,
        });
      }
    }
  }
  return id;
}
