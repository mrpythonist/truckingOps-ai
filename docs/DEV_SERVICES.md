# Development Services — Local Setup

Provisioned 2026-12-04 (Phase 1 prerequisite). This VM has no Docker, so
PostgreSQL and Redis are installed natively via apt as the documented
equivalent. **Docker was deliberately NOT installed** (too heavy for this VM:
~8 GB RAM total, under 500 MB available at provisioning time). The Docker
Compose equivalents for these services live in `docker-compose.yml` (written
by the main Phase 1 work); the native services below match them in host,
port, database and user names so code needs no changes between the two.

## What was installed

| Service    | Package                  | Version                                                           |
| ---------- | ------------------------ | ----------------------------------------------------------------- |
| PostgreSQL | `postgresql-16` (Ubuntu) | 16.15 (`psql (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)`) |
| Redis      | `redis-server` (Ubuntu)  | 7.0.15 (`redis-cli 7.0.15`)                                       |

## Install commands (reproducible)

```bash
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-16 redis-server
```

The packages' post-install auto-start was blocked by `policy-rc.d` in this
environment, so both services were started manually (see below). `psql` and
`redis-cli` are on `PATH` (`/usr/bin/psql`, `/usr/bin/redis-cli`).

## Starting the services

```bash
# PostgreSQL (cluster 16/main, port 5432)
pg_ctlcluster 16 main start
pg_isready -h 127.0.0.1 -p 5432   # -> accepting connections

# Redis (port 6379, daemonized via /etc/redis/redis.conf)
redis-server /etc/redis/redis.conf
redis-cli PING                   # -> PONG
```

Both services survive a shell exit (PostgreSQL runs under systemd as
`postgresql@16-main.service`; Redis runs daemonized). They do **not**
auto-start on VM reboot unless re-enabled; re-run the two start commands
above after a restart.

## Low-memory tuning (VM has ~8 GB RAM, ~450 MB available)

PostgreSQL — `/etc/postgresql/16/main/conf.d/truckingops-lowmem.conf`
(owned by `postgres:postgres`, mode 644):

```ini
shared_buffers = 64MB
work_mem = 2MB
maintenance_work_mem = 32MB
max_connections = 50
effective_cache_size = 256MB
```

Verified applied with `SHOW shared_buffers` etc. (64MB / 2MB / 32MB / 50 /
256MB). Measured footprint after start: ~60 MB RSS total across the
PostgreSQL processes.

Redis — set live and persisted with `CONFIG REWRITE` into
`/etc/redis/redis.conf`:

```ini
maxmemory 64mb
maxmemory-policy noeviction
```

Measured footprint after start: ~8 MB RSS.

> Update 2026-12-04 (Phase 1 build): the policy was changed from
> `allkeys-lru` to `noeviction` (`CONFIG SET maxmemory-policy noeviction`
>
> - `CONFIG REWRITE`). BullMQ requires `noeviction`: `allkeys-lru` can
>   evict queued job data. Verified with `CONFIG GET maxmemory-policy`.

## Databases and role

| Item            | Value                                    |
| --------------- | ---------------------------------------- |
| Host            | `127.0.0.1`                              |
| PostgreSQL port | `5432`                                   |
| Redis port      | `6379`                                   |
| Role            | `truckingops` (login)                    |
| Dev database    | `truckingops_dev` (owner `truckingops`)  |
| Test database   | `truckingops_test` (owner `truckingops`) |

Created with:

```sql
CREATE ROLE truckingops LOGIN PASSWORD '<generated>';
CREATE DATABASE truckingops_dev OWNER truckingops;
CREATE DATABASE truckingops_test OWNER truckingops;
```

The password is a generated 32-character random string. It is stored **only**
in `~/workspace/truckingops-ai/.env` (mode 600) as `DATABASE_URL` /
`TEST_DATABASE_URL` / `DB_*`. It is not recorded anywhere else. `.env` is
covered by `.gitignore` (`.env` and `.env.*` entries) and must never be
committed. Login as `truckingops` to both databases was verified with `psql`.

## Connection details (no password — see `.env`)

```text
DATABASE_URL=postgres://truckingops:<password>@127.0.0.1:5432/truckingops_dev
TEST_DATABASE_URL=postgres://truckingops:<password>@127.0.0.1:5432/truckingops_test
REDIS_URL=redis://127.0.0.1:6379
```

## Verification (2026-12-04)

- `pg_isready -h 127.0.0.1 -p 5432` -> `accepting connections`
- `psql -h 127.0.0.1 -U truckingops -d truckingops_dev` -> logged in as
  `truckingops`, database `truckingops_dev`; same for `truckingops_test`
- `redis-cli PING` -> `PONG`; `INFO server` -> `redis_version:7.0.15`,
  `tcp_port:6379`

## VM replacement 2026-12-04 — re-provisioning

The VM was replaced on 2026-12-04 (PostgreSQL data directory dated
05:17 UTC, after the 07:40 run). Everything under `~` survived (working
copy, `.env`, `node_modules`, the agent venv). Everything outside `~`
did not: the PostgreSQL data directory (`/var/lib/postgresql`), the
low-memory config in `/etc/postgresql`, and the Redis config in
`/etc/redis` were all reset to package defaults. Symptoms: `psql -U
truckingops` failed with password authentication (the role did not
exist), `SHOW shared_buffers` returned 128MB, Redis was not running.

Re-provisioning (same day, ~10:50 PKT) repeated the steps above:

1. `pg_ctlcluster 16 main start` and `redis-server /etc/redis/redis.conf`.
2. Re-created `/etc/postgresql/16/main/conf.d/truckingops-lowmem.conf`
   and restarted the cluster (`shared_buffers` needs a restart, not a
   reload); verified 64MB / 2MB.
3. Re-created the role and both databases from the password in `.env`
   (script: goal workspace
   `hidden_files/reprovision-2026-12-04.py`; the password is never
   printed or stored anywhere else).
4. Redis: `CONFIG SET maxmemory 64mb`, `CONFIG SET maxmemory-policy
noeviction`, `CONFIG REWRITE`.
5. Re-applied migrations 001–010 on `truckingops_dev` (`npm run
db:migrate`) and verified the seed (`npm run db:seed`).
6. Re-ran all Phase 1 tests: API 27/27, shared 3/3, agents 3/3 — all
   pass on the fresh databases.

A fix landed during this re-provisioning: the API entry points did not
load the repo-root `.env` (only the test harness did), so the documented
`npm run db:migrate` / `npm run dev` steps failed with "Invalid
configuration" unless the shell already had the variables.
`apps/api/src/loadEnv.ts` now loads `.env` (existing shell variables
win); it is imported first by `src/index.ts`, `src/db/migrate-cli.ts`,
and `src/db/seed-cli.ts`. See CHANGELOG [0.3.0].

## VM replacements 2 and 3 on 2026-12-04 (Phase 4 run)

The VM was replaced twice more during the Phase 4 run (mid-afternoon
and again ~15:45 PKT): `psql`, `redis-cli`, `tesseract`, `/etc/postgresql`
and `/var/lib/postgresql` all gone again each time; `~` intact both
times. The second replacement also wiped the first `apt-get update`:
the stock `ubuntu.sources` lists TWO mirrors
(`azure.archive.ubuntu.com` and `mirror.cogentco.com`) and the cogentco
mirror hangs, so a plain `apt-get update` stalls for 10+ minutes. The
fix is an azure-only sources file (see below); with it, update takes
~12 s.

Fast restore (script: goal workspace `hidden_files/restore-services.sh`):

1. `.deb` packages and apt lists are cached under `~/workspace/apt-cache`
   (23 debs: postgresql-16 + deps, redis-server + deps, tesseract-ocr +
   deps; 19 list files). The script restores the lists, installs from
   the cache with `--no-download` (dpkg fallback), and re-applies the
   low-memory config, Redis limits, and the role/databases.
2. `npm run db:migrate` from the repo root (re-applies 001–020 on the
   fresh dev DB; the test suite migrates the test DB itself).
3. Verify: `pg_isready`, `redis-cli PING`, `tesseract --version`
   (5.3.4), full API suite.

If the cache is ever stale (newer package versions wanted), delete
`~/workspace/apt-cache` and re-run the apt install once, then copy
`/var/cache/apt/archives/*.deb` and `/var/lib/apt/lists/*_Packages
*_InRelease *_Release*` back into it.

## Notes / limitations

- No live Postgres migration or integration test has been run yet — that is
  Phase 1 work, now unblocked by this setup.
- The working copy at `~/workspace/truckingops-ai/` currently has **no `.git`
  directory** (not a git repository), so nothing here can be pushed until the
  main Phase 1 work re-establishes the repo link. Nothing in this setup was
  pushed to GitHub.
