'use client';

import { CrudPage } from '../../components/CrudPage';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

export default function FleetPage() {
  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <CrudPage
          title="Fleet"
          endpoint="/v1/fleets"
          singular="fleet"
          columns={[{ key: 'name', label: 'Name' }]}
          fields={[{ key: 'name', label: 'Name', required: true }]}
          managePermission="fleets:manage"
          emptyText="No fleets yet. Create one to group your trucks and trailers."
        />
      </main>
    </>
  );
}
