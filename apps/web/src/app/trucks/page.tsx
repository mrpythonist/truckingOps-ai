'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function TrucksPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Trucks"
          endpoint="/v1/trucks"
          singular="truck"
          columns={[
            { key: 'unit_number', label: 'Unit' },
            { key: 'make', label: 'Make' },
            { key: 'model', label: 'Model' },
            { key: 'year', label: 'Year' },
            { key: 'license_plate', label: 'Plate' },
            { key: 'status', label: 'Status' },
          ]}
          fields={[
            { key: 'unit_number', label: 'Unit number', required: true },
            { key: 'fleet_id', label: 'Fleet', type: 'select', optionsFrom: '/v1/fleets' },
            { key: 'make', label: 'Make' },
            { key: 'model', label: 'Model' },
            { key: 'year', label: 'Year', type: 'number' },
            { key: 'license_plate', label: 'License plate' },
            {
              key: 'status',
              label: 'Status',
              type: 'select',
              options: ['active', 'maintenance', 'out_of_service', 'retired'],
            },
          ]}
          managePermission="trucks:manage"
          emptyText="No trucks yet. Add your first truck to start tracking the fleet."
        />
      </main>
    </>
  );
}
