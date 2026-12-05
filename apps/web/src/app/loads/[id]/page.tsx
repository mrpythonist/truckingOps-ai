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

interface StopRow {
  id: string;
  stop_type: string;
  sequence: number;
  name: string | null;
  address: { city?: string; state?: string };
  appointment_at: string | null;
  notes: string | null;
}

interface LoadDetail {
  id: string;
  load_number: string | null;
  status: string;
  broker_name: string | null;
  driver_name: string | null;
  truck_unit_number: string | null;
  equipment_type: string | null;
  commodity: string | null;
  weight_lbs: number | null;
  pieces: number | null;
  pickup_date: string | null;
  delivery_date: string | null;
  line_haul_cents: number | null;
  fuel_surcharge_cents: number | null;
  accessorial_cents: number | null;
  total_rate_cents: number | null;
  currency: string;
  payment_terms_days: number | null;
  source_document_id: string | null;
  extraction_confidence: Record<string, number> | null;
  stops: StopRow[];
  rate_confirmation: { rate_con_number: string | null; version: number } | null;
  documents: Array<{ id: string; original_filename: string; type: string }>;
}

interface AuditEntry {
  id: string;
  action: string;
  actor_type: string;
  created_at: string;
  details: Record<string, unknown> | null;
}

function money(cents: number | null): string {
  if (cents === null || cents === undefined) return '—';
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

const NEXT_STATUS: Record<string, string[]> = {
  draft: ['pending_approval'],
  approved: ['dispatched'],
  dispatched: ['picked_up'],
  picked_up: ['in_transit'],
  in_transit: ['delivered'],
  delivered: ['invoiced'],
  invoiced: ['paid'],
  exception: ['draft'],
};

export default function LoadDetailPage() {
  const params = useParams();
  const id = typeof params.id === 'string' ? params.id : '';
  const [load, setLoad] = useState<LoadDetail | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [collection, setCollection] = useState<{
    tasks: Array<{
      id: string;
      document_type: string;
      assignee_label: string;
      status: string;
      message_status: string;
      due_at: string;
    }>;
    counts: { total: number; open: number; completed: number };
  } | null>(null);
  const [paperwork, setPaperwork] = useState<{
    items: Array<{ type: string; required: boolean; satisfied: boolean; document_ids: string[] }>;
    discrepancies: Array<{ id: string; type: string; severity: string; status: string }>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/loads/${id}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (res.status === 404) {
        setError('Load not found.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setLoad((await res.json()).data as LoadDetail);
      const activity = await apiFetch(`/v1/loads/${id}/activity`, token);
      if (activity.ok) {
        setAudit((await activity.json()).data.audit as AuditEntry[]);
      }
      const coll = await apiFetch(`/v1/loads/${id}/collection`, token);
      if (coll.ok) {
        setCollection(
          (await coll.json()).data as {
            tasks: Array<{
              id: string;
              document_type: string;
              assignee_label: string;
              status: string;
              message_status: string;
              due_at: string;
            }>;
            counts: { total: number; open: number; completed: number };
          },
        );
      }
      const pw = await apiFetch(`/v1/loads/${id}/paperwork`, token);
      if (pw.ok) {
        setPaperwork(
          (await pw.json()).data as {
            items: Array<{
              type: string;
              required: boolean;
              satisfied: boolean;
              document_ids: string[];
            }>;
            discrepancies: Array<{ id: string; type: string; severity: string; status: string }>;
          },
        );
      }
    } catch {
      setError('Could not load this load. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function changeStatus(next: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/loads/${id}/status`, token, {
      method: 'POST',
      body: JSON.stringify({ status: next }),
    });
    if (res.ok) {
      setNotice(`Status changed to ${next}.`);
      await loadData();
    } else {
      setNotice('Status change failed. Approving a pending load happens in the Approval Center.');
    }
  }

  if (loading) return <p style={mainStyle}>Loading load…</p>;
  if (error || !load) return <p style={mainStyle}>{error || 'Load not found.'}</p>;

  const uncertain = load.extraction_confidence
    ? Object.entries(load.extraction_confidence).filter(([, v]) => v < 0.8)
    : [];

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Load {load.load_number ?? '(no number)'}</h1>
      <p>
        Status: <strong>{load.status}</strong>
        {load.rate_confirmation
          ? ` — rate confirmation ${load.rate_confirmation.rate_con_number ?? ''} (v${load.rate_confirmation.version})`
          : ''}
      </p>
      {notice && <p>{notice}</p>}
      <p>
        <a href="/loads">Back to loads</a> · <a href="/approvals">Approval Center</a>
      </p>
      <h2>Details</h2>
      <table style={{ borderCollapse: 'collapse' }}>
        <tbody>
          <tr>
            <td>Broker</td>
            <td>{load.broker_name ?? '—'}</td>
          </tr>
          <tr>
            <td>Driver</td>
            <td>{load.driver_name ?? '—'}</td>
          </tr>
          <tr>
            <td>Truck</td>
            <td>{load.truck_unit_number ?? '—'}</td>
          </tr>
          <tr>
            <td>Equipment</td>
            <td>{load.equipment_type ?? '—'}</td>
          </tr>
          <tr>
            <td>Commodity</td>
            <td>{load.commodity ?? '—'}</td>
          </tr>
          <tr>
            <td>Weight</td>
            <td>{load.weight_lbs ? `${load.weight_lbs.toLocaleString()} lbs` : '—'}</td>
          </tr>
          <tr>
            <td>Pieces</td>
            <td>{load.pieces ?? '—'}</td>
          </tr>
          <tr>
            <td>Line haul</td>
            <td>{money(load.line_haul_cents)}</td>
          </tr>
          <tr>
            <td>Fuel surcharge</td>
            <td>{money(load.fuel_surcharge_cents)}</td>
          </tr>
          <tr>
            <td>Accessorial</td>
            <td>{money(load.accessorial_cents)}</td>
          </tr>
          <tr>
            <td>Total rate</td>
            <td>
              {money(load.total_rate_cents)} {load.currency}
            </td>
          </tr>
          <tr>
            <td>Payment terms</td>
            <td>{load.payment_terms_days != null ? `Net ${load.payment_terms_days}` : '—'}</td>
          </tr>
        </tbody>
      </table>
      {uncertain.length > 0 && (
        <p style={{ color: '#92400e' }}>
          Uncertain extracted fields (confidence below 0.8):{' '}
          {uncertain.map(([field, value]) => `${field} (${value})`).join(', ')}. Confirm them before
          this load is approved.
        </p>
      )}
      <h2>Stops</h2>
      {load.stops.length === 0 ? (
        <p>No stops recorded.</p>
      ) : (
        <ul>
          {load.stops.map((stop) => (
            <li key={stop.id}>
              {stop.stop_type} #{stop.sequence}: {stop.address.city ?? ''},{' '}
              {stop.address.state ?? ''}
              {stop.appointment_at ? ` — ${new Date(stop.appointment_at).toLocaleString()}` : ''}
              {stop.notes ? ` — ${stop.notes}` : ''}
            </li>
          ))}
        </ul>
      )}
      <h2>Documents</h2>
      {load.documents.length === 0 ? (
        <p>No documents attached.</p>
      ) : (
        <ul>
          {load.documents.map((doc) => (
            <li key={doc.id}>
              {doc.original_filename} ({doc.type})
              {doc.id === load.source_document_id ? ' — source document for this load' : ''}
            </li>
          ))}
        </ul>
      )}
      <h2>Paperwork</h2>
      {paperwork ? (
        <>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Document</th>
                <th style={{ textAlign: 'left' }}>Required</th>
                <th style={{ textAlign: 'left' }}>Present</th>
              </tr>
            </thead>
            <tbody>
              {paperwork.items.map((item) => (
                <tr key={item.type}>
                  <td>{item.type}</td>
                  <td>{item.required ? 'Yes' : 'No'}</td>
                  <td>
                    {item.satisfied
                      ? `Yes (${item.document_ids.length} file${item.document_ids.length === 1 ? '' : 's'})`
                      : 'Missing'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {paperwork.discrepancies.length > 0 && (
            <>
              <h3>Open discrepancies</h3>
              <ul>
                {paperwork.discrepancies.map((d) => (
                  <li key={d.id}>
                    {d.type} ({d.severity})
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p>Paperwork could not be loaded.</p>
      )}
      <h2>Collection</h2>
      {collection ? (
        <>
          <p>
            {collection.counts.completed} of {collection.counts.total} tasks done (
            {collection.counts.open} open).
          </p>
          {collection.tasks.length === 0 ? (
            <p>No collection tasks. Generate them when paperwork is missing.</p>
          ) : (
            <ul>
              {collection.tasks.map((t) => (
                <li key={t.id}>
                  {t.document_type} — {t.assignee_label} — {t.status} (message {t.message_status},
                  due {new Date(t.due_at).toLocaleDateString()})
                </li>
              ))}
            </ul>
          )}
          <p>
            <button
              type="button"
              onClick={async () => {
                const token = sessionStorage.getItem('truckingops_access_token');
                if (!token) return;
                await apiFetch('/v1/collection-tasks/generate', token, {
                  method: 'POST',
                  body: JSON.stringify({ load_id: id }),
                });
                await loadData();
              }}
            >
              Generate collection tasks
            </button>
          </p>
        </>
      ) : (
        <p>Collection tasks could not be loaded.</p>
      )}
      <h2>Status</h2>
      <p>
        {(NEXT_STATUS[load.status] ?? []).map((next) => (
          <span key={next}>
            <button type="button" onClick={() => void changeStatus(next)}>
              Move to {next}
            </button>{' '}
          </span>
        ))}
        {load.status === 'pending_approval' && (
          <span>Approval happens in the Approval Center (MFA required), not here.</span>
        )}
        {load.status === 'draft' && (
          <span>Send a draft to approval from here, or cancel it below.</span>
        )}
      </p>
      <h2>History</h2>
      {audit.length === 0 ? (
        <p>No history recorded.</p>
      ) : (
        <ul>
          {audit.map((entry) => (
            <li key={entry.id}>
              {new Date(entry.created_at).toLocaleString()} — {entry.action} ({entry.actor_type})
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
