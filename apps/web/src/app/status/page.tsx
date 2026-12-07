'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { SiteFooter } from '../../components/SiteNav';
import { SiteNav } from '../../components/SiteNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

interface IncidentUpdate {
  id: string;
  body: string;
  status_at_time: string;
  created_at: string;
}

interface Incident {
  id: string;
  title: string;
  description: string;
  status: string;
  severity: string;
  started_at: string;
  resolved_at: string | null;
  updates: IncidentUpdate[];
}

export default function StatusPage() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function load(): Promise<void> {
      try {
        const res = await apiFetch('/v1/incidents');
        if (!res.ok) throw new Error('Request failed');
        const rows = (await res.json()).data as Omit<Incident, 'updates'>[];
        const withUpdates = await Promise.all(
          rows.map(async (row) => {
            const detail = await apiFetch(`/v1/incidents/${row.id}`);
            if (!detail.ok) return { ...row, updates: [] };
            return (await detail.json()).data as Incident;
          }),
        );
        setIncidents(withUpdates);
      } catch {
        setError('Could not load service status. The API may be down.');
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, []);

  const open = incidents.filter((i) => i.status !== 'resolved');

  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Service status</h1>
        {loading ? (
          <p>Loading status…</p>
        ) : error ? (
          <p style={{ color: '#b00020' }}>{error}</p>
        ) : (
          <>
            <p>
              {open.length === 0
                ? 'No open incidents. An empty list means no incident has been recorded — not a guarantee of uptime.'
                : `${open.length} open incident${open.length === 1 ? '' : 's'}.`}
            </p>
            {incidents.length === 0 ? null : (
              <ul>
                {incidents.map((incident) => (
                  <li key={incident.id}>
                    <strong>{incident.title}</strong> — {incident.status} ({incident.severity})
                    <br />
                    {incident.description}
                    <br />
                    Started {incident.started_at.slice(0, 10)}
                    {incident.resolved_at ? ` · Resolved ${incident.resolved_at.slice(0, 10)}` : ''}
                    {incident.updates.length > 0 ? (
                      <ul>
                        {incident.updates.map((u) => (
                          <li key={u.id}>
                            {u.body} ({u.status_at_time}, {u.created_at.slice(0, 10)})
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
