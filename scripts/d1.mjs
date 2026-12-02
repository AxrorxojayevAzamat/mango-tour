// Thin wrapper around `wrangler d1 execute` that works WITHOUT a root wrangler.toml.
//
// A root wrangler.toml/json would make the Pages dashboard bindings and variables read-only,
// so the D1 coordinates live here and are written to a throw-away, git-ignored config in
// .wrangler/ that only the CLI reads (Pages never looks there).
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

/** Production D1 database (Cloudflare → Storage & Databases → D1). Not a secret. */
export const D1 = {
  binding: 'DB',
  name: 'mango-tour',
  id: '802627d2-7e39-4cef-8d85-8d83e211793b',
};

/** Same directory `npm run dev:functions` persists to, so local data is shared. */
export const LOCAL_PERSIST_DIR = '.wrangler/state';
const CLI_CONFIG = '.wrangler/d1-cli.json';
const PROXY_CONFIG = '.wrangler/d1-proxy.json';

async function writeCliConfig(path = CLI_CONFIG, { remote = false } = {}) {
  await mkdir('.wrangler', { recursive: true });
  const config = {
    name: 'mango-tour-d1-cli',
    compatibility_date: '2026-11-01',
    d1_databases: [
      {
        binding: D1.binding,
        database_name: D1.name,
        database_id: D1.id,
        ...(remote ? { remote: true } : {}),
      },
    ],
  };
  await writeFile(path, JSON.stringify(config, null, 2));
  return path;
}

/**
 * A real `D1Database` binding for Node scripts, through wrangler's getPlatformProxy():
 * - remote: the PRODUCTION database via a wrangler remote binding (needs CLOUDFLARE_API_TOKEN
 *   and CLOUDFLARE_ACCOUNT_ID, or `wrangler login`);
 * - local: the Miniflare database `npm run dev:functions` uses (.wrangler/state).
 * Unlike `wrangler d1 execute`, statements keep their `?` parameters, so scripts can reuse the
 * exact repository functions the Pages Functions use. Call `dispose()` when done.
 */
export async function openD1({ remote }) {
  const { getPlatformProxy } = await import('wrangler');
  const configPath = await writeCliConfig(PROXY_CONFIG, { remote });
  const proxy = await getPlatformProxy({
    configPath,
    envFiles: [], // no .env values in the proxy: this is only a database connection
    persist: remote ? false : { path: `${LOCAL_PERSIST_DIR}/v3` },
    remoteBindings: remote,
  });
  return { db: proxy.env[D1.binding], dispose: () => proxy.dispose() };
}

/**
 * Runs `wrangler d1 execute` against the local (Miniflare) or remote (production) database.
 * Remote needs CLOUDFLARE_API_TOKEN (D1 Edit) and CLOUDFLARE_ACCOUNT_ID in the environment.
 * Resolves with the parsed `--json` output; rejects with wrangler's message on failure.
 */
export async function d1Execute({ remote, command, file }) {
  if (!command === !file) throw new Error('d1Execute: pass exactly one of command / file');
  await writeCliConfig();
  const args = [
    'd1',
    'execute',
    D1.binding,
    remote ? '--remote' : '--local',
    '--config',
    CLI_CONFIG,
    '--json',
    '--yes',
    ...(remote ? [] : ['--persist-to', LOCAL_PERSIST_DIR]),
    ...(command ? ['--command', command] : ['--file', file]),
  ];
  const { code, stdout, stderr } = await run('npx', ['wrangler', ...args]);
  if (code !== 0) {
    const detail = extractError(stdout) ?? stderr.trim().split('\n').slice(-3).join('\n');
    throw new Error(detail || `wrangler exited with code ${code}`);
  }
  return JSON.parse(stdout.slice(stdout.indexOf('[')));
}

function extractError(stdout) {
  try {
    const parsed = JSON.parse(stdout.slice(stdout.indexOf('{')));
    return parsed?.error?.text ?? null;
  } catch {
    return null;
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
