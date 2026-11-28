import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
if (existsSync('.env')) {
  console.log('.env already exists; no changes made.');
  process.exit(0);
}
const secret = () => randomBytes(24).toString('base64url');
const dbPassword = secret();
const template = readFileSync('.env.example', 'utf8')
  .replaceAll('CHANGE_ME', dbPassword)
  .replace('DEV_STUDENT_PASSWORD=', 'DEV_STUDENT_PASSWORD=' + secret())
  .replace('DEV_OTHER_PASSWORD=', 'DEV_OTHER_PASSWORD=' + secret());
writeFileSync('.env', template, { mode: 0o600, flag: 'wx' });
console.log(
  'Created .env with unique local development credentials. Keep it private. See .env for the two development passwords.',
);
