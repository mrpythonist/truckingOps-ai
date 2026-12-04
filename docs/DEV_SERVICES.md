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

## Notes / limitations

- No live Postgres migration or integration test has been run yet — that is
  Phase 1 work, now unblocked by this setup.
- The working copy at `~/workspace/truckingops-ai/` currently has **no `.git`
  directory** (not a git repository), so nothing here can be pushed until the
  main Phase 1 work re-establishes the repo link. Nothing in this setup was
  pushed to GitHub.
