import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '.work/deploy');
fs.mkdirSync(output, { recursive: true });
const excluded = new Set([
  'node_modules',
  '.git',
  '.work',
  '.next',
  'dist',
  '.turbo',
  'certs',
  'coverage',
]);
const files = [];
function collect(relative) {
  const absolute = path.join(root, relative);
  const info = fs.lstatSync(absolute);
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    for (const entry of fs.readdirSync(absolute).sort())
      if (!excluded.has(entry) && !entry.startsWith('.env')) collect(path.join(relative, entry));
  } else if (
    info.isFile() &&
    !relative.endsWith('.tsbuildinfo') &&
    (/\.(?:ts|tsx|js|mjs|json|yaml|yml|css|md|sql|prisma|toml|sh|ps1|conf|woff2|txt|webp|png|svg)$/.test(
      relative,
    ) ||
      /Dockerfile$/.test(relative))
  ) {
    if (/\.(?:env|pem|key|crt)$/i.test(relative)) throw new Error('Refusing secret material.');
    files.push(relative.replaceAll('\\', '/'));
  }
}
for (const directory of ['apps', 'packages', 'scripts', 'infrastructure']) collect(directory);
for (const file of [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
  '.dockerignore',
]) {
  if (!fs.existsSync(path.join(root, file)))
    throw new Error(`Required deployment file missing: ${file}`);
  files.push(file);
}
const required = [
  'apps/api/prisma/schema.prisma',
  'apps/api/prisma/migrations/migration_lock.toml',
  'apps/api/prisma/provision-production.ts',
  'apps/api/prisma/launch-papers.ts',
  'apps/api/package.json',
  'apps/api/tsconfig.json',
  'apps/web/package.json',
  'apps/web/next.config.ts',
  'apps/web/postcss.config.mjs',
  'apps/web/public/images/vsat-room-preview.webp',
  'scripts/prisma.mjs',
  'infrastructure/docker/api.Dockerfile',
  'infrastructure/docker/web.Dockerfile',
  'infrastructure/deploy/compose.yml',
  'infrastructure/deploy/nginx.conf',
  'infrastructure/deploy/install-vps.sh',
];
for (const file of required)
  if (!files.includes(file)) throw new Error(`Deployment filter omitted required file: ${file}`);
if (!files.some((file) => /^apps\/api\/prisma\/migrations\/[^/]+\/migration\.sql$/.test(file)))
  throw new Error('No database migrations packaged.');
for (const file of files) {
  if (/^infrastructure\/deploy\/.*\.sh$/i.test(file)) {
    const raw = fs.readFileSync(path.join(root, file));
    if (raw.includes(0x0d)) {
      throw new Error(
        `Deployment shell script contains CR (\\r) / CRLF bytes; convert to LF before packaging: ${file}`,
      );
    }
  }
}
const manifest = path.join(output, 'files.txt');
fs.writeFileSync(manifest, files.join('\n') + '\n');
const archive = path.join(output, 'source.tar.gz');
const result = spawnSync('tar', ['-czf', archive, '-T', manifest], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) throw new Error('Deployment archive creation failed.');
const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
if (listing.status !== 0) throw new Error('Cannot inspect deployment archive.');
const archived = new Set(listing.stdout.trim().split(/\r?\n/));
for (const file of files) if (!archived.has(file)) throw new Error(`Archive is missing ${file}`);
const schema = spawnSync('tar', ['-xOf', archive, 'apps/api/prisma/schema.prisma']);
if (
  schema.status !== 0 ||
  !schema.stdout.equals(fs.readFileSync(path.join(root, 'apps/api/prisma/schema.prisma')))
)
  throw new Error('Archived Prisma schema differs from source.');
const checksum = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
fs.writeFileSync(path.join(output, 'package.sha256'), checksum + '\n');
console.log(
  `Prepared ${files.length} source files, ${fs.statSync(archive).size} bytes. No local environment files or database volumes included.`,
);
