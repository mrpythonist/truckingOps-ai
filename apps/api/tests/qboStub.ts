import { createServer, type Server } from 'node:http';

/**
 * Shared stub QuickBooks server for tests (v0.6.4+).
 *
 * Implements the slice of the Intuit API the adapter uses: the OAuth
 * token endpoint, customer query/create, invoice create/get. Nothing
 * here touches a live QuickBooks company. Each started stub keeps its
 * own counters and data, so test files stay independent.
 *
 * The adapter reads its URLs from process.env at call time, so set
 * QBO_TOKEN_URL / QBO_API_BASE_URL / QBO_CLIENT_ID / QBO_CLIENT_SECRET
 * after starting the stub (and delete them when done).
 */

export interface QboStub {
  base: string;
  tokenCalls: () => number;
  customerPosts: () => number;
  invoicePosts: () => number;
  setFailNextInvoice: (fail: boolean) => void;
  /** Fail the next N invoice creates (default 1 via setFailNextInvoice). */
  setFailInvoiceCount: (count: number) => void;
  close: () => void;
}

export async function startQboStub(): Promise<QboStub> {
  let tokenCalls = 0;
  let customerPosts = 0;
  let invoicePosts = 0;
  let failInvoiceCount = 0;
  const customers = new Map<string, Record<string, unknown>>();
  const invoices = new Map<string, Record<string, unknown>>();

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && url.pathname === '/oauth2/v1/tokens/bearer') {
      tokenCalls += 1;
      send(200, {
        access_token: `stub-access-token-${tokenCalls}`,
        refresh_token: 'stub-refresh-token',
        expires_in: 3600,
        realmId: '934145000001',
        scope: 'com.intuit.quickbooks.accounting',
      });
      return;
    }
    const company = url.pathname.match(/^\/v3\/company\/([^/]+)\/(.+)$/);
    if (!company) {
      send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
      return;
    }
    const [, , resource] = company;
    if (req.method === 'GET' && resource === 'query') {
      const q = url.searchParams.get('query') ?? '';
      const match = q.match(/DisplayName = '((?:[^']|'')*)'/);
      const name = match?.[1]?.replace(/''/g, "'");
      const found = [...customers.values()].filter((c) => c.DisplayName === name);
      send(200, { QueryResponse: found.length > 0 ? { Customer: found } : {} });
      return;
    }
    if (req.method === 'POST' && resource === 'customer') {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        customerPosts += 1;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const customer = {
          Id: String(customers.size + 1),
          DisplayName: parsed.DisplayName,
          PrimaryEmailAddr: parsed.PrimaryEmailAddr ?? undefined,
        };
        customers.set(customer.Id, customer);
        send(200, { Customer: customer });
      });
      return;
    }
    if (req.method === 'POST' && resource === 'invoice') {
      if (failInvoiceCount > 0) {
        failInvoiceCount -= 1;
        send(500, {
          Fault: { Error: [{ Message: 'Stub QuickBooks failure', code: '500' }] },
        });
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        invoicePosts += 1;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const total = Array.isArray(parsed.Line)
          ? (parsed.Line as Array<{ Amount?: number }>).reduce(
              (sum, line) => sum + (line.Amount ?? 0),
              0,
            )
          : 0;
        const invoice = {
          Id: String(invoices.size + 1),
          DocNumber: parsed.DocNumber,
          Balance: total,
        };
        invoices.set(invoice.Id, invoice);
        send(200, { Invoice: invoice });
      });
      return;
    }
    if (req.method === 'GET' && resource.startsWith('invoice/')) {
      const id = resource.slice('invoice/'.length);
      const found = invoices.get(id);
      if (!found) {
        send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
        return;
      }
      send(200, { Invoice: found });
      return;
    }
    send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    tokenCalls: () => tokenCalls,
    customerPosts: () => customerPosts,
    invoicePosts: () => invoicePosts,
    setFailNextInvoice: (fail: boolean) => {
      failInvoiceCount = fail ? 1 : 0;
    },
    setFailInvoiceCount: (count: number) => {
      failInvoiceCount = count;
    },
    close: () => server.close(),
  };
}

export function setQboTestEnv(base: string): void {
  process.env.QBO_TOKEN_URL = `${base}/oauth2/v1/tokens/bearer`;
  process.env.QBO_API_BASE_URL = base;
  process.env.QBO_CLIENT_ID = 'test-qbo-client-id';
  process.env.QBO_CLIENT_SECRET = 'test-qbo-client-secret';
}

export function clearQboTestEnv(): void {
  delete process.env.QBO_TOKEN_URL;
  delete process.env.QBO_API_BASE_URL;
  delete process.env.QBO_CLIENT_ID;
  delete process.env.QBO_CLIENT_SECRET;
}
