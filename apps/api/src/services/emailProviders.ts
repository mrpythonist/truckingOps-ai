import { createHash } from 'node:crypto';
import { fetchWithRetry } from './httpClient';
import { ApiError } from '../errors';
import { buildMinimalPdf } from './pdfUtil';

/**
 * Email provider clients (v0.4.0).
 *
 * One interface for Gmail, Outlook (Microsoft Graph), and a mock provider.
 * The Gmail and Outlook clients make real HTTP calls to the provider APIs
 * (base URLs are env-overridable so tests can point them at a local stub
 * server). No live account is connected in this run: OAuth client IDs are
 * blank in `.env`, and the authorize endpoint refuses honestly until they
 * are configured. The mock provider exists only for development and tests
 * (configuration.mode === 'mock', rejected in production) and returns
 * clearly-labelled synthetic messages.
 */

export interface ProviderAttachment {
  filename: string;
  mime_type: string;
  content_base64: string;
}

export interface ProviderMessage {
  provider_message_id: string;
  thread_id: string | null;
  from_address: string;
  to_addresses: string[];
  subject: string;
  snippet: string;
  body_text: string;
  received_at: string | null;
  attachments: ProviderAttachment[];
}

export interface TokenResult {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  external_account_id?: string;
}

export interface EmailProvider {
  provider: 'gmail' | 'outlook';
  buildAuthorizationUrl(state: string): string;
  exchangeCode(code: string): Promise<TokenResult>;
  refreshAccessToken(refreshToken: string): Promise<TokenResult>;
  listMessages(accessToken: string, maxResults?: number): Promise<ProviderMessage[]>;
  getMessage(accessToken: string, providerMessageId: string): Promise<ProviderMessage>;
}

export function integrationNotConfigured(provider: string): ApiError {
  return new ApiError(
    'INTEGRATION_ERROR',
    503,
    `${provider} OAuth is not configured: set the ${provider === 'gmail' ? 'GOOGLE' : 'MICROSOFT'}_CLIENT_ID and _CLIENT_SECRET environment variables. No live ${provider} account is connected.`,
  );
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

async function postForm(
  url: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `Provider token endpoint failed (${res.status}): ${String(body.error_description ?? body.error ?? 'unknown error')}`,
    );
  }
  return body;
}

function tokenResult(body: Record<string, unknown>, externalAccountId?: string): TokenResult {
  if (typeof body.access_token !== 'string') {
    throw new ApiError('INTEGRATION_ERROR', 502, 'Provider token response had no access_token');
  }
  return {
    access_token: body.access_token,
    refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expires_in: typeof body.expires_in === 'number' ? body.expires_in : undefined,
    scope: typeof body.scope === 'string' ? body.scope : undefined,
    external_account_id: externalAccountId,
  };
}

// ---------------------------------------------------------------- Gmail ---

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export class GmailProvider implements EmailProvider {
  readonly provider = 'gmail' as const;

  private clientId(): string {
    const id = env('GOOGLE_CLIENT_ID');
    if (!id) throw integrationNotConfigured('gmail');
    return id;
  }

  private redirectUri(): string {
    return env('GOOGLE_REDIRECT_URI') ?? 'http://localhost:3001/v1/integrations/gmail/callback';
  }

  private tokenUrl(): string {
    return env('GOOGLE_TOKEN_URL') ?? 'https://oauth2.googleapis.com/token';
  }

  private apiBase(): string {
    return env('GMAIL_API_BASE_URL') ?? 'https://gmail.googleapis.com';
  }

  buildAuthorizationUrl(state: string): string {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', this.clientId());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GMAIL_SCOPE);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<TokenResult> {
    const body = await postForm(this.tokenUrl(), {
      code,
      client_id: this.clientId(),
      client_secret: env('GOOGLE_CLIENT_SECRET') ?? '',
      redirect_uri: this.redirectUri(),
      grant_type: 'authorization_code',
    });
    return tokenResult(body);
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResult> {
    const body = await postForm(this.tokenUrl(), {
      refresh_token: refreshToken,
      client_id: this.clientId(),
      client_secret: env('GOOGLE_CLIENT_SECRET') ?? '',
      grant_type: 'refresh_token',
    });
    return tokenResult(body);
  }

  private async api<T>(accessToken: string, path: string): Promise<T> {
    const res = await fetchWithRetry(`${this.apiBase()}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new ApiError('INTEGRATION_ERROR', 502, `Gmail API failed (${res.status}) on ${path}`);
    }
    return (await res.json()) as T;
  }

  async listMessages(accessToken: string, maxResults = 50): Promise<ProviderMessage[]> {
    const list = await this.api<{ messages?: Array<{ id: string; threadId?: string }> }>(
      accessToken,
      `/gmail/v1/users/me/messages?maxResults=${maxResults}`,
    );
    const out: ProviderMessage[] = [];
    for (const item of list.messages ?? []) {
      out.push(await this.getMessage(accessToken, item.id));
    }
    return out;
  }

  async getMessage(accessToken: string, providerMessageId: string): Promise<ProviderMessage> {
    interface GmailPart {
      filename?: string;
      mimeType?: string;
      body?: { data?: string; attachmentId?: string };
      parts?: GmailPart[];
    }
    interface GmailMessage {
      id: string;
      threadId?: string;
      snippet?: string;
      internalDate?: string;
      payload?: {
        headers?: Array<{ name: string; value: string }>;
        body?: { data?: string };
        parts?: GmailPart[];
      };
    }
    const raw = await this.api<GmailMessage>(
      accessToken,
      `/gmail/v1/users/me/messages/${encodeURIComponent(providerMessageId)}?format=full`,
    );
    const headers: Array<{ name: string; value: string }> = raw.payload?.headers ?? [];
    const find = (name: string): string =>
      headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';
    const parts: GmailPart[] = raw.payload?.parts ?? [];
    let bodyText = '';
    const attachments: ProviderAttachment[] = [];
    const decode = (data: string): string =>
      Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const walk = (part: GmailPart): void => {
      if (part.filename && part.body?.attachmentId) {
        attachments.push({
          filename: part.filename,
          mime_type: part.mimeType ?? 'application/octet-stream',
          content_base64: '',
        });
        return;
      }
      if (part.mimeType === 'text/plain' && part.body?.data) bodyText += decode(part.body.data);
      for (const sub of part.parts ?? []) walk(sub);
    };
    if (raw.payload?.body?.data) bodyText = decode(raw.payload.body.data);
    for (const part of parts) walk(part);
    // Attachment bytes need a second call per attachment; fetch them now.
    for (const att of attachments) {
      const part = parts.find((p) => p.filename === att.filename);
      const data = await this.api<{ data: string }>(
        accessToken,
        `/gmail/v1/users/me/messages/${encodeURIComponent(providerMessageId)}/attachments/${part?.body?.attachmentId}`,
      );
      att.content_base64 = data.data.replace(/-/g, '+').replace(/_/g, '/');
    }
    return {
      provider_message_id: raw.id,
      thread_id: raw.threadId ?? null,
      from_address: find('from'),
      to_addresses: find('to')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      subject: find('subject'),
      snippet: raw.snippet ?? '',
      body_text: bodyText,
      received_at: raw.internalDate ? new Date(Number(raw.internalDate)).toISOString() : null,
      attachments,
    };
  }
}

// -------------------------------------------------------------- Outlook ---

const OUTLOOK_SCOPE = 'https://graph.microsoft.com/Mail.Read offline_access';

export class OutlookProvider implements EmailProvider {
  readonly provider = 'outlook' as const;

  private clientId(): string {
    const id = env('MICROSOFT_CLIENT_ID');
    if (!id) throw integrationNotConfigured('outlook');
    return id;
  }

  private tenant(): string {
    return env('MICROSOFT_TENANT') ?? 'common';
  }

  private redirectUri(): string {
    return (
      env('MICROSOFT_REDIRECT_URI') ?? 'http://localhost:3001/v1/integrations/outlook/callback'
    );
  }

  private tokenUrl(): string {
    return (
      env('MICROSOFT_TOKEN_URL') ??
      `https://login.microsoftonline.com/${this.tenant()}/oauth2/v2.0/token`
    );
  }

  private apiBase(): string {
    return env('GRAPH_API_BASE_URL') ?? 'https://graph.microsoft.com/v1.0';
  }

  buildAuthorizationUrl(state: string): string {
    const url = new URL(`https://login.microsoftonline.com/${this.tenant()}/oauth2/v2.0/authorize`);
    url.searchParams.set('client_id', this.clientId());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', OUTLOOK_SCOPE);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<TokenResult> {
    const body = await postForm(this.tokenUrl(), {
      code,
      client_id: this.clientId(),
      client_secret: env('MICROSOFT_CLIENT_SECRET') ?? '',
      redirect_uri: this.redirectUri(),
      grant_type: 'authorization_code',
      scope: OUTLOOK_SCOPE,
    });
    return tokenResult(body);
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResult> {
    const body = await postForm(this.tokenUrl(), {
      refresh_token: refreshToken,
      client_id: this.clientId(),
      client_secret: env('MICROSOFT_CLIENT_SECRET') ?? '',
      grant_type: 'refresh_token',
      scope: OUTLOOK_SCOPE,
    });
    return tokenResult(body);
  }

  private async api<T>(accessToken: string, path: string): Promise<T> {
    const res = await fetchWithRetry(`${this.apiBase()}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new ApiError(
        'INTEGRATION_ERROR',
        502,
        `Microsoft Graph failed (${res.status}) on ${path}`,
      );
    }
    return (await res.json()) as T;
  }

  async listMessages(accessToken: string, maxResults = 50): Promise<ProviderMessage[]> {
    const list = await this.api<{ value?: Array<{ id: string }> }>(
      accessToken,
      `/me/messages?$top=${maxResults}&$orderby=receivedDateTime desc&$select=id`,
    );
    const out: ProviderMessage[] = [];
    for (const item of list.value ?? []) {
      out.push(await this.getMessage(accessToken, item.id));
    }
    return out;
  }

  async getMessage(accessToken: string, providerMessageId: string): Promise<ProviderMessage> {
    interface GraphAttachment {
      name?: string;
      contentType?: string;
      contentBytes?: string;
    }
    interface GraphMessage {
      id: string;
      subject?: string;
      from?: { emailAddress?: { address?: string } };
      toRecipients?: Array<{ emailAddress?: { address?: string } }>;
      body?: { content?: string };
      receivedDateTime?: string;
      hasAttachments?: boolean;
    }
    const raw = await this.api<GraphMessage>(
      accessToken,
      `/me/messages/${encodeURIComponent(providerMessageId)}?$select=id,subject,from,toRecipients,body,receivedDateTime,hasAttachments`,
    );
    let attachments: ProviderAttachment[] = [];
    if (raw.hasAttachments) {
      const list = await this.api<{ value?: GraphAttachment[] }>(
        accessToken,
        `/me/messages/${encodeURIComponent(providerMessageId)}/attachments?$select=name,contentType,contentBytes,size`,
      );
      attachments = (list.value ?? []).map((a) => ({
        filename: a.name ?? 'attachment',
        mime_type: a.contentType ?? 'application/octet-stream',
        content_base64: typeof a.contentBytes === 'string' ? a.contentBytes : '',
      }));
    }
    return {
      provider_message_id: raw.id,
      thread_id: null,
      from_address: raw.from?.emailAddress?.address ?? '',
      to_addresses: (raw.toRecipients ?? []).map((r) => r.emailAddress?.address ?? ''),
      subject: raw.subject ?? '',
      snippet: '',
      body_text: raw.body?.content ?? '',
      received_at: raw.receivedDateTime ?? null,
      attachments,
    };
  }
}

// ----------------------------------------------------------------- Mock ---

/**
 * Synthetic fixture messages for development and tests only. Every message
 * is labelled synthetic; nothing here is a real customer email. The rate
 * confirmation text matches the v0.4.1 extractor fixtures so the pipeline
 * can be exercised end to end without a live mailbox.
 */
export const MOCK_RATE_CON_TEXT = [
  'ACME FREIGHT BROKERS LLC — RATE CONFIRMATION (SYNTHETIC TEST FIXTURE)',
  'Load Number: RC-12345',
  'Broker: ACME Freight Brokers LLC',
  'Pickup: Dallas, TX on 2026-12-10 at 08:00',
  'Delivery: Atlanta, GA on 2026-12-12 at 14:00',
  'Rate: $2,450.00 line haul, $150.00 fuel surcharge, total $2,600.00',
  'Commodity: Paper products',
  'Weight: 42000 lbs',
  'Pieces: 22',
  'Equipment: Dry Van 53ft',
  'Special instructions: Driver must call 1 hour before delivery.',
  'Payment terms: Net 30',
].join('\n');

export function mockMessages(): ProviderMessage[] {
  const pdf = buildMinimalPdf(MOCK_RATE_CON_TEXT.split('\n'));
  const rateCon: ProviderMessage = {
    provider_message_id: 'mock-msg-1',
    thread_id: 'mock-thread-1',
    from_address: 'dispatch@acme-broker.example',
    to_addresses: ['ops@carrier.example'],
    subject: 'Rate Confirmation - Load RC-12345',
    snippet: 'Rate confirmation for load RC-12345',
    body_text: MOCK_RATE_CON_TEXT,
    received_at: '2026-12-04T10:00:00.000Z',
    attachments: [
      {
        filename: 'RC-12345.pdf',
        mime_type: 'application/pdf',
        content_base64: pdf.toString('base64'),
      },
    ],
  };
  const pickupUpdate: ProviderMessage = {
    provider_message_id: 'mock-msg-2',
    thread_id: 'mock-thread-2',
    from_address: 'dispatch@acme-broker.example',
    to_addresses: ['ops@carrier.example'],
    subject: 'Pickup update for load RC-12346',
    snippet: 'Driver check-in reminder',
    body_text:
      'Hi team, quick reminder that load RC-12346 picks up tomorrow in Fort Worth, TX. Please confirm the driver has the pickup number.',
    received_at: '2026-12-04T11:00:00.000Z',
    attachments: [],
  };
  // Same content as msg-1 under a different provider id: a duplicate by
  // content hash (e.g. a broker re-sending the same confirmation).
  const duplicate: ProviderMessage = {
    ...rateCon,
    provider_message_id: 'mock-msg-3',
    thread_id: 'mock-thread-3',
    received_at: '2026-12-04T12:00:00.000Z',
  };
  return [rateCon, pickupUpdate, duplicate];
}

export class MockEmailProvider implements EmailProvider {
  readonly provider = 'gmail' as const;

  buildAuthorizationUrl(): string {
    throw new ApiError('INTEGRATION_ERROR', 400, 'The mock provider has no OAuth flow');
  }

  async exchangeCode(): Promise<TokenResult> {
    throw new ApiError('INTEGRATION_ERROR', 400, 'The mock provider has no OAuth flow');
  }

  async refreshAccessToken(): Promise<TokenResult> {
    throw new ApiError('INTEGRATION_ERROR', 400, 'The mock provider has no OAuth flow');
  }

  async listMessages(): Promise<ProviderMessage[]> {
    return mockMessages();
  }

  async getMessage(_accessToken: string, providerMessageId: string): Promise<ProviderMessage> {
    const found = mockMessages().find((m) => m.provider_message_id === providerMessageId);
    if (!found) throw new ApiError('INTEGRATION_ERROR', 404, 'Mock message not found');
    return found;
  }
}

/** SHA-256 over normalized sender + subject + body: duplicate detection. */
export function contentHash(from: string, subject: string, body: string): string {
  const normalized = [from.trim().toLowerCase(), subject.trim(), body.trim()].join('\n');
  return createHash('sha256').update(normalized).digest('hex');
}
