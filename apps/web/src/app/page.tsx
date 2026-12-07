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
    key: 'Load Intake',
    name: 'Load Intake',
    text: 'Reads broker email, extracts rate confirmations, drafts loads.',
  },
  {
    key: 'Document Management',
    name: 'Document Management',
    text: 'Classifies, extracts and matches BOL, POD and other documents.',
  },
  {
    key: 'E',
    name: 'Invoice Automation',
    text: 'Prepares invoice drafts from approved rate confirmations.',
  },
  {
    key: 'F',
    name: 'Load Tracking',
    text: 'Polls telematics and processes tracking updates. An ETA is never invented.',
  },
  {
    key: 'G',
    name: 'Dispatch Coordination',
    text: 'Checks availability, equipment, and schedule conflicts; scores recommendations.',
  },
  {
    key: 'H',
    name: 'Broker Communication',
    text: 'Drafts broker messages and follow-ups for approval.',
  },
  {
    key: 'Driver Communication',
    name: 'Driver Communication',
    text: 'Approved templates, quiet hours, and opt-out handling.',
  },
  {
    key: 'I',
    name: 'Payment Follow-Up',
    text: 'Monitors due and overdue invoices and drafts reminders.',
  },
  {
    key: 'J',
    name: 'Compliance Monitoring',
    text: 'Flags driver qualification and hours issues. It never certifies compliance.',
  },
  {
    key: 'K',
    name: 'Operations Intelligence',
    text: 'Summarizes operations and usage for the organization.',
  },
  {
    key: 'L',
    name: 'Operations Assistant',
    text: 'Answers operations questions deterministically, with every answer cited.',
  },
  {
    key: 'Coordination',
    name: 'Agent Coordination',
    text: 'Shared workflow state, handoffs, and exception routing across agents.',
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
                  {a.key.length === 1 ? `Agent ${a.key} — ` : ''}
                  {a.name}.
                </strong>{' '}
                {a.text}
              </li>
            ))}
          </ul>
          <p>
            <Link href="/features">See the full feature list</Link> — every agent and the platform
            around them, with nothing claimed that is not built.
          </p>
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
            hypotheses and confirmed during onboarding.
          </p>
        </section>

        <section>
          <h2>Support</h2>
          <p>
            How-to articles in the <Link href="/kb">knowledge base</Link>, a public{' '}
            <Link href="/status">status page</Link> for service incidents, and support tickets from
            your portal. The service is in development and the first pilot customers have not been
            onboarded yet — there are no customer testimonials here because there are none to show.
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
