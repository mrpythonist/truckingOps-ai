import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Features — TruckingOps AI',
  description:
    'What TruckingOps AI does: twelve specialized agents for load-to-invoice operations, human approval on every consequential action, and the platform around them.',
};

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

const agents = [
  {
    name: 'Load Intake',
    text: 'Reads broker email, extracts rate confirmations with real OCR and text extraction, and drafts loads. A document containing embedded instructions is never drafted.',
  },
  {
    name: 'Document Management',
    text: 'Classifies, extracts, and matches BOLs, PODs, and other documents to the right load, with validation and a measured accuracy dataset.',
  },
  {
    name: 'Invoice Automation — Agent E',
    text: 'Prepares invoice drafts from approved rate confirmations: rate verification, readiness checks, and review. It never approves an invoice.',
  },
  {
    name: 'Load Tracking — Agent F',
    text: 'Polls Samsara and Motive telematics and processes tracking webhooks. Missing check-ins, delays, and stale ETAs are flagged; an ETA is never invented.',
  },
  {
    name: 'Dispatch Coordination — Agent G',
    text: 'Checks driver availability, equipment compatibility, and schedule conflicts, and scores dispatch recommendations. Dispatch is approval-based.',
  },
  {
    name: 'Broker Communication — Agent H',
    text: 'Classifies broker messages and drafts replies and follow-ups from real load data. Nothing is sent without approval.',
  },
  {
    name: 'Driver Communication',
    text: 'Sends reminders through approved templates with strict placeholder rules, quiet hours, and opt-out handling. Approval before any send.',
  },
  {
    name: 'Payment Follow-Up — Agent I',
    text: 'Monitors due and overdue invoices by aging bucket and drafts reminders from invoice facts only. Disputes escalate to a human.',
  },
  {
    name: 'Compliance Monitoring — Agent J',
    text: 'Flags driver qualification and hours issues, tracks document expiry, and prepares audit packs. It never certifies compliance.',
  },
  {
    name: 'Operations Intelligence — Agent K',
    text: 'Daily summaries: revenue, utilization, delayed loads, missing PODs, outstanding invoices, and exceptions — every number computed from the database.',
  },
  {
    name: 'Operations Assistant — Agent L',
    text: 'A natural-language assistant that answers operations questions deterministically, with no model call and every answer cited. Injection-looking input is refused.',
  },
  {
    name: 'Agent Coordination',
    text: 'Shared workflow state, handoffs, deduplicated tasks, and exception routing so the agents do not trip over each other or rewrite history.',
  },
];

const platform = [
  {
    name: 'Approval Center',
    text: 'Load drafts, invoice drafts, and outbound messages wait for a human decision, with MFA step-up for consequential approvals. Nothing consequential is sent on its own.',
  },
  {
    name: 'Customer onboarding',
    text: 'A nine-step checklist — organization and fleet setup, user invitations, integrations, agent configuration, approval policies, and a first data sync — that completes only against live data.',
  },
  {
    name: 'Integrations',
    text: 'Gmail and Outlook for load intake, QuickBooks Online for accounting, Samsara and Motive for telematics. Each needs your own account and authorization; no live integration is active until you connect it.',
  },
  {
    name: 'Billing and usage',
    text: 'Subscription plans, invoices, and metered usage with measured costs only — a cost is never invented. Usage limits and cost alerts are reporting tools, not hard blocks.',
  },
  {
    name: 'Support center',
    text: 'A knowledge base, customer feedback with visible status, and a public service status page. Support tickets can be categorized by topic.',
  },
];

export default function FeaturesPage() {
  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Features</h1>
        <p>
          Everything below is implemented in the platform. There are no customer testimonials, no
          usage statistics, and no claimed results here — the product is in development and the
          first pilot customers have not been onboarded yet.
        </p>
        <section>
          <h2>The agents</h2>
          <p>
            Each agent does one job, with its own tools and approval gates. Disabling an agent stops
            new runs; work already in flight finishes or is cancelled by a human.
          </p>
          <ul>
            {agents.map((a) => (
              <li key={a.name}>
                <strong>{a.name}.</strong> {a.text}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>The platform around them</h2>
          <ul>
            {platform.map((p) => (
              <li key={p.name}>
                <strong>{p.name}.</strong> {p.text}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>What it is not</h2>
          <p>
            TruckingOps AI does not do autonomous dispatch, load booking, or compliance
            certification. It does not sell, share, or train on your data. Prices on the{' '}
            <a href="/pricing">pricing page</a> are introductory hypotheses confirmed during
            onboarding.
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
