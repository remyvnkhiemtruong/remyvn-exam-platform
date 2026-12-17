#!/usr/bin/env bash
set -euo pipefail

# Safe Release Rollback Script for REMYVN Exam Platform
# Usage: ./rollback-vps.sh <release_hash>
# Note: Rebuilds and restarts api first, verifies /api/v1/ready, then web,
# and only flips the current symlink after health checks succeed.
# Additive DB migrations remain backward-compatible; never run prisma migrate reset.

APP_ROOT="${APP_ROOT:-/opt/thi-tmkhiem}"
ENV_FILE="${ENV_FILE:-${APP_ROOT}/production.env}"
NGINX_SITE="${NGINX_SITE:-/etc/nginx/conf.d/thi-tmkhiem.conf}"
TARGET_RELEASE="${1:-}"

if [[ -z "$TARGET_RELEASE" ]]; then
  echo "Available releases:"
  ls -1t "${APP_ROOT}/releases" 2>/dev/null || echo "  (none)"
  echo "Usage: $0 <release_dir_name>"
  exit 1
fi

if [[ "$TARGET_RELEASE" == */* || "$TARGET_RELEASE" == *..* ]]; then
  echo "ERROR: Invalid release directory name: ${TARGET_RELEASE}" >&2
  exit 1
fi

RELEASE_PATH="${APP_ROOT}/releases/${TARGET_RELEASE}"
COMPOSE_PATH="${RELEASE_PATH}/infrastructure/deploy/compose.yml"

if [[ ! -d "$RELEASE_PATH" ]]; then
  echo "ERROR: Release directory not found: ${RELEASE_PATH}" >&2
  exit 1
fi

if [[ ! -f "$COMPOSE_PATH" ]]; then
  echo "ERROR: Compose file not found: ${COMPOSE_PATH}" >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Production env file not found: ${ENV_FILE}" >&2
  exit 1
fi

compose() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_PATH" "$@"
}

echo "Validating Compose configuration for ${TARGET_RELEASE}..."
compose config --quiet

echo "Building and restarting API sequentially (low-RAM safe)..."
compose build api
compose up -d --no-deps api

echo "Waiting for API readiness (http://127.0.0.1:4100/api/v1/ready)..."
api_ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 http://127.0.0.1:4100/api/v1/ready >/dev/null 2>&1; then
    api_ready=1
    echo "API READY (HTTP 200)"
    break
  fi
  sleep 2
done

if [[ "$api_ready" -ne 1 ]]; then
  echo "ERROR: API failed readiness check after 60s; aborting rollback without flipping current symlink." >&2
  exit 1
fi

echo "Building and restarting WEB sequentially..."
compose build web
compose up -d --no-deps web

echo "Waiting for WEB readiness (http://127.0.0.1:3100/api/health)..."
web_ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 http://127.0.0.1:3100/api/health >/dev/null 2>&1 || \
     curl -fsS --max-time 5 http://127.0.0.1:3100/login >/dev/null 2>&1; then
    web_ready=1
    echo "WEB READY (HTTP 200)"
    break
  fi
  sleep 2
done

if [[ "$web_ready" -ne 1 ]]; then
  echo "ERROR: WEB failed readiness check after 60s; aborting rollback without flipping current symlink." >&2
  exit 1
fi

NGINX_CONF_SRC="${RELEASE_PATH}/infrastructure/deploy/nginx.conf"
if [[ -f "$NGINX_CONF_SRC" ]]; then
  echo "Restoring Nginx configuration from ${NGINX_CONF_SRC}..."
  NGINX_BACKUP="${APP_ROOT}/nginx.previous.conf"
  had_nginx_site=0
  if [[ -f "$NGINX_SITE" ]]; then
    cp -p "$NGINX_SITE" "$NGINX_BACKUP"
    had_nginx_site=1
  fi
  install -m 644 "$NGINX_CONF_SRC" "$NGINX_SITE"
  if ! nginx -t; then
    echo "ERROR: Nginx configuration test failed; restoring previous configuration and aborting rollback." >&2
    if [[ "$had_nginx_site" -eq 1 ]]; then
      cp -p "$NGINX_BACKUP" "$NGINX_SITE"
    else
      rm -f -- "$NGINX_SITE"
    fi
    exit 1
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl reload nginx
  else
    nginx -s reload
  fi
fi

echo "Switching current symlink -> ${RELEASE_PATH}"
ln -sfn "$RELEASE_PATH" "${APP_ROOT}/current"

compose ps
echo "Rollback to ${TARGET_RELEASE} completed."
