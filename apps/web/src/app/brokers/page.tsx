'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function BrokersPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Brokers"
          endpoint="/v1/brokers"
          singular="broker"
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'mc_number', label: 'MC number' },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'payment_terms_days', label: 'Payment terms (days)' },
          ]}
          fields={[
            { key: 'name', label: 'Name', required: true },
            { key: 'mc_number', label: 'MC number' },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'billing_email', label: 'Billing email' },
            { key: 'payment_terms_days', label: 'Payment terms (days)', type: 'number' },
            { key: 'quick_pay_terms', label: 'Quick pay terms' },
            { key: 'factoring_notes', label: 'Factoring notes' },
          ]}
          managePermission="brokers:manage"
          emptyText="No brokers yet. Add the brokers you haul for, with their payment terms."
        />
      </main>
    </>
  );
}
