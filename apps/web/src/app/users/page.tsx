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

const inputStyle: React.CSSProperties = {
  border: '1px solid #999',
  borderRadius: 6,
  display: 'block',
  marginTop: '0.25rem',
  padding: '0.5rem',
  width: '100%',
};

const roles = ['Owner', 'Dispatcher', 'Office/AR Clerk', 'Safety'];

interface OrgUser {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role: string;
  status: string;
  email_verified_at: string | null;
  last_login_at: string | null;
  created_at: string;
}

export default function UsersPage() {
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [role, setRole] = useState('Dispatcher');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch('/v1/users', token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      const json = await res.json();
      setUsers(json.data as OrgUser[]);
    } catch {
      setError('Could not load users. Your role may not manage users.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function invite(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch('/v1/users', token, {
      method: 'POST',
      body: JSON.stringify({ email, password, first_name: firstName, last_name: lastName, role }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not invite this user.');
      return;
    }
    setEmail('');
    setPassword('');
    setFirstName('');
    setLastName('');
    setError('');
    await load();
  }

  async function changeRole(id: string, newRole: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/users/${id}/role`, token, {
      method: 'PATCH',
      body: JSON.stringify({ role: newRole }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not change this role.');
      return;
    }
    await load();
  }

  async function remove(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    if (!window.confirm('Deactivate this user? They will no longer be able to sign in.')) return;
    const res = await apiFetch(`/v1/users/${id}`, token, { method: 'DELETE' });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not deactivate this user.');
      return;
    }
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

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Users</h1>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {users.length === 0 ? (
          <p>No users found. Only Owners can manage users.</p>
        ) : (
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Name
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Email
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Role
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Status
                </th>
                <th style={{ borderBottom: '1px solid #ccc' }} />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    {u.first_name ?? ''} {u.last_name ?? ''}
                  </td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{u.email}</td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    <select value={u.role} onChange={(e) => void changeRole(u.id, e.target.value)}>
                      {roles.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{u.status}</td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    <button type="button" onClick={() => void remove(u.id)}>
                      Deactivate
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <section style={{ marginTop: '2rem' }}>
          <h2>Invite a user</h2>
          <form onSubmit={invite}>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Email
              <input
                style={inputStyle}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Temporary password
              <input
                style={inputStyle}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={12}
              />
            </label>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              First name
              <input
                style={inputStyle}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
              />
            </label>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Last name
              <input
                style={inputStyle}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                required
              />
            </label>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Role
              <select style={inputStyle} value={role} onChange={(e) => setRole(e.target.value)}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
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
              Invite user
            </button>
          </form>
          <p>
            <small>
              The new user signs in with this email and temporary password, then changes it. Share
              the password through a secure channel, not email.
            </small>
          </p>
        </section>
      </main>
    </>
  );
}
