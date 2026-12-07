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

interface FeedbackItem {
  id: string;
  type: string;
  subject: string;
  body: string;
  status: string;
  admin_note: string | null;
  created_at: string;
}

export default function FeedbackPage() {
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [type, setType] = useState('feature_request');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch('/v1/feedback', token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setItems((await res.json()).data as FeedbackItem[]);
    } catch {
      setError('Could not load feedback. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    const res = await apiFetch('/v1/feedback', token, {
      method: 'POST',
      body: JSON.stringify({ type, subject, body }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(data?.error?.message ?? 'Could not send feedback.');
      return;
    }
    setNotice('Feedback sent. Thank you — we read every submission.');
    setSubject('');
    setBody('');
    await load();
  }

  if (loading) {
    return (
      <main style={mainStyle}>
        <p>Loading feedback…</p>
      </main>
    );
  }

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Feedback</h1>
        <p>
          Feature requests, bug reports, and general feedback for your organisation. A Platform
          Admin reviews each item and updates its status; a declined item keeps its note so you can
          see why.
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {notice ? <p style={{ color: '#0a7a2f' }}>{notice}</p> : null}
        <form onSubmit={(e) => void submit(e)}>
          <label>
            Type
            <select
              value={type}
              onChange={(e) => setType(e.target.value)}
              style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
            >
              <option value="feature_request">Feature request</option>
              <option value="bug_report">Bug report</option>
              <option value="general">General feedback</option>
            </select>
          </label>
          <label>
            Subject
            <input
              type="text"
              required
              maxLength={200}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem', width: '100%' }}
            />
          </label>
          <label>
            Details
            <textarea
              required
              maxLength={10000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={5}
              style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem', width: '100%' }}
            />
          </label>
          <button type="submit" style={{ marginTop: '0.5rem' }}>
            Send feedback
          </button>
        </form>
        <h2>Your organisation&apos;s feedback</h2>
        {items.length === 0 ? (
          <p>No feedback sent yet.</p>
        ) : (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <strong>{item.subject}</strong> — {item.type} — {item.status}
                <br />
                {item.body}
                {item.admin_note ? (
                  <>
                    <br />
                    Note from TruckingOps: {item.admin_note}
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
