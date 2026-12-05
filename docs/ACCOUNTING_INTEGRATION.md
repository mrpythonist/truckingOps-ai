# Accounting Integration — QuickBooks Online (v0.6.4)

Objective: push approved invoices into the customer's QuickBooks
Online company, with customer mapping, sync history, error recovery,
and duplicate prevention.

## What exists

- **Adapter** (`apps/api/src/services/qboAdapter.ts`): Intuit OAuth
  2.0 (authorization-code flow, scope
  `com.intuit.quickbooks.accounting`) plus the Accounting API
  (customer query/create, invoice create/get, minor version 75).
  Base, token, and authorization URLs are env-overridable so tests
  point the adapter at a local stub server. The research behind the
  adapter (docs/TECHNICAL_RESEARCH.md §1): the Intuit OAuth 2.0 guide
  was read live 2026-12-04. **Not verified:** whether Intuit requires
  a production-app review or listing step, its timeline, or its fees.
  Confirm on the Intuit developer portal before promising a launch
  date. The API base defaults to the Intuit **sandbox**; production
  needs `QBO_API_BASE_URL` pointed at the production endpoint.
- **Service** (`apps/api/src/services/accountingService.ts`):
  connections, OAuth callback, customer mapping, invoice sync, sync
  runs, token refresh, duplicate guard.
- **Routes** (`apps/api/src/routes/v1/accounting.ts`, mounted at
  `/v1/accounting`): connection status, authorize, disconnect,
  customer mappings, per-invoice sync + retry + status, sync runs.
- **Tables** (migration 029): `accounting_connections`,
  `accounting_customer_mappings`, `accounting_sync_runs`,
  `accounting_invoice_syncs`. New permissions `accounting:view` and
  `accounting:manage` (Owner + Office/AR Clerk; Dispatcher has
  neither).

## The bill-to party

The bill-to party for a carrier invoice is usually the **broker**
(the broker pays the carrier); the customer (shipper) is the
fallback. A mapping links that party (`party_type` customer/broker +
`party_id`) to its QuickBooks customer record. Mapping reuses the
QuickBooks customer when one already exists under the same display
name — no duplicate customers.

## Sync rules

- Only an **approved** (or already submitted) invoice can sync. A
  draft, pending, or void invoice is refused (409).
- **Duplicate prevention:** one sync row per (organization, invoice,
  connection), enforced by a unique index. A synced invoice returns
  its existing QuickBooks id without a second API call, and the same
  idempotency key (`qbo:<invoice>:<connection>`) is reused across
  retries. The invoice's `external_invoice_id` is set on the first
  successful sync and never overwritten.
- **Token recovery:** the access token is refreshed before expiry;
  a 401 from QuickBooks refreshes once and retries once. A refresh
  with no refresh token left is a 409 ("reconnect it").
- **Failure handling:** a failed sync records the error on the sync
  row and the sync run, and can be retried (attempt count
  increments). Only an auth failure (401/403) marks the connection
  itself `error`; a per-invoice failure leaves the connection
  connected so the next invoice can still sync.
- **The sync does not change the invoice status.** The submission
  flow (v0.6.5) owns status transitions; this is the accounting sync,
  not the submission. The invoice's `external_invoice_id` is set, so
  the submission flow can see the sync happened.

## What is NOT live

- No live QuickBooks account is connected. With no `QBO_CLIENT_ID`
  the authorize endpoint refuses honestly (503). All API behaviour
  is verified against the stub QuickBooks server in
  `tests/accounting.test.ts` (11 tests): OAuth exchange with
  encrypted storage, customer mapping reuse, sync + external id,
  duplicate guard (no second invoice POST), draft/no-connection
  refusals, provider 500 → failed run → retry succeeds, expired
  token → refresh → sync.
- Invoice lines reference the standard QuickBooks "Services" item
  (ItemRef value `1`). A company without a Services item needs its
  own item id stored per connection — not built in this version.
- No pull sync: invoice/payment status is not read back from
  QuickBooks yet. Payments are recorded in the platform (v0.6.0);
  reconciling them against QuickBooks is future work.

## Configuration

| Variable                              | Default                                                     | Notes                                   |
| ------------------------------------- | ----------------------------------------------------------- | --------------------------------------- |
| `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` | — (unset)                                                   | Intuit app credentials; unset = 503     |
| `QBO_REDIRECT_URI`                    | `http://localhost:3001/v1/accounting/quickbooks/callback`   | Must match the Intuit app               |
| `QBO_AUTH_URL`                        | `https://appcenter.intuit.com/connect/oauth2`               |                                         |
| `QBO_TOKEN_URL`                       | `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` |                                         |
| `QBO_API_BASE_URL`                    | `https://sandbox-quickbooks.api.intuit.com`                 | Production endpoint needed for live use |

## Endpoints

| Method | Path                                                      | Permission          | Notes                                   |
| ------ | --------------------------------------------------------- | ------------------- | --------------------------------------- |
| GET    | `/v1/accounting/quickbooks`                               | `accounting:view`   | Connection status; never returns tokens |
| POST   | `/v1/accounting/quickbooks/authorize`                     | `accounting:manage` | Authorization URL + state               |
| GET    | `/v1/accounting/quickbooks/callback`                      | — (signed state)    | OAuth callback, root-mounted            |
| POST   | `/v1/accounting/quickbooks/disconnect`                    | `accounting:manage` | Deletes tokens                          |
| POST   | `/v1/accounting/quickbooks/customers/:partyId/map`        | `accounting:manage` | Body: `{party_type}`                    |
| GET    | `/v1/accounting/quickbooks/customers`                     | `accounting:view`   | Stored mappings                         |
| GET    | `/v1/accounting/quickbooks/customers/:partyType/:partyId` | `accounting:view`   | One mapping                             |
| POST   | `/v1/accounting/quickbooks/sync/:invoiceId`               | `accounting:manage` | Push one approved invoice               |
| POST   | `/v1/accounting/quickbooks/sync/:invoiceId/retry`         | `accounting:manage` | Re-attempt a failed sync                |
| GET    | `/v1/accounting/quickbooks/sync/:invoiceId`               | `accounting:view`   | Latest sync record                      |
| GET    | `/v1/accounting/quickbooks/sync-runs`                     | `accounting:view`   | Sync history                            |
| GET    | `/v1/accounting/quickbooks/sync-runs/:id`                 | `accounting:view`   | One sync run                            |
