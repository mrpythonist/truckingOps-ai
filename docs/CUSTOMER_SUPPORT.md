# Customer Support (v0.9.4)

The support center: a knowledge base, customer feedback, and a public
service status page — plus a category on support tickets so support
history can tell onboarding help from billing questions.

## Knowledge base

Articles live in `kb_articles` with a slug, title, body, category, and a
`draft` / `published` status. A Platform Admin writes and edits them
(`POST/PATCH /v1/admin/kb-articles`), publishes them
(`POST /v1/admin/kb-articles/:id/status`), and only published articles are
visible publicly (`GET /v1/kb`, `GET /v1/kb/:slug`, optional
`?category=`). Drafts return 404 on the public read — an unfinished article
never leaks.

No articles are seeded. The KB starts empty and grows as operators write
real how-to content from real customer questions.

Categories (shared with ticket categories): `general`, `onboarding`,
`integration`, `billing`, `incident`, `feedback`.

## Customer feedback

A tenant user sends feedback for their own organisation
(`POST /v1/feedback`: `feature_request`, `bug_report`, or `general`) and
lists it (`GET /v1/feedback`). Feedback is scoped by organisation — another
customer cannot see it. A Platform Admin lists all feedback
(`GET /v1/admin/feedback`) and sets its status
(`PATCH /v1/admin/feedback/:id`): `new` → `reviewed` → `planned` →
`shipped`, or `declined` with an `admin_note` so the customer sees why.
The customer sees the status and the note on the `/feedback` page.

## Service incidents and the status page

Incidents live in `service_incidents` with a status
(`investigating` → `identified` → `monitoring` → `resolved`), a severity
(`minor` / `major` / `critical`), and timestamped updates in
`service_incident_updates` (each update records the incident status at the
time it was posted). A Platform Admin creates incidents
(`POST /v1/admin/incidents`), updates them (`PATCH /v1/admin/incidents/:id`,
which sets `resolved_at` when resolved and clears it if the incident is
reopened), and posts updates (`POST /v1/admin/incidents/:id/updates`).

The status page is public: `GET /v1/incidents` and `GET /v1/incidents/:id`
(no authentication), rendered at `/status`.

**No incident is ever seeded or faked.** An empty incidents list means no
incident has been recorded — the page says exactly that, never "all systems
operational". A status page with a fake green history would be a
fabrication; the honest page is an empty one until a real problem happens.

## Routing note (worth knowing before adding another public endpoint)

Public routes cannot live inside the `/v1` router: the root-mounted tenant
routers (`serviceManagement`, `billing`, `usage`, …) apply `requireAuth`
to every `/v1/*` path, so any route mounted after them inherits auth even
if it is registered before its own router's auth middleware. The public
KB and incident routes live on `publicSupportCenterRouter`, mounted
directly on the app in `app.ts` next to the OAuth callbacks (with the API
rate limit applied). The tenant feedback routes stay on
`supportCenterRouter` inside `/v1`.

## Support tickets: optional category

Ticket creation (`POST /v1/support-tickets`) now accepts an optional
`category` from the same six values. The column was added by migration 042
for the v0.9.1 support history; v0.9.4 does not re-add it. A ticket without
a category stores NULL.

## Web

- `/kb` — public article list with a category filter; `/kb/[slug]` — article.
- `/status` — public incident list with updates; open incidents counted.
- `/feedback` — tenant form (type, subject, details) and the organisation's
  feedback with status and admin notes.
- SiteNav / SiteFooter link to Knowledge base and Status; PortalNav links
  to Feedback.

## API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /v1/kb` | Public | Published articles (optional `?category=`) |
| `GET /v1/kb/:slug` | Public | One published article |
| `GET /v1/incidents` | Public | Service incidents |
| `GET /v1/incidents/:id` | Public | Incident with updates |
| `POST /v1/feedback` | Any tenant user | Send feedback |
| `GET /v1/feedback` | Any tenant user | Own organisation's feedback |
| `POST /v1/admin/kb-articles` | Platform Admin | Write an article |
| `GET /v1/admin/kb-articles` | Platform Admin | All articles incl. drafts |
| `PATCH /v1/admin/kb-articles/:id` | Platform Admin | Edit an article |
| `POST /v1/admin/kb-articles/:id/status` | Platform Admin | Publish / unpublish |
| `POST /v1/admin/incidents` | Platform Admin | Record an incident |
| `PATCH /v1/admin/incidents/:id` | Platform Admin | Update an incident |
| `POST /v1/admin/incidents/:id/updates` | Platform Admin | Post an incident update |
| `GET /v1/admin/feedback` | Platform Admin | All feedback |
| `PATCH /v1/admin/feedback/:id` | Platform Admin | Set feedback status + note |

## What is NOT here yet

- No KB articles exist yet — operators write them. No seeded content.
- No incident has been recorded — the status page is empty until a real
  problem happens.
- No email notifications for feedback status changes or new incidents (no
  mail provider is wired; everything is log-mode).
- No support-ticket SLA notifications (see v0.9.1 limitations).

## Tests

`apps/api/tests/supportCenter.test.ts` — 5 tests: drafts stay private and
publishing works, duplicate slugs refused and tenants cannot manage KB,
incidents and updates on the public status page (including resolve/reopen),
feedback creation, isolation, and admin status flow, and the optional
ticket category (accepted, invalid refused, absent stays NULL).
