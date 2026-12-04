# Email Integration (v0.4.0)

## What exists

- **Gmail OAuth** (`services/emailProviders.ts`, `GmailProvider`): authorization
  URL (`https://accounts.google.com/o/oauth2/v2/auth`, scope
  `gmail.readonly`, `access_type=offline`, `prompt=consent`), code exchange
  and refresh against the Google token endpoint, message list/get against
  the Gmail API (`/gmail/v1/users/me/messages`). Base URLs are
  env-overridable (`GMAIL_API_BASE_URL`, `GOOGLE_TOKEN_URL`,
  `GOOGLE_REDIRECT_URI`) so tests can point the client at a local stub
  server; production defaults are the real Google endpoints.
- **Outlook (Microsoft Graph)** (`OutlookProvider`): same interface —
  authorization URL, code exchange/refresh, message list/get with
  attachments — against `https://graph.microsoft.com/v1.0` (env:
  `GRAPH_API_BASE_URL`, `MICROSOFT_TOKEN_URL`, `MICROSOFT_REDIRECT_URI`,
  `MICROSOFT_TENANT`, default `common`). Implemented and unit-covered
  through the shared route tests, but never run against a live mailbox.
- **Secure token storage** (`services/cryptoService.ts`): AES-256-GCM,
  key = SHA-256(`ENCRYPTION_KEY`), format
  `v1:<iv hex>:<ciphertext hex>:<auth tag hex>`. Tokens are stored only in
  `integration_credentials` (encrypted columns) and decrypted in memory
  only when calling a provider. Expired access tokens are refreshed
  automatically when a refresh token is stored; a rotated refresh token
  replaces the stored one.
- **Synchronization** (`services/emailSyncService.ts`, BullMQ job
  `email.sync`): poll-based, up to 50 messages per run, recorded in
  `email_sync_runs` (fetched/new/duplicates/error). Runs inline when
  `QUEUE_ENABLED=false`. Safe to re-run: duplicates are skipped.
- **Attachment retrieval**: attachments are fetched with their message,
  size-capped at 10 MB, SHA-256 hashed, stored in `email_attachments`
  (interim local BYTEA storage) and linked to a `documents` row with
  source `email` and `malware_scan_status` `pending`. Phase 4 moves file
  bytes to object storage and serves signed download URLs.
- **Classification** (`classifyEmail`, rules-based, deterministic): subject
  + body keyword rules — `rate_confirmation` (0.95), `bol` (0.90), `pod`
  (0.90), `invoice` (0.85), `load_related` (0.55–0.70 by keyword hits),
  `other` (0.80). No LLM is involved; the label is a routing hint for the
  load-intake agent, not a verified fact.
- **Duplicate detection**: provider message id first, SHA-256 content hash
  (normalized sender + subject + body) second. A duplicate is recorded as
  its own row with `status = 'duplicate'` and `duplicate_of_id` pointing
  at the original, so a broker re-sending a confirmation is visible
  without being re-processed.
- **Health monitoring**: `GET /v1/integrations/:provider/health` returns
  connection status, token expiry (and whether it expired), last sync
  time/error, the last sync run, and message counts (total/unprocessed).

## API

| Endpoint | Purpose |
| -------- | ------- |
| `GET /v1/integrations` | List the org's integrations |
| `POST /v1/integrations` | Create one (`{provider, configuration}`); `configuration.mode: 'mock'` is dev/test only |
| `GET /v1/integrations/:provider` | One integration |
| `POST /v1/integrations/:provider/authorize` | Authorization URL + signed state token |
| `GET /v1/integrations/:provider/callback?code&state` | OAuth callback (unauthenticated; state is the auth) |
| `POST /v1/integrations/:provider/disconnect` | Deletes credentials, status `disconnected` |
| `POST /v1/integrations/:provider/sync` | Queue a sync (202) or run inline (200) |
| `GET /v1/integrations/:provider/health` | Health summary |
| `GET /v1/integrations/:provider/sync-runs` | Sync history |
| `GET /v1/integrations/:provider/messages` | Synced messages (classification/status/search filters) |
| `GET /v1/integrations/:provider/messages/:id` | Message + attachment metadata |
| `GET /v1/integrations/:provider/messages/:id/attachments/:attachmentId` | Attachment bytes (base64) |

Permissions: `integrations:view` (Owner, Dispatcher), `integrations:manage`
(Owner). The web page is `/integrations`.

## Mock provider

`configuration.mode === 'mock'` (rejected in production) returns three
synthetic messages: a rate confirmation with a generated PDF attachment, a
load-related pickup update, and a content duplicate of the first message.
Used by the test suite and for local development without a mailbox.

## What is NOT done (blocked, Aqib-only)

- **No live Gmail or Outlook connection.** OAuth client IDs are blank in
  `.env`; authorize returns an honest 503 until they are set. Connecting a
  real account needs Aqib's Google/Microsoft account and OAuth consent.
- **Gmail restricted-scope verification and CASA assessment.** Reading mail
  is a restricted scope requiring Google verification, plus an annual CASA
  security assessment if restricted-scope data is stored or transmitted
  server-side. This has not been started. Gmail must not be promised to a
  customer before it is resolved. (Known risk 1 in PROJECT_STATUS.md.)
- **No live mailbox has ever been synced.** The Gmail and Outlook clients
  have been exercised against a local stub token server (tests) and the
  mock provider only.

## Security notes

- The OAuth callback is mounted at app level ahead of the `/v1` router
  because root-mounted v1 routers apply `requireAuth` to every `/v1/*`
  path. Its authentication is the state token: signed with `JWT_SECRET`,
  10-minute expiry, bound to organization + provider + a random nonce.
  A forged state is rejected 403 (tested). Authorization codes are
  single-use at the provider, so a replayed callback fails at the token
  endpoint.
- Tokens are never logged, never put in audit details, and never returned
  by any API response. The health endpoint reports expiry only.
- Email bodies and attachments are untrusted input: they are stored, never
  executed, and the extraction stage (v0.4.1) flags embedded instructions
  instead of following them.
