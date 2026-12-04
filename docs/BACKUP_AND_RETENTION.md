# Backup and Retention (v0.2.1)

## Backups

PostgreSQL is the only stateful store that must be backed up in Phase 1
(Redis holds only queues and rate-limit counters; object storage holds
documents and is versioned by the provider in production).

- **Development (this VM):** no automated backup. The databases hold only
  synthetic test data. Rebuild with `npm run db:migrate`.
- **Staging/production (Phase 7):** nightly `pg_dump` (custom format) plus
  continuous WAL archiving to object storage; point-in-time recovery
  tested quarterly. The backup job and its restore test are part of the
  Phase 7 infrastructure work, not claimed here.

### Manual backup (development)

```bash
pg_dump -h 127.0.0.1 -U truckingops -d truckingops_dev -Fc \
  -f truckingops_dev-$(date +%F).dump
```

### Manual restore (development)

```bash
dropdb -h 127.0.0.1 -U truckingops truckingops_dev
createdb -h 127.0.0.1 -U truckingops truckingops_dev
pg_restore -h 127.0.0.1 -U truckingops -d truckingops_dev truckingops_dev-<date>.dump
```

## Data retention

| Data                          | Retention                                                             | Enforcement                                                                                      |
| ----------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Audit logs                    | Life of the tenant plus the contract retention period                 | Never deleted by a routine job; deletion is a platform-admin operation with its own audit record |
| Idempotency keys              | At least 30 days                                                      | Retention job (Phase 2); keys older than 30 days may be removed                                  |
| Refresh tokens                | Until expiry or revocation                                            | Revoked/expired rows are purged by a retention job (Phase 2)                                     |
| Completed queue jobs          | BullMQ removes completed/failed jobs after 1000 entries per type      | BullMQ `removeOnComplete` / `removeOnFail` settings                                              |
| Documents in object storage   | Per tenant contract; default 7 years for invoice-supporting documents | Retention policy enforced by the document service (Phase 4)                                      |
| Soft-deleted business records | Retained until the tenant's retention period ends                     | Hard delete is a platform-admin operation, never automatic in Phase 1                            |

## What is NOT backed up in Phase 1

- Redis (rebuildable from the database and queues).
- Local MinIO data on a developer machine (development documents only).
- The `.env` file: it is local-only and gitignored. Losing it means regenerating the development secrets, not losing data.
