// Real D1 (SQLite in workerd) for unit tests: an in-memory Miniflare database with every
// migration from migrations/d1 applied — the same SQL production runs.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/d1/', import.meta.url));

/** Splits a migration file into statements (our SQL has no `;` inside strings or triggers). */
export function splitSql(sql: string): string[] {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

export interface TestD1 {
  readonly db: D1Database;
  /** Empties every data table (keeps the schema). */
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

export async function createTestD1(): Promise<TestD1> {
  // Miniflare 5 takes a new options shape; the documented converter keeps this short.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response(null) } }',
      d1Databases: { DB: 'test-db' },
    }),
  );
  const db = (await mf.getD1Database('DB')) as unknown as D1Database;

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const statements = splitSql(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    await db.batch(statements.map((s) => db.prepare(s)));
  }

  return {
    db,
    async reset() {
      await db.batch([
        db.prepare('DELETE FROM invoice_drafts'),
        db.prepare('DELETE FROM payme_transactions'),
        db.prepare('DELETE FROM click_transactions'),
        db.prepare('DELETE FROM orders'),
      ]);
    },
    dispose: () => mf.dispose(),
  };
}
