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

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export default function NotificationsPage() {
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/notifications${unreadOnly ? '?unread=true' : ''}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as NotificationRow[]);
    } catch {
      setError('Could not load notifications. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [unreadOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  async function markRead(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/notifications/${id}/read`, token, { method: 'POST' });
    if (res.ok) await load();
  }

  if (loading) return <p style={mainStyle}>Loading notifications…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Notifications</h1>
      <p>
        <label>
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => setUnreadOnly(e.target.checked)}
          />{' '}
          Unread only
        </label>
      </p>
      <p>
        <a href="/settings">Notification preferences</a>
      </p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}
      {rows.length === 0 ? (
        <p>No notifications. Escalations and exception alerts will appear here.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li
              key={row.id}
              style={{ fontWeight: row.read_at ? 'normal' : 'bold', marginBottom: '0.75rem' }}
            >
              {row.link ? <a href={row.link}>{row.title}</a> : row.title}
              {row.body && <div style={{ fontWeight: 'normal' }}>{row.body}</div>}
              <div style={{ fontWeight: 'normal', color: '#666' }}>
                {row.type} · {new Date(row.created_at).toLocaleString()}
                {!row.read_at && (
                  <>
                    {' · '}
                    <button type="button" onClick={() => void markRead(row.id)}>
                      Mark as read
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
