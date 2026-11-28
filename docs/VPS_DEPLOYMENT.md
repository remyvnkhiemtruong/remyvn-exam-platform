# Public IP deployment — 27 November 2026

Recommended final command: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-and-deploy.ps1`. It runs the complete local Chrome/database verification first and calls the existing deployment script only on success. The recheck confirmed that a verification failure stops before VPS changes. See [DEBUG_RECHECK_2026-11-28.md](DEBUG_RECHECK_2026-11-28.md).

28 November — UI/UX 2.0: source changes require fresh acceptance before deployment. The deployment archive now includes the real WebP room preview, and public checks cover the cross-exam bank. The latest one-worker production web build passed. Docker/database and browser acceptance remain blocked; SSH is denied before authentication. No UI/UX 2.0 publication is confirmed. See TEST_REPORT.md.

Target requested by the owner: `36.50.135.241`. The agent's sandbox rejects outbound SSH before authentication. The provided PowerShell script must run in the owner's normal terminal. It uses interactive OpenSSH authentication; the SSH password is never embedded in the repository or archive.

## Inspected server

The owner's SSH output shows Ubuntu 26.04, Node 22.22.1, approximately 2 GB RAM plus 4 GB swap, and 19 GB free disk. Nginx already owns ports 80/443 and forwards other sites to 3000/3080. Docker is absent. An existing IP certificate is configured at `/etc/letsencrypt/live/htnv-ip/`.

The exam app therefore uses **https://36.50.135.241:8443**, Nginx on the host, and loopback ports 3100 (web) and 4100 (API). PostgreSQL and Redis have no host port mappings. Existing Nginx server blocks and applications are preserved. The installer verifies that the current certificate covers the IP, is trusted through the existing public-IP HTTPS service, and has more than 24 hours remaining; it stops if those checks fail. Certificate issuance and renewal for the existing sites remain managed by the existing host configuration. Monitor that renewal: this installer does not replace it.

## Run from Windows

In the project directory:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-vps.ps1
```

Enter the SSH password when OpenSSH asks. The script packages source files, transfers them by SCP, verifies SHA-256, and runs `infrastructure/deploy/install-vps.sh`. The remote installer adds Ubuntu's `docker.io` and `docker-compose-v2` packages if needed. It builds API and web sequentially with Node 24 images; the web build uses one page worker and a 1 GB Node heap limit.

It creates an isolated Compose project `thi-tmkhiem`, applies migrations, creates a restricted application database role, provisions the two accounts and two original papers, starts services, tests/reloads the additional Nginx listener, and opens 8443/tcp only if UFW is active. A provider firewall may also need that port allowed. It never deletes existing containers, volumes or other Nginx sites. A conflicting target directory or initially occupied target port stops installation.

## Accounts and papers

Update 27 November 2026: provisioning now covers **all eight subjects**, one original practice paper per subject. The six new papers use `vsat-<subject>-original-01-2026` for `toan`, `tieng-anh`, `vat-li`, `hoa-hoc`, `sinh-hoc`, `dia-li`. All have 25 questions and 150 raw points; mathematics allows 90 minutes, the other five 60 minutes. These are basic exercises, with some topics revisited across question formats, rather than calibrated ability tests. The published Literature/History paper objects were compared with the previous compiled version and remain unchanged; existing credentials and attempts are retained.

The portal update adds clearer subject cards, a three-step practice guide, larger mobile labels, subject filter buttons and a reset action. Less-used filters are collapsible. Practice papers are no longer mislabeled as official illustration papers. The reference room layout is unchanged. Local validation passed 35 Node tests, type checks and lint. Browser screenshots of the deployed revision remain pending.

Deploy and verify this update using `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-vps.ps1 -Screenshots`. Public checks now inspect all eight paper descriptions. The browser check tests subject selection, filter reset and mobile overflow, and saves four images in `verification-results/public-screenshots/`. It uses the existing locally installed Playwright Chromium and leaves TLS verification enabled. The screenshot script creates no exam attempts and does not sign users in.

- `hocsinh`: role `STUDENT`.
- `giaovien`: role `TEACHER`. Authentication and the role are real; the current phase does not provide the teacher authoring/grading dashboard.
- `vsat-ngu-van-original-01-2026`: 21 questions, 90 minutes, 150 raw points, including a manually graded 30-point essay.
- `vsat-lich-su-original-01-2026`: 25 questions, 60 minutes, 150 raw points.

The owner selected original papers rather than verbatim import from the supplied Tuyensinh247 article. All passages and questions are authored for this deployment. They retain the existing `2026-reference-v1` content structure and independent `2027-reference-v1` room adapter. The papers are practice material and have not been academically calibrated. Literature results remain pending until the manual grading workflow is implemented; no essay score is fabricated.

Random, distinct account passwords are generated on the server in `/opt/thi-tmkhiem/accounts.env` with root-only permissions. After successful deployment SCP downloads that file to `.work/deploy/accounts.env`, which is ignored by git and excluded from packaging. Do not publish it. Production database credentials stay in `/opt/thi-tmkhiem/production.env`. Development accounts and the local `.env` are not deployed.

Provisioning runs in one transaction, never resets an existing password, refuses account role/credential conflicts, and refuses to change an existing immutable paper snapshot. Later question changes require a new version and a reviewed publication path.

## Verification and operations

The latest owner-run deployment applied migrations, provisioned both accounts and both original papers, and reported all four containers healthy. Nginx configuration passed, but the immediate request from the VPS to its own public IP on 8443 was refused. Public access has not yet been confirmed. To resume without rebuilding, run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/finish-deployment.ps1` from the project directory. It downloads credentials, reloads Nginx, checks trusted HTTPS through loopback with the public IP as the TLS identity (including retries), then checks public access from the owner's computer. TLS verification remains enabled. If only the external connection fails, inspect the provider firewall for inbound TCP 8443.

`scripts/verify-deployment.mjs` checks trusted public HTTPS, readiness, portal/login/V-SAT pages, both paper descriptions and absence of answer keys, and both accounts' login/session/logout. It writes `verification-results/public-deployment.json` without credentials or cookies. It creates no exam attempts. A failed check is reported as failure even if containers have started.

The source archive and manifest live under `.work/deploy/`. Releases live in `/opt/thi-tmkhiem/releases/<hash>`; `current` points to the last successfully started release. Compose volumes persist independently of releases. Nginx configuration failures restore only this installer's previous file. This is not a database rollback system; never roll back schema changes without reviewing migration compatibility.

For service status on the server:

```sh
docker compose --env-file /opt/thi-tmkhiem/production.env -f /opt/thi-tmkhiem/current/infrastructure/deploy/compose.yml ps
```

This first public deployment does not establish production load capacity, off-host backups, standby failover, or the requested one-minute RPO. Those remain separate deployment tasks. Run backups before storing real exam results.

## Source references

- User-supplied practice format reference: https://thi.tuyensinh247.com/de-minh-hoa-ky-thi-v-sat-2025-tat-ca-cac-mon-c31a83957.html (accessed 27 November 2026; original content selected instead of copying).
- V-SAT primary structure sources remain in [exams/VSAT.md](exams/VSAT.md); no structure change in this deployment.
- History facts checked against https://www.un.org/en/about-us/un-charter/ and https://asean.org/about-asean/; Vietnamese historical dates use standard textbook chronology. The texts are original summaries, not quotations.
- Ubuntu package availability: https://packages.ubuntu.com/source/resolute/docker-compose-v2 and https://packages.ubuntu.com/resolute-updates/docker.io (accessed 27 November 2026).

Current status: locally prepared and checked; public deployment and account creation are not confirmed until the remote installer and public verification pass.

The first owner-run VPS build installed Docker successfully but stopped at Prisma generation: the source archive filter had omitted `schema.prisma`. The filter now includes `.prisma`; packaging validates required files and migrations, inspects the actual tar archive, and compares the archived schema bytes with the workspace source before SSH upload. Rerun the same PowerShell deployment command to transfer the corrected release; persistent credentials and volumes are retained.

The next owner-run deployment built the images and started PostgreSQL/Redis, then stopped loading the migration CLI. The installer extracts file-only archives under `umask 077`, which can create parent directories readable only by root; copying those permissions into an image prevents its `node` runtime user from resolving modules. Both Dockerfiles now normalize source readability before installing dependencies and verify runtime module/file access as `USER node` during the build. Migration also uses the existing package-aware Prisma resolver with an explicit schema path. Remote execution of this revision remains pending.

Local checks for this change: 28 Node tests passed; lint, formatting, API/web type checks, API compilation, PowerShell parsing and Compose configuration validation passed. A new local web build was blocked by `EPERM` when writing the pre-existing `.next/server/app/(portal)` directory; the previous owner-run full web build passed. Local Git Bash also failed to create an MSYS named object under the sandbox, so the deployment command checks `bash -n` on the VPS before running the installer. Clean Linux image builds and public checks remain pending.
