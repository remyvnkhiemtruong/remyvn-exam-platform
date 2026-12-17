# Production Operations Runbook — REMYVN Exam Platform

## 1. Memory Budget (1 GB – 2 GB RAM VPS)

Steady-state runtime container budget is **896 MiB** total (`192m + 64m + 384m + 256m`), staying safely below 1 GB RAM so the Linux kernel, Nginx, and Docker daemon keep headroom.

| Service                           | `mem_limit` | Runtime Tuning                                                                                                                                                         |
| --------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api` (NestJS)                    | `384m`      | `NODE_OPTIONS=--max-old-space-size=256`, `UV_THREADPOOL_SIZE=4` (prevents scrypt threads from starving fs/DNS), `connection_limit=8&pool_timeout=15&connect_timeout=5` |
| `web` (Next.js)                   | `256m`      | `NODE_OPTIONS=--max-old-space-size=160`, healthcheck `GET /api/health` (30s interval, `start_period: 30s`)                                                             |
| `db` (PostgreSQL 17)              | `192m`      | `shared_buffers=48MB`, `maintenance_work_mem=24MB`, `work_mem=2MB`, `max_connections=30`, `effective_cache_size=128MB`                                                 |
| `redis` (Redis 7)                 | `64m`       | `--maxmemory 32mb --maxmemory-policy allkeys-lru --save "" --appendonly no` (ephemeral counters; avoids BGREWRITEAOF fork OOM)                                         |
| `migrate` / `provision` (`tools`) | `256m`      | One-shot migration/provisioning containers run sequentially before restarting `api`                                                                                    |

- **Swap Requirement for Live Builds:** Building Next.js (`web.Dockerfile` runs `next build --webpack` with `NODE_OPTIONS=--max-old-space-size=1024`) on a 1 GB – 2 GB RAM host requires at least **2 GB of active swap** (verify with `swapon --show` / `free -h` before running `compose build`). Without swap, live container builds can trigger the host OOM killer.
- **Sequential Builds Only:** Never run concurrent Docker builds (`api` and `web`) on a 1 GB – 2 GB RAM host. Build and restart `api` first, confirm `/api/v1/ready` returns `200`, then build and restart `web`.
- **Log Rotation:** All services use Docker `json-file` with `max-size: 10m`, `max-file: 3` (max 30 MB per container).

## 2. Health & Readiness Endpoints

- `GET /api/v1/health` — API liveness probe (`status`, `version`, `uptimeSeconds`). Exempt from rate limiting (`@SkipThrottle`).
- `GET /api/v1/ready` — API readiness probe verifying PostgreSQL (`SELECT 1`, 2.5s timeout) and Redis (`PING`, 2s timeout, automatic bounded reconnect).
- `GET /api/v1/system/time` — Authoritative server timestamp for exam timers.
- `GET http://127.0.0.1:3000/api/health` (container-internal) — Lightweight Next.js liveness probe used by Docker healthcheck (avoids full SSR `/login` overhead every probe).

## 3. Pre-Migration Backup & Restore Drill

Production environment secrets live in `/opt/thi-tmkhiem/production.env` (never `.env`).

Before applying any Prisma migration on production, create a verified dump (plus `.sha256` checksum and optional uploads archive):

```bash
cd /opt/thi-tmkhiem/current
BACKUP_DIR=/opt/thi-tmkhiem/backups node infrastructure/backup/backup.mjs --with-uploads
```

`backup.mjs` auto-detects `infrastructure/deploy/compose.yml` + `/opt/thi-tmkhiem/production.env` (overridable via `COMPOSE_FILE` and `ENV_FILE`), enforces restrictive owner-only permissions (`0700` on the backup directory, `0600` on `.dump`, `.tar.gz`, and `.sha256` files), cleans up `.partial` files on failure, and writes matching `.sha256` checksums.

Apply additive migrations only:

```bash
docker compose --env-file /opt/thi-tmkhiem/production.env -f /opt/thi-tmkhiem/current/infrastructure/deploy/compose.yml \
  --profile tools run --rm --no-deps migrate
```

To test or execute an atomic database restore (verifies `.sha256` if present, stops `api`, terminates active DB backends, streams `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + `pg_restore --no-owner --no-privileges -f -` + `exam_app` least-privilege grants inside a single `psql --single-transaction -v ON_ERROR_STOP=1` transaction so any failure rolls back cleanly, and restarts `api`):

```bash
cd /opt/thi-tmkhiem/current
node infrastructure/backup/restore.mjs /opt/thi-tmkhiem/backups/<dump_file>.dump --confirm-replace-database
```

## 4. Safe Release Rollback

```bash
bash /opt/thi-tmkhiem/current/infrastructure/deploy/rollback-vps.sh <previous_release_hash>
```

`rollback-vps.sh` uses `--env-file /opt/thi-tmkhiem/production.env`, builds and restarts `api` first, waits for `http://127.0.0.1:4100/api/v1/ready` (exiting non-zero without flipping `/opt/thi-tmkhiem/current` on failure), then builds and restarts `web`, verifies `web` readiness, atomically backs up `/etc/nginx/conf.d/thi-tmkhiem.conf` and installs/validates (`nginx -t`) + reloads the target release's `nginx.conf` (restoring the previous Nginx config and aborting on failure), and flips `/opt/thi-tmkhiem/current` cleanly at the end.

Never run `prisma migrate reset` or drop production tables during rollback. All schema changes must remain additive and backward-compatible.

## 5. Incident Triage

| Symptom                              | Likely Cause                               | Immediate Check                                                                                       |
| ------------------------------------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `502 Bad Gateway`                    | `api` or `web` restarting / OOM            | `docker ps -a`, `docker inspect --format='{{.State.OOMKilled}}' <container>`                          |
| `503` on `/api/v1/ready`             | Postgres or Redis unreachable              | `docker logs --tail 50 thi-tmkhiem-api-1`                                                             |
| `504 Gateway Timeout` on sync/import | Upstream read timeout exceeded             | Verify Nginx `90s` timeout blocks for `/api/v1/admin/online-classes/` and `/api/v1/admin/roster/bulk` |
| `429 Too Many Requests`              | Rate limit burst / proxy header mismatch   | Verify Nginx `X-Forwarded-For` and Redis `throttle:*` keys                                            |
| Google OAuth token encryption error  | Missing `GOOGLE_TOKEN_ENCRYPTION_KEY`      | Verify `GOOGLE_TOKEN_ENCRYPTION_KEY` is populated in `/opt/thi-tmkhiem/production.env`                |
| Disk full                            | Old Docker build cache / unpruned releases | `df -h`, `docker builder prune -f`                                                                    |
