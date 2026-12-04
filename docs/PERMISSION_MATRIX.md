# Permission Matrix (v0.2.3)

Enforced by the API on every request: permission keys are checked, not
role names. The matrix is seeded by migration `001_platform.sql` and this
document is the human-readable record. If the seed and this document
disagree, the seed wins and this document must be updated in the same
change.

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
| invoices:approve     |  yes  |     no     |       yes       |   no   |       no       |
| invoices:submit      |  yes  |     no     |       yes       |   no   |       no       |
| payments:view        |  yes  |     no     |       yes       |   no   |       no       |
| payments:record      |  yes  |     no     |       yes       |   no   |       no       |
| drivers:view         |  yes  |    yes     |       no        |  yes   |       no       |
| drivers:manage       |  yes  |     no     |       no        |   no   |       no       |
| trucks:view          |  yes  |    yes     |       no        |  yes   |       no       |
| trucks:manage        |  yes  |     no     |       no        |   no   |       no       |
| brokers:view         |  yes  |    yes     |       yes       |   no   |       no       |
| brokers:manage       |  yes  |     no     |       yes       |   no   |       no       |
| documents:view       |  yes  |    yes     |       yes       |  yes   |       no       |
| documents:upload     |  yes  |    yes     |       yes       |   no   |       no       |
| integrations:manage  |  yes  |     no     |       no        |   no   |       no       |
| agents:view          |  yes  |    yes     |       yes       |  yes   |       no       |
| agents:configure     |  yes  |     no     |       no        |   no   |       no       |
| approvals:view       |  yes  |    yes     |       yes       |  yes   |       no       |
| approvals:decide     |  yes  |     no     |       yes       |   no   |       no       |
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
- MFA is required for Platform Admin accounts and for any user who approves financial actions (invoice approval and submission). Enforcement of that requirement at login is a Phase 2 hardening item; MFA setup and step-up login are implemented in v0.2.3.
