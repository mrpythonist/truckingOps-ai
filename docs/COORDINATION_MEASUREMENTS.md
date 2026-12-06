# Coordination measurements — 42/42 checks correct (100.0%)

Generated 2026-12-05T11:04:27.187Z by `npm run measure:coordination` (v0.8.4).
12 synthetic scenarios through the real API (test database).

| Scenario | Checks |
| --- | --- |
| duplicate-prevention-same-key | 5/5 |
| duplicate-prevention-different-keys | 1/1 |
| atomic-claim | 4/4 |
| task-lifecycle | 4/4 |
| handoff-lifecycle | 4/4 |
| handoff-validation | 3/3 |
| stale-version-conflict | 4/4 |
| state-versioning | 2/2 |
| exception-routing-role | 2/2 |
| exception-routing-default-and-none | 4/4 |
| workflow-recovery | 5/5 |
| history-completeness | 4/4 |

## Failures

None.

