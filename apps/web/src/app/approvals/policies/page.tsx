'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../../lib/api';
import { PortalNav } from '../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

const SUBJECT_TYPES = [
  'load_draft',
  'invoice_draft',
  'outbound_email',
  'broker_communication',
  'invoice_submission',
  'load_change',
];

interface PolicyRow {
  id: string;
  subject_type: string;
  required_role_id: string | null;
  required_role_name: string | null;
  escalation_after_hours: number | null;
  enabled: boolean;
  created_at: string;
}

export default function ApprovalPoliciesPage() {
  const [rows, setRows] = useState<PolicyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [subjectType, setSubjectType] = useState('load_draft');
  const [escalationHours, setEscalationHours] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch('/v1/approval-policies', token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as PolicyRow[]);
    } catch {
      setError('Could not load policies. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    const res = await apiFetch('/v1/approval-policies', token, {
      method: 'POST',
      body: JSON.stringify({
        subject_type: subjectType,
        escalation_after_hours: escalationHours ? Number(escalationHours) : null,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setMessage(json.error?.message ?? 'Could not create the policy.');
      return;
    }
    setMessage('Policy created.');
    setEscalationHours('');
    await load();
  }

  async function remove(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/approval-policies/${id}`, token, { method: 'DELETE' });
    if (!res.ok) {
      setMessage('Could not delete the policy.');
      return;
    }
    await load();
  }

  if (loading) return <p style={mainStyle}>Loading policies…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <p>
        <a href="/approvals">← Approval Center</a>
      </p>
      <h1>Approval policies</h1>
      <p>
        A policy says which subject types need a decision and after how many hours an undecided
        approval escalates. Timed auto-escalation is not wired yet (Phase 3); until then, escalation
        is manual from the approval detail page.
      </p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}
      {rows.length === 0 ? (
        <p>
          No policies yet. Approvals still require a decision; the default is any user with
          approvals:decide.
        </p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Subject type</th>
              <th style={{ textAlign: 'left' }}>Required role</th>
              <th style={{ textAlign: 'left' }}>Escalate after</th>
              <th style={{ textAlign: 'left' }}>Enabled</th>
              <th style={{ textAlign: 'left' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.subject_type}</td>
                <td>{row.required_role_name ?? 'Any decider'}</td>
                <td>
                  {row.escalation_after_hours != null ? `${row.escalation_after_hours} hours` : '—'}
                </td>
                <td>{row.enabled ? 'Yes' : 'No'}</td>
                <td>
                  <button type="button" onClick={() => void remove(row.id)}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>New policy</h2>
      <p>
        <label>
          Subject type:{' '}
          <select value={subjectType} onChange={(e) => setSubjectType(e.target.value)}>
            {SUBJECT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <label>
          Escalate after (hours, optional):{' '}
          <input
            type="number"
            min={1}
            value={escalationHours}
            onChange={(e) => setEscalationHours(e.target.value)}
          />
        </label>
      </p>
      <p>
        <button type="button" onClick={() => void create()}>
          Create policy
        </button>
      </p>
      {message && <p>{message}</p>}
    </main>
  );
}
