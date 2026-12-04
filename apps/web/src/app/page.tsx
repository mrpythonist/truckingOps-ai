import Link from 'next/link';

export default function Home() {
  return (
    <main
      style={{
        fontFamily: 'system-ui, sans-serif',
        margin: '4rem auto',
        maxWidth: 640,
        padding: '0 1rem',
      }}
    >
      <h1>TruckingOps AI</h1>
      <p>Agentic load-to-invoice operations for US trucking carriers with 10 to 50 trucks.</p>
      <p>
        <Link href="/login">Sign in</Link> or <Link href="/dashboard">open the dashboard</Link>.
      </p>
      <p>
        <small>
          Phase 1: platform foundation. No demo data is shown anywhere; empty states mean the data
          is empty.
        </small>
      </p>
    </main>
  );
}
