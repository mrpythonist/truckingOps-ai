# Agent Marketplace (v1.1.0)

Reusable agent templates with versioned releases and per-organization
deployments. The marketplace is how a tested agent configuration reaches
a customer: deliberately, one version at a time, never silently.

## Concepts

- **Template.** Wraps one catalog agent (see `AGENT_SPECIFICATIONS.md`
  §3) with a name, description, and default configuration. The eight
  catalog agents are seeded as standard templates, each with a released
  v1.0.0 that mirrors the agent as shipped.
- **Version.** An explicit release of a template: `draft` →
  `released` → `deprecated`. A version carries its own config and a
  changelog. Only a `released` version can be deployed.
- **Deployment.** Pins one released version to one organization, with
  an optional per-organization config override and a status of
  `active` or `paused`. One deployment per template per organization:
  deploying a newer version upgrades the pinned version in place
  (audited), it does not create a second deployment.

## Rules

- A draft version cannot be deployed. A deprecated version cannot be
  deployed. Releasing a version twice is rejected; deprecating a draft
  is rejected.
- Deploying a version does not change what the agent does on its own:
  the deployment records which version is pinned and which config
  override applies. The agent service reads the pinned version when it
  runs (wiring is outside this version's scope — the pin is the
  contract).
- Pausing a deployment stops new runs from using that template version
  for the organization; it does not cancel runs already in flight.

## Performance comparison

`GET /v1/admin/marketplace/templates/:id/performance` compares
deployments of one template using real `agent_executions` rows for the
template's agent in each deployed organization:

- `executions`, `completed`, `failed` — counts.
- `success_rate` — completed / (completed + failed); `null` until a
  run has finished.
- `avg_duration_seconds` — mean of (ended − started) over finished
  runs; `null` until a finished run with timestamps exists.
- `avg_cost_cents` — mean of recorded `estimated_cost_cents`;
  `null` until a run has a recorded cost. Runs with no recorded cost
  are excluded from the mean, not counted as zero.

A template with no deployments reports empty deployments and zero
totals. Nothing here is estimated or projected: no runs means no
performance, and the response says so with nulls.

## API (Platform Admin only)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/admin/marketplace/templates` | Create a template |
| GET | `/v1/admin/marketplace/templates` | List templates (with version counts) |
| GET | `/v1/admin/marketplace/templates/:id` | Template detail with versions |
| POST | `/v1/admin/marketplace/templates/:id/versions` | Create a draft version |
| POST | `/v1/admin/marketplace/templates/:id/versions/:versionId/release` | Release a draft |
| POST | `/v1/admin/marketplace/templates/:id/versions/:versionId/deprecate` | Deprecate a release |
| POST | `/v1/admin/marketplace/organizations/:organizationId/deployments` | Deploy a released version |
| GET | `/v1/admin/marketplace/deployments?organization_id=` | List deployments |
| POST | `/v1/admin/marketplace/deployments/:id/status` | Pause / resume |
| GET | `/v1/admin/marketplace/templates/:id/performance` | Performance comparison |

Every write is audited (`marketplace.template.create`,
`marketplace.version.create/release/deprecate`,
`marketplace.deployment.create/status`).

## Security notes

- All endpoints require the Platform Admin role; tenant tokens get
  403, unauthenticated requests 401 (asserted in tests).
- The organization in a deployment call is a URL parameter, not a
  body field: `tenantContext` rejects a body `organization_id` that
  differs from the admin's session organization (the same lesson as
  Phase 10 pilot measurements).
- Template keys and version labels are validated (lowercase key,
  version like `1.2.0`); config is stored as JSONB and never executed.
