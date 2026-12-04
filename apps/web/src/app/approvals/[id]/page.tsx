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

interface ApprovalDetail {
  id: string;
  subject_type: string;
  subject_id: string;
  requested_by: string;
  payload: unknown;
  payload_version: number;
  status: string;
  decided_by_name: string | null;
  decision: string | null;
  edits: unknown;
  decided_at: string | null;
  created_at: string;
  subject: Record<string, unknown> | null;
  documents: {
    id: string;
    type: string;
    original_filename: string;
    mime_type: string | null;
    size_bytes: number | null;
    malware_scan_status: string;
    created_at: string;
  }[];
}

export default function ApprovalDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const [approval, setApproval] = useState<ApprovalDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [canDecide, setCanDecide] = useState(false);
  const [hasMfa, setHasMfa] = useState(false);
  const [decision, setDecision] = useState('approved');
  const [edits, setEdits] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const me = await apiFetch('/v1/auth/me', token);
      if (me.status === 401) {
        window.location.href = '/login';
        return;
      }
      const meJson = await me.json();
      const perms = meJson.user.permissions as string[];
      setCanDecide(perms.includes('approvals:decide'));
      setHasMfa(Boolean(meJson.user.totp_enabled));
      const res = await apiFetch(`/v1/approvals/${id}`, token);
      if (res.status === 404) {
        setError('Approval not found.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setApproval((await res.json()).data as ApprovalDetail);
    } catch {
      setError('Could not load the approval. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    let parsedEdits: Record<string, unknown> | undefined;
    if (decision === 'edited') {
      try {
        parsedEdits = JSON.parse(edits || '{}') as Record<string, unknown>;
      } catch {
        setMessage('Edits must be valid JSON.');
        return;
      }
    }
    const res = await apiFetch(`/v1/approvals/${id}/decide`, token, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        edits: parsedEdits,
        note: note || undefined,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setMessage(json.error?.message ?? 'Decision failed.');
      return;
    }
    setMessage(
      decision === 'rejected'
        ? 'Rejected. An exception was created for the workflow to handle.'
        : 'Decision recorded.',
    );
    await load();
  }

  async function escalate(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/approvals/${id}/escalate`, token, { method: 'POST' });
    const json = await res.json();
    if (!res.ok) {
      setMessage(json.error?.message ?? 'Escalation failed.');
      return;
    }
    setMessage(`Escalated. ${json.data.notified_owners} owner(s) notified.`);
  }

  if (loading) return <p style={mainStyle}>Loading approval…</p>;
  if (error || !approval)
    return (
      <main style={mainStyle}>
        <PortalNav />
        <p style={{ color: '#a00' }}>{error || 'Approval not found.'}</p>
      </main>
    );

  return (
    <main style={mainStyle}>
      <PortalNav />
      <p>
        <a href="/approvals">← Approval Center</a>
      </p>
      <h1>
        {approval.subject_type} — {approval.status}
      </h1>
      <p>
        Requested by {approval.requested_by} on {new Date(approval.created_at).toLocaleString()}{' '}
        (payload v{approval.payload_version}).
      </p>
      {approval.decided_at && (
        <p>
          Decided by {approval.decided_by_name ?? 'unknown'} on{' '}
          {new Date(approval.decided_at).toLocaleString()}
          {approval.decision ? `: ${approval.decision}` : ''}.
        </p>
      )}

      <h2>Payload</h2>
      <pre style={{ background: '#f4f4f4', padding: '1rem', overflowX: 'auto' }}>
        {JSON.stringify(approval.payload, null, 2)}
      </pre>
      {approval.edits != null && (
        <>
          <h2>Edits applied</h2>
          <pre style={{ background: '#f4f4f4', padding: '1rem', overflowX: 'auto' }}>
            {JSON.stringify(approval.edits, null, 2)}
          </pre>
        </>
      )}

      <h2>Subject</h2>
      {approval.subject ? (
        <pre style={{ background: '#f4f4f4', padding: '1rem', overflowX: 'auto' }}>
          {JSON.stringify(approval.subject, null, 2)}
        </pre>
      ) : (
        <p>The subject record is no longer available.</p>
      )}

      <h2>Supporting documents</h2>
      {approval.documents.length === 0 ? (
        <p>
          No supporting documents attached. Document previews arrive in Phase 4; this list shows
          metadata only.
        </p>
      ) : (
        <ul>
          {approval.documents.map((doc) => (
            <li key={doc.id}>
              {doc.original_filename} ({doc.type}) — scan: {doc.malware_scan_status}
            </li>
          ))}
        </ul>
      )}

      {approval.status === 'pending' && (
        <>
          <h2>Decide</h2>
          {canDecide ? (
            hasMfa ? (
              <>
                <p>
                  <label>
                    Decision:{' '}
                    <select value={decision} onChange={(e) => setDecision(e.target.value)}>
                      <option value="approved">Approve</option>
                      <option value="edited">Approve with edits</option>
                      <option value="rejected">Reject</option>
                    </select>
                  </label>
                </p>
                {decision === 'edited' && (
                  <p>
                    <label>
                      Edits (JSON):{' '}
                      <textarea
                        value={edits}
                        onChange={(e) => setEdits(e.target.value)}
                        rows={4}
                        cols={60}
                        placeholder='{"total_rate_cents": 152000}'
                      />
                    </label>
                  </p>
                )}
                <p>
                  <label>
                    Note:{' '}
                    <input
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      size={60}
                      placeholder="Why this decision (optional)"
                    />
                  </label>
                </p>
                <p>
                  <button type="button" onClick={() => void decide()}>
                    Record decision
                  </button>{' '}
                  <button type="button" onClick={() => void escalate()}>
                    Escalate
                  </button>
                </p>
                <p>
                  Rejecting creates an exception for the workflow to handle. Escalating notifies the
                  organization owners.
                </p>
              </>
            ) : (
              <p>
                Deciding approvals requires MFA. Enable MFA in <a href="/settings">Settings</a>{' '}
                first.
              </p>
            )
          ) : (
            <p>You do not have permission to decide approvals.</p>
          )}
        </>
      )}
      {message && <p>{message}</p>}
    </main>
  );
}
