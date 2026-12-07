import { config } from '../config';
import { fetchWithRetry } from './httpClient';
import { ApiError } from '../errors';

/**
 * QuickBooks Online adapter (v0.6.4).
 *
 * Talks to the Intuit OAuth 2.0 + Accounting APIs. The research behind
 * this adapter (docs/TECHNICAL_RESEARCH.md §1): the Intuit OAuth 2.0
 * guide was read live 2026-12-04 — authorization-code flow, scope
 * `com.intuit.quickbooks.accounting`, access token 60 minutes + rotating
 * refresh token, realmID identifies the company, sandbox vs production
 * keys. What is NOT verified: whether Intuit requires a production-app
 * review or listing step, its timeline, or its fees — confirm on the
 * Intuit developer portal before promising a launch date.
 *
 * No live QuickBooks account is connected by this code alone: with no
 * QBO_CLIENT_ID the authorize path refuses honestly (503), and the
 * base/token URLs are env-overridable so tests can point the adapter at
 * a local stub server. The sandbox API base is the default; production
 * needs QBO_API_BASE_URL pointed at the production endpoint.
 *
 * Assumption, documented: invoice lines reference the standard
 * QuickBooks "Services" item (ItemRef value '1'), which exists in a
 * fresh QuickBooks company. A company without it needs its own item id
 * stored per connection — not built in this version.
 */

export const QBO_SCOPE = 'com.intuit.quickbooks.accounting';
const MINOR_VERSION = 75;

export interface QboTokenResult {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  realm_id?: string;
}

export interface QboCustomer {
  Id: string;
  DisplayName: string;
  PrimaryEmailAddr?: { Address: string };
}

export interface QboInvoiceLine {
  description: string;
  amount_cents: number;
}

export interface QboInvoiceInput {
  customer_ref: string;
  doc_number: string;
  txn_date: string | null;
  due_date: string | null;
  currency: string;
  lines: QboInvoiceLine[];
  private_note: string | null;
}

export interface QboInvoice {
  Id: string;
  DocNumber?: string;
  Balance?: number;
}

export function qboNotConfigured(): ApiError {
  return new ApiError(
    'INTEGRATION_ERROR',
    503,
    'QuickBooks OAuth is not configured: set the QBO_CLIENT_ID and QBO_CLIENT_SECRET environment variables. No live QuickBooks account is connected.',
  );
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function qboErrorMessage(body: Record<string, unknown>, fallback: string): string {
  const fault = body.Fault as { Error?: Array<{ Message?: string; Detail?: string }> } | undefined;
  const first = fault?.Error?.[0];
  if (first?.Message) return `${first.Message}${first.Detail ? `: ${first.Detail}` : ''}`;
  if (typeof body.error_description === 'string') return body.error_description;
  if (typeof body.error === 'string') return body.error;
  return fallback;
}

function clientId(): string | undefined {
  return env('QBO_CLIENT_ID') ?? config.QBO_CLIENT_ID;
}

function clientSecret(): string | undefined {
  return env('QBO_CLIENT_SECRET') ?? config.QBO_CLIENT_SECRET;
}

function tokenUrl(): string {
  return env('QBO_TOKEN_URL') ?? config.QBO_TOKEN_URL;
}

function apiBase(): string {
  return env('QBO_API_BASE_URL') ?? config.QBO_API_BASE_URL;
}

function authUrl(): string {
  return env('QBO_AUTH_URL') ?? config.QBO_AUTH_URL;
}

function redirectUri(): string {
  return env('QBO_REDIRECT_URI') ?? config.QBO_REDIRECT_URI;
}

async function postTokenForm(params: Record<string, string>): Promise<Record<string, unknown>> {
  const id = clientId();
  const secret = clientSecret();
  if (!id || !secret) throw qboNotConfigured();
  const res = await fetchWithRetry(tokenUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `QuickBooks token endpoint failed (${res.status}): ${qboErrorMessage(body, 'unknown error')}`,
    );
  }
  return body;
}

function tokenResult(body: Record<string, unknown>): QboTokenResult {
  if (typeof body.access_token !== 'string') {
    throw new ApiError('INTEGRATION_ERROR', 502, 'QuickBooks token response had no access_token');
  }
  return {
    access_token: body.access_token,
    refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expires_in: typeof body.expires_in === 'number' ? body.expires_in : undefined,
    scope: typeof body.scope === 'string' ? body.scope : undefined,
    realm_id: typeof body.realmId === 'string' ? body.realmId : undefined,
  };
}

export class QboClient {
  private clientId(): string {
    const id = clientId();
    if (!id) throw qboNotConfigured();
    return id;
  }

  private redirectUri(): string {
    return redirectUri();
  }

  buildAuthorizationUrl(state: string): string {
    const url = new URL(authUrl());
    url.searchParams.set('client_id', this.clientId());
    url.searchParams.set('scope', QBO_SCOPE);
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string, realmId?: string): Promise<QboTokenResult> {
    const body = await postTokenForm({
      code,
      redirect_uri: this.redirectUri(),
      grant_type: 'authorization_code',
    });
    const result = tokenResult(body);
    return { ...result, realm_id: result.realm_id ?? realmId };
  }

  async refreshAccessToken(refreshToken: string): Promise<QboTokenResult> {
    const body = await postTokenForm({
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    return tokenResult(body);
  }

  private async api<T>(
    accessToken: string,
    realmId: string,
    path: string,
    init?: Parameters<typeof fetch>[1],
  ): Promise<T> {
    const url = `${apiBase()}/v3/company/${encodeURIComponent(realmId)}${path}`;
    const res = await fetchWithRetry(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(init?.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401) {
      throw new ApiError('INTEGRATION_ERROR', 401, 'QuickBooks access token expired or invalid');
    }
    if (!res.ok) {
      throw new ApiError(
        'INTEGRATION_ERROR',
        502,
        `QuickBooks API failed (${res.status}) on ${path.split('?')[0]}: ${qboErrorMessage(body, 'unknown error')}`,
      );
    }
    return body as T;
  }

  async findCustomerByName(
    accessToken: string,
    realmId: string,
    displayName: string,
  ): Promise<QboCustomer | null> {
    const escaped = displayName.replace(/'/g, "\\'");
    const result = await this.api<{ QueryResponse?: { Customer?: QboCustomer[] } }>(
      accessToken,
      realmId,
      `/query?query=${encodeURIComponent(`select * from Customer where DisplayName = '${escaped}'`)}&minorversion=${MINOR_VERSION}`,
    );
    return result.QueryResponse?.Customer?.[0] ?? null;
  }

  async createCustomer(
    accessToken: string,
    realmId: string,
    input: { display_name: string; email?: string | null },
  ): Promise<QboCustomer> {
    const result = await this.api<{ Customer: QboCustomer }>(
      accessToken,
      realmId,
      `/customer?minorversion=${MINOR_VERSION}`,
      {
        method: 'POST',
        body: JSON.stringify({
          DisplayName: input.display_name,
          ...(input.email ? { PrimaryEmailAddr: { Address: input.email } } : {}),
        }),
      },
    );
    if (!result.Customer?.Id) {
      throw new ApiError('INTEGRATION_ERROR', 502, 'QuickBooks customer create returned no Id');
    }
    return result.Customer;
  }

  async createInvoice(
    accessToken: string,
    realmId: string,
    input: QboInvoiceInput,
  ): Promise<QboInvoice> {
    const result = await this.api<{ Invoice: QboInvoice }>(
      accessToken,
      realmId,
      `/invoice?minorversion=${MINOR_VERSION}`,
      {
        method: 'POST',
        body: JSON.stringify({
          CustomerRef: { value: input.customer_ref },
          DocNumber: input.doc_number,
          ...(input.txn_date ? { TxnDate: input.txn_date } : {}),
          ...(input.due_date ? { DueDate: input.due_date } : {}),
          CurrencyRef: { value: input.currency },
          Line: input.lines.map((line) => ({
            DetailType: 'SalesItemLineDetail',
            Amount: line.amount_cents / 100,
            Description: line.description,
            SalesItemLineDetail: {
              ItemRef: { value: '1', name: 'Services' },
            },
          })),
          ...(input.private_note ? { PrivateNote: input.private_note } : {}),
        }),
      },
    );
    if (!result.Invoice?.Id) {
      throw new ApiError('INTEGRATION_ERROR', 502, 'QuickBooks invoice create returned no Id');
    }
    return result.Invoice;
  }

  async getInvoice(
    accessToken: string,
    realmId: string,
    invoiceId: string,
  ): Promise<QboInvoice | null> {
    const result = await this.api<{ Invoice?: QboInvoice }>(
      accessToken,
      realmId,
      `/invoice/${encodeURIComponent(invoiceId)}?minorversion=${MINOR_VERSION}`,
    );
    return result.Invoice ?? null;
  }
}
