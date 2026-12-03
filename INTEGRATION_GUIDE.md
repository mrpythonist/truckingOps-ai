# Integration Guide

Status: **Design, Phase 0. No integration is live, no OAuth flow has been completed, and no provider account has been connected.** This guide records what the Phase 0 research established about each provider, what access is required, and what is deferred. It does not claim any integration works.

## 1. Principles

- **Extensible adapter framework.** Every integration implements the same adapter interface: connect, disconnect, sync, health check, webhook handling, and error mapping. Adding a provider means implementing the interface, not changing the core.
- **Verify before promising.** API documentation and actual availability are verified before an integration is listed as supported. A provider's marketing page is not verification. Never assume an API exists because a product has an integration.
- **Respect provider terms.** Commercial licensing and provider terms govern what the platform may do. Never use unauthorized scraping or bypass access controls. Load-board terms that prohibit redistribution, sharing, crawling, or unapproved derivative use are read before any rate or load display is designed.
- **OAuth where supported.** Where a provider supports OAuth 2.0, use it. API keys and tokens are used only where the provider offers no OAuth path, and only with the customer's explicit action.
- **Encrypt tokens.** Access and refresh tokens are encrypted at rest with keys from a secrets manager. They are never logged, never returned by the API, and never stored in the repository.
- **Webhook signature validation.** Every inbound webhook is signature-checked before processing. Unsigned or invalidly signed requests are rejected and logged.
- **Retries and idempotency.** Every outbound call is idempotent, every inbound event carries an idempotency key, and retries use backoff. A retried webhook must not create a duplicate load, document, or invoice.
- **Rate limits.** Provider rate limits are respected. The platform backs off, queues, and reports, rather than hammering a provider.
- **Health monitoring.** Every integration reports last successful sync, error rate, and token expiry. A failing integration raises an exception for a human, not a silent gap.

## 2. Integration tiers

| Tier | Providers | Access | Phase |
|---|---|---|---|
| Self-serve, build first | Gmail API, Microsoft Graph / Outlook, QuickBooks Online, Samsara, Motive, document upload, webhooks | Customer OAuth or token, no partnership | Phase 1-2 |
| Partnership or contract gated | McLeod, DAT, Truckstop | Partnership, certification, or signed agreement required | Phase 2 and later, only with a sponsoring design-partner customer |
| Future | Factoring platforms, additional accounting systems, additional fleet tracking systems | To be determined per provider | Phase 8 |

Phase 1 must not depend on any partnership-gated provider. If a gated integration is unavailable, the platform implements a clean adapter interface and documents the limitation, rather than faking the integration.

## 3. Gmail API

- **Official docs:** https://developers.google.com/workspace/gmail/api/auth/scopes and https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
- **API:** REST. **Auth:** OAuth 2.0. Scopes: `gmail.readonly` and `gmail.modify` are restricted scopes; `gmail.send` is a sensitive scope; `gmail.metadata` is restricted. Request the narrowest scope the workflow needs.
- **Self-serve:** Yes. A Google Cloud project, the API enabled, and an OAuth client (Web application type for a SaaS product).
- **The trap: verification and CASA.** Restricted scopes require Google verification. If restricted-scope data is stored or transmitted on the platform's servers, a third-party CASA security assessment is required, renewed annually. This is a real cost and lead-time item for the launch plan and must be budgeted and scheduled before promising Gmail ingestion to a customer.
- **Testing limits:** refresh tokens for an unpublished (testing) app expire in 7 days. Personal-use apps under 100 users are exempt from verification but are capped at 100 users and show an unverified-app warning. Neither limit is acceptable for a production launch.
- **Planned use:** read load-related mail and attachments, send approved broker communications and invoice submissions from the customer's mailbox where authorized. Sending uses the `gmail.send` scope and is always approval-gated.
- **What is not verified:** the current CASA assessment cost, timeline, and assessor list; the exact verification timeline for the production app. These must be confirmed on the Google Cloud console and with an assessor before a launch date is promised.

## 4. Microsoft Graph / Outlook

- **Official docs:** https://learn.microsoft.com/en-us/graph/api/resources/mail-api-overview?view=graph-rest-1.0 and https://learn.microsoft.com/en-us/graph/outlook-mail-concept-overview
- **API:** REST at `https://graph.microsoft.com/v1.0`. **Auth:** OAuth 2.0 via Entra ID app registration. Delegated scopes (`Mail.Read`, `Mail.Send`, `Mail.ReadWrite`) or app-only access (requires tenant admin consent).
- **Self-serve:** Yes. App registration takes about 10 minutes; a free Microsoft 365 developer tenant is available for development. No partnership or paid tier is required for the API itself.
- **Phase 0 default:** delegated access (the user signs in). App-only access is a later option for customers whose tenant admin consents to it.
- **Notes:** supports primary and shared mailboxes, but not in-place archive mailboxes. The legacy Outlook REST API is retired; Exchange Web Services is being blocked between October 2026 and April 2027 according to a secondary source. Use Microsoft Graph.
- **Planned use:** the same as Gmail, for Outlook customers: read load mail and attachments, send approved communications.

## 5. QuickBooks Online

- **Official docs:** https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0 and https://static.developer.intuit.com/output_html/qbo/docs/get-started/start-developing-your-app.html
- **API:** REST. **Auth:** OAuth 2.0 only. Scopes: `com.intuit.quickbooks.accounting`, plus `payment` if processing payments. Access tokens last 60 minutes; refresh tokens are used to renew them.
- **Self-serve:** Yes. A free Intuit Developer account, create an app, and a sandbox company with sample data is provided. SDKs exist for .NET, Java, PHP, Node, Python, and Ruby. No partnership is needed to build.
- **Planned use:** push approved invoices into the customer's QuickBooks Online company, read invoice and payment status where supported, and keep the platform's invoice record in sync with the QuickBooks record.
- **What is not verified:** whether Intuit requires a production-app review or listing step, its timeline, or its fees. Confirm on the Intuit developer portal before promising a launch date. Do not quote a QuickBooks launch date until this is established.

## 6. Samsara

- **Official docs:** https://developers.samsara.com and https://kb.samsara.com/hc/en-us/articles/360043860111-Get-Started-with-the-Samsara-API
- **API:** REST at `https://api.samsara.com`, plus webhooks. **Auth:** API token (Bearer) created in the customer dashboard, or OAuth 2.0. Scoped tokens are supported.
- **Self-serve per customer:** Yes. API access is enabled for all Samsara customers; a token is created by a Full or Standard Admin in Dashboard, Settings, API Tokens. No Samsara partnership is needed for a customer to hand TruckingOps a scoped token. A Marketplace listing is a separate process.
- **Caveat:** each customer must have a Samsara account. TruckingOps cannot create tokens without the customer's admin. Rate limits are documented by Samsara.
- **Planned use:** read-only in v1: vehicle location, trip status, and HOS-related signals for the tracking agent and for compliance flags. No writes to Samsara in v1.
- **What is not verified:** whether a given customer's Samsara plan includes API access, and the pricing of API access if any. Confirm per customer during onboarding.

## 7. Motive

- **Official docs:** https://developer.gomotive.com/docs/oauth-20 and https://developer.gomotive.com/reference/overview-1
- **API:** REST at `https://api.gomotive.com`, plus webhooks. **Auth:** OAuth 2.0 via a self-serve app, or an API key (`X-API-Key`) created by a Fleet Admin in Dashboard, Admin, Developers.
- **Self-serve:** Yes. Sign up at the developer portal, create an app, receive a client ID and secret, tick permissions. There are 18 permission groups (Companies, Vehicles, HOS, Locations, Documents, Dispatches, and others). The authorization code TTL is 10 minutes. No review step was found in that flow. A Marketplace listing requires partner onboarding, which is separate from API use.
- **Planned use:** read-only in v1, the same as Samsara: location, trip status, and HOS signals.
- **What is not verified:** public pricing for API access, and a published rate-limit page. Motive publishes no rate-limit page that the research found. Confirm limits empirically in a sandbox and handle 429 responses with backoff.

## 8. McLeod TMS (LoadMaster / PowerBroker)

- **Official docs:** https://www.mcleodsoftware.com/why-mcleod/resources/press-releases/mcleod-software-announces-new-digital-freight-matching-web-service-for-powerbroker/ (Digital Freight Matching web service announcement). Partner process summarized second-hand at https://www.hashlogics.com/answers/mcleod-aljex-and-dat-apis-what-a-real-integration-involves
- **API:** REST framework plus Innovation Hub services (Order Creation, Digital Freight Matching, DocumentPower, track and trace, market rates). **Auth:** per-service API key; request an API key per service.
- **Self-serve:** No. Partnership-gated. Vendors apply via a "Become a McLeod Partner" form. McLeod weighs customer demand, strategic fit, and willingness to fund development. There are 140+ Certified Partners and a Certified Integration Partner programme described as a rigorous process. The AI Order Creation Interface (November 2024) lets certified AI providers create orders from unstructured email; providers must be McLeod Certified. McLeod also sells its own Respond AI product.
- **Phase 0 decision:** treat as Phase 2, via a customer-sponsored introduction. Do not plan Phase 1 around McLeod. Implement the adapter interface and document the limitation.
- **What is not verified:** the Innovation Hub's current service list, the per-service key process, and partner fees. These were summarized second-hand; the official Hub pages were not opened in the research.

## 9. DAT load board API

- **Official docs:** https://www.dat.com/api-integration and the DAT API integration overview one-pager at https://cdn.bfldr.com/8CX31GU6/as/bz2fvkfsxws74nzcn2kn6f8/DAT_API_Integration_Overview_One-Pager_2025
- **API:** REST (new) plus legacy SOAP "Connexion", which is sunsetting; most functions were to move to REST by end of 2025 according to the DAT one-pager. APIs listed: Load Board, BookNow, Tracking, Freight Posting, RateView/Ratecast.
- **Auth:** developer portal account; a two-tier token model (organization plus user token) is described in secondary sources but was not verified on a public page.
- **Self-serve:** No. Account, subscription, and approval gated. The developer portal at developer.dat.com requires a user account; access questions go to developersupport@dat.com; a Connexion licence is required; a proprietary integration needs a compliance check and a kick-off call, then sandbox access.
- **Pricing:** a load-board licence with API access is a prerequisite. Secondary sources cite DAT One Select Broker at $319/month and Office Broker at $449/month; these figures are not published on DAT's own public page and must be verified with DAT. Do not quote them to a customer.
- **Phase 0 decision:** deferred to Phase 2 and later. Do not scrape the load board. DAT access is portal-gated and scraping would violate its terms.

## 10. Truckstop API

- **Official docs:** https://developer.truckstop.com/reference/general-overview
- **API:** REST plus SOAP (Load Search, Truck Posting/Management, Truck Search, Load Management, Rate Insights).
- **Auth:** REST token flows; SOAP username/password plus Integration ID.
- **Self-serve:** No. Contract-gated. All integrations require a signed Systems Integration Agreement (SIA); a fully executed agreement is required before credentials are issued. Contact the Integrations Team (TSI@truckstop.com) for an Integration ID.
- **Terms:** data-use terms prohibit redistribution, sharing, crawling, and unapproved derivative use. Read them before designing any rate or load display.
- **Pricing:** full API access is typically tied to Load Board Pro or Freight Match Pro plus the Load Posting web service, according to secondary sources. Not verified on Truckstop's own pages.
- **Phase 0 decision:** deferred to Phase 2 and later. Do not scrape Truckstop. Do not plan Phase 1 around it.

## 11. Document upload and webhooks

- **Document upload** is a first-class integration in v1, not a fallback. Customers and drivers upload rate confirmations, BOLs, and PODs directly. Uploads are malware-scanned before processing, stored in S3-compatible object storage, and linked to loads by Agent B.
- **Inbound webhooks** (from telematics providers and other systems) are received at `/webhooks/:provider`, signature-validated, deduplicated by delivery ID, and processed asynchronously through BullMQ. A failed webhook delivery is retried by the provider; a duplicate delivery is acknowledged without reprocessing.
- **Outbound webhooks** to customer systems are a Phase 2 feature. The event names are fixed in [API_DOCUMENTATION.md](API_DOCUMENTATION.md) so the design is stable from the start.

## 12. OAuth and token handling (all providers)

1. The customer starts the flow from the Integration Center. The platform generates a state parameter and a PKCE verifier where the provider supports it, and stores them server-side, tied to the session.
2. The provider redirects back with a code. The platform exchanges the code server-side, never in the browser.
3. Access and refresh tokens are encrypted with envelope encryption (a data key per tenant, wrapped by a key in the secrets manager) and stored in `integration_credentials`. Plaintext tokens never appear in logs, error messages, or API responses.
4. Token refresh is automatic before expiry. A refresh failure marks the integration `needs_reauth`, notifies the customer, and pauses dependent agent runs rather than failing them silently.
5. Disconnecting an integration revokes the tokens at the provider where the provider supports revocation, deletes the stored tokens, and records the disconnection in the audit log.
6. Token scopes are the narrowest the workflow needs. The platform never requests a broader scope because it might be useful later.

## 13. Error handling, retries, and health

- **Transient errors** (429, 502, 503, network timeouts): retry with exponential backoff and jitter, up to a configured maximum. Respect `Retry-After` headers.
- **Permanent errors** (401 after refresh, 403, 404, 422): fail fast, mark the integration or the affected record with the error, and create an exception for a human.
- **Partial failures:** a sync that processes 9 of 10 emails records the 9, flags the 1, and reports both. It never reports success for the batch.
- **Health monitoring:** each integration reports last successful sync, last error, error rate over 24 hours, and token expiry. The Integration Center shows this plainly. An integration that has not synced successfully within its expected interval raises an exception.
