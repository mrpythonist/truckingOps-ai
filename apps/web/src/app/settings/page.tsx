'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

const inputStyle: React.CSSProperties = {
  border: '1px solid #999',
  borderRadius: 6,
  display: 'block',
  marginTop: '0.25rem',
  padding: '0.5rem',
  width: '100%',
};

function NotificationPreferences() {
  const [prefs, setPrefs] = useState<{ email_enabled: boolean; in_app_enabled: boolean } | null>(
    null,
  );
  const [message, setMessage] = useState('');

  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    void apiFetch('/v1/notification-preferences', token).then(async (res) => {
      if (res.ok)
        setPrefs((await res.json()).data as { email_enabled: boolean; in_app_enabled: boolean });
    });
  }, []);

  async function save(next: { email_enabled: boolean; in_app_enabled: boolean }): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setPrefs(next);
    const res = await apiFetch('/v1/notification-preferences', token, {
      method: 'PATCH',
      body: JSON.stringify(next),
    });
    setMessage(res.ok ? 'Preferences saved.' : 'Could not save preferences.');
  }

  if (!prefs) return <p>Loading preferences…</p>;
  return (
    <>
      <p>
        <label>
          <input
            type="checkbox"
            checked={prefs.email_enabled}
            onChange={(e) => void save({ ...prefs, email_enabled: e.target.checked })}
          />{' '}
          Email notifications
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            checked={prefs.in_app_enabled}
            onChange={(e) => void save({ ...prefs, in_app_enabled: e.target.checked })}
          />{' '}
          In-app notifications
        </label>
      </p>
      <p>Email is logged only until a mail provider is wired; nothing is actually sent yet.</p>
      {message && <p>{message}</p>}
    </>
  );
}

export default function SettingsPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [canManage, setCanManage] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    Promise.all([apiFetch('/v1/auth/me', token), apiFetch('/v1/organizations/me', token)])
      .then(async ([meRes, orgRes]) => {
        if (meRes.status === 401 || orgRes.status === 401) {
          window.location.href = '/login';
          return;
        }
        const me = await meRes.json();
        setCanManage((me.user.permissions as string[]).includes('organization:manage'));
        const org = (await orgRes.json()).organization as Record<string, unknown>;
        const init: Record<string, string> = {};
        for (const k of [
          'name',
          'legal_name',
          'mc_number',
          'dot_number',
          'phone',
          'email',
          'timezone',
        ]) {
          const v = org[k];
          init[k] = v === null || v === undefined ? '' : String(v);
        }
        setForm(init);
      })
      .catch(() => setError('Could not load settings. The API may be down.'))
      .finally(() => setLoading(false));
  }, []);

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) body[k] = v === '' ? null : v;
    const res = await apiFetch('/v1/organizations/me', token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not save settings.');
      return;
    }
    setSaved(true);
    setError('');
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

  const fields: Array<[string, string]> = [
    ['name', 'Organization name'],
    ['legal_name', 'Legal name'],
    ['mc_number', 'MC number'],
    ['dot_number', 'DOT number'],
    ['phone', 'Phone'],
    ['email', 'Email'],
    ['timezone', 'Timezone'],
  ];

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Settings</h1>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {saved ? <p>Settings saved.</p> : null}
        {!canManage ? (
          <p>
            Your role can view settings but not change them. Only Owners can edit the organization.
          </p>
        ) : (
          <form onSubmit={save}>
            {fields.map(([key, label]) => (
              <label key={key} style={{ display: 'block', marginBottom: '0.75rem' }}>
                {label}
                <input
                  style={inputStyle}
                  value={form[key] ?? ''}
                  onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              </label>
            ))}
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
              Save settings
            </button>
          </form>
        )}
        <section style={{ marginTop: '2rem' }}>
          <h2>Notification preferences</h2>
          <NotificationPreferences />
        </section>
      </main>
    </>
  );
}
