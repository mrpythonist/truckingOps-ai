// Shared types and constants for TruckingOps AI.
// The API and the web app import from this package. Business rules live
// in the API; this package holds only shapes both sides agree on.

export type RoleName = 'Owner' | 'Dispatcher' | 'Office/AR Clerk' | 'Safety' | 'Platform Admin';

export type OrganizationStatus = 'active' | 'suspended' | 'cancelled';
export type UserStatus = 'active' | 'invited' | 'suspended';

export type LoadStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'dispatched'
  | 'picked_up'
  | 'in_transit'
  | 'delivered'
  | 'invoiced'
  | 'paid'
  | 'cancelled'
  | 'exception';

export type InvoiceStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'submitted'
  | 'sent'
  | 'due'
  | 'overdue'
  | 'paid'
  | 'disputed'
  | 'void';

export type ApprovalStatus = 'pending' | 'approved' | 'edited' | 'rejected';

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'INTEGRATION_ERROR';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: Array<{ field: string; issue: string }>;
    request_id: string;
  };
}

export interface Pagination {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: Pagination;
}

/** Money is always integer minor units (cents) plus a currency code. */
export interface Money {
  amount_cents: number;
  currency: string;
}

/** Rate arithmetic: line haul + fuel surcharge + accessorials must equal total. */
export function rateTotalCents(
  lineHaulCents: number,
  fuelSurchargeCents: number,
  accessorialCents: number,
): number {
  return lineHaulCents + fuelSurchargeCents + accessorialCents;
}

export function rateTotalMatches(
  lineHaulCents: number,
  fuelSurchargeCents: number,
  accessorialCents: number,
  totalCents: number,
): boolean {
  return rateTotalCents(lineHaulCents, fuelSurchargeCents, accessorialCents) === totalCents;
}

/** Invoice due date = issue date + payment terms (days). */
export function dueDateFromTerms(issueDate: Date, paymentTermsDays: number): Date {
  const due = new Date(issueDate);
  due.setUTCDate(due.getUTCDate() + paymentTermsDays);
  return due;
}

/** Invoice aging bucket for a due date relative to a reference date. */
export function agingBucket(
  dueDate: Date,
  referenceDate: Date,
): 'current' | '0-30' | '31-45' | '46-60' | '60+' {
  const msPerDay = 24 * 60 * 60 * 1000;
  const daysOverdue = Math.floor((referenceDate.getTime() - dueDate.getTime()) / msPerDay);
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return '0-30';
  if (daysOverdue <= 45) return '31-45';
  if (daysOverdue <= 60) return '46-60';
  return '60+';
}
