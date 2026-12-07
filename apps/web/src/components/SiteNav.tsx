import Link from 'next/link';

const linkStyle: React.CSSProperties = { color: '#1a56db', textDecoration: 'none' };

export function SiteNav() {
  return (
    <header
      style={{
        borderBottom: '1px solid #ddd',
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      <div
        style={{
          display: 'flex',
          gap: '1.5rem',
          alignItems: 'center',
          maxWidth: 960,
          margin: '0 auto',
          padding: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <Link href="/" style={{ ...linkStyle, fontWeight: 700, fontSize: '1.1rem' }}>
          TruckingOps AI
        </Link>
        <Link href="/pricing" style={linkStyle}>
          Pricing
        </Link>
        <Link href="/features" style={linkStyle}>
          Features
        </Link>
        <Link href="/kb" style={linkStyle}>
          Knowledge base
        </Link>
        <Link href="/status" style={linkStyle}>
          Status
        </Link>
        <Link href="/demo" style={linkStyle}>
          Request a demo
        </Link>
        <Link href="/contact" style={linkStyle}>
          Contact
        </Link>
        <span style={{ flex: 1 }} />
        <Link href="/login" style={linkStyle}>
          Sign in
        </Link>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer
      style={{
        borderTop: '1px solid #ddd',
        fontFamily: 'system-ui, sans-serif',
        marginTop: '4rem',
      }}
    >
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '1.5rem 1rem', color: '#555' }}>
        <p>
          TruckingOps AI is in development. Pricing shown is introductory and confirmed during
          onboarding. We never sell autonomous dispatch, load booking, or compliance certification.
        </p>
        <p>
          <Link href="/pricing" style={linkStyle}>
            Pricing
          </Link>{' '}
          ·{' '}
          <Link href="/features" style={linkStyle}>
            Features
          </Link>{' '}
          ·{' '}
          <Link href="/kb" style={linkStyle}>
            Knowledge base
          </Link>{' '}
          ·{' '}
          <Link href="/status" style={linkStyle}>
            Status
          </Link>{' '}
          ·{' '}
          <Link href="/contact" style={linkStyle}>
            Contact
          </Link>{' '}
          ·{' '}
          <Link href="/privacy" style={linkStyle}>
            Privacy
          </Link>{' '}
          ·{' '}
          <Link href="/terms" style={linkStyle}>
            Terms
          </Link>{' '}
          ·{' '}
          <Link href="/service-agreement" style={linkStyle}>
            Service agreement
          </Link>{' '}
          ·{' '}
          <Link href="/dpa" style={linkStyle}>
            Data processing
          </Link>{' '}
          ·{' '}
          <Link href="/login" style={linkStyle}>
            Sign in
          </Link>
        </p>
      </div>
    </footer>
  );
}
