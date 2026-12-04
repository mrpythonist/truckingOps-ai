'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface ApprovalRow {
  id: string;
  subject_type: string;
  subject_id: string;
  requested_by: string;
  payload_version: number;
  status: string;
  decided_by_name: string | null;
  decision: string | null;
  decided_at: string | null;
  created_at: string;
}

export default function ApprovalsPage() {
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canConfigure, setCanConfigure] = useState(false);

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const me = await apiFetch('/v1/auth/me', token);
      if (me.status === 401) {
        window.location.href = '/login';
        return;
      }
      const meJson = await me.json();
      const perms = meJson.user.permissions as string[];
      setCanConfigure(perms.includes('approvals:configure'));
      const res = await apiFetch(
        `/v1/approvals${statusFilter ? `?status=${statusFilter}` : ''}`,
        token,
      );
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as ApprovalRow[]);
    } catch {
      setError('Could not load approvals. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <p style={mainStyle}>Loading approvals…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Approval Center</h1>
      <p>
        Agent-drafted loads, invoices, and messages wait here for a human decision. Nothing an agent
        drafts goes out or becomes final until someone approves it.
      </p>
      {canConfigure && (
        <p>
          <a href="/approvals/policies">Approval policies</a>
        </p>
      )}
      <p>
        Status:{' '}
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="edited">Edited</option>
          <option value="rejected">Rejected</option>
          <option value="">All</option>
        </select>
      </p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}
      {rows.length === 0 ? (
        <p>
          No {statusFilter || ''} approvals. The queue is empty until an agent drafts something that
          needs a human decision.
        </p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Subject</th>
              <th style={{ textAlign: 'left' }}>Requested by</th>
              <th style={{ textAlign: 'left' }}>Version</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>Decided by</th>
              <th style={{ textAlign: 'left' }}>Requested</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <a href={`/approvals/${row.id}`}>{row.subject_type}</a>
                </td>
                <td>{row.requested_by}</td>
                <td>v{row.payload_version}</td>
                <td>{row.status}</td>
                <td>{row.decided_by_name ?? '—'}</td>
                <td>{new Date(row.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
