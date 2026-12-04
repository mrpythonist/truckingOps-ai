'use client';

import { useState } from 'react';
import { API_URL } from '../../lib/api';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

const inputStyle: React.CSSProperties = {
  border: '1px solid #999',
  borderRadius: 6,
  display: 'block',
  marginTop: '0.25rem',
  padding: '0.5rem',
  width: '100%',
};

export default function ContactPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setStatus('sending');
    setError('');
    try {
      const res = await fetch(`${API_URL}/v1/contact-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'contact',
          name,
          email,
          company: company || undefined,
          message: message || undefined,
        }),
      });
      if (!res.ok) throw new Error('Request failed');
      setStatus('done');
    } catch {
      setStatus('error');
      setError('Could not send your message. Please try again later.');
    }
  }

  return (
    <>
      <SiteNav />
      <main
        style={{
          fontFamily: 'system-ui, sans-serif',
          margin: '0 auto',
          maxWidth: 640,
          padding: '0 1rem',
        }}
      >
        <h1>Contact us</h1>
        <p>
          Questions about TruckingOps AI, pricing, or whether it fits your fleet? Send a message and
          we will get back to you.
        </p>
        {status === 'done' ? (
          <p>Thank you — your message has been received. We will reply to {email}.</p>
        ) : (
          <form onSubmit={submit}>
            <label style={{ display: 'block', marginBottom: '1rem' }}>
              Name
              <input
                style={inputStyle}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={200}
              />
            </label>
            <label style={{ display: 'block', marginBottom: '1rem' }}>
              Email
              <input
                style={inputStyle}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={255}
              />
            </label>
            <label style={{ display: 'block', marginBottom: '1rem' }}>
              Company
              <input
                style={inputStyle}
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                maxLength={200}
              />
            </label>
            <label style={{ display: 'block', marginBottom: '1rem' }}>
              Message
              <textarea
                style={{ ...inputStyle, minHeight: 120 }}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={5000}
              />
            </label>
            {status === 'error' ? <p style={{ color: '#b00020' }}>{error}</p> : null}
            <button
              type="submit"
              disabled={status === 'sending'}
              style={{
                background: '#1a56db',
                border: 0,
                borderRadius: 6,
                color: '#fff',
                cursor: 'pointer',
                padding: '0.75rem 1.25rem',
              }}
            >
              {status === 'sending' ? 'Sending…' : 'Send message'}
            </button>
          </form>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
