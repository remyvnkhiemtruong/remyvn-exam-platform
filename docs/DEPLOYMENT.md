# Deployment

A target VPS has been inspected for the owner's requested public-IP deployment. See [VPS_DEPLOYMENT.md](VPS_DEPLOYMENT.md) for the isolated port-8443 setup, production account provisioning and current verification status. No successful remote deployment is claimed until the installer and public checks pass. This repository does not publish automatically.

## Development

Follow the README. `scripts/setup-dev.mjs` creates a private local `.env` only if absent. Use Node 24 LTS and pnpm 10.26.1. The current workstation's global pnpm references a missing Corepack file; use `npx pnpm@10.26.1` once network access is restored. Do not copy the development passwords into production.

The API loads the root `.env` through Node's env-file option; Next config loads it for local development. Production environment variables should be injected by the process manager or Docker. NEXT_PUBLIC values are normally embedded into the client bundle: set institutional branding at build time as well as runtime. The neutral default name remains valid if no school name is supplied.

## Before a production build

- Install and audit the actual dependency graph; generate and commit `pnpm-lock.yaml`.
- Dockerfiles now use `pnpm install --frozen-lockfile`; build both images in CI and audit the resolved dependencies before release.
- Run the full integration, browser, visual, accessibility and load checks. Verify repeated/concurrent submits and interrupted network behavior against the real database.
- Provision accounts separately; seed development accounts only in development/test. No production account-provisioning UI is available in this phase.
- Use a PostgreSQL migration role separately from the restricted application role. Protect secrets outside source, configure TLS and make API/DB/Redis ports internal.

## Provided Compose topology

db and redis keep named persistent volumes. `migrate` must succeed before API starts. API readiness checks DB and configured Redis; web starts after API readiness. Only loopback ports are exposed by default. Redis has AOF enabled but is not the durable answer store.

For the production nginx profile, place real `tls.crt` and `tls.key` in `infrastructure/nginx/certs/` (ignored by git), configure the actual hostname, set `NODE_ENV=production` and `WEB_ORIGIN=https://<actual-host>`, then review the resolved configuration. Enable with `docker compose --profile production up --build -d`. The provided nginx TLS listener forwards `/api/` to API and other traffic to Next.js. The browser's Origin must exactly match WEB_ORIGIN. A hostname or certificate is not invented for this setup.

The images currently retain build/development tooling. They are functional source definitions, not hardened/minimized release images. Reproducible builds, image digest pinning, scanning and deployment approval belong in the operator's release procedure.

## Backup, restore and RPO

`node infrastructure/backup/backup.mjs` streams pg_dump to an atomic local file under backups/. Restore takes an explicit replacement flag; read the script and verify the configured database before using it. Neither script was executed against a database here.

A daily/full logical dump cannot deliver RPO ≤1 minute. For that target, configure continuous WAL archiving or managed PostgreSQL PITR, encrypted off-host storage, retention/monitoring and recovery rehearsals. Measure archive lag and test recovery on an independent server in Vietnam. The standby topology, data location, storage and provider are not yet selected; the RPO target remains unverified.

Keep browser IndexedDB drafts and database backups conceptually separate. A local unsynchronized answer submitted after deadline is not automatically eligible for grading. Define any exceptional manual process in the school's exam regulations before live exams.
