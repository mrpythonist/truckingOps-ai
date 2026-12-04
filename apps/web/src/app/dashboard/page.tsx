'use client';

import { useEffect, useState } from 'react';
import { apiFetch, type DashboardData } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    apiFetch('/v1/dashboard', token)
      .then(async (res) => {
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        if (!res.ok) throw new Error('Dashboard request failed');
        setData(await res.json());
      })
      .catch(() => setError('Could not load the dashboard. The API may be down.'));
  }, []);

  if (error)
    return (
      <>
        <PortalNav />
        <main style={styles.main}>
          <p>{error}</p>
        </main>
      </>
    );
  if (!data)
    return (
      <>
        <PortalNav />
        <main style={styles.main}>
          <p>Loading dashboard…</p>
        </main>
      </>
    );

  const totalLoads = Object.values(data.loads_by_status).reduce((a, b) => a + b, 0);
  return (
    <>
      <PortalNav />
      <main style={styles.main}>
        <h1>Dashboard</h1>
        <section style={styles.cards}>
          <div style={styles.card}>
            <strong>{totalLoads}</strong>
            <span>Loads</span>
          </div>
          <div style={styles.card}>
            <strong>{data.pending_approvals}</strong>
            <span>Pending approvals</span>
          </div>
          <div style={styles.card}>
            <strong>{data.open_exceptions}</strong>
            <span>Open exceptions</span>
          </div>
          <div style={styles.card}>
            <strong>{data.overdue_invoices}</strong>
            <span>Overdue invoices</span>
          </div>
        </section>

        <h2>Recent loads</h2>
        {data.recent_loads.length === 0 ? (
          <p>No loads yet. Loads appear here once a rate confirmation is processed.</p>
        ) : (
          <ul>
            {data.recent_loads.map((load) => (
              <li key={load.id}>
                {load.load_number ?? load.id} — {load.status}
                {load.total_rate_cents !== null
                  ? ` — $${(load.total_rate_cents / 100).toFixed(2)}`
                  : ''}
              </li>
            ))}
          </ul>
        )}

        <h2>Open exceptions</h2>
        {data.open_exceptions_list.length === 0 ? (
          <p>No open exceptions.</p>
        ) : (
          <ul>
            {data.open_exceptions_list.map((ex) => (
              <li key={ex.id}>
                {ex.title} ({ex.severity})
              </li>
            ))}
          </ul>
        )}

        <h2>Recent activity</h2>
        {data.recent_activity.length === 0 ? (
          <p>No activity recorded yet.</p>
        ) : (
          <ul>
            {data.recent_activity.map((a, i) => (
              <li key={i}>
                {a.action} — {new Date(a.created_at).toLocaleString()}
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: {
    fontFamily: 'system-ui, sans-serif',
    margin: '2rem auto',
    maxWidth: 1100,
    padding: '0 1rem',
  },
  cards: { display: 'flex', gap: '1rem', flexWrap: 'wrap' },
  card: {
    border: '1px solid #ccc',
    borderRadius: 8,
    padding: '1rem',
    minWidth: 140,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
  },
};
