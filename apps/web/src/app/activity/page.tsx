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

interface ActivityRow {
  id: string;
  kind: string;
  title: string;
  subject_type: string | null;
  status: string | null;
  created_at: string;
}

const KINDS = ['audit', 'workflow_execution', 'approval', 'exception'];

export default function ActivityPage() {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [kindFilter, setKindFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/activity${kindFilter ? `?kind=${kindFilter}` : ''}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as ActivityRow[]);
    } catch {
      setError('Could not load activity. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [kindFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <p style={mainStyle}>Loading activity…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Activity</h1>
      <p>
        Everything that has happened in this organization, newest first — audit entries, workflow
        runs, approval decisions, and exceptions. Only real events appear here.
      </p>
      <p>
        Kind:{' '}
        <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
          <option value="">All</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}
      {rows.length === 0 ? (
        <p>No activity yet. Events appear here as agents run and people act.</p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Event</th>
              <th style={{ textAlign: 'left' }}>Kind</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>When</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.kind}-${row.id}`}>
                <td>{row.title}</td>
                <td>{row.kind}</td>
                <td>{row.status ?? '—'}</td>
                <td>{new Date(row.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
