# RemyVN Exam Platform

Full-stack monorepo for the internal online examination and practice platform (**THI.TMKHIEM.ID.VN**), supporting V-SAT, HSA, and QDA exam workflows with an isolated Exam Core.

- **Repository:** https://github.com/remyvnkhiemtruong/remyvn-exam-platform
- **Website:** https://thi.tmkhiem.id.vn
- **Tech Stack:** Next.js, NestJS, TypeScript, PostgreSQL 17, Prisma, Redis 7, pnpm, Turborepo, Docker, Vitest, Playwright
- **Author:** Truong Minh Khiem (`RemyVN`)

---

## Features & Scope

- **Exam Registry & Portal:** Multi-exam bank (`/exams`), V-SAT across 8 subjects, search/filter/pagination, exam details, and independent HSA/QDA exam rooms and results (using 2026 reference rules; V-ACT, H-SCA, and THPT are planned).
- **Authentication & Security:** Pre-provisioned accounts (no public signup), HttpOnly session cookies, Origin verification, and CSRF protection.
- **Exam Engine:** Immutable exam versions, owner-scoped attempts, server-enforced deadlines, revision-based answer persistence, IndexedDB offline resilience, idempotent submission, and server-side grading.
- **V-SAT Exam Room:** Continuous scroll layout with fixed header/footer supporting True/False, 4-choice MCQ, dropdown matching, short answer, and essay items.
- **Results & History:** Raw scores, time-gated answer key reveal, pending essay grading state, and history of the 20 most recent attempts.
- **Self-Hosted Assets:** Be Vietnam Pro font and KaTeX are bundled locally (no external CDN dependency during exams).

---

## Prerequisites

- **Node.js 24 LTS** (`>=24 <27`)
- **pnpm 10.26.1** (or `npx pnpm@10.26.1`)
- **PostgreSQL 17** and **Redis 7** (provided via Docker Compose v2; default host ports `55432` and `56379`)

---

## Getting Started

```bash
git clone https://github.com/remyvnkhiemtruong/remyvn-exam-platform.git
cd remyvn-exam-platform

node scripts/setup-dev.mjs
pnpm install
pnpm db:generate
docker compose up -d db redis
pnpm db:migrate
pnpm db:seed
pnpm dev
```

- **Web App:** `http://localhost:3000`
- **API:** `http://localhost:4000/api/v1`
- **Swagger (dev):** `http://localhost:4000/api/docs`

> `setup-dev.mjs` generates `.env` with unique database and development account passwords (`DEV_STUDENT_PASSWORD`, `DEV_OTHER_PASSWORD` for `student.dev` and `other.dev`). Never commit `.env`.

### Running with Docker

```bash
node scripts/setup-dev.mjs
docker compose up --build -d
docker compose --profile development run --rm seed
```

---

## Testing & Deployment

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:vitest
pnpm build

# Integration & E2E (requires isolated test database)
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
```

- **Local full verification:** `node scripts/verify-local.mjs --screenshots` (or `--browser-only --screenshots` for UI-only changes).
- **Gated check & deploy:**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-and-deploy.ps1
  ```

---

## Documentation

| Document | Description |
| --- | --- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | System layers and processing flows |
| [REQUIREMENTS.md](docs/REQUIREMENTS.md) | Scope and planned milestones |
| [DATABASE.md](docs/DATABASE.md) | ERD and snapshot model |
| [API.md](docs/API.md) | Endpoints, permissions, and error contracts |
| [VSAT.md](docs/exams/VSAT.md) / [SECTIONED.md](docs/exams/SECTIONED.md) | V-SAT & HSA/QDA exam specifications |
| [SECURITY.md](docs/SECURITY.md) | Security controls and boundaries |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Server setup and backup procedures |
| [TESTING.md](docs/TESTING.md) / [VERIFICATION.md](docs/VERIFICATION.md) | Verification coverage and test reports |
| [UI_UX_2.0_PLAN.md](docs/UI_UX_2.0_PLAN.md) | UI/UX 2.0 redesign plan |
| [ROADMAP.md](docs/ROADMAP.md) / [FILE_INDEX.md](docs/FILE_INDEX.md) | Roadmap and source tree index |

---

## License

Private/internal platform maintained by Truong Minh Khiem (`RemyVN`).
