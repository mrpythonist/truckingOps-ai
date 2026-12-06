# Natural Language Operations Assistant (v0.8.3)

The Operations Assistant answers natural-language questions about the
tenant's own operations data. **It is deterministic, not a free-form
LLM: there is no model call, no API key, and $0 cost.** A question is
normalized and matched against an allowlisted intent catalog; the
answer is computed from database rows with parameterized queries.

## Supported intents

| Intent | Question it answers | Needs permission |
| --- | --- | --- |
| `overdue_invoices` | Which invoices are overdue? | `invoices:view` |
| `outstanding_balance` | How much is outstanding? | `invoices:view` |
| `delayed_loads` | Which loads are delayed? | `loads:view` |
| `missing_pod` | Which loads are missing a POD? | `loads:view` |
| `load_status` | Status of one load by load number | `loads:view` |
| `revenue_summary` | Revenue for today | `intelligence:view` |
| `truck_utilization` | How busy are the trucks? | `intelligence:view` |
| `driver_documents` | Drivers with expiring/expired/missing documents | `compliance:view` |
| `exceptions_summary` | Open exceptions | `exceptions:view` |
| `invoice_status` | Status of one invoice by invoice number | `invoices:view` |

`GET /v1/assistant/supported` returns the catalog with an example
question per intent. Anything outside the catalog is `unsupported`,
never guessed.

## Safety rules

- **No raw SQL from the question.** The question only selects an
  intent and, for load/invoice status, an identifier that is passed
  as a bound parameter to an exact-match lookup (`lower(x) =
  lower($2)`). There is no query path a question can reach that was
  not allowlisted.
- **Injection-looking input is refused first.** Patterns for comment
  markers (`--`, `/*`), `UNION SELECT`, `DROP TABLE`, `DELETE FROM`,
  `INSERT INTO`, and `OR 1=1` make the question `unsupported` before
  any parsing. A plain apostrophe in a normal question ("driver's
  documents") is fine.
- **Per-intent permission gates.** A caller without the intent's data
  permission gets `rejected` with the required permission named —
  never data, never a hint about whether the data exists. (Safety
  asking about invoices is the tested case.)
- **Every answer cites its source rows** (`{source_table, row_id}`).
  Aggregate answers cite the contributing row ids, capped at 100
  with `citations_truncated` set when capped.
- **Every question is logged** to `assistant_queries` — answered,
  unsupported, or rejected — with the question, intent, status,
  answer, and citations. The log is the audit trail for what the
  assistant claimed.

## Data

Migration 039 (`db/migrations/039_assistant_queries.sql`):

- `assistant_queries` — question, intent (NULL when unsupported),
  status (`answered` / `unsupported` / `rejected`), answer JSONB,
  citations JSONB.
- Permission: `assistant:ask` (Owner, Dispatcher, Office/AR Clerk,
  Safety). The endpoint gate is `assistant:ask`; the data gates are
  per intent, checked in the service.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/assistant/ask` | Ask a question (logged; returns intent, status, answer, citations) |
| GET | `/assistant/history` | The tenant's question history, latest first |
| GET | `/assistant/supported` | The intent catalog with example questions |

## Agent L — `apps/agents/ops_assistant/`

Pure functions in `parser.py` (`normalize_question`,
`looks_like_injection`, `parse_question`) mirror the API parser
exactly — same normalization, same injection patterns, same pattern
order; `graph.py` runs parse → answer → review over structured rows
the caller assembled and ends `answered`, `unsupported`, or
`rejected`. An empty result set is a valid answer ("0 delayed
loads"), never a block. Registered in `apps/agents/main.py`
(`POST /agents/ops-assistant/run`).

## Web

`/assistant` (nav: Assistant): ask box, the latest answer with its
sources, the supported-questions list, and recent question history.

## Verified

- `apps/api/tests/assistant.test.ts` (12) — all pass: overdue invoices
  with citations, outstanding balance with buckets, delayed loads and
  missing PODs, load status found/not-found, revenue and utilization,
  driver documents, exceptions summary, unsupported questions logged,
  SQL-injection-looking input refused (and the invoices table still
  intact afterwards), Safety rejected on invoice questions (needs
  `invoices:view`) while the same role gets driver-document answers,
  supported list (10 intents) and history, cross-tenant isolation.
- `apps/agents/tests/test_ops_assistant.py` (10) — all pass; full
  agent suite 144/144. `tests/migrations.test.ts` updated (39
  migrations, 54 permissions). Migration 039 applied on dev; down/up
  round-trip verified on `truckingops_test`.

## Bugs found by the tests

- **CDL plural (real parser bug, found by the tests)**: the
  driver-documents patterns used `\bcdl\b`, which does not match
  "CDLs" — so "Which drivers have expiring CDLs?" parsed to nothing
  in both the TypeScript service and the Python mirror. Both now use
  `\bcdls?\b`.
- **`classifyExpiry` returns an object (real service bug, found by
  the tests)**: the driver-documents answer compared the returned
  `{ state, daysUntilExpiry }` object to the string `'valid'`, which
  is never equal — every driver was flagged. It now reads `.state`.
- **Wrong negative-case role (test bug)**: the rejection test used
  the Dispatcher, but migration 025 granted the Dispatcher
  `invoices:view` — the Dispatcher legitimately gets invoice answers.
  The test now uses Safety, which has no `invoices:view`.

## Known limitations

- Ten intents only, all in English, matched by regex — phrasing
  outside the catalog is refused rather than interpreted. There is
  no synonym handling beyond the patterns, and no follow-up or
  conversational context (each question stands alone).
- Revenue and utilization answers are for today only; there is no
  "last week" or date-range phrasing yet.
- The down migration for 039 removes the `assistant:ask` permission
  and the question log; the log is lost with it.
