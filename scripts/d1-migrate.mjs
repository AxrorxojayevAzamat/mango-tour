// Applies pending SQL migrations from migrations/d1 to the D1 database.
//
//   npm run db:migrate              production (remote) database
//   npm run db:migrate:local        local database used by `npm run dev:functions`
//   ... -- --dry-run                only list what would be applied
//
// Every migration file ends with `INSERT INTO _migrations …`, so the record of a migration is
// written in the same file (and the same import) as the migration itself.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { D1, d1Execute } from './d1.mjs';

export const MIGRATIONS_DIR = 'migrations/d1';
const FILE_PATTERN = /^(\d{4}_[a-z0-9_]+)\.sql$/;

/**
 * Pure planning step: which migration files still have to run, in order.
 * Throws when the database knows a migration that the repository does not — that means the
 * checkout is older than the database and applying anything could be wrong.
 */
export function planMigrations(fileNames, appliedNames) {
  const files = fileNames
    .map((file) => ({ file, match: FILE_PATTERN.exec(file) }))
    .filter(({ match }) => match)
    .map(({ file, match }) => ({ name: match[1], file }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const known = new Set(files.map((f) => f.name));
  const unknown = appliedNames.filter((name) => !known.has(name));
  if (unknown.length) {
    throw new Error(`database has migrations this checkout does not know: ${unknown.join(', ')}`);
  }
  const applied = new Set(appliedNames);
  return files.filter((f) => !applied.has(f.name));
}

async function appliedMigrations(remote) {
  try {
    const [result] = await d1Execute({
      remote,
      command: 'SELECT name FROM _migrations ORDER BY name',
    });
    return (result?.results ?? []).map((row) => row.name);
  } catch (error) {
    // A brand-new database has no _migrations table yet: nothing has been applied.
    if (/no such table: _migrations/i.test(String(error.message))) return [];
    throw error;
  }
}

async function main() {
  const remote = !process.argv.includes('--local');
  const dryRun = process.argv.includes('--dry-run');
  const target = remote ? `REMOTE ${D1.name} (${D1.id})` : `LOCAL ${D1.name}`;

  const pending = planMigrations(await readdir(MIGRATIONS_DIR), await appliedMigrations(remote));
  if (!pending.length) {
    console.log(`d1-migrate: ${target} is up to date`);
    return;
  }
  console.log(`d1-migrate: ${target} — pending: ${pending.map((m) => m.name).join(', ')}`);
  if (dryRun) return;

  for (const migration of pending) {
    await d1Execute({ remote, file: join(MIGRATIONS_DIR, migration.file) });
    console.log(`d1-migrate: applied ${migration.name}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`d1-migrate: ${error.message}`);
    process.exit(1);
  });
}
