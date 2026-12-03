import { describe, expect, it } from 'vitest';
import { TURNSTILE_TEST_SITE_KEY, resolvePublicEnv } from './env.mjs';

describe('resolvePublicEnv', () => {
  it('defaults: test Turnstile key, pages.dev origin, Click hidden', () => {
    expect(resolvePublicEnv({})).toEqual({
      turnstileSiteKey: TURNSTILE_TEST_SITE_KEY,
      siteUrl: 'https://mango-tour.pages.dev',
      clickEnabled: false,
    });
  });

  it('reads CLICK_ENABLED as a strict boolean', () => {
    for (const raw of ['true', 'TRUE', ' 1 ']) {
      expect(resolvePublicEnv({ CLICK_ENABLED: raw }).clickEnabled).toBe(true);
    }
    for (const raw of ['', 'false', '0', '  ']) {
      expect(resolvePublicEnv({ CLICK_ENABLED: raw }).clickEnabled).toBe(false);
    }
    expect(() => resolvePublicEnv({ CLICK_ENABLED: 'yes' })).toThrow(/CLICK_ENABLED/);
  });

  it('strips a trailing slash from SITE_URL and rejects non-https origins', () => {
    expect(resolvePublicEnv({ SITE_URL: 'https://mango-tour.uz/' }).siteUrl).toBe(
      'https://mango-tour.uz',
    );
    expect(() => resolvePublicEnv({ SITE_URL: 'http://mango-tour.uz' })).toThrow(/SITE_URL/);
  });
});
