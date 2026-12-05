'use client';

import { use, useCallback, useEffect, useState } from 'react';
import { API_URL, apiFetch } from '../../../lib/api';
import { PortalNav } from '../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface DocumentDetail {
  id: string;
  type: string;
  original_filename: string;
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string;
  source: string;
  malware_scan_status: string;
  current_version: number;
  load_id: string | null;
  retain_until: string | null;
  created_at: string;
}

interface DocumentVersion {
  version: number;
  storage_key: string;
  sha256: string;
  size_bytes: number | null;
  mime_type: string | null;
  supersede_reason: string | null;
  created_at: string;
}

interface Classification {
  type: string;
  confidence: number;
  method: string;
  signals: Array<{ label: string; matched: boolean; weight: number }>;
  scores: Record<string, number>;
  previous_type: string | null;
  created_at: string;
}

interface Match {
  id: string;
  load_id: string;
  match_method: string;
  confidence: number;
  created_at: string;
}

interface Discrepancy {
  id: string;
  type: string;
  severity: string;
  status: string;
  details: Record<string, unknown>;
  created_at: string;
}

interface Extraction {
  id: string;
  status: 'pending' | 'validated' | 'needs_review' | 'rejected';
  extracted_data: {
    fields: Record<string, string | number | boolean | null>;
    field_confidence: Record<string, number>;
    overall_confidence: number;
    suspicious_content: boolean;
    suspicious_matches: string[];
    page_count: number;
  };
  created_at: string;
}

const CORRECTABLE_TYPES = [
  'rate_confirmation',
  'bol',
  'pod',
  'invoice',
  'lumper_receipt',
  'scale_ticket',
  'detention_approval',
  'other',
];

export default function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [classification, setClassification] = useState<Classification | null>(null);
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [match, setMatch] = useState<Match | null>(null);
  const [discrepancies, setDiscrepancies] = useState<Discrepancy[]>([]);
  const [correctType, setCorrectType] = useState('bol');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const res = await apiFetch(`/v1/documents/${id}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (res.status === 404) {
        setError('Document not found.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setDoc((await res.json()).data as DocumentDetail);
      const vres = await apiFetch(`/v1/documents/${id}/versions`, token);
      if (vres.ok) setVersions((await vres.json()).data as DocumentVersion[]);
      const cres = await apiFetch(`/v1/documents/${id}/classification`, token);
      if (cres.ok) setClassification((await cres.json()).data as Classification | null);
      const eres = await apiFetch(`/v1/documents/${id}/extraction`, token);
      if (eres.ok) setExtraction((await eres.json()).data as Extraction | null);
      const mres = await apiFetch(`/v1/documents/${id}/matches`, token);
      if (mres.ok) {
        const rows = (await mres.json()).data as Match[];
        setMatch(rows[0] ?? null);
      }
      const dres = await apiFetch(`/v1/discrepancies?document_id=${id}&status=open`, token);
      if (dres.ok) setDiscrepancies((await dres.json()).data as Discrepancy[]);
    } catch {
      setError('Could not load the document. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openBytes(kind: 'preview' | 'download'): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token || !doc) return;
    setMessage('');
    try {
      const res = await fetch(`${API_URL}/v1/documents/${id}/${kind}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 409) {
        setMessage('This file is quarantined (no clean malware scan) and cannot be opened yet.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
    } catch {
      setMessage('Could not open the file. The API may be down.');
    }
  }

  async function classify(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    try {
      const res = await apiFetch(`/v1/documents/${id}/classify`, token, { method: 'POST' });
      if (res.status === 409) {
        setMessage(
          'This file is quarantined (no clean malware scan) and cannot be classified yet.',
        );
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setMessage('Classification failed. The API may be down.');
    }
  }

  async function extract(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    try {
      const res = await apiFetch(`/v1/documents/${id}/extract`, token, { method: 'POST' });
      if (res.status === 409) {
        setMessage(
          'This document needs a known type before it can be extracted. Classify it or correct the type first.',
        );
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setMessage('Extraction failed. The API may be down.');
    }
  }

  async function matchDocument(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    try {
      const res = await apiFetch(`/v1/documents/${id}/match`, token, { method: 'POST' });
      if (res.status === 409) {
        setMessage('Extract the document before matching it to a load.');
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setMessage('Matching failed. The API may be down.');
    }
  }

  async function correct(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setMessage('');
    try {
      const res = await apiFetch(`/v1/documents/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ type: correctType }),
      });
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setMessage('Correction failed. The API may be down.');
    }
  }

  if (loading) return <p style={mainStyle}>Loading document…</p>;
  if (error) {
    return (
      <main style={mainStyle}>
        <PortalNav />
        <p style={{ color: '#b91c1c' }}>{error}</p>
        <p>
          <a href="/documents">Back to documents</a>
        </p>
      </main>
    );
  }
  if (!doc) return null;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>{doc.original_filename}</h1>
      <p>
        <a href="/documents">Back to documents</a>
      </p>
      {message && <p style={{ color: '#b91c1c' }}>{message}</p>}
      <dl>
        <dt>Type</dt>
        <dd>{doc.type}</dd>
        <dt>Malware scan</dt>
        <dd>{doc.malware_scan_status}</dd>
        <dt>Size</dt>
        <dd>{doc.size_bytes === null ? '—' : `${doc.size_bytes} bytes`}</dd>
        <dt>SHA-256</dt>
        <dd style={{ wordBreak: 'break-all' }}>{doc.sha256}</dd>
        <dt>Source</dt>
        <dd>{doc.source}</dd>
        <dt>Current version</dt>
        <dd>v{doc.current_version}</dd>
        <dt>Retain until</dt>
        <dd>{doc.retain_until ? new Date(doc.retain_until).toLocaleDateString() : 'No policy'}</dd>
        <dt>Uploaded</dt>
        <dd>{new Date(doc.created_at).toLocaleString()}</dd>
      </dl>
      <p>
        <button type="button" onClick={() => void openBytes('preview')}>
          Preview
        </button>{' '}
        <button type="button" onClick={() => void openBytes('download')}>
          Download
        </button>
      </p>
      <h2>Classification</h2>
      {classification ? (
        <dl>
          <dt>Type</dt>
          <dd>{classification.type}</dd>
          <dt>Confidence</dt>
          <dd>
            {(classification.confidence * 100).toFixed(1)}% (fraction of that type&apos;s signals
            found in the text)
          </dd>
          <dt>Method</dt>
          <dd>{classification.method}</dd>
          <dt>Signals matched</dt>
          <dd>{classification.signals.map((s) => s.label).join(', ') || '—'}</dd>
        </dl>
      ) : (
        <p>Not classified yet.</p>
      )}
      <p>
        <button type="button" onClick={() => void classify()}>
          Classify
        </button>{' '}
        <label>
          Correct type:{' '}
          <select value={correctType} onChange={(e) => setCorrectType(e.target.value)}>
            {CORRECTABLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>{' '}
        <button type="button" onClick={() => void correct()}>
          Save correction
        </button>
      </p>
      <h2>Extraction</h2>
      {extraction ? (
        <>
          <dl>
            <dt>Status</dt>
            <dd>
              {extraction.status}
              {extraction.status === 'needs_review' &&
                ' — a human should check the fields below before they are used.'}
              {extraction.status === 'rejected' &&
                ' — the fields below are not trusted; see the suspicious-content note.'}
            </dd>
            <dt>Overall confidence</dt>
            <dd>{(extraction.extracted_data.overall_confidence * 100).toFixed(1)}%</dd>
            <dt>Pages</dt>
            <dd>{extraction.extracted_data.page_count}</dd>
            {extraction.extracted_data.suspicious_content && (
              <>
                <dt>Suspicious content</dt>
                <dd>
                  Embedded instructions detected (
                  {extraction.extracted_data.suspicious_matches.join(', ')}). They were flagged, not
                  followed.
                </dd>
              </>
            )}
          </dl>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Field</th>
                <th style={{ textAlign: 'left' }}>Value</th>
                <th style={{ textAlign: 'left' }}>Confidence</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(extraction.extracted_data.fields).map(([key, value]) => (
                <tr key={key}>
                  <td>{key}</td>
                  <td>{value === null ? '—' : String(value)}</td>
                  <td>
                    {extraction.extracted_data.field_confidence[key] === undefined
                      ? '—'
                      : `${(extraction.extracted_data.field_confidence[key] * 100).toFixed(0)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>Not extracted yet.</p>
      )}
      <p>
        <button type="button" onClick={() => void extract()}>
          Extract fields
        </button>
      </p>
      <h2>Matching</h2>
      {match ? (
        <dl>
          <dt>Matched load</dt>
          <dd>
            <a href={`/loads/${match.load_id}`}>{match.load_id}</a>
          </dd>
          <dt>Method</dt>
          <dd>
            {match.match_method} (confidence {(match.confidence * 100).toFixed(0)}%)
          </dd>
        </dl>
      ) : (
        <p>Not matched to a load yet.</p>
      )}
      {discrepancies.length > 0 && (
        <>
          <h3>Open discrepancies</h3>
          <ul>
            {discrepancies.map((d) => (
              <li key={d.id}>
                {d.type} ({d.severity}) — {JSON.stringify(d.details)}
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        <button type="button" onClick={() => void matchDocument()}>
          Match to load
        </button>
      </p>
      <h2>Version history</h2>
      {versions.length === 0 ? (
        <p>No versions recorded.</p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Version</th>
              <th style={{ textAlign: 'left' }}>SHA-256</th>
              <th style={{ textAlign: 'left' }}>Reason</th>
              <th style={{ textAlign: 'left' }}>Created</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.version}>
                <td>v{v.version}</td>
                <td style={{ wordBreak: 'break-all' }}>{v.sha256.slice(0, 16)}…</td>
                <td>{v.supersede_reason ?? '—'}</td>
                <td>{new Date(v.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
