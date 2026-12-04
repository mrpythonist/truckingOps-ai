'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch } from '../../../../lib/api';
import { PortalNav } from '../../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface TicketDetail {
  id: string;
  organization_name: string;
  created_by: string | null;
  assigned_to: string | null;
  subject: string;
  status: string;
  priority: string;
  created_at: string;
  messages: {
    id: string;
    author_type: string;
    author_email: string | null;
    body: string;
    created_at: string;
  }[];
}

export default function AdminTicketPage() {
  const params = useParams();
  const id = params.id as string;
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/admin/support-tickets/${id}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (res.status === 404) {
        setError('Ticket not found.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      const data = (await res.json()).data as TicketDetail;
      setTicket(data);
      setStatus(data.status);
    } catch {
      setError('Could not load the ticket. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function sendReply(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/admin/support-tickets/${id}/reply`, token, {
      method: 'POST',
      body: JSON.stringify({ body: reply }),
    });
    if (!res.ok) {
      setMessage('Could not send the reply.');
      return;
    }
    setReply('');
    setMessage('Reply sent.');
    await load();
  }

  async function saveStatus(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/admin/support-tickets/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      setMessage('Could not update the status.');
      return;
    }
    setMessage('Status updated.');
    await load();
  }

  if (loading) return <p style={mainStyle}>Loading ticket…</p>;
  if (error || !ticket)
    return (
      <main style={mainStyle}>
        <PortalNav />
        <p style={{ color: '#a00' }}>{error || 'Ticket not found.'}</p>
      </main>
    );

  return (
    <main style={mainStyle}>
      <PortalNav />
      <p>
        <a href="/admin">← Operations Console</a>
      </p>
      <h1>{ticket.subject}</h1>
      <p>
        {ticket.organization_name} · {ticket.priority} priority ·{' '}
        {new Date(ticket.created_at).toLocaleString()}
      </p>
      <p>
        <label>
          Status:{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">open</option>
            <option value="in_progress">in_progress</option>
            <option value="waiting_customer">waiting_customer</option>
            <option value="resolved">resolved</option>
            <option value="closed">closed</option>
          </select>
        </label>{' '}
        <button type="button" onClick={() => void saveStatus()}>
          Save status
        </button>
      </p>
      <h2>Messages</h2>
      <ul>
        {ticket.messages.map((m) => (
          <li key={m.id} style={{ marginBottom: '0.75rem' }}>
            <strong>{m.author_type === 'platform_admin' ? 'Support' : 'Customer'}</strong>
            {m.author_email ? ` (${m.author_email})` : ''}: {m.body}
            <div style={{ color: '#666' }}>{new Date(m.created_at).toLocaleString()}</div>
          </li>
        ))}
      </ul>
      <h2>Reply</h2>
      <p>
        <textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          rows={4}
          cols={60}
          placeholder="Your reply to the customer"
        />
      </p>
      <p>
        <button type="button" onClick={() => void sendReply()}>
          Send reply
        </button>
      </p>
      {message && <p>{message}</p>}
    </main>
  );
}
