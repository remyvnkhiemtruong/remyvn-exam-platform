# Production Operations Runbook — REMYVN Exam Platform

## 1. Memory Budget (1 GB – 2 GB RAM VPS)

| Service | `mem_limit` | Runtime Tuning |
|---|---|---|
| `api` (NestJS) | `384m` | `NODE_OPTIONS=--max-old-space-size=256`, `connection_limit=5` |
| `web` (Next.js) | `384m` | `NODE_OPTIONS=--max-old-space-size=256` |
| `db` (PostgreSQL 17) | `256m` | `shared_buffers=128MB`, `work_mem=4MB`, `max_connections=50` |
| `redis` (Redis 7) | `96m` | `--maxmemory 64mb --maxmemory-policy allkeys-lru` |

- **Rule:** Never run concurrent Docker builds (`api` and `web`) on a 1 GB RAM host. Build and restart `api` first, confirm `/api/v1/ready` returns `200`, then build and restart `web`.
- **Log Rotation:** All services use Docker `json-file` with `max-size: 10m`, `max-file: 3` (max 30 MB per container).

## 2. Health & Readiness Endpoints

- `GET /api/v1/health` — Liveness probe (`status`, `version`, `uptimeSeconds`). Exempt from rate limiting (`@SkipThrottle`).
- `GET /api/v1/ready` — Readiness probe verifying PostgreSQL (`SELECT 1`, 2.5s timeout) and Redis (`PING`, 2s timeout, automatic bounded reconnect).
- `GET /api/v1/system/time` — Authoritative server timestamp for exam timers.

## 3. Pre-Migration Backup & Restore Drill

Before applying any Prisma migration on production:

```bash
mkdir -p /opt/thi-tmkhiem/backups
TS=$(date -u +%Y%m%dT%H%M%SZ)
docker exec thi-tmkhiem-db-1 sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' \
  > "/opt/thi-tmkhiem/backups/exam_${TS}.dump"
sha256sum "/opt/thi-tmkhiem/backups/exam_${TS}.dump" > "/opt/thi-tmkhiem/backups/exam_${TS}.dump.sha256"
```

Apply additive migrations only:

```bash
docker compose --env-file /opt/thi-tmkhiem/.env -f infrastructure/deploy/compose.yml \
  --profile tools run --rm --no-deps migrate
```

## 4. Safe Release Rollback

```bash
bash infrastructure/deploy/rollback-vps.sh <previous_release_hash>
```

Never run `prisma migrate reset` or drop production tables during rollback. All schema changes must remain additive and backward-compatible.

## 5. Incident Triage

| Symptom | Likely Cause | Immediate Check |
|---|---|---|
| `502 Bad Gateway` | `api` or `web` restarting / OOM | `docker ps -a`, `docker inspect --format='{{.State.OOMKilled}}' <container>` |
| `503` on `/api/v1/ready` | Postgres or Redis unreachable | `docker logs --tail 50 thi-tmkhiem-api-1` |
| `429 Too Many Requests` | Rate limit burst / proxy header mismatch | Verify Nginx `X-Forwarded-For` and Redis `throttle:*` keys |
| Disk full | Old Docker build cache / unpruned releases | `df -h`, `docker builder prune -f` |
