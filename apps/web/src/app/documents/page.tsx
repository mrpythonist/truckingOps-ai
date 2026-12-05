'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL, apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface DocumentRow {
  id: string;
  type: string;
  original_filename: string;
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string;
  malware_scan_status: string;
  current_version: number;
  load_id: string | null;
  created_at: string;
}

const TYPES = [
  '',
  'rate_confirmation',
  'bol',
  'pod',
  'invoice',
  'lumper_receipt',
  'scale_ticket',
  'detention_approval',
  'other',
];

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export default function DocumentsPage() {
  const [rows, setRows] = useState<DocumentRow[]>([]);
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploadMessage, setUploadMessage] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const params = new URLSearchParams();
      if (typeFilter) params.set('type', typeFilter);
      if (search) params.set('search', search);
      const res = await apiFetch(`/v1/documents?${params.toString()}`, token);
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as DocumentRow[]);
    } catch {
      setError('Could not load documents. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [typeFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onUpload(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    const file = fileRef.current?.files?.[0];
    if (!token || !file) return;
    setUploadMessage('');
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch(`${API_URL}/v1/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const body = (await res.json()) as {
        data?: { duplicate?: boolean; quarantined?: boolean; malware_scan_status?: string };
        error?: { message?: string };
      };
      if (res.status === 422 && body.data?.quarantined) {
        setUploadMessage(
          'Upload quarantined: the file failed the malware scan and will not be processed.',
        );
      } else if (!res.ok) {
        setUploadMessage(body.error?.message ?? 'Upload failed.');
      } else if (body.data?.duplicate) {
        setUploadMessage('That file is already stored (same contents). Showing the existing copy.');
      } else if (body.data?.malware_scan_status === 'pending') {
        setUploadMessage(
          'Uploaded, but no malware scanner is configured, so the file is quarantined until a scan verdict exists.',
        );
      } else {
        setUploadMessage('Uploaded and scanned clean.');
      }
      if (fileRef.current) fileRef.current.value = '';
      await load();
    } catch {
      setUploadMessage('Upload failed. The API may be down.');
    }
  }

  if (loading) return <p style={mainStyle}>Loading documents…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Documents</h1>
      <p>
        Every file is validated, deduplicated, and malware-scanned before it can be processed. Files
        without a clean scan verdict stay quarantined and cannot be previewed, classified, or
        matched.
      </p>
      {error && <p style={{ color: '#b91c1c' }}>{error}</p>}
      <p>
        <label>
          Upload: <input type="file" ref={fileRef} accept=".pdf,.txt,.png,.jpg,.jpeg,.tiff,.bmp" />
        </label>{' '}
        <button type="button" onClick={() => void onUpload()}>
          Upload
        </button>{' '}
        {uploadMessage && <span>{uploadMessage}</span>}
      </p>
      <p>
        <label>
          Type:{' '}
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t === '' ? 'All' : t}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Search:{' '}
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="filename"
          />
        </label>
      </p>
      {rows.length === 0 ? (
        <p>No documents yet. Upload a rate confirmation, BOL, POD, invoice, or lumper receipt.</p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>File</th>
              <th style={{ textAlign: 'left' }}>Type</th>
              <th style={{ textAlign: 'left' }}>Size</th>
              <th style={{ textAlign: 'left' }}>Scan</th>
              <th style={{ textAlign: 'left' }}>Version</th>
              <th style={{ textAlign: 'left' }}>Uploaded</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <a href={`/documents/${row.id}`}>{row.original_filename}</a>
                </td>
                <td>{row.type}</td>
                <td>{formatBytes(row.size_bytes)}</td>
                <td>{row.malware_scan_status}</td>
                <td>v{row.current_version}</td>
                <td>{new Date(row.created_at).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
