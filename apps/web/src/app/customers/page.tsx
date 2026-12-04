'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function CustomersPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Customers"
          endpoint="/v1/customers"
          singular="customer"
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'contact_name', label: 'Contact' },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'payment_terms_days', label: 'Payment terms (days)' },
          ]}
          fields={[
            { key: 'name', label: 'Name', required: true },
            { key: 'contact_name', label: 'Contact name' },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'billing_email', label: 'Billing email' },
            { key: 'payment_terms_days', label: 'Payment terms (days)', type: 'number' },
          ]}
          managePermission="brokers:manage"
          emptyText="No direct customers yet. Add the shippers you invoice directly."
        />
      </main>
    </>
  );
}
