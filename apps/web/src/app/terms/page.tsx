import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Terms of Service — TruckingOps AI',
  description: 'The terms under which TruckingOps AI provides its managed service.',
};

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

export default function TermsPage() {
  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Terms of Service</h1>
        <p>Last updated: 6 December 2026.</p>
        <p>
          These terms govern your use of TruckingOps AI, a managed load-to-invoice operations
          service for US trucking carriers. They are the platform&apos;s own terms, written in plain
          language; they are not legal advice, and they will be reviewed by a lawyer before the
          first paying customer is onboarded.
        </p>
        <h2>The service</h2>
        <p>
          TruckingOps AI provides specialized software agents that draft loads, match documents,
          prepare invoices, and draft messages, plus a dashboard, approval workflows, and human
          supervision by the platform&apos;s operators. The service is a managed service, not
          software you install: we operate the agents and monitor their work.
        </p>
        <h2>Human approval</h2>
        <p>
          Load drafts, invoice drafts, and outbound messages wait for a human decision from your
          team. You are responsible for reviewing what the agents draft before approving it. The
          service does not do autonomous dispatch, load booking, or compliance certification, and
          nothing in it should be read as certifying compliance with any regulation.
        </p>
        <h2>Your responsibilities</h2>
        <ul>
          <li>
            Keep your account credentials and MFA device secure, and tell us if they are
            compromised.
          </li>
          <li>
            Only connect integrations you are authorized to connect, and only upload documents you
            have the right to share.
          </li>
          <li>Review agent drafts before approving them; approvals are your decision.</li>
          <li>
            Pay invoices by their due date. A subscription that is past due may be suspended by a
            Platform Admin after a manual review.
          </li>
        </ul>
        <h2>Pricing and payment</h2>
        <p>
          Plans are listed on the <a href="/pricing">pricing page</a>. Prices shown are introductory
          and are confirmed during onboarding; the price confirmed at onboarding is the price that
          applies. Subscriptions are billed per period; the trial period, if any, is stated at
          signup. You can cancel at the end of a period or immediately, as described in the billing
          section of your account.
        </p>
        <h2>Availability</h2>
        <p>
          The service is in development. We aim for reliable operation and publish incidents on the{' '}
          <a href="/status">status page</a> when a real service problem is recorded, but we make no
          uptime guarantee in these terms.
        </p>
        <h2>Liability</h2>
        <p>
          The service is provided as-is. We are not liable for losses arising from unreviewed
          approvals, from data you provide that is incorrect, or from third-party services you
          connect (email providers, accounting, telematics). If a dispute arises, contact us first
          and we will try to resolve it directly.
        </p>
        <h2>Changes</h2>
        <p>
          We may update these terms as the service develops. Material changes will be posted here
          with a new last-updated date; continued use after a change means you accept it.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
