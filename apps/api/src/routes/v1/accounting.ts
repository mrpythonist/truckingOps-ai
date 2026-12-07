import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { queryOne } from '../../db';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  buildQboAuthorizationUrl,
  disconnectConnection,
  ensureCustomerMapping,
  getConnection,
  getCustomerMapping,
  getInvoiceSync,
  getSyncRun,
  handleQboCallback,
  listCustomerMappings,
  listSyncRuns,
  serializeConnection,
  serializeInvoiceSync,
  serializeMapping,
  serializeSyncRun,
  syncInvoiceToQbo,
} from '../../services/accountingService';

/**
 * Accounting routes (v0.6.4): QuickBooks Online connection, customer
 * mapping, invoice synchronization and sync history.
 *
 * No live QuickBooks account is connected by these routes alone:
 * authorize refuses honestly (503) until QBO_CLIENT_ID is set, and
 * the adapter is tested against a local stub server. A synced invoice
 * is never pushed twice (see accountingService.syncInvoiceToQbo).
 */

export const accountingRouter = Router();

// --- OAuth callback (exported: app.ts mounts it BEFORE the /v1 router) ---
// Same pattern as the email OAuth callback: unauthenticated, signed
// state token (10 min, JWT_SECRET) is its authentication.

export async function qboCallbackHandler(req: Request, res: Response): Promise<void> {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const realmId = typeof req.query.realmId === 'string' ? req.query.realmId : undefined;
  const result = await handleQboCallback(code, state, realmId);
  res.status(200).json({ data: result });
}

accountingRouter.use(requireAuth, tenantContext, idempotency);

/** GET /v1/accounting/quickbooks — connection status (no tokens, ever). */
accountingRouter.get(
  '/quickbooks',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const connection = await getConnection(req.user!.organization_id);
    if (!connection) throw notFound('QuickBooks connection not found');
    res.status(200).json({ data: serializeConnection(connection) });
  },
);

/** POST /v1/accounting/quickbooks/authorize — Intuit authorization URL. */
accountingRouter.post(
  '/quickbooks/authorize',
  requirePermission('accounting:manage'),
  async (req: Request, res: Response) => {
    const result = buildQboAuthorizationUrl(req.user!.organization_id);
    res.status(200).json({ data: result });
  },
);

/** POST /v1/accounting/quickbooks/disconnect — delete tokens, mark disconnected. */
accountingRouter.post(
  '/quickbooks/disconnect',
  requirePermission('accounting:manage'),
  async (req: Request, res: Response) => {
    await disconnectConnection(req.user!.organization_id);
    res.status(200).json({ data: { disconnected: true, provider: 'quickbooks' } });
  },
);

const mapSchema = z
  .object({
    party_type: z.enum(['customer', 'broker']),
  })
  .strict();

/** POST /v1/accounting/quickbooks/customers/:partyId/map — ensure the QBO customer + mapping. */
accountingRouter.post(
  '/quickbooks/customers/:partyId/map',
  requirePermission('accounting:manage'),
  validateBody(mapSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof mapSchema>;
    const mapping = await ensureCustomerMapping(
      req.user!.organization_id,
      req.user!.id,
      body.party_type,
      req.params.partyId,
    );
    res.status(200).json({ data: serializeMapping(mapping) });
  },
);

/** GET /v1/accounting/quickbooks/customers — stored party mappings. */
accountingRouter.get(
  '/quickbooks/customers',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const mappings = await listCustomerMappings(req.user!.organization_id);
    res.status(200).json({ data: mappings.map(serializeMapping) });
  },
);

/** GET /v1/accounting/quickbooks/customers/:partyType/:partyId — one mapping. */
accountingRouter.get(
  '/quickbooks/customers/:partyType/:partyId',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const partyType = req.params.partyType;
    if (partyType !== 'customer' && partyType !== 'broker') throw notFound('Unknown party type');
    const mapping = await getCustomerMapping(
      req.user!.organization_id,
      partyType,
      req.params.partyId,
    );
    if (!mapping) throw notFound('No QuickBooks mapping for this party');
    res.status(200).json({ data: serializeMapping(mapping) });
  },
);

/**
 * POST /v1/accounting/quickbooks/sync/:invoiceId — push one approved
 * invoice to QuickBooks. Duplicate-safe: a synced invoice returns its
 * existing external id without a second QuickBooks call.
 */
accountingRouter.post(
  '/quickbooks/sync/:invoiceId',
  requirePermission('accounting:manage'),
  async (req: Request, res: Response) => {
    const result = await syncInvoiceToQbo(
      req.user!.organization_id,
      req.user!.id,
      req.params.invoiceId,
    );
    res.status(200).json({ data: result });
  },
);

/** POST /v1/accounting/quickbooks/sync/:invoiceId/retry — re-attempt a failed sync. */
accountingRouter.post(
  '/quickbooks/sync/:invoiceId/retry',
  requirePermission('accounting:manage'),
  async (req: Request, res: Response) => {
    const existing = await getInvoiceSync(req.user!.organization_id, req.params.invoiceId);
    if (!existing) throw notFound('This invoice has never been synced');
    if (existing.status === 'synced') {
      res.status(200).json({
        data: { sync: serializeInvoiceSync(existing), duplicate: true },
      });
      return;
    }
    const result = await syncInvoiceToQbo(
      req.user!.organization_id,
      req.user!.id,
      req.params.invoiceId,
    );
    res.status(200).json({ data: result });
  },
);

/** GET /v1/accounting/quickbooks/sync/:invoiceId — latest sync record for an invoice. */
accountingRouter.get(
  '/quickbooks/sync/:invoiceId',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const sync = await getInvoiceSync(req.user!.organization_id, req.params.invoiceId);
    if (!sync) throw notFound('This invoice has never been synced');
    res.status(200).json({ data: serializeInvoiceSync(sync) });
  },
);

/** GET /v1/accounting/quickbooks/sync-runs — sync history, newest first. */
accountingRouter.get(
  '/quickbooks/sync-runs',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const connection = await getConnection(req.user!.organization_id);
    if (!connection) throw notFound('QuickBooks connection not found');
    const runs = await listSyncRuns(req.user!.organization_id, connection.id);
    res.status(200).json({ data: runs.map(serializeSyncRun) });
  },
);

/** GET /v1/accounting/quickbooks/sync-runs/:id — one sync run. */
accountingRouter.get(
  '/quickbooks/sync-runs/:id',
  requirePermission('accounting:view'),
  async (req: Request, res: Response) => {
    const run = await getSyncRun(req.user!.organization_id, req.params.id);
    if (!run) throw notFound('Sync run not found');
    const invoices = await queryOne<{ ids: string[] }>(
      `SELECT COALESCE(json_agg(invoice_id), '[]') AS ids FROM accounting_invoice_syncs WHERE sync_run_id = $1`,
      [req.params.id],
    );
    res.status(200).json({
      data: { ...serializeSyncRun(run), invoice_ids: invoices?.ids ?? [] },
    });
  },
);
