import { query } from '../db';
import { logger } from '../logger';
import { audit } from './auditService';

/**
 * Stale-execution recovery (v0.9.7).
 *
 * A worker that crashes (or a VM that is replaced) leaves rows in
 * `workflow_executions` and `agent_executions` stuck at `running`
 * forever: nothing re-runs them, nothing fails them, and the load they
 * belonged to looks "in progress" indefinitely. This sweep marks
 * executions that have been `running` with no update for longer than
 * the threshold as failed, and audits each one. It never touches
 * `awaiting_approval` — a human may legitimately take days — and it
 * never deletes or rewrites history: the row keeps its original
 * `created_at`, gains an error explaining the recovery, and the audit
 * log records the decision. Run it from the admin endpoint
 * (`POST /v1/admin/maintenance/recover-stale`) or the hourly
 * maintenance job; the runbook documents the schedule.
 */

export const STALE_EXECUTION_THRESHOLD_MINUTES = 30;

export interface RecoveryResult {
  workflows: number;
  agents: number;
}

export async function recoverStaleExecutions(
  thresholdMinutes: number = STALE_EXECUTION_THRESHOLD_MINUTES,
): Promise<RecoveryResult> {
  const staleWorkflows = await query<{ id: string; organization_id: string; workflow_id: string }>(
    `UPDATE workflow_executions
     SET status = 'failed',
         error = 'Stale execution recovered: still running with no update for over ' || $1 || ' minutes (worker may have crashed)',
         ended_at = now(), updated_at = now()
     WHERE status = 'running' AND updated_at < now() - make_interval(mins => $1)
     RETURNING id, organization_id, workflow_id`,
    [thresholdMinutes],
  );
  for (const row of staleWorkflows) {
    await audit({
      organization_id: row.organization_id,
      actor_type: 'system',
      actor_id: 'recovery',
      action: 'workflow_execution.recovered_stale',
      subject_type: 'workflow_execution',
      subject_id: row.id,
      details: { workflow_id: row.workflow_id, threshold_minutes: thresholdMinutes },
    });
  }

  const staleAgents = await query<{ id: string; organization_id: string; agent_id: string }>(
    `UPDATE agent_executions
     SET status = 'timed_out',
         error = 'Stale execution recovered: still running with no update for over ' || $1 || ' minutes (worker may have crashed)',
         ended_at = now(), updated_at = now()
     WHERE status = 'running' AND updated_at < now() - make_interval(mins => $1)
     RETURNING id, organization_id, agent_id`,
    [thresholdMinutes],
  );
  for (const row of staleAgents) {
    await audit({
      organization_id: row.organization_id,
      actor_type: 'system',
      actor_id: 'recovery',
      action: 'agent_execution.recovered_stale',
      subject_type: 'agent_execution',
      subject_id: row.id,
      details: { agent_id: row.agent_id, threshold_minutes: thresholdMinutes },
    });
  }

  if (staleWorkflows.length > 0 || staleAgents.length > 0) {
    logger.warn(
      { workflows: staleWorkflows.length, agents: staleAgents.length },
      'Recovered stale executions',
    );
  }
  return { workflows: staleWorkflows.length, agents: staleAgents.length };
}
