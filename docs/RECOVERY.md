# Recovery Procedures (v0.2.5)

## API down, database up

1. Check health: `curl http://localhost:3001/health`.
2. Read the API logs (`LOG_LEVEL=info` by default; structured JSON).
3. Restart the API: `npm run dev --workspace=@truckingops/api`.
4. If the port is busy, find the process: `lsof -i :3001` (or `ss -ltnp | grep 3001`).

## PostgreSQL down

1. Check: `pg_isready -h 127.0.0.1 -p 5432`.
2. Start: `pg_ctlcluster 16 main start` (this VM; services do not auto-start after a reboot).
3. Check the cluster log: `/var/log/postgresql/postgresql-16-main.log`.
4. If the database is corrupted, restore from the latest `pg_dump` (see `docs/BACKUP_AND_RETENTION.md`).

## Redis down

1. Check: `redis-cli PING` (expect `PONG`).
2. Start: `redis-server /etc/redis/redis.conf`.
3. The API keeps serving while Redis is down: the rate limiter logs the
   failure and allows requests, and queue enqueueing fails loudly so the
   caller knows the job was not accepted. Do not treat that as normal;
   fix Redis before relying on rate limits or background jobs.

## Bad migration

1. Do not edit a migration that has already run. Write a new migration.
2. To roll back the most recent migration in development only:
   `npm run db:migrate:down --workspace=@truckingops/api`.
3. In any shared environment, roll back only with a reviewed migration,
   never by hand.

## Rollback of a release

There is no production deployment in Phase 1, so there is nothing to roll
back. The deploy pipeline (`deploy.yml`) stops before any deploy step and
says so. A real rollback procedure (previous image, migration compat
window, data migration plan) is part of Phase 7.

## Data loss

- Audit logs are append-only; a deleted audit row is a data-integrity
  incident, not a cleanup. Investigate before restoring.
- Soft-deleted records (`deleted_at`) are recoverable by clearing the
  timestamp through a reviewed, audited operation.
