# Research Summary

This document summarizes the Phase 0 research report and preserves its source links and its could-not-verify list intact. It is a summary, not a replacement for the report. The full report is at `~/workspace/research_notes/truckingops-phase0-research-20261203-1814/report.md`. The report was read on 2026-12-03. All of its facts come from the web index (search-result snippets); none were verified live in a browser during the research.

## 1. Small and medium carrier back-office workflow

### The document chain

The money is released by a complete, matching packet, not by delivery alone. The chain is: rate confirmation, bill of lading, proof of delivery, invoice, payment.

- **Rate confirmation ("rate con"):** what the broker and carrier agreed. Broker and carrier names, load number, origin and destination, pickup and delivery appointments, equipment, line haul, fuel surcharge, accessorial terms, total rate, payment terms, paperwork and billing instructions. Pause if a revised rate confirmation is missing, the carrier is wrong, an appointment changed, accessorial approval is unclear, or the rate does not match the quote.
- **Bill of lading (BOL):** what freight was released at pickup, under which references. Shipper, consignee, origin and destination, commodity, weight, pieces, PO, BOL, and shipment references, special handling, pickup signatures and notes. Pause on a wrong reference, unexpected cargo, weight, or pieces, a shortage or damage note, a missing page, or a poor scan. The BOL must not silently replace the booked rate or accessorials.
- **Proof of delivery (POD):** what reached the receiver, and any exceptions. Delivery date, receiver signature and stamp plus printed name, delivery location, shipment and load reference, exception and damage notes, all pages, image quality. Pause on a missing signature, an unreadable or cropped image, the wrong load, a shortage, damage, or a refused delivery. Note: the signed BOL often serves as the POD in some workflows; do not assume two separate files always exist.

### Load-to-invoice steps

Find and negotiate the load and book it; the rate confirmation locks the terms. Create one reviewed load record (enter core fields once, link the source document; keep both versions if a revised rate confirmation arrives). Dispatch the driver; the driver signs the BOL at pickup; compare BOL references, locations, commodity, weight, and pieces to the load. Collect the signed POD at delivery. Build the billing packet: invoice plus signed POD/BOL plus rate confirmation plus approved accessorial proof (lumper receipts, detention approval, scale tickets, revised rate confirmation, extra-stop approval). Send it to the billing contact named on the rate confirmation and record the due date. Track the invoice: Draft, Ready to send, Sent, Due, Overdue, Paid; chase overdue invoices or factor as needed.

An invoice must carry: carrier legal name and address, MC and DOT numbers, factoring-company and remittance information if assigned, broker or shipper name and address, load reference (rate confirmation number, BOL number, pickup and delivery dates and locations), itemised charges (line haul, fuel surcharge, each accessorial on its own line), total due, and payment instructions.

### Payment terms and factoring

- Broker default: Net 30 from receipt of a clean invoice plus signed POD. Direct shipper: Net 30 typical (Net 15 to 30 for new accounts). In practice invoices commonly age 20 to 45 days from POD signature.
- Quick-pay (broker programme): 1 to 3% off, paid in 1 to 3 business days.
- Factoring: 2 to 5% off (commonly 2 to 4%, flat 3% examples), advance within 24 hours or same or next day. Factoring is a sale of the receivable, not a loan. The factor verifies with the broker, sends the invoice plus a Notice of Assignment redirecting payment to the factor, then collects on Net 30. Watch add-ons: ACH and funding fees ($5 to $15), per-invoice fees, monthly minimums, reserve holdbacks (5 to 15%), same-day surcharges. Recourse versus non-recourse matters: recourse means the carrier buys the receivable back if the broker does not pay.
- Cash-flow logic: a 5-truck fleet can burn $50k or more per week in operating costs while its largest receivable pays in 30 days, which is why small fleets factor and larger fleets with cheaper capital use selective factoring or direct Net 30.

Design implication: invoice submission must capture the factoring remittance (factor name and address on the invoice, Notice of Assignment workflow), and the due-date clock must start at invoice or POD receipt, not at delivery alone. Submitting to a factor is a distinct submission target from submitting to a broker.

### Where time is lost and errors happen

All figures below are vendor or secondary claims, not independent studies. Treat magnitudes as directional, not audited, and never present them as promised ROI.

- **Manual re-entry:** load entry from a rate confirmation takes about 8 minutes manually versus about 15 seconds with a TMS; invoice creation takes about 10 minutes; a 30-truck carrier on 50 loads per week loses 20 to 25 hours per week to tasks a TMS automates; about $2,500 to $3,000 per month in admin time at $25 per hour.
- **POD chasing:** POD and BOL collection adds 2 to 4 days before billing can start. Every day a POD sits in the cab is a day added to the payment clock.
- **Delayed billing:** billing 5 to 10 days after delivery pushes accounts receivable by exactly that long, because terms run from the invoice date. A 7-day average delay on $200k per month is about $46k in limbo. Same-day rule: the invoice goes out the day the POD lands.
- **Invoice rejection:** causes include the wrong rate or manual entry error, a PO number on the BOL that does not match the rate confirmation, a delivery address on the POD that does not match the load record, a missing or unsigned POD, a missing page, a low-resolution scan, or an invoice sent before POD verification. Every rejection delays payment by 30 or more days (vendor claim), or 1 to 5 extra days plus 15 to 30 minutes of investigation plus 10 to 20 minutes to fix and resubmit (vendor claim). If about 10% are rejected on $250k per month of revenue, that is $25k in extra receivables.
- **Missed accessorials:** detention, lumper, layover, TONU, and fuel surcharge add 5 to 15% to load revenue when captured; carriers on spreadsheets miss them, at 3 to 7% of potential revenue unbilled (industry-estimate claim). Detention example: $75 per hour, 1 hour per truck per week on 30 trucks is about $117k per year.
- **No AR process:** small carriers send invoices then wait; overdue invoices are noticed only when cash is tight; disputes then stretch to 60 or more days. The cited fix is a weekly aging review (0 to 30, 31 to 45, 46 to 60, 60+ days).
- **Rate-confirmation drift:** a verbal $2,400 versus a rate confirmation of $2,200 after delivery is a lost argument. The cited rule is "no rate confirmation, no truck dispatched."

### First customer persona

**Primary: back-office / operations manager at a 10 to 50 truck carrier, in practice often the owner plus one dispatcher and one A/R billing or admin clerk.** This person approves the draft load and the draft invoice, chases missing PODs, owns the factoring handoff, and checks the aging report weekly. Success for them is same-day invoicing after the POD, zero rejections for missing or mismatched documents, and AR days visible per load.

Why not the alternatives: an owner-operator (1 to 5 trucks) is dispatcher, driver, and bookkeeper in the same hour, feels the pain, but has the least budget, the least inbox volume to automate, and buys $25 to $99 per month tools; a secondary, land-and-expand persona, not the Phase 0 buyer. A pure dispatcher owns drivers, loads, HOS, and broker updates, not invoicing, settlements, or AR. The back office splits into dispatch (driver and customer updates), admin (invoicing, documents, settlements), and compliance (safety, inspections, registration, insurance).

## 2. Integration availability and access requirements

| Integration | Public API? | Auth | Self-serve? | Gate |
|---|---|---|---|---|
| Gmail API | Yes, REST | OAuth 2.0; `gmail.readonly` / `gmail.modify` restricted, `gmail.send` sensitive | Yes | Restricted scopes require Google verification; if restricted-scope data is stored or transmitted server-side, an annual CASA security assessment is required. Testing refresh tokens expire in 7 days. |
| Microsoft Graph / Outlook | Yes, REST | OAuth 2.0 via Entra ID; delegated or app-only (admin consent) | Yes | No partnership or paid tier for the API itself. Legacy Outlook REST API retired; EWS being blocked Oct 2026 to Apr 2027 per secondary source. |
| QuickBooks Online | Yes, REST | OAuth 2.0 only; access token 60 min plus refresh token | Yes | No partnership needed to build. Production-app review requirements not verified. |
| Samsara | Yes, REST plus webhooks | API token (Bearer) or OAuth 2.0; scoped tokens | Yes, per customer | Token created by a customer admin. No partnership needed for a customer to hand over a token. Marketplace listing is separate. |
| Motive | Yes, REST plus webhooks | OAuth 2.0 or API key (`X-API-Key`) | Yes | 18 permission groups; auth code TTL 10 min. Marketplace listing requires partner onboarding, separate from API use. |
| McLeod TMS | Yes, REST framework plus Innovation Hub | Per-service API key | No, partnership-gated | "Become a McLeod Partner" application; Certified Integration Partner programme; providers must be McLeod Certified for AI order creation. |
| DAT load board | Yes, REST (new) plus legacy SOAP Connexion (sunsetting) | Developer portal account; two-tier token model per secondary sources, not verified | No, account, subscription, and approval gated | Connexion licence required; compliance check plus kick-off call, then sandbox access. |
| Truckstop | Yes, REST plus SOAP | REST token flows; SOAP username/password plus Integration ID | No, contract-gated | A signed Systems Integration Agreement is required before credentials are issued. Data-use terms prohibit redistribution, sharing, crawling, and unapproved derivative use. |

Phase 0 sequencing: build Gmail and Outlook (ingest), QuickBooks Online (invoice push), and Samsara and Motive read-only via customer token first. Defer McLeod, DAT, and Truckstop until a design-partner customer sponsors the partnership conversation. Do not scrape load boards.

Official documentation links: Gmail scopes (https://developers.google.com/workspace/gmail/api/auth/scopes), Gmail messages (https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get), Microsoft Graph mail (https://learn.microsoft.com/en-us/graph/api/resources/mail-api-overview?view=graph-rest-1.0), QuickBooks Online OAuth (https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0), QuickBooks Online getting started (https://static.developer.intuit.com/output_html/qbo/docs/get-started/start-developing-your-app.html), Samsara developers (https://developers.samsara.com), Samsara API getting started (https://kb.samsara.com/hc/en-us/articles/360043860111-Get-Started-with-the-Samsara-API), Motive OAuth (https://developer.gomotive.com/docs/oauth-20), Motive API reference (https://developer.gomotive.com/reference/overview-1), DAT API integration (https://www.dat.com/api-integration), DAT API overview one-pager (https://cdn.bfldr.com/8CX31GU6/as/bz2fvkfsxws74nzcn2kn6f8/DAT_API_Integration_Overview_One-Pager_2025), Truckstop developer overview (https://developer.truckstop.com/reference/general-overview), McLeod DFM press release (https://www.mcleodsoftware.com/why-mcleod/resources/press-releases/mcleod-software-announces-new-digital-freight-matching-web-service-for-powerbroker/).

## 3. Competitors

Prices below are as published in secondary compilations checked September to November 2026 (FreightVero, Hemut, GPTPrompts). They were not live-verified on vendor pricing pages in this research. Treat them as directional and re-check before quoting in a deck.

### AI and agentic, mostly broker-focused and quote-priced

Vooma (quoting, load building, scheduling, covering, tracking; demo-priced), Augment Augie (quoting, booking, track and trace, order-to-cash, invoice audit and collections; per completed workflow, demo required; McLeod-certified), HappyRobot (voice and email workers; not published, with a secondary report of about $250k per year minimum annual spend, unconfirmed by the vendor), Drumkit (AI sidebar in the inbox; demo), CloneOps.ai (voice and email agents; quote), Parade CoDriver (carrier sales and capacity; demo), FleetWorks (AI carrier reps; not published), Optimal Dynamics (carrier network and procurement agents; custom carrier subscription), Keelway (AI-native TMS plus inbox AI, 1 to 100 trucks; $799 per month per secondary check October to November 2026), Numeo (carrier and dispatcher AI; free to $29.99 per dispatcher per month).

### TMS and carrier back-office incumbents

Alvys (from $3.95 per load, custom quote; 14-day trial), Rose Rocket TMS.ai (from $2,080 per month, unlimited users), Tai TMS (from $995 per month Growth to $7,925 per month Pro), AscendTMS ($69 / $119 / $149 per user per month), Datatruck ($0 / $99 / $299 per month through 19 trucks; TruckGPT extracts rate confirmations; closest direct competitor on rate confirmation to load), TruckingOffice ($25 to $90 per month Basic by truck count; Pro $35 to $130), Truckbase (from $290 per month billed annually), TruckLogics ($39.95 per month), ITS Dispatch (from $50 per month for 1 to 2 trucks; Carrier $75, TMS Carrier Pro $99), Truxello ($29 per month for the first truck, plus $15 each for trucks 2 to 10; AI rate-confirmation parsing that fills in the load, invoices from Gmail and Outlook, 2-way QuickBooks sync, Samsara and Motive ELD; the closest feature-for-feature analogue to TruckingOps Phase 0 at the low end), Blacktop Pilot ($129 per month for 3 trucks, $199 for 5, $374 for 10; $35 per truck after), Hemut Command ($99 per month for 3 trucks, 10 trucks $309 per month), Port TMS ($375 per month for 5 users), FreightVero ($349 per month), Ten4 ($99 per month carriers, $399 per month brokers).

Takeaway: no competitor found publishes a transparent per-load or per-truck price for exactly "email rate confirmation to draft load to human approval to POD to draft invoice to approval to submit to payment tracking" as a standalone service for 10 to 50 truck carriers. The wedge is: standalone (no TMS rip-and-replace, sit on Gmail and Outlook plus QuickBooks), human approval at both gates, and pricing below Keelway and Rose Rocket and comparable to Datatruck, Truxello, and Blacktop. Logistiq was named in the mission as a possible competitor; its invoicing-mistakes blog was found, but no pricing or product page was verified in this research.

## 4. LangGraph: stateful agents, structured outputs, human-in-the-loop

- Versions: LangChain and LangGraph both reached 1.0 on 22 October 2025. Current line in secondary checks November 2026: LangChain 1.5.x / LangGraph 1.2.24 (released 20 November 2026). Use `create_agent()` for standard agent loops; drop to a LangGraph `StateGraph` for custom control flow, long-running processes, and human oversight.
- Stateful workflow: model the load lifecycle as a graph, with nodes as functions, edges as routing decisions, and shared state as a `TypedDict` or Pydantic schema, one thread per load (`thread_id` is the load ID). State is saved after every step by a checkpointer (`InMemorySaver` for development; Postgres or SQLite saver for production), so a run survives crashes and restarts and can pause for hours or days.
- Structured outputs: `create_agent(..., response_format=<Pydantic model>)` puts the result in the `structured_response` key of agent state. LangChain auto-selects ProviderStrategy (provider-native structured output) when supported, otherwise ToolStrategy (tool-calling). Model-level: `model.with_structured_output(...)` returns a validated Pydantic instance. Pattern for TruckingOps: define `RateConfirmation`, `LoadDraft`, and `InvoiceDraft` as Pydantic models; validate and re-extract on parse failure; never trust raw LLM JSON. Keep the source PDF or email attached and show field-level confidence and source spans in the approval UI.
- Human-in-the-loop: the LangGraph primitive is `interrupt()` with `Command(resume=...)`, requiring a checkpointer and the same `thread_id` on resume; the node re-runs from the top on resume, so side effects live inside idempotent tasks or after the interrupt. The middleware is `HumanInTheLoopMiddleware(interrupt_on={tool_name: True})` in `create_agent(middleware=[...])`, interrupting before the tool runs, with decisions approve, edit, reject, or respond. Recommendation for TruckingOps: middleware for tool gates (send invoice, submit to broker or factor, create QuickBooks invoice) and explicit `interrupt()` nodes for draft gates (approve, edit, or reject a load draft or invoice draft) where the payload is a structured draft plus diffs.

Sources: https://docs.langchain.com/oss/python/langchain/structured-output ; https://langchain-ai.github.io/langgraph/concepts/functional_api/ ; https://langchain-ai.github.io/langgraphjs/how-tos/review-tool-calls/?ref=blog.langchain.dev ; https://sobalabs.ai/blog/langgraph-interrupts-production/ ; https://www.agentnotebook.dev/tutorials/langgraph-human-in-the-loop ; https://codehalwell.github.io/AgentGuides/langgraph-guide/python/chapter-07-human-in-the-loop/

## 5. US trucking compliance touchpoints: flag versus must-not-decide

Scope note: this section summarizes FMCSA record and HOS duties from secondary guides citing 49 CFR. It is not legal advice and does not certify any compliance position. The flag versus must-not-decide split is a product-design rule for TruckingOps; FMCSA does not define AI-agent roles.

### Duties that matter to an operations platform

- **Hours of Service, 49 CFR 395:** 11-hour driving limit after 10 hours off duty; 14-hour on-duty window; 30-minute break after 8 cumulative driving hours; 60/70-hour limit in 7/8 days; 34-hour restart. RODS, ELD records, and supporting documents kept 6 months.
- **ELD mandate, 49 CFR 395.8 / 395.22:** drivers who must keep RODS must use an ELD on FMCSA's registered list; ELD auto-records driving time and must transfer data to inspectors; paper logs allowed up to 8 days in any 30, pre-2000 trucks, driveaway-towaway; short-haul (150 air-mile) exception may need no RODS or ELD. ELD malfunction: driver notifies the carrier in writing within 24 hours and logs on paper; carrier repairs within 8 days.
- **Driver Qualification Files, 49 CFR 391.51:** DQF for every driver before operating a CMV: employment application, MVR from each state licensed in the past 3 years, annual MVR review and certification, medical examiner's certificate (typically valid 2 years), road-test certificate or CDL equivalent, annual certification of violations, previous-employer safety history (past 3 years). Keep for the duration of employment plus 3 years after leaving; medical certificate 3 years from exam; annual reviews 3 years.
- **Vehicle inspection and maintenance, 49 CFR 396:** DVIRs, systematic inspection, repair, and maintenance, annual safety inspection for every CMV. DVIR 3 months; annual inspection report 14 months; inspection, repair, and maintenance records 1 year while the vehicle is in service.
- **Drug and alcohol, 49 CFR 382:** pre-employment, random (2026 minimums cited as 50% drugs, 10% alcohol, secondary), post-accident, reasonable-suspicion, and return-to-duty testing; Clearinghouse queries. Positive results and refusals 5 years.
- **FMCSA basics:** interstate carriers over 10,001 lbs need USDOT and MC authority, insurance, safety rating and CSA, and IFTA fuel-tax filings (quarterly, by state). These are adjacent, not core to load-to-invoice.

### What a monitoring agent may flag (with evidence and human review)

Missing, expired, or expiring documents (medical certificate, CDL, MVR annual review, annual inspection, insurance) with expiry date, source document, and days remaining. Approaching HOS limits from ELD or telematics data as a planning signal, not a compliance verdict. Incomplete packets or mismatches that block billing or audit retrieval. ELD malfunctions or data gaps reported in the telematics feed. Every flag must carry its source, timestamp, the rule it relates to, and a named human owner with a due action. Language is "flagged for review", never "compliant" or "non-compliant".

### What it must not decide or certify

It must not certify a driver is qualified, a DQF is complete or compliant, or a carrier is audit-ready or DOT-compliant. It must not declare HOS compliance or a violation, or clear a driver or truck for dispatch on HOS grounds. It must not interpret medical examiner certificates, drug or alcohol test results, Clearinghouse status, or MVR violations. It must not auto-dispatch, auto-assign, or auto-hold a load or driver on compliance grounds without human approval, and must not generate a document presented as a DOT filing or certification. It must not present itself as legal or compliance advice.

Phase 0 implication: keep compliance out of the load-to-invoice critical path except as non-blocking flags. Do not gate invoice approval on compliance flags in Phase 0.

## 6. Could not verify

This list is carried intact from the research report. Nothing here has been silently upgraded to a fact.

- **Live verification:** no page was opened or verified in the research browser in this run; all facts are from the web index (search-result snippets). Prices, plan names, and API terms should be re-checked live before being quoted externally.
- **QuickBooks Online production review:** whether Intuit requires a production-app review or listing step, its timeline, or fees, was not established from the sources read.
- **DAT pricing and fees:** $319 per month Select Broker / $449 per month Office Broker and Connexion licence fees are from secondary sources; DAT's own public page does not publish them. The two-tier token model and sandbox terms were not verified on an official public page.
- **Truckstop tier and pricing:** "Load Board Pro / Freight Match Pro required" is secondary; Truckstop's developer overview confirms the SIA gate but not the tier price.
- **Samsara and Motive pricing and rate limits:** no public pricing found for API access; Motive publishes no rate-limit page (per secondary check). Whether a given customer's Samsara or Motive plan includes API access was not verified.
- **McLeod Innovation Hub and partner terms:** the Hub's current service list, per-service key process, and partner fees were summarized second-hand; the official Hub pages were not opened.
- **Competitor pricing:** all prices in section 3 are secondary compilations (September to November 2026). Vendor pricing pages change frequently; Logistiq pricing and product detail was not found at all.
- **LangGraph exact latest version:** 1.2.24 / LangChain 1.5.2 (November 2026) is from a secondary blog verified against PyPI/GitHub releases on 22 November 2026, not re-checked against the official changelog in this run.
- **FMCSA primary text:** CFR citations are via secondary guides; the eCFR and FMCSA primary pages were not opened. 2026 random testing rates and sleeper-berth pilot notes are secondary and should be confirmed with FMCSA or a compliance adviser before use.
- **Quantified time and error figures** in section 1 (hours saved, percentage of revenue missed, rejection costs) are vendor and secondary claims, not independent studies. Use them as directional, not as promised ROI.

## 7. Sources

Workflow and factoring: https://truckpanelai.org/blog/rate-confirmation-vs-bol-vs-pod.html ; https://www.invoicetrucker.com/resources/how-to-create-a-trucking-invoice ; https://www.invoicetrucker.com/resources/documents-to-attach-to-trucking-invoice ; https://www.dispatchflow.com/how-truck-dispatching-works/ ; https://issueable.com/payment-terms/transportation-logistics ; https://autofreightfactoring.com/blog/what-is-freight-factoring ; https://singlepointcapital.com/resources/blog/freight-factoring-101-a-easy-guide-for-truckers ; https://www.datatruck.io/blog/the-true-cost-of-not-having-tms-software ; https://www.datatruck.io/blog/automated-document-processing-invoice-rejection ; https://www.getlogistiq.app/blog/trucking-invoicing-mistakes-small-carriers ; https://loadstop.com/blog/quote-to-cash-automation-freight-brokers ; https://www.freightwaves.com/news/building-a-back-office-that-doesnt-fall-apart-when-you-add-trucks ; https://www.keelway.com/solutions/dispatch-software ; https://www.blacktoppilot.com/software/small-fleets

Integrations (official unless noted): https://developers.google.com/workspace/gmail/api/auth/scopes ; https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get ; https://learn.microsoft.com/en-us/graph/api/resources/mail-api-overview?view=graph-rest-1.0 ; https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0 ; https://static.developer.intuit.com/output_html/qbo/docs/get-started/start-developing-your-app.html ; https://developers.samsara.com ; https://kb.samsara.com/hc/en-us/articles/360043860111-Get-Started-with-the-Samsara-API ; https://developer.gomotive.com/docs/oauth-20 ; https://developer.gomotive.com/reference/overview-1 ; https://www.dat.com/api-integration ; https://developer.truckstop.com/reference/general-overview ; https://www.mcleodsoftware.com/why-mcleod/resources/press-releases/mcleod-software-announces-new-digital-freight-matching-web-service-for-powerbroker/ ; secondary: https://www.hashlogics.com/answers/mcleod-aljex-and-dat-apis-what-a-real-integration-involves ; https://www.hashlogics.com/answers/samsara-motive-and-mcleod-apis-what-a-real-integration-involves ; https://cdn.bfldr.com/8CX31GU6/as/bz2fvkfsxws74nzcn2kn6f8/DAT_API_Integration_Overview_One-Pager_2025

Competitors: https://aiagentsforfirms.com/freight-brokers/ ; https://gptprompts.ai/ai-tools-for-freight-brokers ; https://www.freightvero.com/compare/ ; https://www.freightvero.com/guides/tms-pricing-freight-brokers/ ; https://www.freightvero.com/alternatives/happyrobot/ ; https://hemut.com/alternatives/datatruck ; https://www.americantruckersllc.com/blog/best-dispatch-software-small-trucking-companies-2026.html ; https://www.goaugment.com/partners/mcleod

LangGraph: https://docs.langchain.com/oss/python/langchain/structured-output ; https://reference.langchain.com/python/langchain-core/language_models/chat_models/BaseChatModel/with_structured_output ; https://langchain-ai.github.io/langgraph/concepts/functional_api/ ; https://langchain-ai.github.io/langgraphjs/how-tos/review-tool-calls/?ref=blog.langchain.dev ; https://sobalabs.ai/blog/langgraph-interrupts-production/ ; https://www.agentnotebook.dev/tutorials/langgraph-human-in-the-loop ; https://codehalwell.github.io/AgentGuides/langgraph-guide/python/chapter-07-human-in-the-loop/

Compliance: https://compliantdriversprogram.com/dot-recordkeeping/ ; https://www.fleetrabbit.com/industry/transportation-and-logistics/record-retention-fmcsa ; https://www.growtrucking.com/regulations ; https://www.datatruck.io/blog/fmcsa-regulations-every-carrier-must-know

Full per-source notes: `~/workspace/research_notes/truckingops-phase0-research-20261203-1814/notes/sources.md`.
