import fs from 'node:fs';
import path from 'node:path';
const excluded = new Set([
  'node_modules',
  '.git',
  '.work',
  '.next',
  '.turbo',
  'dist',
  'test-results',
  'verification-results',
  'playwright-report',
  'backups',
]);
const root = process.cwd();
const output = path.join(root, 'docs/FILE_INDEX.md');
fs.mkdirSync(path.dirname(output), { recursive: true });
if (!fs.existsSync(output)) fs.writeFileSync(output, '');
function walk(directory, depth = 0) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        !excluded.has(entry.name) &&
        (!entry.name.startsWith('.env') || entry.name === '.env.example') &&
        !entry.name.endsWith('.tsbuildinfo'),
    )
    .sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    )
    .flatMap((entry) => {
      const absolute = path.join(directory, entry.name);
      const line = `${'  '.repeat(depth)}- \`${entry.name}${entry.isDirectory() ? '/' : ''}\``;
      return entry.isDirectory() ? [line, ...walk(absolute, depth + 1)] : [line];
    });
}
fs.writeFileSync(
  output,
  '# Repository file index\n\nGenerated from the actual source tree. Dependencies, build output, credentials, drafts and test artifacts are excluded.\n\n' +
    walk(root).join('\n') +
    '\n',
);
console.log('Updated docs/FILE_INDEX.md');
