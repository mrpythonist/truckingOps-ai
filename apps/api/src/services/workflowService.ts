import { query, queryOne } from '../db';
import { logger } from '../logger';
import { audit } from './auditService';

/**
 * Workflow execution dispatch (v0.3.3). The BullMQ worker calls
 * processWorkflowExecutionJob for a queued execution. There is no agent
 * runtime in Phase 2, so the honest outcome is a failed execution with a
 * truthful error — never a silent success and never a row left claiming
 * to run. When the Phase 3 runtime ships, this function dispatches to it
 * instead of failing. This module never imports the queue: the queue
 * imports this processor, and routes enqueue jobs.
 */
export async function processWorkflowExecutionJob(payload: {
  workflow_execution_id: string;
  workflow_key: string;
  organization_id: string;
}): Promise<{ ok: boolean; reason: string }> {
  const execution = await queryOne<{ id: string; status: string }>(
    `SELECT id, status FROM workflow_executions WHERE id = $1 AND organization_id = $2`,
    [payload.workflow_execution_id, payload.organization_id],
  );
  if (!execution) {
    logger.warn(
      { workflow_execution_id: payload.workflow_execution_id },
      'Workflow execution not found for job',
    );
    return { ok: false, reason: 'not_found' };
  }
  if (execution.status === 'cancelled') {
    return { ok: false, reason: 'cancelled' };
  }
  if (execution.status !== 'running') {
    return { ok: false, reason: `not_running:${execution.status}` };
  }
  const error = `No agent runtime registered for workflow ${payload.workflow_key} (Phase 3)`;
  await query(
    `UPDATE workflow_executions SET status = 'failed', error = $1, ended_at = now(), updated_at = now() WHERE id = $2`,
    [error, execution.id],
  );
  await audit({
    organization_id: payload.organization_id,
    actor_type: 'system',
    actor_id: 'queue',
    action: 'workflow_execution.failed',
    subject_type: 'workflow_execution',
    subject_id: execution.id,
    details: { workflow_key: payload.workflow_key, error },
  });
  return { ok: false, reason: 'no_agent_runtime' };
}
