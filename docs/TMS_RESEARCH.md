# Additional TMS Integration Research (v1.2.0)

Research only. No integration work has started for any provider in
this document, no credentials exist, and no dates are promised. This
is the record a future design-partner conversation starts from.

## The gate (applies to all three)

From `INTEGRATION_GUIDE.md` §2: McLeod, DAT, and Truckstop are
partnership- or contract-gated. Work starts only when both of these
exist:

1. A signed partnership / commercial agreement with the provider.
2. A sponsoring design-partner customer who provides test access and
   exercises the integration against their real data.

Until then the adapters stay `planned` in the registry, sync runs for
them are rejected, and the onboarding checklist stops at the
partnership step.

## McLeod

- **What it is:** a transportation management system used by larger
  carriers; the integration would exchange loads, dispatch, and
  settlement data.
- **What is known:** McLeod exposes APIs to customers under its own
  commercial terms; access is not self-serve the way Gmail or
  QuickBooks are.
- **What is not known:** the exact API surface for the data
  TruckingOps needs, pricing, certification requirements, or the
  timeline from first contact to a working sandbox. All of it must be
  established with McLeod and the design-partner customer before any
  build estimate is given.
- **Fit note:** the target customer is a 10–50 truck carrier. A
  customer already on McLeod is at the larger end of that range; the
  integration is valuable only if such a customer sponsors it.

## DAT

- **What it is:** a load board and freight marketplace; the
  integration would exchange load postings and search results.
- **What is known:** DAT offers API access under commercial terms;
  it is not a self-serve signup.
- **What is not known:** the exact API surface, pricing, rate limits,
  and certification steps. All must be established with DAT and the
  design-partner customer.
- **Fit note:** load-board access overlaps with the load-intake agent
  (which reads broker email today). A DAT integration is a second
  intake channel, not a replacement for email intake.

## Truckstop

- **What it is:** a load board and freight marketplace, similar in
  shape to DAT.
- **What is known:** Truckstop offers API access under commercial
  terms; it is not a self-serve signup.
- **What is not known:** the exact API surface, pricing, rate limits,
  and certification steps. All must be established with Truckstop and
  the design-partner customer.
- **Fit note:** same as DAT — a second intake channel. Building both
  DAT and Truckstop before either has a sponsoring customer would be
  speculative work; one at a time, customer-led.

## What "expanded adapter architecture" means in v1.2.0

The registry (`integration_adapters`) plus the per-adapter onboarding
steps and sync-run recording are the architecture: a new adapter is
added as a registry row with a category, a capability, and a status,
and it immediately gets monitoring and onboarding without code
changes. The actual provider client (OAuth flow, API calls, webhook
handling) is still per-provider work, gated as above.
