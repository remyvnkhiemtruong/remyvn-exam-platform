#!/usr/bin/env bash
set -euo pipefail
umask 077
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
ip=36.50.135.241
base=/opt/thi-tmkhiem
stage=$(cd "$(dirname "$0")/../.." && pwd -P)
cert=/etc/letsencrypt/live/htnv-ip/fullchain.pem
nginx_site=/etc/nginx/conf.d/thi-tmkhiem.conf
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $(id -u) == 0 ]] || fail 'Run as root.'
[[ -f "$stage/package.sha256" ]] || fail 'Missing deployment manifest.'
release_id=$(cat "$stage/package.sha256")
[[ "$release_id" =~ ^[a-f0-9]{64}$ ]] || fail 'Invalid release identifier.'
release="$base/releases/${release_id:0:16}"
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 26.04 ]] || fail 'This installer targets the inspected Ubuntu 26.04 server.'
[[ -f "$cert" ]] || fail 'Existing IP certificate is missing.'
openssl x509 -in "$cert" -noout -checkip "$ip" | grep -q 'does match' || fail 'Existing certificate does not cover the IP.'
openssl x509 -in "$cert" -noout -checkend 86400 || fail 'Existing IP certificate expires within 24 hours; renew it first.'
curl --fail --silent --show-error --output /dev/null "https://$ip/" || fail 'Existing public-IP TLS certificate is not trusted or its service is unavailable.'
nginx -t
for port in 3100 4100 8443; do
  if ss -H -lnt "sport = :$port" | grep -q . && [[ ! -f "$base/.managed-install" ]]; then fail "Port $port is already occupied. Nothing was replaced."; fi
done
if [[ -e "$base" && ! -f "$base/.managed-install" ]]; then fail 'Target directory exists without this installer marker.'; fi
if [[ -e "$nginx_site" && ! -f "$base/.managed-install" ]]; then fail 'Nginx target file already exists; refusing to replace it.'; fi
mkdir -p "$base/releases"
touch "$base/.managed-install"
chmod 700 "$base"
if ! command -v docker >/dev/null; then
  apt-get update
  apt-cache show docker.io >/dev/null || fail 'Ubuntu Docker package is unavailable.'
  apt-cache show docker-compose-v2 >/dev/null || fail 'Ubuntu Compose package is unavailable.'
  apt-cache show docker-buildx >/dev/null || fail 'Ubuntu Buildx package is unavailable.'
  apt-get install -y --no-install-recommends docker.io docker-compose-v2 docker-buildx
  systemctl enable --now docker
fi
docker compose version
docker buildx version
if [[ ! -d "$release" ]]; then
  mkdir "$release"
  tar -xzf "$stage/source.tar.gz" -C "$release"
fi
if [[ ! -f "$base/production.env" ]]; then
  db_password=$(openssl rand -hex 24)
  app_password=$(openssl rand -hex 24)
  google_enc_key=$(openssl rand -hex 32)
  printf 'PUBLIC_IP=%s\nPOSTGRES_PASSWORD=%s\nAPP_DB_PASSWORD=%s\nGOOGLE_TOKEN_ENCRYPTION_KEY=%s\nACCOUNTS_ENV=%s/accounts.env\n' \
    "$ip" "$db_password" "$app_password" "$google_enc_key" "$base" > "$base/production.env"
fi
if ! grep -Eq '^GOOGLE_TOKEN_ENCRYPTION_KEY=.+' "$base/production.env"; then
  google_enc_key=$(openssl rand -hex 32)
  if grep -Eq '^GOOGLE_TOKEN_ENCRYPTION_KEY=' "$base/production.env"; then
    sed -i "s|^GOOGLE_TOKEN_ENCRYPTION_KEY=.*|GOOGLE_TOKEN_ENCRYPTION_KEY=${google_enc_key}|" "$base/production.env"
  else
    if [[ -s "$base/production.env" && -n "$(tail -c1 "$base/production.env")" ]]; then
      printf '\n' >> "$base/production.env"
    fi
    printf 'GOOGLE_TOKEN_ENCRYPTION_KEY=%s\n' "$google_enc_key" >> "$base/production.env"
  fi
fi
if [[ ! -f "$base/accounts.env" ]]; then
  printf 'STUDENT_USERNAME=hocsinh\nSTUDENT_PASSWORD=%s\nTEACHER_USERNAME=giaovien\nTEACHER_PASSWORD=%s\n' "$(openssl rand -hex 12)" "$(openssl rand -hex 12)" > "$base/accounts.env"
fi
chmod 600 "$base/production.env" "$base/accounts.env"
set -a
source "$base/production.env"
set +a
[[ "$APP_DB_PASSWORD" =~ ^[a-f0-9]{48}$ ]] || fail 'Unexpected database secret format.'
[[ -n "${GOOGLE_TOKEN_ENCRYPTION_KEY:-}" ]] || fail 'Missing GOOGLE_TOKEN_ENCRYPTION_KEY in production.env.'
compose() { docker compose --env-file "$base/production.env" -f "$release/infrastructure/deploy/compose.yml" "$@"; }
compose config --quiet
# Build separately: the inspected VPS has 1-2 GB RAM and existing applications.
compose build api
compose build web
compose up -d --wait db redis
compose run --rm --no-deps migrate
# App role can read/write application records but cannot create or alter tables.
compose exec -T db psql -v ON_ERROR_STOP=1 -U exam_owner -d exam <<SQL
SELECT 'CREATE ROLE exam_app LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'exam_app')\gexec
ALTER ROLE exam_app PASSWORD '$APP_DB_PASSWORD';
GRANT CONNECT ON DATABASE exam TO exam_app;
GRANT USAGE ON SCHEMA public TO exam_app;
ALTER DEFAULT PRIVILEGES FOR ROLE exam_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO exam_app;
ALTER DEFAULT PRIVILEGES FOR ROLE exam_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO exam_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO exam_app;
GRANT DELETE ON TABLE
  "Session",
  "QuestionBankItem",
  "ExamAccessGrant",
  "GoogleIntegration",
  "OnlineClass",
  "OnlineClassSession",
  "OnlineClassAttendance",
  "OnlineClassMember",
  "OnlineClassTeacher",
  "Contest",
  "DiscussionThread",
  "DiscussionMessage",
  "Notification",
  "StudentRoster",
  "ClassEnrollmentRequest",
  "UploadAsset"
TO exam_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
SQL
compose run --rm --no-deps provision
compose up -d --wait api
compose up -d --wait web
# Test new configuration atomically, restoring only our own file on failure.
if [[ -f "$nginx_site" ]]; then cp -p "$nginx_site" "$base/nginx.previous.conf"; fi
install -m 644 "$release/infrastructure/deploy/nginx.conf" "$nginx_site"
if ! nginx -t; then
  if [[ -f "$base/nginx.previous.conf" ]]; then cp -p "$base/nginx.previous.conf" "$nginx_site"; else rm -- "$nginx_site"; fi
  fail 'Nginx configuration rejected; previous configuration restored.'
fi
systemctl reload nginx
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then ufw allow 8443/tcp; fi
ln -sfn "$release" "$base/current"
curl --fail --silent --show-error --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 10 --resolve "$ip:8443:127.0.0.1" "https://$ip:8443/api/v1/ready"
printf '\n'
curl --fail --silent --show-error --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 10 --resolve "$ip:8443:127.0.0.1" --output /dev/null "https://$ip:8443/login"
docker compose --env-file "$base/production.env" -f "$release/infrastructure/deploy/compose.yml" ps
printf '\nDeployment ready: https://%s:8443\nCredentials are stored in %s/accounts.env (root-only).\n' "$ip" "$base"
