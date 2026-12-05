'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch } from '../../../lib/api';
import { PortalNav } from '../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface LineItem {
  id: string;
  description: string;
  category: string;
  amount_cents: number;
  supporting_document_id: string | null;
}

interface Payment {
  id: string;
  amount_cents: number;
  method: string | null;
  reference: string | null;
  payment_date: string | null;
}

interface HistoryRow {
  id: string;
  from_status: string | null;
  to_status: string | null;
  action: string;
  note: string | null;
  created_at: string;
}

interface InvoiceDetail {
  id: string;
  invoice_number: string;
  status: string;
  load_id: string;
  total_cents: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  submitted_via: string | null;
  external_invoice_id: string | null;
  amount_paid_cents: number;
  balance_cents: number;
  line_items: LineItem[];
  payments: Payment[];
  history: HistoryRow[];
}

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

export default function InvoiceDetailPage() {
  const params = useParams();
  const id = typeof params.id === 'string' ? params.id : '';
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/invoices/${id}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (res.status === 404) throw new Error('Invoice not found');
      if (!res.ok) throw new Error('Request failed');
      setInvoice((await res.json()).data as InvoiceDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the invoice.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(path: string, body: Record<string, unknown> = {}) {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const res = await apiFetch(`/v1/invoices/${id}/${path}`, token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That action failed.');
      return;
    }
    await load();
  }

  return (
    <main style={mainStyle}>
      <PortalNav />
      {loading && <p>Loading…</p>}
      {error && <p role="alert">{error}</p>}
      {invoice && (
        <>
          <h1>
            Invoice {invoice.invoice_number} — {invoice.status}
          </h1>
          <p>
            Total {money(invoice.total_cents)} {invoice.currency} · Paid{' '}
            {money(invoice.amount_paid_cents)} · Balance {money(invoice.balance_cents)}
          </p>
          <p>
            Issued {invoice.issue_date ?? '—'} · Due {invoice.due_date ?? '—'}
            {invoice.submitted_via ? ` · Submitted via ${invoice.submitted_via}` : ''}
            {invoice.external_invoice_id ? ` · External ref ${invoice.external_invoice_id}` : ''}
          </p>
          {actionError && <p role="alert">{actionError}</p>}
          {invoice.status === 'draft' && (
            <button type="button" onClick={() => void act('submit-for-approval')}>
              Submit for approval
            </button>
          )}
          {invoice.status === 'pending_approval' && (
            <>
              <button type="button" onClick={() => void act('approve')}>
                Approve
              </button>{' '}
              <button type="button" onClick={() => void act('return-to-draft')}>
                Return to draft
              </button>
            </>
          )}
          {['draft', 'pending_approval', 'approved'].includes(invoice.status) && (
            <>
              {' '}
              <button type="button" onClick={() => void act('void')}>
                Void invoice
              </button>
            </>
          )}
          <h2>Line items</h2>
          <table>
            <thead>
              <tr>
                <th>Description</th>
                <th>Category</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {invoice.line_items.map((item) => (
                <tr key={item.id}>
                  <td>{item.description}</td>
                  <td>{item.category}</td>
                  <td>{money(item.amount_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h2>Payments</h2>
          {invoice.payments.length === 0 ? (
            <p>No payments recorded.</p>
          ) : (
            <ul>
              {invoice.payments.map((p) => (
                <li key={p.id}>
                  {money(p.amount_cents)} via {p.method ?? '—'}
                  {p.reference ? ` (${p.reference})` : ''} on {p.payment_date ?? '—'}
                </li>
              ))}
            </ul>
          )}
          <h2>History</h2>
          <ul>
            {invoice.history.map((h) => (
              <li key={h.id}>
                {h.action}
                {h.from_status ? ` ${h.from_status} → ${h.to_status}` : ''}
                {h.note ? ` — ${h.note}` : ''} ({new Date(h.created_at).toLocaleString()})
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
