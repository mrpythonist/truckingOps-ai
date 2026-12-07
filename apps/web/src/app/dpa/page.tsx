import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Data Processing Addendum — TruckingOps AI',
  description: 'How TruckingOps AI processes customer data on behalf of subscribing carriers.',
};

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

export default function DpaPage() {
  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Data Processing Addendum</h1>
        <p>Last updated: 6 December 2026.</p>
        <p>
          This addendum applies when TruckingOps AI processes personal data on behalf of a
          subscribing carrier. The carrier is the controller of its operations data; TruckingOps AI
          is the processor. It is the platform&apos;s own addendum, written in plain language; it is
          not legal advice, and it will be reviewed by a lawyer before the first paying customer is
          onboarded.
        </p>
        <h2>Data processed</h2>
        <p>
          Account and organization data, fleet and driver details, loads, rate confirmations,
          documents, invoices, payments, tracking data, and the contents of email messages matched
          to load intake — only the categories the carrier provides or connects, and only for the
          purpose of running the service.
        </p>
        <h2>How processing works</h2>
        <ul>
          <li>
            Processing happens only on the carrier&apos;s instructions, as expressed through the
            service and its configuration.
          </li>
          <li>
            Only the agents and operators that need data for their job can access it, controlled by
            roles and permissions.
          </li>
          <li>
            Passwords are hashed; integration credentials are stored encrypted; sensitive approvals
            require a second factor; important actions are audit-logged.
          </li>
          <li>Data is not sold, not shared with advertisers, and not used to train models.</li>
        </ul>
        <h2>Sub-processors</h2>
        <p>
          Today there are none: no mail provider, no cloud storage bucket, and no payment processor
          is wired into the platform yet — billing runs on a mock adapter and email is log-only.
          When a live processor is connected (for example, a payment provider or a document-storage
          provider), it will be listed here before any customer data flows to it, and the carrier
          will be told.
        </p>
        <h2>Your connected services</h2>
        <p>
          Gmail, Outlook, QuickBooks Online, Samsara, and Motive are the carrier&apos;s own
          services, connected with the carrier&apos;s own accounts. Data from those services is
          processed under the carrier&apos;s agreements with those providers as well as this
          addendum.
        </p>
        <h2>Security incidents</h2>
        <p>
          If we become aware of a breach of the personal data we process for you, we will tell you
          without undue delay, describe what happened and what data was affected, and tell you what
          we are doing about it.
        </p>
        <h2>Return and deletion</h2>
        <p>
          On termination of the service, the carrier may ask for an export of its data or for
          deletion. Deletion is handled by a Platform Admin and confirmed to the carrier. Data kept
          for billing or legal records is kept only as long as required.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
