# Permission Matrix (v0.3.1)

Enforced by the API on every request: permission keys are checked, not
role names. The matrix is seeded by migration `001_platform.sql` (plus
`012_phase2_permissions.sql` for the Phase 2 keys and
`020_document_infrastructure.sql` for the Phase 4 document keys) and this
document is the human-readable record. If the seed and this document
disagree, the seed wins and this document must be updated in the same change.

Trailers are covered by `trucks:view` / `trucks:manage` and customers by
`brokers:view` / `brokers:manage` (the 001 seed descriptions say so);
there are no separate trailer or customer permission keys.

## Roles

- **Owner:** full access within the tenant.
- **Dispatcher:** runs loads and drivers; cannot approve invoices or see payment detail.
- **Office/AR Clerk:** billing, invoicing, receivables, including invoice approval.
- **Safety:** compliance flags and driver qualification; no financial surfaces.
- **Platform Admin:** TruckingOps internal operator. Tenant data only through the audited admin path. No tenant business permissions by default.

## Matrix

| Permission           | Owner | Dispatcher | Office/AR Clerk | Safety | Platform Admin |
| -------------------- | :---: | :--------: | :-------------: | :----: | :------------: |
| loads:view           |  yes  |    yes     |       yes       |   no   |       no       |
| loads:create         |  yes  |    yes     |       no        |   no   |       no       |
| loads:edit           |  yes  |    yes     |       no        |   no   |       no       |
| loads:approve        |  yes  |     no     |       no        |   no   |       no       |
| invoices:view        |  yes  |     no     |       yes       |   no   |       no       |
| invoices:create      |  yes  |     no     |       yes       |   no   |       no       |
| invoices:edit        |  yes  |     no     |       yes       |   no   |       no       |
| invoices:approve     |  yes  |     no     |       yes       |   no   |       no       |
| invoices:submit      |  yes  |     no     |       yes       |   no   |       no       |
| accounting:view      |  yes  |     no     |       yes       |   no   |       no       |
| accounting:manage    |  yes  |     no     |       yes       |   no   |       no       |
| payments:view        |  yes  |     no     |       yes       |   no   |       no       |
| payments:record      |  yes  |     no     |       yes       |   no   |       no       |
| drivers:view         |  yes  |    yes     |       no        |  yes   |       no       |
| drivers:manage       |  yes  |     no     |       no        |   no   |       no       |
| fleets:view          |  yes  |    yes     |       no        |  yes   |       no       |
| fleets:manage        |  yes  |     no     |       no        |   no   |       no       |
| trucks:view          |  yes  |    yes     |       no        |  yes   |       no       |
| trucks:manage        |  yes  |     no     |       no        |   no   |       no       |
| brokers:view         |  yes  |    yes     |       yes       |   no   |       no       |
| brokers:manage       |  yes  |     no     |       yes       |   no   |       no       |
| workflows:view       |  yes  |    yes     |       yes       |  yes   |       no       |
| workflows:manage     |  yes  |     no     |       no        |   no   |       no       |
| approvals:configure  |  yes  |     no     |       no        |   no   |       no       |
| exceptions:view      |  yes  |    yes     |       yes       |  yes   |       no       |
| exceptions:manage    |  yes  |    yes     |       yes       |   no   |       no       |
| documents:view       |  yes  |    yes     |       yes       |  yes   |       no       |
| documents:upload     |  yes  |    yes     |       yes       |   no   |       no       |
| documents:process    |  yes  |    yes     |       yes       |   no   |       no       |
| documents:delete     |  yes  |     no     |       no        |   no   |       no       |
| integrations:manage  |  yes  |     no     |       no        |   no   |       no       |
| agents:view          |  yes  |    yes     |       yes       |  yes   |       no       |
| agents:configure     |  yes  |     no     |       no        |   no   |       no       |
| approvals:view       |  yes  |    yes     |       yes       |  yes   |       no       |
| approvals:decide     |  yes  |     no     |       yes       |   no   |       no       |
| approvals:configure  |  yes  |     no     |       no        |   no   |       no       |
| users:manage         |  yes  |     no     |       no        |   no   |       no       |
| organization:manage  |  yes  |     no     |       no        |   no   |       no       |
| audit:view           |  yes  |     no     |       yes       |   no   |      yes       |
| compliance:view      |  yes  |    yes     |       no        |  yes   |       no       |
| admin:tenants:view   |  no   |     no     |       no        |   no   |      yes       |
| admin:tenants:manage |  no   |     no     |       no        |   no   |      yes       |

## Rules

- A Dispatcher attempting to approve an invoice is denied (tested in `apps/api/tests/tenancy.test.ts`).
- An Office/AR Clerk attempting the same is allowed where the matrix says so.
- Cross-tenant access is always denied regardless of role: a user can only act inside their own organization. Platform Admin tenant reads go through the audited admin path and are written to the audit log.
- MFA is required for Platform Admin accounts and for any user who approves financial actions (invoice approval and submission). Enforcement (v0.3.2): a Platform Admin without MFA enabled cannot sign in (403). MFA is set up while the account is still an Owner — the setup flow needs a signed-in session — and the account is promoted to Platform Admin only after MFA is enabled. There is no way to create a Platform Admin in the app UI; promotion is an operator step (direct role change in the database), documented here so it is not done by accident. Financial-action MFA is enforced at the approval decision endpoint (v0.3.4), not at login, so onboarding (register then sign in) is not blocked by an MFA setup step.
