'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface Agent {
  key: string;
  name: string;
  description: string | null;
  enabled: boolean;
  health: string;
  approval_gate: string;
  usage: { executions: number; completed: number; failed: number; estimated_cost_cents: number };
}

export default function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    apiFetch('/v1/agents', token)
      .then(async (res) => {
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        if (!res.ok) throw new Error('Request failed');
        const json = await res.json();
        setAgents(json.data as Agent[]);
      })
      .catch(() => setError('Could not load agents. The API may be down.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Loading…</p>
        </main>
      </>
    );
  if (error)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>{error}</p>
        </main>
      </>
    );

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Agents</h1>
        <p>
          Eight specialized agents do the load-to-invoice work. Disabling an agent stops new runs
          for your organization; work already in flight finishes or is cancelled by a human. Usage
          figures are real: before an agent has run, they are zero.
        </p>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Agent
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                What it does
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Enabled
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Health
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Runs
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Est. cost
              </th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.key}>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  <Link href={`/agents/${a.key}`}>{a.name}</Link>
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {a.description}
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {a.enabled ? 'Yes' : 'No'}
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {a.health === 'no_runs' ? 'No runs yet' : a.health}
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {a.usage.executions} ({a.usage.completed} completed, {a.usage.failed} failed)
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  ${(a.usage.estimated_cost_cents / 100).toFixed(2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </main>
    </>
  );
}
