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

interface RateCheck {
  status: string;
  rate_confirmation_version: number;
  comparison: {
    line_haul: { expected_cents: number; actual_cents: number };
    fuel_surcharge: { expected_cents: number; actual_cents: number };
    accessorial: { expected_cents: number; actual_cents: number };
    total: { expected_cents: number; actual_cents: number };
  };
}

interface Discrepancy {
  id: string;
  type: string;
  severity: string;
  status: string;
  expected_cents: number | null;
  actual_cents: number | null;
}

interface Readiness {
  status: string;
  checks: {
    pod: { satisfied: boolean };
    bol: { satisfied: boolean };
    rate: { verified: boolean; status: string | null };
  };
}

interface Gap {
  id: string;
  type: string;
  severity: string;
  status: string;
}

interface Submission {
  id: string;
  channel: string;
  status: string;
  recipient: string | null;
  external_reference: string | null;
  factor: string | null;
  transport: string | null;
  error: string | null;
  attempt_count: number;
  submitted_at: string | null;
  created_at: string;
}

interface Followup {
  id: string;
  kind: string;
  status: string;
  recipient: string;
  subject: string;
  scheduled_for: string | null;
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
  const [rateCheck, setRateCheck] = useState<RateCheck | null>(null);
  const [rateDiscrepancies, setRateDiscrepancies] = useState<Discrepancy[]>([]);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [followupKind, setFollowupKind] = useState('reminder');
  const [followupDate, setFollowupDate] = useState('');
  const [channel, setChannel] = useState('quickbooks');
  const [recipient, setRecipient] = useState('');
  const [factor, setFactor] = useState('');
  const [externalReference, setExternalReference] = useState('');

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

  const loadChecks = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const rate = await apiFetch(`/v1/invoices/${id}/rate-check`, token);
    if (rate.ok) {
      const data = (await rate.json()).data as {
        check: RateCheck;
        discrepancies: Discrepancy[];
      };
      setRateCheck(data.check);
      setRateDiscrepancies(data.discrepancies);
    }
    const ready = await apiFetch(`/v1/invoices/${id}/readiness`, token);
    if (ready.ok) {
      const data = (await ready.json()).data as { readiness: Readiness; gaps: Gap[] };
      setReadiness(data.readiness);
      setGaps(data.gaps);
    }
  }, [id]);

  useEffect(() => {
    void loadChecks();
  }, [loadChecks]);

  const loadSubmissions = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/invoices/${id}/submissions`, token);
    if (res.ok) {
      setSubmissions(((await res.json()).data as Submission[]) ?? []);
    }
  }, [id]);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions]);

  const loadFollowups = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/payments/followups?invoice_id=${id}`, token);
    if (res.ok) {
      setFollowups(((await res.json()).data as Followup[]) ?? []);
    }
  }, [id]);

  useEffect(() => {
    void loadFollowups();
  }, [loadFollowups]);

  async function prepareFollowup() {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const body: Record<string, string> = { invoice_id: id, kind: followupKind };
    if (followupDate) body.scheduled_for = followupDate;
    const res = await apiFetch('/v1/payments/followups', token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That follow-up could not be prepared.');
      return;
    }
    await loadFollowups();
  }

  async function requestFollowupApproval(followupId: string) {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const res = await apiFetch(`/v1/payments/followups/${followupId}/request-approval`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That approval request failed.');
      return;
    }
    await loadFollowups();
  }

  async function requestSubmission() {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const body: Record<string, string> = { channel };
    if (channel === 'email' && recipient) body.recipient = recipient;
    if (channel === 'factoring') {
      if (factor) body.factor = factor;
      if (externalReference) body.external_reference = externalReference;
    }
    if (channel === 'manual' && externalReference) body.external_reference = externalReference;
    const res = await apiFetch(`/v1/invoices/${id}/submissions`, token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That submission request failed.');
      return;
    }
    setActionError(
      'Submission requested. It executes only after a human approves it in the approval center.',
    );
    await loadSubmissions();
  }

  async function submissionAction(submissionId: string, action: 'retry' | 'cancel') {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const res = await apiFetch(`/v1/invoices/${id}/submissions/${submissionId}/${action}`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That action failed.');
      return;
    }
    await loadSubmissions();
    await load();
  }

  async function runCheck(path: string) {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setActionError('');
    const res = await apiFetch(`/v1/invoices/${id}/${path}`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(data?.error?.message ?? 'That check failed.');
      return;
    }
    await loadChecks();
  }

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
          {invoice.status === 'submitted' && (
            <button type="button" onClick={() => void act('mark-sent')}>
              Mark as sent (receipt confirmed)
            </button>
          )}
          <h2>Submissions</h2>
          {submissions.length === 0 ? (
            <p>No submissions yet.</p>
          ) : (
            <ul>
              {submissions.map((s) => (
                <li key={s.id}>
                  {s.channel} — {s.status}
                  {s.external_reference ? ` · ref ${s.external_reference}` : ''}
                  {s.transport ? ` · via ${s.transport}` : ''}
                  {s.attempt_count > 0 ? ` · ${s.attempt_count} attempt(s)` : ''}
                  {s.error ? ` · error: ${s.error}` : ''}
                  {s.status === 'failed' && (
                    <>
                      {' '}
                      <button type="button" onClick={() => void submissionAction(s.id, 'retry')}>
                        Retry
                      </button>
                    </>
                  )}
                  {s.status === 'pending' && (
                    <>
                      {' '}
                      <button type="button" onClick={() => void submissionAction(s.id, 'cancel')}>
                        Cancel
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {invoice.status === 'approved' && (
            <>
              <label>
                Channel{' '}
                <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                  <option value="quickbooks">QuickBooks</option>
                  <option value="email">Email</option>
                  <option value="factoring">Factoring</option>
                  <option value="manual">Manual</option>
                </select>
              </label>{' '}
              {channel === 'email' && (
                <label>
                  Recipient (blank uses the billing email){' '}
                  <input
                    type="email"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                  />
                </label>
              )}
              {channel === 'factoring' && (
                <>
                  <label>
                    Factor <input value={factor} onChange={(e) => setFactor(e.target.value)} />
                  </label>{' '}
                  <label>
                    Factor reference{' '}
                    <input
                      value={externalReference}
                      onChange={(e) => setExternalReference(e.target.value)}
                    />
                  </label>
                </>
              )}
              {channel === 'manual' && (
                <label>
                  External reference{' '}
                  <input
                    value={externalReference}
                    onChange={(e) => setExternalReference(e.target.value)}
                  />
                </label>
              )}
              <button type="button" onClick={() => void requestSubmission()}>
                Request submission
              </button>
              <p>
                A submission executes only after a human approves it in the approval center. Email
                is logged, never sent, until a mail provider is wired.
              </p>
            </>
          )}
          <h2>Rate verification</h2>
          {rateCheck ? (
            <>
              <p>
                {rateCheck.status} against rate confirmation v{rateCheck.rate_confirmation_version}{' '}
                · Line haul {money(rateCheck.comparison.line_haul.actual_cents)} /{' '}
                {money(rateCheck.comparison.line_haul.expected_cents)} · Total{' '}
                {money(rateCheck.comparison.total.actual_cents)} /{' '}
                {money(rateCheck.comparison.total.expected_cents)}
              </p>
              {rateDiscrepancies.filter((d) => d.status === 'open').length > 0 && (
                <ul>
                  {rateDiscrepancies
                    .filter((d) => d.status === 'open')
                    .map((d) => (
                      <li key={d.id}>
                        {d.type} ({d.severity}): expected{' '}
                        {d.expected_cents === null ? '—' : money(d.expected_cents)}, actual{' '}
                        {d.actual_cents === null ? '—' : money(d.actual_cents)}
                      </li>
                    ))}
                </ul>
              )}
            </>
          ) : (
            <p>Not verified yet.</p>
          )}
          <button type="button" onClick={() => void runCheck('rate-check')}>
            Verify rate
          </button>
          <h2>Supporting documents</h2>
          {readiness ? (
            <>
              <p>
                Packet {readiness.status} · POD{' '}
                {readiness.checks.pod.satisfied ? 'present' : 'missing'} · BOL{' '}
                {readiness.checks.bol.satisfied ? 'present' : 'missing'} · Rate{' '}
                {readiness.checks.rate.verified ? 'verified' : 'unverified'}
              </p>
              {gaps.filter((g) => g.status === 'open').length > 0 && (
                <ul>
                  {gaps
                    .filter((g) => g.status === 'open')
                    .map((g) => (
                      <li key={g.id}>
                        {g.type} ({g.severity})
                      </li>
                    ))}
                </ul>
              )}
            </>
          ) : (
            <p>Not checked yet.</p>
          )}
          <button type="button" onClick={() => void runCheck('readiness')}>
            Check readiness
          </button>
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
          <h2>Payment follow-ups</h2>
          {followups.length === 0 ? (
            <p>No follow-ups prepared for this invoice.</p>
          ) : (
            <ul>
              {followups.map((f) => (
                <li key={f.id}>
                  {f.kind} · {f.status} · to {f.recipient}
                  {f.scheduled_for ? ` · scheduled ${f.scheduled_for}` : ''} — {f.subject}
                  {f.status === 'draft' && (
                    <>
                      {' '}
                      <button type="button" onClick={() => void requestFollowupApproval(f.id)}>
                        Request approval
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {invoice.status === 'sent' ||
          invoice.status === 'due' ||
          invoice.status === 'overdue' ||
          invoice.status === 'disputed' ? (
            <>
              <label>
                Kind{' '}
                <select value={followupKind} onChange={(e) => setFollowupKind(e.target.value)}>
                  <option value="reminder">Reminder</option>
                  <option value="second_notice">Second notice</option>
                  <option value="final_notice">Final notice</option>
                  <option value="dispute_notice">Dispute notice</option>
                </select>
              </label>{' '}
              <label>
                Scheduled for{' '}
                <input
                  type="date"
                  value={followupDate}
                  onChange={(e) => setFollowupDate(e.target.value)}
                />
              </label>{' '}
              <button type="button" onClick={() => void prepareFollowup()}>
                Prepare follow-up
              </button>
              <p>
                A follow-up is a draft until a human approves it in the approval center. Email is
                logged, never sent, until a mail provider is wired.
              </p>
            </>
          ) : (
            <p>Follow-ups can be prepared once the invoice is sent.</p>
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
