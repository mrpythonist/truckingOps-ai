'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function TrailersPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Trailers"
          endpoint="/v1/trailers"
          singular="trailer"
          columns={[
            { key: 'unit_number', label: 'Unit' },
            { key: 'trailer_type', label: 'Type' },
            { key: 'status', label: 'Status' },
          ]}
          fields={[
            { key: 'unit_number', label: 'Unit number', required: true },
            { key: 'fleet_id', label: 'Fleet', type: 'select', optionsFrom: '/v1/fleets' },
            {
              key: 'trailer_type',
              label: 'Type',
              type: 'select',
              options: ['dry van', 'reefer', 'flatbed', 'step deck', 'other'],
            },
            {
              key: 'status',
              label: 'Status',
              type: 'select',
              options: ['active', 'maintenance', 'out_of_service', 'retired'],
            },
          ]}
          managePermission="trucks:manage"
          emptyText="No trailers yet."
        />
      </main>
    </>
  );
}
