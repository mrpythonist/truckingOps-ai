import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteFooter, SiteNav } from '../components/SiteNav';

export const metadata: Metadata = {
  title: 'TruckingOps AI — Agentic load-to-invoice operations for US carriers',
  description:
    'An AI workforce for US trucking carriers with 10 to 50 trucks: rate confirmations become loads, documents get matched, invoices get prepared — with a human approving every consequential action.',
  openGraph: {
    title: 'TruckingOps AI — Agentic load-to-invoice operations for US carriers',
    description:
      'An AI workforce for US trucking carriers with 10 to 50 trucks. Agents draft the work; your team approves it.',
    type: 'website',
  },
};

const agents = [
  {
    key: 'A',
    name: 'Load Intake',
    text: 'Reads broker email, extracts rate confirmations, drafts loads.',
  },
  {
    key: 'B',
    name: 'Document Management',
    text: 'Classifies, extracts and matches BOL, POD and other documents.',
  },
  { key: 'C', name: 'Load Tracking', text: 'Polls telematics and processes tracking updates.' },
  {
    key: 'D',
    name: 'Broker Communication',
    text: 'Drafts broker messages and follow-ups for approval.',
  },
  {
    key: 'E',
    name: 'Invoice Automation',
    text: 'Prepares invoice drafts from approved rate confirmations.',
  },
  {
    key: 'F',
    name: 'Payment Follow-Up',
    text: 'Monitors due and overdue invoices and drafts reminders.',
  },
  {
    key: 'G',
    name: 'Compliance Monitoring',
    text: 'Flags driver qualification and hours issues. It never certifies compliance.',
  },
  {
    key: 'H',
    name: 'Operations Intelligence',
    text: 'Summarizes operations and usage for the organization.',
  },
];

export default function Home() {
  return (
    <>
      <SiteNav />
      <main style={styles.main}>
        <section>
          <h1 style={styles.h1}>The AI workforce for your back office</h1>
          <p style={styles.lede}>
            TruckingOps AI turns broker email into loads, loads into invoices, and invoices into
            paid receivables — for US carriers with 10 to 50 trucks. Specialized agents draft the
            work. Your team approves every consequential action before anything goes out.
          </p>
          <p>
            <Link href="/demo" style={styles.cta}>
              Request a demo
            </Link>{' '}
            <Link href="/pricing" style={styles.ctaSecondary}>
              See pricing
            </Link>
          </p>
        </section>

        <section>
          <h2>How it works</h2>
          <ol>
            <li>
              <strong>Rate confirmations arrive by email.</strong> The Load Intake agent reads them
              and drafts loads — no retyping.
            </li>
            <li>
              <strong>Documents get matched.</strong> BOLs and PODs are classified, extracted, and
              matched to the right load.
            </li>
            <li>
              <strong>Your team approves.</strong> Load drafts, invoice drafts, and outbound
              messages wait for a human decision. Nothing consequential is sent on its own.
            </li>
            <li>
              <strong>Invoices go out, payments get followed up.</strong> Approved invoices are
              submitted, and overdue ones get reminders — drafted, then approved.
            </li>
          </ol>
        </section>

        <section id="agents">
          <h2>Specialized agents, not a generic chatbot</h2>
          <p>
            Each agent does one job, with its own tools and approval gates. Disabling an agent stops
            new runs; work already in flight finishes or is cancelled by a human.
          </p>
          <ul>
            {agents.map((a) => (
              <li key={a.key}>
                <strong>
                  Agent {a.key} — {a.name}.
                </strong>{' '}
                {a.text}
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>A managed service, not software you babysit</h2>
          <p>
            TruckingOps AI is Agentic-as-a-Service: we operate the agents, monitor their work, and
            handle exceptions with you. You pay for completed work, not for seats in a dashboard.
            There is no per-seat licence, no unlimited-usage flat price, and no autonomous dispatch
            — the product is load-to-invoice operations with humans in the loop.
          </p>
        </section>

        <section>
          <h2>Pricing</h2>
          <p>
            Plans start at $199/month for core load-to-invoice automation. See the{' '}
            <Link href="/pricing">pricing page</Link> for the full tiers. Prices are introductory
            and confirmed during onboarding.
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: { fontFamily: 'system-ui, sans-serif', margin: '0 auto', maxWidth: 960, padding: '0 1rem' },
  h1: { fontSize: '2.25rem', lineHeight: 1.2 },
  lede: { fontSize: '1.15rem', lineHeight: 1.6 },
  cta: {
    background: '#1a56db',
    borderRadius: 6,
    color: '#fff',
    display: 'inline-block',
    padding: '0.75rem 1.25rem',
    textDecoration: 'none',
  },
  ctaSecondary: {
    border: '1px solid #1a56db',
    borderRadius: 6,
    color: '#1a56db',
    display: 'inline-block',
    marginLeft: '0.75rem',
    padding: '0.75rem 1.25rem',
    textDecoration: 'none',
  },
};
