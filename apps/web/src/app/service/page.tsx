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

interface ServiceConfig {
  supervision_queue: string;
  sla_response_hours: number;
  sla_resolution_hours: number;
  escalation_contact_email: string | null;
  notes: string | null;
}

interface Assignment {
  id: string;
  subject_type: string;
  subject_id: string;
  queue: string;
  assigned_to_email: string | null;
  status: string;
  created_at: string;
}

interface SlaEvent {
  id: string;
  subject_type: string;
  kind: string;
  target_at: string;
  breached_at: string | null;
  status: string;
}

interface Ticket {
  id: string;
  subject: string;
  status: string;
  priority: string;
  category: string | null;
  messages: number;
  created_at: string;
}

export default function ServicePage() {
  const [config, setConfig] = useState<ServiceConfig | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [slaEvents, setSlaEvents] = useState<SlaEvent[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const [cRes, aRes, sRes, tRes] = await Promise.all([
        apiFetch('/v1/service/config', token),
        apiFetch('/v1/service/assignments', token),
        apiFetch('/v1/service/sla-events', token),
        apiFetch('/v1/service/support-history', token),
      ]);
      if (!cRes.ok || !aRes.ok || !sRes.ok || !tRes.ok) throw new Error('Request failed');
      setConfig((await cRes.json()).data as ServiceConfig);
      setAssignments((await aRes.json()).data as Assignment[]);
      setSlaEvents((await sRes.json()).data as SlaEvent[]);
      setTickets((await tRes.json()).data as Ticket[]);
    } catch {
      setError('Could not load service data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <main style={mainStyle}>
        <p>Loading service data…</p>
      </main>
    );
  }

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Managed service</h1>
        <p>
          Your managed-service configuration, the human supervision queue working your exceptions
          and tickets, and the service levels the operations team works to. Configuration changes
          are made by the TruckingOps operations team.
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {config ? (
          <section>
            <h2>Service configuration</h2>
            <ul>
              <li>Supervision queue: {config.supervision_queue}</li>
              <li>Response target: {config.sla_response_hours} hours</li>
              <li>Resolution target: {config.sla_resolution_hours} hours</li>
              {config.escalation_contact_email ? (
                <li>Escalation contact: {config.escalation_contact_email}</li>
              ) : null}
              {config.notes ? <li>Notes: {config.notes}</li> : null}
            </ul>
          </section>
        ) : null}
        <section>
          <h2>Supervision assignments</h2>
          {assignments.length === 0 ? (
            <p>No open supervision work.</p>
          ) : (
            <ul>
              {assignments.map((a) => (
                <li key={a.id}>
                  {a.subject_type} — {a.status} — {a.queue} queue
                  {a.assigned_to_email ? ` — assigned to ${a.assigned_to_email}` : ' — unassigned'}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2>Service levels</h2>
          {slaEvents.length === 0 ? (
            <p>No SLA events recorded.</p>
          ) : (
            <ul>
              {slaEvents.map((e) => (
                <li key={e.id}>
                  {e.subject_type} {e.kind} — {e.status} (target{' '}
                  {new Date(e.target_at).toLocaleString()})
                  {e.breached_at ? ` — breached ${new Date(e.breached_at).toLocaleString()}` : ''}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2>Support history</h2>
          {tickets.length === 0 ? (
            <p>No support tickets yet.</p>
          ) : (
            <ul>
              {tickets.map((t) => (
                <li key={t.id}>
                  {t.subject} — {t.status} — {t.priority}
                  {t.category ? ` — ${t.category}` : ''} — {t.messages} message(s)
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}
