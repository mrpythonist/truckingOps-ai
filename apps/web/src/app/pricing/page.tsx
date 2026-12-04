import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteFooter, SiteNav } from '../../components/SiteNav';

export const metadata: Metadata = {
  title: 'Pricing — TruckingOps AI',
  description:
    'TruckingOps AI pricing: Starter $199/month, Growth $499/month, Professional $999/month, Enterprise custom. Introductory prices, confirmed during onboarding.',
  openGraph: {
    title: 'Pricing — TruckingOps AI',
    description: 'Plans start at $199/month for core load-to-invoice automation.',
    type: 'website',
  },
};

const tiers = [
  {
    name: 'Starter',
    price: '$199',
    who: 'Smallest carriers in the 10–50 truck segment; core load-to-invoice only.',
    features: [
      'Load-to-invoice automation (Load Intake, Document Management, Invoice Automation)',
      'Operations intelligence: basic report',
      'About 100 loads included per month',
      '1 email account connected',
      'QuickBooks Online connection',
      'Shared human-supervision queue',
      'Email support',
    ],
  },
  {
    name: 'Growth',
    price: '$499',
    who: 'Mid-segment carriers; higher volume; more integrations.',
    features: [
      'Everything in Starter',
      'Load tracking',
      'Broker communication drafts',
      'About 300 loads included per month',
      '2 email accounts connected',
      'Samsara / Motive read-only',
      'Email support, 1 business day',
    ],
  },
  {
    name: 'Professional',
    price: '$999',
    who: 'Upper segment; full agent set; priority supervision.',
    features: [
      'Everything in Growth',
      'Payment follow-up',
      'Compliance flags',
      'About 750 loads included per month',
      '5 email accounts connected',
      'Priority human-supervision queue',
      'Email + shared channel support',
    ],
  },
  {
    name: 'Enterprise',
    price: 'Custom',
    who: 'Larger carriers or custom-integration requirements.',
    features: [
      'Everything in Professional',
      'Custom load allowance and email accounts',
      'Dedicated human supervision',
      'Named support contact',
      'Custom operational automation, scoped per engagement',
    ],
  },
];

export default function PricingPage() {
  return (
    <>
      <SiteNav />
      <main style={styles.main}>
        <h1>Pricing</h1>
        <p>
          You pay for completed work, not for seats in a dashboard. Every tier has a stated load
          allowance; usage above the allowance is priced from measured cost, never sold as unlimited
          at a flat price.
        </p>
        <div style={styles.grid}>
          {tiers.map((t) => (
            <article key={t.name} style={styles.card}>
              <h2>{t.name}</h2>
              <p>
                <strong style={{ fontSize: '1.5rem' }}>{t.price}</strong>
                {t.price !== 'Custom' ? <span> / month</span> : null}
              </p>
              <p>{t.who}</p>
              <ul>
                {t.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
        <p>
          <Link href="/demo">Request a demo</Link> to confirm the tier and price for your fleet
          during onboarding.
        </p>
        <h2>What is not sold</h2>
        <ul>
          <li>Unlimited usage at a flat price.</li>
          <li>Autonomous dispatch or load booking.</li>
          <li>Compliance certification.</li>
          <li>A per-seat licence for a dashboard.</li>
        </ul>
        <p>
          <small>
            Prices are introductory hypotheses being validated with early customers and are
            confirmed during onboarding. Load allowances are starting figures and will be revised
            when pilot data shows real usage.
          </small>
        </p>
      </main>
      <SiteFooter />
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: { fontFamily: 'system-ui, sans-serif', margin: '0 auto', maxWidth: 960, padding: '0 1rem' },
  grid: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  },
  card: { border: '1px solid #ccc', borderRadius: 8, padding: '1rem' },
};
