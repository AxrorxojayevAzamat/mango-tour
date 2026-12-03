import { RenderMode, ServerRoute } from '@angular/ssr';
import { LANGS } from './core/i18n/languages';

/** Everything is prerendered to static HTML at build time — no server runtime. */
export const serverRoutes: ServerRoute[] = [
  // `/` → redirect page (Cloudflare `_redirects` does the real 301; this is the fallback).
  { path: '', renderMode: RenderMode.Prerender },
  {
    path: ':lang',
    renderMode: RenderMode.Prerender,
    getPrerenderParams: async () => LANGS.map((lang) => ({ lang })),
  },
  // Invoices are created at runtime, so the pay page cannot be prerendered: the build emits the
  // client-side shell (index.csr.html), postbuild renames it to pay-shell.html, and
  // public/_redirects rewrites /{uz,en,ru}/pay/* to it (status 200). Data: GET /api/orders/<code>.
  { path: ':lang/pay/:code', renderMode: RenderMode.Client },
  { path: '**', renderMode: RenderMode.Client },
];
