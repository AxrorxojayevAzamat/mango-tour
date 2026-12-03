import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  RedirectCommand,
  RouterStateSnapshot,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import type { SiteContent } from '../../../content/content.model';
import { LanguageService } from '../i18n/language.service';
import { LANGS } from '../i18n/languages';
import { DOCUMENT } from '@angular/core';
import { CONTENT_LOADERS, contentResolver, payContentResolver } from './content.resolver';

function resolve(lang: string | null) {
  const route = { paramMap: convertToParamMap(lang ? { lang } : {}) } as ActivatedRouteSnapshot;
  return TestBed.runInInjectionContext(() => contentResolver(route, {} as RouterStateSnapshot));
}

describe('contentResolver', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  it('has a lazy loader for every language', async () => {
    for (const lang of LANGS) {
      const content = await CONTENT_LOADERS[lang]();
      expect(content.nav.items.contact.length).toBeGreaterThan(0);
    }
  });

  it('activates the language and resolves its content', async () => {
    const content = (await resolve('ru')) as SiteContent;
    expect(TestBed.inject(LanguageService).lang()).toBe('ru');
    expect(content.nav.items.cities).toBe('Города');
  });

  it('redirects an unknown language to the default one', () => {
    const result = resolve('de');
    expect(result).toBeInstanceOf(RedirectCommand);
    expect((result as RedirectCommand).redirectTo.toString()).toBe('/uz');
  });
});

describe('payContentResolver', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  function resolvePay(lang: string, code: string) {
    const route = { paramMap: convertToParamMap({ lang, code }) } as ActivatedRouteSnapshot;
    return TestBed.runInInjectionContext(() =>
      payContentResolver(route, {} as RouterStateSnapshot),
    );
  }

  it('makes the pay page private: title with the code, noindex, no landing SEO tags', async () => {
    const doc = TestBed.inject(DOCUMENT);
    await TestBed.runInInjectionContext(() =>
      contentResolver(
        { paramMap: convertToParamMap({ lang: 'en' }) } as ActivatedRouteSnapshot,
        {} as RouterStateSnapshot,
      ),
    );
    expect(doc.head.querySelector('link[rel="canonical"]')).not.toBeNull();

    const content = (await resolvePay('en', 'abcd2345')) as SiteContent;
    expect(content.pay.fields.code).toBe('Invoice number');
    expect(TestBed.inject(LanguageService).lang()).toBe('en');
    expect(doc.title).toBe('Invoice ABCD2345 — payment | mango_tour');
    expect(doc.head.querySelector('meta[name="robots"]')!.getAttribute('content')).toBe(
      'noindex, nofollow',
    );
    for (const selector of [
      'link[rel="canonical"]',
      'link[rel="alternate"]',
      'meta[property="og:url"]',
      'script[type="application/ld+json"]',
      'meta[name="description"]',
    ]) {
      expect(doc.head.querySelector(selector), selector).toBeNull();
    }
  });

  it('does not echo a malformed code into the title', async () => {
    await resolvePay('uz', '<script>');
    expect(TestBed.inject(DOCUMENT).title).toBe('Hisob topilmadi | mango_tour');
  });
});
