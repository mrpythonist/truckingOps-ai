/**
 * Customer Onboarding (v0.9.0).
 *
 * A new customer is not "onboarded" because someone said so. The
 * checklist is nine steps, and each step is completed only against
 * live data in the tenant's own tables:
 *
 * - registration: complete from creation — the organisation exists
 *   because it registered.
 * - organization_setup: the organisation profile carries a legal name
 *   and an MC or DOT number.
 * - fleet_setup: at least one truck, trailer, or driver row exists.
 * - user_invitations: at least one invitation was accepted, or the
 *   organisation already has a second active user. Skippable.
 * - integration_onboarding: at least one integration is 'connected'.
 *   Skippable.
 * - agent_configuration: at least one organisation_agents row exists.
 * - approval_policy_setup: at least one approval_policies row exists.
 * - initial_data_sync: at least one email sync run completed, or one
 *   accounting sync run succeeded. Skippable.
 * - readiness_review: every other step is complete or skipped. Only
 *   this step closes the checklist and flips the organisation to
 *   onboarding_status 'complete'.
 *
 * Invitations: the token is stored as a SHA-256 hash and expires after
 * 7 days. Accepting an invitation creates the user (status 'active',
 * email verified — the token proves inbox control). The invitation
 * email goes through the log-mode mailer: logged, never sent, because
 * no mail provider is wired.
 */
import { createHash, randomUUID } from 'node:crypto';
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { sendEmail } from './emailService';
import { hashPassword } from './tokenService';

export const ONBOARDING_STEPS = [
  { key: 'registration', title: 'Customer registration', skippable: false },
  { key: 'organization_setup', title: 'Organization setup', skippable: false },
  { key: 'fleet_setup', title: 'Fleet setup', skippable: false },
  { key: 'user_invitations', title: 'User invitations', skippable: true },
  { key: 'integration_onboarding', title: 'Integration onboarding', skippable: true },
  { key: 'agent_configuration', title: 'Agent configuration', skippable: false },
  { key: 'approval_policy_setup', title: 'Approval policy setup', skippable: false },
  { key: 'initial_data_sync', title: 'Initial data synchronization', skippable: true },
  { key: 'readiness_review', title: 'Customer readiness checklist', skippable: false },
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number]['key'];

export const SKIPPABLE_STEPS: OnboardingStepKey[] = ONBOARDING_STEPS.filter((s) => s.skippable).map(
  (s) => s.key,
);

const INVITATION_TTL_DAYS = 7;

export interface ChecklistItemRow {
  id: string;
  checklist_id: string;
  step_key: OnboardingStepKey;
  title: string;
  status: 'pending' | 'complete' | 'skipped';
  completed_by: string | null;
  completed_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChecklistRow {
  id: string;
  organization_id: string;
  status: 'pending' | 'in_progress' | 'complete';
  started_at: string;
  completed_at: string | null;
  items: ChecklistItemRow[];
}

export interface InvitationRow {
  id: string;
  organization_id: string;
  email: string;
  role_id: string;
  role_name: string;
  status: 'pending' | 'accepted' | 'expired' | 'revoked';
  expires_at: string;
  invited_by: string | null;
  accepted_user_id: string | null;
  created_at: string;
  updated_at: string;
}

function isStepKey(value: string): value is OnboardingStepKey {
  return ONBOARDING_STEPS.some((s) => s.key === value);
}

async function loadChecklist(organizationId: string): Promise<ChecklistRow | null> {
  const checklist = await queryOne<{
    id: string;
    status: ChecklistRow['status'];
    started_at: string;
    completed_at: string | null;
  }>(
    `SELECT id, status, started_at, completed_at FROM onboarding_checklists
     WHERE organization_id = $1`,
    [organizationId],
  );
  if (!checklist) return null;
  const items = await query<ChecklistItemRow>(
    `SELECT id, checklist_id, step_key, title, status, completed_by, completed_at, notes,
            created_at, updated_at
     FROM onboarding_checklist_items WHERE checklist_id = $1 ORDER BY created_at ASC`,
    [checklist.id],
  );
  return { organization_id: organizationId, ...checklist, items };
}

export async function getOrCreateChecklist(
  organizationId: string,
  userId: string,
): Promise<ChecklistRow> {
  const existing = await loadChecklist(organizationId);
  if (existing) return existing;
  const checklist = await queryOne<{ id: string }>(
    `INSERT INTO onboarding_checklists (organization_id, status) VALUES ($1, 'in_progress')
     RETURNING id`,
    [organizationId],
  );
  for (const step of ONBOARDING_STEPS) {
    const done = step.key === 'registration';
    await query(
      `INSERT INTO onboarding_checklist_items
         (checklist_id, step_key, title, status, completed_by, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        checklist!.id,
        step.key,
        step.title,
        done ? 'complete' : 'pending',
        done ? userId : null,
        done ? new Date().toISOString() : null,
      ],
    );
  }
  await query(`UPDATE organizations SET onboarding_status = 'in_progress' WHERE id = $1`, [
    organizationId,
  ]);
  return (await loadChecklist(organizationId))!;
}

/** Live check for one step against the tenant's own tables. */
export async function stepRequirementMet(
  organizationId: string,
  stepKey: OnboardingStepKey,
): Promise<{ met: boolean; reason: string }> {
  switch (stepKey) {
    case 'registration':
      return { met: true, reason: 'Organization is registered.' };
    case 'organization_setup': {
      const org = await queryOne<{
        legal_name: string | null;
        mc_number: string | null;
        dot_number: string | null;
      }>(`SELECT legal_name, mc_number, dot_number FROM organizations WHERE id = $1`, [
        organizationId,
      ]);
      if (!org?.legal_name)
        return { met: false, reason: 'Organization profile needs a legal name.' };
      if (!org.mc_number && !org.dot_number)
        return { met: false, reason: 'Organization profile needs an MC or DOT number.' };
      return { met: true, reason: 'Organization profile is complete.' };
    }
    case 'fleet_setup': {
      const row = await queryOne<{ count: string }>(
        `SELECT (
           (SELECT COUNT(*) FROM trucks WHERE organization_id = $1 AND deleted_at IS NULL) +
           (SELECT COUNT(*) FROM trailers WHERE organization_id = $1 AND deleted_at IS NULL) +
           (SELECT COUNT(*) FROM drivers WHERE organization_id = $1 AND deleted_at IS NULL)
         )::text AS count`,
        [organizationId],
      );
      const count = Number(row?.count ?? 0);
      return count > 0
        ? { met: true, reason: `${count} fleet record(s) on file.` }
        : { met: false, reason: 'No trucks, trailers, or drivers on file yet.' };
    }
    case 'user_invitations': {
      const accepted = await queryOne<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM user_invitations
         WHERE organization_id = $1 AND status = 'accepted'`,
        [organizationId],
      );
      const users = await queryOne<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM users
         WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL`,
        [organizationId],
      );
      if (Number(accepted?.count ?? 0) > 0)
        return { met: true, reason: 'At least one invitation was accepted.' };
      if (Number(users?.count ?? 0) >= 2)
        return { met: true, reason: 'A second active user is on the account.' };
      return {
        met: false,
        reason: 'No invitation accepted and no second user yet (this step can be skipped).',
      };
    }
    case 'integration_onboarding': {
      const row = await queryOne<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM integrations
         WHERE organization_id = $1 AND status = 'connected' AND deleted_at IS NULL`,
        [organizationId],
      );
      return Number(row?.count ?? 0) > 0
        ? { met: true, reason: 'At least one integration is connected.' }
        : { met: false, reason: 'No integration is connected yet (this step can be skipped).' };
    }
    case 'agent_configuration': {
      const row = await queryOne<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM organization_agents WHERE organization_id = $1`,
        [organizationId],
      );
      return Number(row?.count ?? 0) > 0
        ? { met: true, reason: 'At least one agent is configured for the organization.' }
        : { met: false, reason: 'No agent configuration exists yet.' };
    }
    case 'approval_policy_setup': {
      const row = await queryOne<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM approval_policies WHERE organization_id = $1`,
        [organizationId],
      );
      return Number(row?.count ?? 0) > 0
        ? { met: true, reason: 'At least one approval policy is configured.' }
        : { met: false, reason: 'No approval policy is configured yet.' };
    }
    case 'initial_data_sync': {
      const row = await queryOne<{ count: string }>(
        `SELECT (
           (SELECT COUNT(*) FROM email_sync_runs
            WHERE organization_id = $1 AND status = 'completed') +
           (SELECT COUNT(*) FROM accounting_sync_runs
            WHERE organization_id = $1 AND status = 'succeeded')
         )::text AS count`,
        [organizationId],
      );
      return Number(row?.count ?? 0) > 0
        ? { met: true, reason: 'At least one initial sync run finished.' }
        : { met: false, reason: 'No completed sync run yet (this step can be skipped).' };
    }
    case 'readiness_review': {
      const checklist = await loadChecklist(organizationId);
      if (!checklist) return { met: false, reason: 'No onboarding checklist exists yet.' };
      const open = checklist.items.filter(
        (i) => i.step_key !== 'readiness_review' && i.status === 'pending',
      );
      return open.length === 0
        ? { met: true, reason: 'Every other step is complete or skipped.' }
        : {
            met: false,
            reason: `${open.length} step(s) still pending: ${open.map((i) => i.step_key).join(', ')}.`,
          };
    }
  }
}

export async function completeStep(
  organizationId: string,
  userId: string,
  stepKey: string,
  notes?: string,
): Promise<ChecklistRow> {
  if (!isStepKey(stepKey)) throw validationError(`Unknown onboarding step: ${stepKey}`);
  const checklist = await getOrCreateChecklist(organizationId, userId);
  const item = checklist.items.find((i) => i.step_key === stepKey);
  if (!item) throw notFound('Onboarding step not found');
  if (item.status !== 'pending') throw conflict(`Step ${stepKey} is already ${item.status}`);
  const check = await stepRequirementMet(organizationId, stepKey);
  if (!check.met) throw conflict(check.reason);
  await query(
    `UPDATE onboarding_checklist_items
     SET status = 'complete', completed_by = $1, completed_at = now(), notes = $2, updated_at = now()
     WHERE id = $3`,
    [userId, notes ?? null, item.id],
  );
  if (stepKey === 'readiness_review') {
    await query(
      `UPDATE onboarding_checklists SET status = 'complete', completed_at = now(), updated_at = now()
       WHERE id = $1`,
      [checklist.id],
    );
    await query(`UPDATE organizations SET onboarding_status = 'complete' WHERE id = $1`, [
      organizationId,
    ]);
  }
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'onboarding.step.complete',
    subject_type: 'onboarding_checklist',
    subject_id: checklist.id,
    details: { step: stepKey },
  });
  return (await loadChecklist(organizationId))!;
}

export async function skipStep(
  organizationId: string,
  userId: string,
  stepKey: string,
  notes?: string,
): Promise<ChecklistRow> {
  if (!isStepKey(stepKey)) throw validationError(`Unknown onboarding step: ${stepKey}`);
  if (!SKIPPABLE_STEPS.includes(stepKey))
    throw validationError(`Step ${stepKey} cannot be skipped`);
  const checklist = await getOrCreateChecklist(organizationId, userId);
  const item = checklist.items.find((i) => i.step_key === stepKey);
  if (!item) throw notFound('Onboarding step not found');
  if (item.status !== 'pending') throw conflict(`Step ${stepKey} is already ${item.status}`);
  await query(
    `UPDATE onboarding_checklist_items
     SET status = 'skipped', completed_by = $1, completed_at = now(), notes = $2, updated_at = now()
     WHERE id = $3`,
    [userId, notes ?? null, item.id],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'onboarding.step.skip',
    subject_type: 'onboarding_checklist',
    subject_id: checklist.id,
    details: { step: stepKey },
  });
  return (await loadChecklist(organizationId))!;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createInvitation(
  organizationId: string,
  userId: string,
  email: string,
  roleName: string,
): Promise<{ invitation: InvitationRow; token: string }> {
  const role = await queryOne<{ id: string; name: string }>(
    `SELECT id, name FROM roles WHERE name = $1 AND organization_id IS NULL`,
    [roleName],
  );
  if (!role) throw validationError(`Unknown role: ${roleName}`);
  if (role.name === 'Platform Admin')
    throw validationError('Platform Admin cannot be invited into a customer organization');
  const existingUser = await queryOne<{ id: string }>(
    `SELECT id FROM users WHERE organization_id = $1 AND email = $2 AND deleted_at IS NULL`,
    [organizationId, email],
  );
  if (existingUser) throw conflict('A user with this email already exists in the organization');
  const pending = await queryOne<{ id: string }>(
    `SELECT id FROM user_invitations
     WHERE organization_id = $1 AND email = $2 AND status = 'pending' AND expires_at > now()`,
    [organizationId, email],
  );
  if (pending) throw conflict('A pending invitation already exists for this email');
  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
  const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const row = await queryOne<InvitationRow>(
    `INSERT INTO user_invitations
       (organization_id, email, role_id, token_hash, expires_at, invited_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, organization_id, email, role_id, status, expires_at, invited_by,
               accepted_user_id, created_at, updated_at`,
    [organizationId, email, role.id, hashToken(token), expiresAt.toISOString(), userId],
  );
  // The invitation email goes through the log-mode mailer: logged, never
  // sent — no mail provider is wired. The token itself is never stored.
  await sendEmail({
    to: email,
    subject: 'You are invited to join TruckingOps AI',
    body: `You have been invited to join a trucking carrier on TruckingOps AI as ${role.name}. Your invitation token is ${token}. It expires in ${INVITATION_TTL_DAYS} days.`,
  });
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'onboarding.invitation.create',
    subject_type: 'user_invitation',
    subject_id: row!.id,
    details: { email, role: role.name },
  });
  return { invitation: { ...row!, role_name: role.name }, token };
}

export async function listInvitations(organizationId: string): Promise<InvitationRow[]> {
  return query<InvitationRow>(
    `SELECT i.id, i.organization_id, i.email, i.role_id, r.name AS role_name, i.status,
            i.expires_at, i.invited_by, i.accepted_user_id, i.created_at, i.updated_at
     FROM user_invitations i JOIN roles r ON r.id = i.role_id
     WHERE i.organization_id = $1 ORDER BY i.created_at DESC`,
    [organizationId],
  );
}

export async function revokeInvitation(
  organizationId: string,
  userId: string,
  invitationId: string,
): Promise<InvitationRow> {
  const row = await queryOne<InvitationRow>(
    `SELECT i.id, i.organization_id, i.email, i.role_id, r.name AS role_name, i.status,
            i.expires_at, i.invited_by, i.accepted_user_id, i.created_at, i.updated_at
     FROM user_invitations i JOIN roles r ON r.id = i.role_id
     WHERE i.id = $1 AND i.organization_id = $2`,
    [invitationId, organizationId],
  );
  if (!row) throw notFound('Invitation not found');
  if (row.status !== 'pending') throw conflict(`Invitation is already ${row.status}`);
  await query(`UPDATE user_invitations SET status = 'revoked', updated_at = now() WHERE id = $1`, [
    invitationId,
  ]);
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'onboarding.invitation.revoke',
    subject_type: 'user_invitation',
    subject_id: invitationId,
    details: { email: row.email },
  });
  return { ...row, status: 'revoked' };
}

export async function acceptInvitation(
  token: string,
  firstName: string,
  lastName: string,
  password: string,
): Promise<{ userId: string; organizationId: string; email: string }> {
  const invitation = await queryOne<{
    id: string;
    organization_id: string;
    email: string;
    role_id: string;
    status: string;
    expires_at: string;
  }>(
    `SELECT id, organization_id, email, role_id, status, expires_at
     FROM user_invitations WHERE token_hash = $1`,
    [hashToken(token)],
  );
  if (!invitation) throw notFound('Invitation not found');
  if (invitation.status !== 'pending') throw conflict(`Invitation is already ${invitation.status}`);
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
    await query(
      `UPDATE user_invitations SET status = 'expired', updated_at = now() WHERE id = $1`,
      [invitation.id],
    );
    throw conflict('Invitation has expired');
  }
  const existingUser = await queryOne<{ id: string }>(
    `SELECT id FROM users WHERE organization_id = $1 AND email = $2 AND deleted_at IS NULL`,
    [invitation.organization_id, invitation.email],
  );
  if (existingUser) throw conflict('A user with this email already exists in the organization');
  const user = await queryOne<{ id: string }>(
    `INSERT INTO users
       (organization_id, email, password_hash, first_name, last_name, role_id, status, email_verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'active', now())
     RETURNING id`,
    [
      invitation.organization_id,
      invitation.email,
      await hashPassword(password),
      firstName,
      lastName,
      invitation.role_id,
    ],
  );
  await query(
    `UPDATE user_invitations SET status = 'accepted', accepted_user_id = $1, updated_at = now()
     WHERE id = $2`,
    [user!.id, invitation.id],
  );
  await audit({
    organization_id: invitation.organization_id,
    user_id: user!.id,
    actor_type: 'user',
    actor_id: user!.id,
    action: 'onboarding.invitation.accept',
    subject_type: 'user_invitation',
    subject_id: invitation.id,
    details: { email: invitation.email },
  });
  return {
    userId: user!.id,
    organizationId: invitation.organization_id,
    email: invitation.email,
  };
}
