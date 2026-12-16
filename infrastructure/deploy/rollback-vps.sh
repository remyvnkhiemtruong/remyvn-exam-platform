#!/usr/bin/env bash
set -euo pipefail

# Safe Release Rollback Script for REMYVN Exam Platform
# Usage: ./rollback-vps.sh <release_hash>
# Note: Only switches application release symlink and restarts containers.
# Additive DB migrations remain backward-compatible; never run prisma migrate reset.

APP_ROOT="${APP_ROOT:-/opt/thi-tmkhiem}"
TARGET_RELEASE="${1:-}"

if [[ -z "$TARGET_RELEASE" ]]; then
  echo "Available releases:"
  ls -1dt "${APP_ROOT}/releases"/* 2>/dev/null || echo "  (none)"
  echo "Usage: $0 <release_dir_name>"
  exit 1
fi

RELEASE_PATH="${APP_ROOT}/releases/${TARGET_RELEASE}"
if [[ ! -d "$RELEASE_PATH" ]]; then
  echo "ERROR: Release directory not found: ${RELEASE_PATH}"
  exit 1
fi

echo "Switching current symlink -> ${RELEASE_PATH}"
ln -sfn "$RELEASE_PATH" "${APP_ROOT}/current"

cd "${APP_ROOT}/current"
docker compose --env-file "${APP_ROOT}/.env" -f infrastructure/deploy/compose.yml up -d --build --no-deps api web

echo "Waiting for API readiness..."
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4100/api/v1/ready >/dev/null 2>&1; then
    echo "API READY (HTTP 200)"
    break
  fi
  sleep 2
done

curl -fsS -o /dev/null -w "WEB /login HTTP=%{http_code}\n" http://127.0.0.1:3100/login
echo "Rollback to ${TARGET_RELEASE} completed."
