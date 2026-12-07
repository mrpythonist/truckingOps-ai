# Commercial Website Completion (v0.9.5)

The public website is complete enough for a real customer to read: what the
product does, what it costs, how to reach us, and the legal pages — with
nothing claimed that is not built.

## Pages

| Page | Contents |
| --- | --- |
| `/` (homepage) | Positioning, how it works, all twelve agents (letters only where the docs verify them: E–L), managed-service explanation, pricing pointer, support pointer. |
| `/features` | Every agent and the platform around it (approval center, onboarding, integrations, billing/usage, support center), plus an explicit "What it is not" section. |
| `/pricing` | The four hypothesis tiers (Starter $199, Growth $499, Professional $999, Enterprise custom), labeled as introductory hypotheses confirmed during onboarding. (Existed before v0.9.5; unchanged except by nav.) |
| `/demo` | Demo booking form (existed before v0.9.5). |
| `/contact` | Inquiry form (existed before v0.9.5). |
| `/kb` and `/kb/[slug]` | Public knowledge base (v0.9.4). |
| `/status` | Public service status page (v0.9.4). |
| `/privacy` | Privacy Policy — what data is collected, what it is used for, no sale, no third-party analytics, retention and deletion. |
| `/terms` | Terms of Service — the service, human approval, customer responsibilities, pricing, availability, liability. |
| `/service-agreement` | Service Agreement — what the managed service includes, per-plan response/resolution targets (the same hours as the service configs), customer responsibilities, out-of-scope work. |
| `/dpa` | Data Processing Addendum — controller/processor roles, data categories, security measures, sub-processors (none yet — listed here before any customer data flows to one), breach notification, return/deletion. |

## Honesty rules applied to the site

- **No fake customers or testimonials.** The homepage and features page say plainly that the product is in development and the first pilot customers have not been onboarded yet.
- **No invented results.** No usage statistics, no claimed savings, no uptime figure. The status page says an empty incident list means "no incident recorded", never "all systems operational".
- **Prices are hypotheses.** Every price is labeled introductory and confirmed during onboarding, matching PRICING_MODEL.md.
- **Agent letters only where verified.** The docs verify letters E–L (Invoice Automation through Operations Assistant). Load Intake, Document Management, Driver Communication, and Agent Coordination carry no letter on the site — the docs assign them none. The homepage previously listed eight agents A–H with wrong letters for F–H (Payment Follow-Up is Agent I, Compliance is Agent J, Intelligence is Agent K) and omitted four agents; v0.9.5 corrects the list to all twelve.
- **Legal pages are the platform's own, not legal advice.** Each carries a "last updated" date and a note that it will be reviewed by a lawyer before the first paying customer is onboarded. Lawyer review is an Aqib-only blocker (see below).

## Navigation

SiteNav: Pricing, Features, Knowledge base, Status, Request a demo, Contact, Sign in.
SiteFooter: Pricing, Features, Knowledge base, Status, Contact, Privacy, Terms, Service agreement, Data processing, Sign in. The footer keeps the development disclaimer and the "we never sell autonomous dispatch, load booking, or compliance certification" line.

## What is NOT here yet (blocked, not faked)

- **Lawyer review of the four legal pages.** They are written from what the platform actually does, but no lawyer has reviewed them. Do not onboard a paying customer on these pages alone.
- No customer testimonials, case studies, or logos — none exist yet.
- No live demo environment and no self-serve signup on the marketing site (demo and contact forms store requests for operators to work).
- No analytics on the site.

## Verification

`npm run build` in `apps/web` passes (all routes compile, including the five new pages). Typecheck, ESLint, and Prettier run at the Phase 8 close.
