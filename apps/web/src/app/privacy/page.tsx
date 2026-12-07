import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Privacy Policy — TruckingOps AI',
  description: 'How TruckingOps AI collects, uses, and protects customer data.',
};

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

export default function PrivacyPage() {
  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Privacy Policy</h1>
        <p>Last updated: 6 December 2026.</p>
        <p>
          TruckingOps AI is a managed service for US trucking carriers. This policy describes what
          data the service collects and what it does with it. It is the platform&apos;s own policy,
          written in plain language; it is not legal advice, and it will be reviewed by a lawyer
          before the first paying customer is onboarded.
        </p>
        <h2>What we collect</h2>
        <ul>
          <li>
            <strong>Account data:</strong> your name, work email, and password (stored hashed).
            Optional multi-factor authentication data (TOTP secret) if you enable it.
          </li>
          <li>
            <strong>Organization data:</strong> legal name, MC/DOT numbers, fleet (trucks, trailers,
            drivers), brokers, and customers you enter.
          </li>
          <li>
            <strong>Operations data:</strong> loads, rate confirmations, documents (BOLs, PODs),
            invoices, payments, and tracking data you provide or connect.
          </li>
          <li>
            <strong>Integration data:</strong> when you connect Gmail, Outlook, QuickBooks Online,
            Samsara, or Motive, the service reads the data those integrations are authorized for
            (email messages, accounting records, telematics). Credentials are stored encrypted, and
            only the scopes you approve are used.
          </li>
          <li>
            <strong>Usage data:</strong> metered usage (agent executions, documents processed) for
            billing and cost reporting, plus audit logs of who did what in the platform.
          </li>
        </ul>
        <h2>What we do with it</h2>
        <p>
          Your data runs your operations: drafting loads, matching documents, preparing invoices,
          and the reporting and billing described on the features page. Agents read only the data
          they need for their job. No data is sold, shared with advertisers, or used to train
          models. There is no third-party analytics on the platform.
        </p>
        <h2>What we do not collect</h2>
        <p>
          The service does not collect driver location data beyond what your connected telematics
          provider sends for loads you track, and it does not read personal email — the Gmail and
          Outlook integrations only process messages matched to load intake.
        </p>
        <h2>Security</h2>
        <p>
          Passwords are hashed, integration credentials are encrypted, access is controlled by roles
          and permissions, sensitive approvals require a second factor, and important actions are
          written to an audit log. No system is perfect; if you believe you have found a security
          problem, contact us and we will investigate.
        </p>
        <h2>Retention and deletion</h2>
        <p>
          Your data is kept while your subscription is active and for as long as needed for billing
          and legal records after it ends. You can ask for an export or deletion of your
          organization&apos;s data at any time; deletion is handled by a Platform Admin and
          confirmed to you.
        </p>
        <h2>Contact</h2>
        <p>
          Questions about this policy: use the <a href="/contact">contact form</a>.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
