# Document Agent Measurements (v0.5.5)

Measured with `npm run measure:document-agent` (apps/api/scripts/measure-document-agent.ts)
over the synthetic fixture set in tests/fixtures/documents-expected.json.
Machine-readable results: docs/document-agent-measurements.json. Each fixture
was run 5 times; timings are wall-clock on this VM. No database, no network,
no LLM.

# Document-agent measurements (2026-12-04T17:23:09.909Z)

Extractor: deterministic rules-based — LLM cost $0.00/document, 0 tokens/document.
Infrastructure cost was not measured in this run and is not claimed.
Runs per fixture: 5. Fixtures: 20.

| Fixture | Method | Classified | Fields correct | Outcome | Pages | Mean ms |
| ------- | ------ | ---------- | -------------- | ------- | ----- | ------- |
| bol-1 | pdf | bol | 17/17 (100.0%) | valid | 1 | 36.1 |
| bol-3page | pdf | bol | 17/17 (100.0%) | valid | 3 | 29 |
| bol-multipage | pdf | bol | 17/17 (100.0%) | needs_review | 2 | 30 |
| bol-partial | pdf | bol | 17/17 (100.0%) | needs_review | 1 | 31.8 |
| bol-scanned | pdf-ocr | bol | 17/17 (100.0%) | valid | 1 | 1318.9 |
| bol-signed-pod | pdf | bol | 17/17 (100.0%) | needs_review | 1 | 35.4 |
| detention-1 | pdf | detention_approval | 5/5 (100.0%) | valid | 1 | 27.3 |
| invoice-1 | pdf | invoice | 9/9 (100.0%) | valid | 1 | 29.8 |
| invoice-wrong-total | pdf | invoice | 9/9 (100.0%) | needs_review | 1 | 30.2 |
| lumper-1 | pdf | lumper_receipt | 6/6 (100.0%) | valid | 1 | 30.1 |
| pod-1 | pdf | pod | 10/10 (100.0%) | valid | 1 | 27.7 |
| pod-image | ocr | pod | 10/10 (100.0%) | valid | 1 | 708.9 |
| pod-lowres | ocr | pod | 10/10 (100.0%) | valid | 1 | 439.4 |
| pod-noisy | ocr | pod | 9/10 (90.0%) | valid | 1 | 700.5 |
| pod-unsigned | pdf | pod | 10/10 (100.0%) | needs_review | 1 | 27.2 |
| rc-1 | pdf | rate_confirmation | 9/9 (100.0%) | valid | 1 | 29.1 |
| receipt-nontucking | pdf | unknown | — | — | 1 | 28.6 |
| scale-1 | pdf | scale_ticket | 8/8 (100.0%) | valid | 1 | 27.9 |
| scale-mismatch | pdf | scale_ticket | 8/8 (100.0%) | needs_review | 1 | 26.3 |
| unknown-1 | pdf | unknown | — | — | 1 | 26.5 |

Classification: 20/20 (100.0%). Field accuracy: 205/206 (99.5%). Outcomes: 18/18. Pages: 18/18. Mean processing time: 182 ms; median 28.9 ms; max 1688.5 ms.

Mismatches in pod-noisy:
- condition: expected "Good, no damage noted", got "Good, no: damage noted"
