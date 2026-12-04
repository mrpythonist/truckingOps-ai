'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface LoadRow {
  id: string;
  load_number: string | null;
  status: string;
  broker_name: string | null;
  driver_name: string | null;
  truck_unit_number: string | null;
  commodity: string | null;
  pickup_date: string | null;
  delivery_date: string | null;
  total_rate_cents: number | null;
}

const STATUSES = [
  '',
  'draft',
  'pending_approval',
  'approved',
  'dispatched',
  'picked_up',
  'in_transit',
  'delivered',
  'invoiced',
  'paid',
  'cancelled',
  'exception',
];

function money(cents: number | null): string {
  if (cents === null || cents === undefined) return '—';
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

export default function LoadsPage() {
  const [rows, setRows] = useState<LoadRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (search) params.set('search', search);
      const res = await apiFetch(`/v1/loads?${params.toString()}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as LoadRow[]);
    } catch {
      setError('Could not load loads. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <p style={mainStyle}>Loading loads…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Loads</h1>
      <p>
        Loads drafted by the load-intake agent wait for approval in the Approval Center; approved
        loads move through dispatch here. Drafts are created by the agent from broker email, or
        manually when a broker phones it in.
      </p>
      {error && <p style={{ color: '#b91c1c' }}>{error}</p>}
      <p>
        <label>
          Status:{' '}
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === '' ? 'All' : s}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Search:{' '}
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="load number, commodity, broker"
          />
        </label>
      </p>
      {rows.length === 0 ? (
        <p>
          No loads yet. Connect an email account on the Integrations page and the load-intake agent
          will draft loads from rate confirmations.
        </p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Load</th>
              <th style={{ textAlign: 'left' }}>Broker</th>
              <th style={{ textAlign: 'left' }}>Commodity</th>
              <th style={{ textAlign: 'left' }}>Pickup</th>
              <th style={{ textAlign: 'left' }}>Delivery</th>
              <th style={{ textAlign: 'left' }}>Rate</th>
              <th style={{ textAlign: 'left' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <a href={`/loads/${row.id}`}>{row.load_number ?? '(no number)'}</a>
                </td>
                <td>{row.broker_name ?? '—'}</td>
                <td>{row.commodity ?? '—'}</td>
                <td>{row.pickup_date ? new Date(row.pickup_date).toLocaleDateString() : '—'}</td>
                <td>
                  {row.delivery_date ? new Date(row.delivery_date).toLocaleDateString() : '—'}
                </td>
                <td>{money(row.total_rate_cents)}</td>
                <td>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
