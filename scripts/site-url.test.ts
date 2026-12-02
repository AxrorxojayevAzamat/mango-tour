// The server (functions/lib/site-url.ts) and the build (scripts/env.mjs) must agree on SITE_URL.
import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_URL, siteUrlFrom } from '../functions/lib/site-url';
import { DEFAULT_SITE_URL as BUILD_DEFAULT, resolvePublicEnv } from './env.mjs';

describe('siteUrlFrom', () => {
  it('uses the same default and rules as the build', () => {
    expect(DEFAULT_SITE_URL).toBe(BUILD_DEFAULT);
    expect(siteUrlFrom({})).toBe(resolvePublicEnv({}).siteUrl);
    expect(siteUrlFrom({ SITE_URL: 'https://mango-tour.uz/' })).toBe('https://mango-tour.uz');
    expect(siteUrlFrom({ SITE_URL: 'http://mango-tour.uz' })).toBe(DEFAULT_SITE_URL);
  });
});
