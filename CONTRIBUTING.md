# Contributing

Read AGENTS.md and docs/ARCHITECTURE.md. Keep changes within the active phase. Use English identifiers and Vietnamese UI strings. Do not add fake APIs or claimed statistics. Record primary sources before changing exam formats.

After installing dependencies, run lint, typecheck, relevant tests and build. Use a dedicated test database for integration/browser tests. Commit the genuine pnpm lockfile after its first successful generation. Never commit .env, personal reference images, answer exports or database dumps.

If a check cannot run, record its exact blocker rather than marking it passed. Screenshot baselines need human review of the intended UI; do not update snapshots just to hide a regression.
