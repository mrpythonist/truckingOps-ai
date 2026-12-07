export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export interface DashboardData {
  loads_by_status: Record<string, number>;
  pending_approvals: number;
  open_exceptions: number;
  open_exceptions_list: Array<{
    id: string;
    type: string;
    severity: string;
    title: string;
    created_at: string;
  }>;
  overdue_invoices: number;
  recent_loads: Array<{
    id: string;
    load_number: string | null;
    status: string;
    total_rate_cents: number | null;
    created_at: string;
  }>;
  recent_activity: Array<{ action: string; subject_type: string | null; created_at: string }>;
}

export async function apiFetch(
  path: string,
  token?: string,
  init?: RequestInit,
): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}
