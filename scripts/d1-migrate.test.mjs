import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, planMigrations } from './d1-migrate.mjs';

describe('planMigrations', () => {
  const files = ['0002_click.sql', '0001_initial.sql', 'README.md', 'notes.sql'];

  it('returns pending migrations in order and ignores non-migration files', () => {
    expect(planMigrations(files, []).map((m) => m.name)).toEqual(['0001_initial', '0002_click']);
    expect(planMigrations(files, ['0001_initial'])).toEqual([
      { name: '0002_click', file: '0002_click.sql' },
    ]);
    expect(planMigrations(files, ['0001_initial', '0002_click'])).toEqual([]);
  });

  it('refuses to run when the database is ahead of the checkout', () => {
    expect(() => planMigrations(files, ['0001_initial', '0003_future'])).toThrow(/0003_future/);
  });
});

describe('migration files', () => {
  it('each one records itself in _migrations under its own name', () => {
    for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))) {
      const name = file.replace(/\.sql$/, '');
      const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, 'utf8');
      expect(sql, file).toMatch(
        new RegExp(`INSERT INTO _migrations \\(name, applied_at\\) VALUES \\('${name}',`),
      );
    }
  });
});
