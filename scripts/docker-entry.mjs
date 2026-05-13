import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

const migrate = spawnSync(node, ['scripts/migrate.mjs'], {
  stdio: 'inherit',
  cwd: root,
  env: process.env,
});
if (migrate.status !== 0) {
  process.exit(migrate.status ?? 1);
}

const server = spawnSync(node, ['src/index.mjs'], {
  stdio: 'inherit',
  cwd: root,
  env: process.env,
});
process.exit(server.status ?? 0);
