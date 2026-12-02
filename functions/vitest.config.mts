// Unit tests for Cloudflare Pages Functions (Node environment, separate from `ng test`).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  test: {
    include: ['functions/**/*.test.ts', 'scripts/**/*.test.{mjs,ts}'],
    environment: 'node',
    // Miniflare (real D1) starts workerd once per test file.
    hookTimeout: 30_000,
  },
});
