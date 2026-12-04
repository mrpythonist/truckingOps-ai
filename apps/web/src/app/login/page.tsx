'use client';

import { useState } from 'react';
import { API_URL } from '../../lib/api';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const res = await fetch(`${API_URL}/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, ...(mfaRequired ? { totp_code: totpCode } : {}) }),
    });
    const body = await res.json();
    if (body.mfa_required) {
      setMfaRequired(true);
      return;
    }
    if (!res.ok) {
      setError(body.error?.message ?? 'Sign-in failed');
      return;
    }
    sessionStorage.setItem('truckingops_access_token', body.tokens.access_token);
    sessionStorage.setItem('truckingops_refresh_token', body.tokens.refresh_token);
    window.location.href = '/dashboard';
  }

  return (
    <main
      style={{
        fontFamily: 'system-ui, sans-serif',
        margin: '4rem auto',
        maxWidth: 400,
        padding: '0 1rem',
      }}
    >
      <h1>Sign in to TruckingOps AI</h1>
      <form onSubmit={submit}>
        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            style={{ display: 'block', width: '100%', margin: '0.25rem 0 1rem' }}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            style={{ display: 'block', width: '100%', margin: '0.25rem 0 1rem' }}
          />
        </label>
        {mfaRequired && (
          <label>
            Authenticator code
            <input
              type="text"
              inputMode="numeric"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              required
              style={{ display: 'block', width: '100%', margin: '0.25rem 0 1rem' }}
            />
          </label>
        )}
        {error && <p style={{ color: 'darkred' }}>{error}</p>}
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
