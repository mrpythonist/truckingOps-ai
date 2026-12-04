'use client';

import { use, useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../../lib/api';
import { PortalNav } from '../../../components/PortalNav';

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
  config: Record<string, unknown>;
  pinned_version_id: string | null;
  current_version: string | null;
  tools: string[];
  approval_gate: string;
  health: string;
  usage: {
    executions: number;
    completed: number;
    failed: number;
    tokens_total: number;
    estimated_cost_cents: number;
    last_started_at: string | null;
  };
}

interface Execution {
  id: string;
  status: string;
  thread_id: string;
  steps_used: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  estimated_cost_cents: number | null;
  error: string | null;
  created_at: string;
}

export default function AgentDetailPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = use(params);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [executions, setExecutions] = useState<Execution[]>([]);
  const [versions, setVersions] = useState<
    Array<{ id: string; version: string; is_current: boolean }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canConfigure, setCanConfigure] = useState(false);
  const [configText, setConfigText] = useState('{}');
  const [saved, setSaved] = useState(false);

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
      setCanConfigure((meJson.user.permissions as string[]).includes('agents:configure'));
      const [aRes, eRes, vRes] = await Promise.all([
        apiFetch(`/v1/agents/${key}`, token),
        apiFetch(`/v1/agents/${key}/executions`, token),
        apiFetch(`/v1/agents/${key}/versions`, token),
      ]);
      if (aRes.status === 404) throw new Error('Agent not found.');
      if (!aRes.ok || !eRes.ok || !vRes.ok) throw new Error('Request failed');
      const aJson = await aRes.json();
      setAgent(aJson.agent as Agent);
      setConfigText(JSON.stringify((aJson.agent as Agent).config ?? {}, null, 2));
      const eJson = await eRes.json();
      setExecutions(eJson.data as Execution[]);
      const vJson = await vRes.json();
      setVersions(vJson.data as Array<{ id: string; version: string; is_current: boolean }>);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this agent.');
    } finally {
      setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(enabled: boolean): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/agents/${key}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not change this agent.');
      return;
    }
    await load();
  }

  async function saveConfig(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(configText) as Record<string, unknown>;
    } catch {
      setError('Configuration is not valid JSON.');
      return;
    }
    const res = await apiFetch(`/v1/agents/${key}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ config: parsed }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not save the configuration.');
      return;
    }
    setSaved(true);
    setError('');
    await load();
  }

  if (loading)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Loading…</p>
        </main>
      </>
    );
  if (error && !agent)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>{error}</p>
        </main>
      </>
    );
  if (!agent)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Agent not found.</p>
        </main>
      </>
    );

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>{agent.name}</h1>
        <p>{agent.description}</p>
        <p>
          <strong>Status:</strong> {agent.enabled ? 'Enabled' : 'Disabled'} ·{' '}
          <strong>Health:</strong> {agent.health === 'no_runs' ? 'No runs yet' : agent.health} ·{' '}
          <strong>Current version:</strong> {agent.current_version ?? 'None released yet'}
        </p>
        <h2>Approval gate</h2>
        <p>{agent.approval_gate}</p>
        <h2>Tools</h2>
        <ul>
          {agent.tools.map((t) => (
            <li key={t}>
              <code>{t}</code>
            </li>
          ))}
        </ul>
        <h2>Usage</h2>
        <p>
          {agent.usage.executions} runs ({agent.usage.completed} completed, {agent.usage.failed}{' '}
          failed), {agent.usage.tokens_total} tokens, estimated cost $
          {(agent.usage.estimated_cost_cents / 100).toFixed(2)}.
          {agent.usage.executions === 0 ? ' This agent has not run for your organization yet.' : ''}
        </p>
        {canConfigure ? (
          <section>
            <h2>Configuration</h2>
            <p>
              <button type="button" onClick={() => void toggle(!agent.enabled)}>
                {agent.enabled ? 'Disable agent' : 'Enable agent'}
              </button>
            </p>
            <form onSubmit={saveConfig}>
              <label style={{ display: 'block', marginBottom: '0.75rem' }}>
                Configuration (JSON)
                <textarea
                  style={{
                    border: '1px solid #999',
                    borderRadius: 6,
                    display: 'block',
                    fontFamily: 'monospace',
                    marginTop: '0.25rem',
                    minHeight: 120,
                    padding: '0.5rem',
                    width: '100%',
                  }}
                  value={configText}
                  onChange={(e) => setConfigText(e.target.value)}
                />
              </label>
              {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
              {saved ? <p>Configuration saved.</p> : null}
              <button
                type="submit"
                style={{
                  background: '#1a56db',
                  border: 0,
                  borderRadius: 6,
                  color: '#fff',
                  cursor: 'pointer',
                  padding: '0.75rem 1.25rem',
                }}
              >
                Save configuration
              </button>
            </form>
          </section>
        ) : (
          <p>Your role can view this agent but not configure it.</p>
        )}
        <h2>Configuration versions</h2>
        {versions.length === 0 ? (
          <p>No versions released yet. Versions are released by the agent service.</p>
        ) : (
          <ul>
            {versions.map((v) => (
              <li key={v.id}>
                {v.version}
                {v.is_current ? ' (current)' : ''}
              </li>
            ))}
          </ul>
        )}
        <h2>Execution history</h2>
        {executions.length === 0 ? (
          <p>No executions yet for this agent.</p>
        ) : (
          <ul>
            {executions.map((x) => (
              <li key={x.id}>
                {x.status} — {new Date(x.created_at).toLocaleString()}
                {x.error ? ` — ${x.error}` : ''}
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
