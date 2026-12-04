'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

export interface FieldDef {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'date';
  options?: string[];
  /** Endpoint to load select options from (expects { data: [{id, name}] }). */
  optionsFrom?: string;
  required?: boolean;
}

export interface CrudPageProps {
  title: string;
  endpoint: string;
  singular: string;
  columns: Array<{ key: string; label: string }>;
  fields: FieldDef[];
  managePermission: string;
  emptyText: string;
}

interface ListResponse {
  data: Array<Record<string, unknown>>;
  pagination: { total: number };
}

const inputStyle: React.CSSProperties = {
  border: '1px solid #999',
  borderRadius: 6,
  display: 'block',
  marginTop: '0.25rem',
  padding: '0.5rem',
  width: '100%',
};

function fieldValue(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  if (v === null || v === undefined) return '—';
  return String(v);
}

/** Generic tenant-scoped list + create + edit + delete page. */
export function CrudPage(props: CrudPageProps) {
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [options, setOptions] = useState<Record<string, Array<{ id: string; name: string }>>>({});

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
      setCanManage((meJson.user.permissions as string[]).includes(props.managePermission));
      const res = await apiFetch(props.endpoint, token);
      if (!res.ok) throw new Error('List request failed');
      const json = (await res.json()) as ListResponse;
      setRows(json.data);
      setTotal(json.pagination.total);
    } catch {
      setError('Could not load this page. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [props.endpoint, props.managePermission]);

  useEffect(() => {
    void load();
  }, [load]);

  // Load select options from other endpoints (e.g. fleets for trucks).
  useEffect(() => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    for (const f of props.fields) {
      if (!f.optionsFrom) continue;
      apiFetch(`${f.optionsFrom}?per_page=100`, token)
        .then(async (res) => {
          if (!res.ok) return;
          const json = (await res.json()) as ListResponse;
          setOptions((prev) => ({
            ...prev,
            [f.key]: json.data as Array<{ id: string; name: string }>,
          }));
        })
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitCreate(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const body: Record<string, unknown> = {};
    for (const f of props.fields) {
      const v = form[f.key];
      if (v === undefined || v === '') continue;
      body[f.key] = f.type === 'number' ? Number(v) : v;
    }
    const res = await apiFetch(props.endpoint, token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not create this record.');
      return;
    }
    setForm({});
    setError('');
    await load();
  }

  async function submitEdit(e: React.FormEvent, id: string): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const body: Record<string, unknown> = {};
    for (const f of props.fields) {
      const v = editForm[f.key];
      if (v === undefined) continue;
      body[f.key] = v === '' ? null : f.type === 'number' ? Number(v) : v;
    }
    const res = await apiFetch(`${props.endpoint}/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not save this record.');
      return;
    }
    setEditingId(null);
    setError('');
    await load();
  }

  async function remove(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    if (!window.confirm('Delete this record? It can be restored only by an administrator.')) return;
    const res = await apiFetch(`${props.endpoint}/${id}`, token, { method: 'DELETE' });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not delete this record.');
      return;
    }
    await load();
  }

  function renderField(f: FieldDef, value: string, onChange: (v: string) => void): React.ReactNode {
    if (f.type === 'select' && f.options) {
      return (
        <select style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {f.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    if (f.type === 'select' && f.optionsFrom) {
      const opts = options[f.key] ?? [];
      return (
        <select style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {opts.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        style={inputStyle}
        type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
        value={value}
        required={f.required}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  if (loading) return <p>Loading…</p>;
  if (error && rows.length === 0) return <p>{error}</p>;

  return (
    <div>
      <h1>{props.title}</h1>
      <p>
        {total} record{total === 1 ? '' : 's'}
      </p>
      {rows.length === 0 ? (
        <p>{props.emptyText}</p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              {props.columns.map((c) => (
                <th
                  key={c.key}
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  {c.label}
                </th>
              ))}
              {canManage ? <th style={{ borderBottom: '1px solid #ccc' }} /> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.id)}>
                {props.columns.map((c) => (
                  <td key={c.key} style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    {editingId === String(row.id)
                      ? (() => {
                          const f = props.fields.find((x) => x.key === c.key);
                          return f
                            ? renderField(f, editForm[f.key] ?? '', (v) =>
                                setEditForm((prev) => ({ ...prev, [f.key]: v })),
                              )
                            : fieldValue(row, c.key);
                        })()
                      : fieldValue(row, c.key)}
                  </td>
                ))}
                {canManage ? (
                  <td
                    style={{
                      borderBottom: '1px solid #eee',
                      padding: '0.5rem',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {editingId === String(row.id) ? (
                      <>
                        <button type="button" onClick={(e) => void submitEdit(e, String(row.id))}>
                          Save
                        </button>{' '}
                        <button type="button" onClick={() => setEditingId(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const init: Record<string, string> = {};
                            for (const f of props.fields) {
                              const v = row[f.key];
                              init[f.key] = v === null || v === undefined ? '' : String(v);
                            }
                            setEditForm(init);
                            setEditingId(String(row.id));
                          }}
                        >
                          Edit
                        </button>{' '}
                        <button type="button" onClick={() => void remove(String(row.id))}>
                          Delete
                        </button>
                      </>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
      {canManage ? (
        <section style={{ marginTop: '2rem' }}>
          <h2>Add {props.singular}</h2>
          <form onSubmit={submitCreate}>
            {props.fields.map((f) => (
              <label key={f.key} style={{ display: 'block', marginBottom: '0.75rem' }}>
                {f.label}
                {renderField(f, form[f.key] ?? '', (v) =>
                  setForm((prev) => ({ ...prev, [f.key]: v })),
                )}
              </label>
            ))}
            <button
              type="submit"
              style={{
                background: '#1a56db',
                border: 0,
                borderRadius: 6,
                color: '#fff',
                cursor: 'pointer',
                padding: '0.75rem 1.25rem',
              }}
            >
              Add {props.singular}
            </button>
          </form>
        </section>
      ) : (
        <p>Your role can view these records but not change them.</p>
      )}
    </div>
  );
}
