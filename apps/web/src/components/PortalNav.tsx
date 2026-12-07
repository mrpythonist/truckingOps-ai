'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/organization', label: 'Organization' },
  { href: '/users', label: 'Users' },
  { href: '/fleet', label: 'Fleet' },
  { href: '/trucks', label: 'Trucks' },
  { href: '/trailers', label: 'Trailers' },
  { href: '/drivers', label: 'Drivers' },
  { href: '/brokers', label: 'Brokers' },
  { href: '/customers', label: 'Customers' },
  { href: '/agents', label: 'Agents' },
  { href: '/integrations', label: 'Integrations' },
  { href: '/loads', label: 'Loads' },
  { href: '/documents', label: 'Documents' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/exceptions', label: 'Exceptions' },
  { href: '/compliance', label: 'Compliance' },
  { href: '/intelligence', label: 'Intelligence' },
  { href: '/assistant', label: 'Assistant' },
  { href: '/coordination', label: 'Coordination' },
  { href: '/onboarding', label: 'Onboarding' },
  { href: '/service', label: 'Service' },
  { href: '/billing', label: 'Billing' },
  { href: '/usage', label: 'Usage' },
  { href: '/feedback', label: 'Feedback' },
  { href: '/approvals', label: 'Approvals' },
  { href: '/activity', label: 'Activity' },
  { href: '/notifications', label: 'Notifications' },
  { href: '/support', label: 'Support' },
  { href: '/admin', label: 'Admin' },
  { href: '/settings', label: 'Settings' },
];

export function PortalNav() {
  const pathname = usePathname();
  return (
    <header style={{ borderBottom: '1px solid #ddd', fontFamily: 'system-ui, sans-serif' }}>
      <div
        style={{
          display: 'flex',
          gap: '1rem',
          alignItems: 'center',
          maxWidth: 1100,
          margin: '0 auto',
          padding: '0.75rem 1rem',
          flexWrap: 'wrap',
        }}
      >
        <Link
          href="/dashboard"
          style={{ color: '#1a56db', fontWeight: 700, textDecoration: 'none' }}
        >
          TruckingOps AI
        </Link>
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            style={{
              color: pathname === l.href ? '#111' : '#1a56db',
              fontWeight: pathname === l.href ? 700 : 400,
              textDecoration: 'none',
            }}
          >
            {l.label}
          </Link>
        ))}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => {
            sessionStorage.removeItem('truckingops_access_token');
            sessionStorage.removeItem('truckingops_refresh_token');
            window.location.href = '/login';
          }}
          style={{ background: 'none', border: 0, color: '#1a56db', cursor: 'pointer', padding: 0 }}
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
