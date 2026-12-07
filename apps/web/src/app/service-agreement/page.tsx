import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Service Agreement — TruckingOps AI',
  description:
    'What the TruckingOps AI managed service includes and what each side is responsible for.',
};

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

export default function ServiceAgreementPage() {
  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Service Agreement</h1>
        <p>Last updated: 6 December 2026.</p>
        <p>
          This agreement describes the managed service TruckingOps AI provides to a subscribing
          carrier. It is the platform&apos;s own agreement, written in plain language; it is not
          legal advice, and it will be reviewed by a lawyer before the first paying customer is
          onboarded.
        </p>
        <h2>What we provide</h2>
        <ul>
          <li>
            Operation of the agents listed on the <a href="/features">features page</a>, configured
            for your organization.
          </li>
          <li>
            A customer portal: dashboard, approvals, documents, invoices, billing, usage, and
            support.
          </li>
          <li>
            Human supervision: operators review agent exceptions, handle escalations, and work your
            support tickets.
          </li>
          <li>Onboarding: a guided nine-step checklist, completed only against your live data.</li>
          <li>A knowledge base, customer feedback handling, and a public status page.</li>
        </ul>
        <h2>Response and resolution targets</h2>
        <p>Targets depend on your plan and are shown in your service configuration:</p>
        <ul>
          <li>Starter (shared): response within 24 hours, resolution within 72 hours.</li>
          <li>Growth (shared): response within 8 hours, resolution within 48 hours.</li>
          <li>Professional (priority): response within 4 hours, resolution within 24 hours.</li>
          <li>Enterprise (dedicated): response within 1 hour, resolution within 8 hours.</li>
        </ul>
        <p>
          These are targets, not guarantees. A target that is missed is recorded as a service-level
          event and is visible in your service configuration; it does not automatically create a
          refund or credit.
        </p>
        <h2>What you provide</h2>
        <ul>
          <li>Accurate organization, fleet, and contact details, kept up to date.</li>
          <li>
            Your own accounts for any integration you connect (email, accounting, telematics).
          </li>
          <li>Timely review and approval of agent drafts; approvals are your decision.</li>
          <li>A named contact for escalations.</li>
        </ul>
        <h2>What the service does not do</h2>
        <p>
          Autonomous dispatch, load booking, and compliance certification are out of scope. Agents
          draft and flag; humans decide. The service does not replace your dispatcher, your
          accountant, or your safety department.
        </p>
        <h2>Data</h2>
        <p>
          Your operations data is yours. We process it only to run the service, as described in the{' '}
          <a href="/privacy">Privacy Policy</a> and the <a href="/dpa">Data Processing Addendum</a>.
          On termination, you can ask for an export or deletion of your organization&apos;s data.
        </p>
        <h2>Term and termination</h2>
        <p>
          The agreement runs for the subscription period you choose and renews unless cancelled.
          Either side may end it at the end of a period. We may suspend a subscription that is past
          due, after a manual review — suspension is never automatic.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
