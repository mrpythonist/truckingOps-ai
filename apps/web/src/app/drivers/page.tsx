'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function DriversPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Drivers"
          endpoint="/v1/drivers"
          singular="driver"
          columns={[
            { key: 'first_name', label: 'First name' },
            { key: 'last_name', label: 'Last name' },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'cdl_expiry', label: 'CDL expiry' },
            { key: 'medical_cert_expiry', label: 'Medical cert expiry' },
            { key: 'status', label: 'Status' },
          ]}
          fields={[
            { key: 'first_name', label: 'First name', required: true },
            { key: 'last_name', label: 'Last name', required: true },
            { key: 'email', label: 'Email' },
            { key: 'phone', label: 'Phone' },
            { key: 'cdl_number', label: 'CDL number' },
            { key: 'cdl_state', label: 'CDL state (2 letters)' },
            { key: 'cdl_expiry', label: 'CDL expiry', type: 'date' },
            { key: 'medical_cert_expiry', label: 'Medical cert expiry', type: 'date' },
            {
              key: 'status',
              label: 'Status',
              type: 'select',
              options: ['active', 'inactive', 'on_leave'],
            },
          ]}
          managePermission="drivers:manage"
          emptyText="No drivers yet. Add your drivers to track qualifications and expiring documents."
        />
      </main>
    </>
  );
}
