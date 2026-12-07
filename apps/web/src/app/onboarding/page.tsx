'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 900,
  padding: '0 1rem',
};

interface ChecklistItem {
  step_key: string;
  title: string;
  status: 'pending' | 'complete' | 'skipped';
  completed_at: string | null;
  notes: string | null;
}

interface Checklist {
  id: string;
  status: 'pending' | 'in_progress' | 'complete';
  items: ChecklistItem[];
}

interface Invitation {
  id: string;
  email: string;
  role_name: string;
  status: string;
  expires_at: string;
}

const SKIPPABLE = new Set(['user_invitations', 'integration_onboarding', 'initial_data_sync']);

export default function OnboardingPage() {
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('Dispatcher');
  const [inviteToken, setInviteToken] = useState('');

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
      setCanManage(perms.includes('onboarding:manage'));
      const [cRes, iRes] = await Promise.all([
        apiFetch('/v1/onboarding/checklist', token),
        apiFetch('/v1/onboarding/invitations', token),
      ]);
      if (!cRes.ok || !iRes.ok) throw new Error('Request failed');
      setChecklist((await cRes.json()).data as Checklist);
      setInvitations((await iRes.json()).data as Invitation[]);
    } catch {
      setError('Could not load onboarding data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(step: string, action: 'complete' | 'skip'): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    const res = await apiFetch(`/v1/onboarding/checklist/steps/${step}/${action}`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? 'Could not update the step.');
      return;
    }
    setChecklist((await res.json()).data as Checklist);
    setNotice(`Step ${action === 'complete' ? 'completed' : 'skipped'}.`);
  }

  async function invite(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    setInviteToken('');
    const res = await apiFetch('/v1/onboarding/invitations', token, {
      method: 'POST',
      body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? 'Could not send the invitation.');
      return;
    }
    const data = (await res.json()).data as Invitation & { token: string };
    setInviteToken(data.token);
    setInviteEmail('');
    setNotice(
      'Invitation created. The invitation email is logged, not sent (no mail provider is wired) — share the token below with the invitee.',
    );
    await load();
  }

  if (loading) {
    return (
      <main style={mainStyle}>
        <p>Loading onboarding checklist…</p>
      </main>
    );
  }

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Onboarding</h1>
        <p>
          Nine steps take a new customer from registration to ready. A step completes only when the
          platform can verify it against live data — a profile, a fleet record, a connected
          integration, a configured agent, an approval policy, a finished sync run. Nothing is
          marked done on a say-so.
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {notice ? <p style={{ color: '#0a7a2f' }}>{notice}</p> : null}
        {checklist ? (
          <section>
            <h2>Readiness checklist — {checklist.status.replace('_', ' ')}</h2>
            <ul>
              {checklist.items.map((item) => (
                <li key={item.step_key} style={{ marginBottom: '0.75rem' }}>
                  <strong>{item.title}</strong> — {item.status}
                  {item.completed_at
                    ? ` (${new Date(item.completed_at).toLocaleDateString()})`
                    : ''}
                  {item.notes ? <div>Note: {item.notes}</div> : null}
                  {canManage && item.status === 'pending' ? (
                    <span style={{ marginLeft: '0.5rem' }}>
                      <button type="button" onClick={() => void act(item.step_key, 'complete')}>
                        Complete
                      </button>{' '}
                      {SKIPPABLE.has(item.step_key) ? (
                        <button type="button" onClick={() => void act(item.step_key, 'skip')}>
                          Skip
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {canManage ? (
          <section>
            <h2>Invite a user</h2>
            <form onSubmit={(e) => void invite(e)}>
              <label>
                Email
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  style={{
                    display: 'block',
                    marginTop: '0.25rem',
                    padding: '0.5rem',
                    width: '100%',
                  }}
                />
              </label>
              <label>
                Role
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value)}
                  style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
                >
                  <option>Dispatcher</option>
                  <option>Office/AR Clerk</option>
                  <option>Safety</option>
                  <option>Owner</option>
                </select>
              </label>
              <button type="submit" style={{ marginTop: '0.5rem' }}>
                Send invitation
              </button>
            </form>
            {inviteToken ? (
              <p>
                Invitation token (share once — it is never shown again): <code>{inviteToken}</code>
              </p>
            ) : null}
            <h3>Invitations</h3>
            {invitations.length === 0 ? (
              <p>No invitations yet.</p>
            ) : (
              <ul>
                {invitations.map((inv) => (
                  <li key={inv.id}>
                    {inv.email} — {inv.role_name} — {inv.status} (expires{' '}
                    {new Date(inv.expires_at).toLocaleDateString()})
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
      </main>
    </>
  );
}
