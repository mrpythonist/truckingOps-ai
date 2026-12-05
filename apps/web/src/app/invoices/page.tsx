'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface InvoiceRow {
  id: string;
  invoice_number: string;
  status: string;
  total_cents: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  is_overdue: boolean;
}

const STATUSES = [
  '',
  'draft',
  'pending_approval',
  'approved',
  'submitted',
  'sent',
  'due',
  'overdue',
  'paid',
  'disputed',
  'void',
];

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

export default function InvoicesPage() {
  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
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
      const res = await apiFetch(`/v1/invoices?${params.toString()}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as InvoiceRow[]);
    } catch {
      setError('Could not load invoices. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Invoices</h1>
      <p>
        Drafts are built from delivered loads and their current rate confirmation. An invoice moves
        draft → pending approval → approved → submitted → sent → paid, and only an approved invoice
        can be submitted.
      </p>
      <label>
        Status{' '}
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === '' ? 'All' : s}
            </option>
          ))}
        </select>
      </label>
      {loading && <p>Loading…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && rows.length === 0 && <p>No invoices yet.</p>}
      {!loading && !error && rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Status</th>
              <th>Total</th>
              <th>Issued</th>
              <th>Due</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <Link href={`/invoices/${row.id}`}>{row.invoice_number}</Link>
                </td>
                <td>
                  {row.status}
                  {row.is_overdue ? ' (overdue)' : ''}
                </td>
                <td>{money(row.total_cents)}</td>
                <td>{row.issue_date ?? '—'}</td>
                <td>{row.due_date ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
