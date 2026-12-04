'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface Organization {
  id: string;
  name: string;
  legal_name: string | null;
  mc_number: string | null;
  dot_number: string | null;
  phone: string | null;
  email: string | null;
  timezone: string;
  status: string;
  onboarding_status: string;
  created_at: string;
}

export default function OrganizationPage() {
  const [org, setOrg] = useState<Organization | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    apiFetch('/v1/organizations/me', token)
      .then(async (res) => {
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        if (!res.ok) throw new Error('Request failed');
        const json = await res.json();
        setOrg(json.organization as Organization);
      })
      .catch(() => setError('Could not load the organization. The API may be down.'));
  }, []);

  if (error)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>{error}</p>
        </main>
      </>
    );
  if (!org)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Loading…</p>
        </main>
      </>
    );

  const rows: Array<[string, string]> = [
    ['Name', org.name],
    ['Legal name', org.legal_name ?? '—'],
    ['MC number', org.mc_number ?? '—'],
    ['DOT number', org.dot_number ?? '—'],
    ['Phone', org.phone ?? '—'],
    ['Email', org.email ?? '—'],
    ['Timezone', org.timezone],
    ['Status', org.status],
    ['Onboarding', org.onboarding_status],
    ['Created', new Date(org.created_at).toLocaleString()],
  ];
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Organization</h1>
        <dl>
          {rows.map(([k, v]) => (
            <div key={k} style={{ display: 'flex', gap: '1rem', padding: '0.25rem 0' }}>
              <dt style={{ fontWeight: 700, width: 160 }}>{k}</dt>
              <dd style={{ margin: 0 }}>{v}</dd>
            </div>
          ))}
        </dl>
        <p>
          <Link href="/settings">Edit organization settings</Link> ·{' '}
          <Link href="/users">Manage users and roles</Link>
        </p>
      </main>
    </>
  );
}
