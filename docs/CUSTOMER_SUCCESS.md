# Customer Success (v1.0.2)

**Status: MONITORING TOOLING BUILT — no customers to monitor yet.**
Customer health is computed from real platform records only, and
every metric says whether it was measured. With no customers, the
health endpoint reports empty, not healthy. Testimonials do not
exist and cannot be written until a customer gives written
permission.

## Customer health

`GET /v1/admin/commercial/customer-health/:organizationId`
(Platform Admin only) aggregates, for one customer organisation:

| Metric | Source | When it is "not measured" |
| --- | --- | --- |
| Agent executions (count, by status) | `agent_executions` | Never — zero is a real count. |
| Workflow success rate | `workflow_executions` (`completed` / finished) | No finished executions yet. |
| Human interventions pending | `approvals` with `status = 'pending'` | Never — zero is a real count. |
| Onboarding state | `onboarding_checklists` (status, steps complete) | No checklist started yet. |
| Open support issues | `support_tickets` open + `customer_feedback` new | Never — zero is a real count. |
| Time saved per load | `pilot_measurements` (`time_saved_minutes_per_load`) | No baseline and actual supervision figures recorded. |
| Processing accuracy | Document classification / extraction measurements | No documents processed yet. |

A health report with `time_saved_minutes_per_load: null` and
`time_saved_measured: false` is the honest report for a customer
whose baseline was never recorded. It is never filled in from an
estimate.

## Review cadence (process, for the first customer)

- **Weekly:** executions and workflow success rate, pending
  approvals and their age, open tickets and feedback, onboarding
  checklist progress. Anything pending over 48 hours is chased.
- **Monthly:** time saved (baseline vs actual), processing accuracy,
  supervision minutes per load, cost per load. Written into the
  pilot report (`docs/FIRST_PAID_PILOT.md`).
- **At pilot end:** the closing conversation and the customer's own
  words, recorded with permission. The pilot report is the success
  record — not this dashboard.

## Issue resolution

Issues arrive as support tickets and customer feedback
(Phase 8 v0.9.4). The admin triages them in the support console;
the customer sees the ticket status. An issue is resolved when the
customer says it is resolved, not when the ticket is closed
internally — record the customer's confirmation as a ticket reply.

## Onboarding improvement

Every completed onboarding checklist is reviewed: which steps took
longest, which steps were skipped and why, what the customer asked
for that the checklist did not cover. Improvements go into the
checklist definition and this document. Onboarding time is measured
from real checklists (`started_at` to `completed_at`) — the
reduction target in v1.0.5 is measured against that, not against a
guess.

## Testimonials

Testimonials are collected only with the customer's written
permission, in their own words, naming the metric they agreed to
share. No testimonial is written before the pilot ends, and no
testimonial is published on the marketing site until the customer
has seen the exact wording. There are currently no testimonials.

## Traceability

| Checklist item (v1.0.2) | Status | Evidence |
| --- | --- | --- |
| Monitor customer agent executions | DONE | Customer health endpoint, `agent_executions` |
| Monitor workflow success rates | DONE | Customer health endpoint, `workflow_executions` |
| Review human intervention requirements | DONE | Pending approvals in the health report |
| Review processing accuracy | DONE (reporting) | Health report; accuracy unmeasured until documents exist |
| Measure time saved | DONE (reporting) | `pilot_measurements`; null until baseline + actual exist |
| Monitor service quality | DONE | Open tickets + feedback in the health report |
| Resolve customer issues | DONE (process) | Support console, Phase 8 v0.9.4 |
| Improve onboarding | DONE (process) | This document; measured from real checklists |
| Collect testimonials with permission | BLOCKED | No customer yet; permission rule in this document |
