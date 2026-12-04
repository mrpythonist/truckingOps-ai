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

interface TicketRow {
  id: string;
  subject: string;
  status: string;
  priority: string;
  messages: number;
  created_at: string;
}

export default function SupportPage() {
  const [rows, setRows] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState('medium');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch('/v1/support-tickets', token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as TicketRow[]);
    } catch {
      setError('Could not load tickets. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch('/v1/support-tickets', token, {
      method: 'POST',
      body: JSON.stringify({ subject, body, priority }),
    });
    const json = await res.json();
    if (!res.ok) {
      setMessage(json.error?.message ?? 'Could not create the ticket.');
      return;
    }
    setSubject('');
    setBody('');
    setMessage('Ticket created. The support team will reply here.');
    await load();
  }

  if (loading) return <p style={mainStyle}>Loading support tickets…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Support</h1>
      <p>Questions and problems for the TruckingOps team. Replies appear on the ticket.</p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}
      {rows.length === 0 ? (
        <p>No tickets yet.</p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Subject</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>Priority</th>
              <th style={{ textAlign: 'left' }}>Messages</th>
              <th style={{ textAlign: 'left' }}>Created</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <a href={`/support/${row.id}`}>{row.subject}</a>
                </td>
                <td>{row.status}</td>
                <td>{row.priority}</td>
                <td>{row.messages}</td>
                <td>{new Date(row.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>New ticket</h2>
      <p>
        <label>
          Subject:{' '}
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            size={50}
          />
        </label>
      </p>
      <p>
        <label>
          Priority:{' '}
          <select value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="urgent">urgent</option>
          </select>
        </label>
      </p>
      <p>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          cols={60}
          placeholder="Describe the problem"
        />
      </p>
      <p>
        <button type="button" onClick={() => void create()}>
          Create ticket
        </button>
      </p>
      {message && <p>{message}</p>}
    </main>
  );
}
