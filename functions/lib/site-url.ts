// The public site origin for links the server sends (Telegram, Payme return URL). Same rule as
// the build (scripts/env.mjs → resolvePublicEnv): the SITE_URL Pages variable, else the
// pages.dev address. site-url.test.ts keeps the two defaults equal.
export const DEFAULT_SITE_URL = 'https://mango-tour.pages.dev';

export interface SiteEnv {
  SITE_URL?: string;
}

/** `https://host` without a trailing slash; an invalid SITE_URL falls back to the default. */
export function siteUrlFrom(env: SiteEnv): string {
  const value = (env.SITE_URL?.trim() ?? '').replace(/\/+$/, '');
  return /^https:\/\/[^/\s]+$/.test(value) ? value : DEFAULT_SITE_URL;
}
