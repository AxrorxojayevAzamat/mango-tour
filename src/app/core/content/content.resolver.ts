import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, RedirectCommand, ResolveFn, Router } from '@angular/router';
import type { SiteContent } from '../../../content/content.model';
import { LanguageService } from '../i18n/language.service';
import { SeoService } from '../seo/seo.service';
import { DEFAULT_LANG, Lang, isLang } from '../i18n/languages';
import { fill } from '../i18n/fill';
import { normalizeOrderCode } from '../payments/order-code';
import { SITE_CONFIG } from '../../../content/site-config';

/** One lazy chunk per language: a visitor only downloads the text they read. */
export const CONTENT_LOADERS: Readonly<Record<Lang, () => Promise<SiteContent>>> = {
  uz: () => import('../../../content/uz').then((m) => m.uz),
  en: () => import('../../../content/en').then((m) => m.en),
  ru: () => import('../../../content/ru').then((m) => m.ru),
};

type ApplySeo = (seo: SeoService, lang: Lang, content: SiteContent) => void;

/** Activates the route's language, loads its content and writes the page's <head>. */
function resolveContent(route: ActivatedRouteSnapshot, applySeo: ApplySeo) {
  const lang = route.paramMap.get('lang');
  if (!isLang(lang)) {
    const router = inject(Router);
    return new RedirectCommand(router.parseUrl(`/${DEFAULT_LANG}`));
  }
  inject(LanguageService).use(lang);
  const seo = inject(SeoService);
  return CONTENT_LOADERS[lang]().then((content) => {
    applySeo(seo, lang, content);
    return content;
  });
}

/**
 * Resolves the landing `:lang` route: full SEO head (canonical, hreflang, JSON-LD).
 * The result is bound to `HomePage.content` via `withComponentInputBinding()`.
 */
export const contentResolver: ResolveFn<SiteContent> = (route) =>
  resolveContent(route, (seo, lang, content) => seo.apply(lang, content));

/** Resolves `:lang/pay/:code`: a private page — title only, `noindex`, no canonical/hreflang. */
export const payContentResolver: ResolveFn<SiteContent> = (route) =>
  resolveContent(route, (seo, _lang, content) => {
    const code = normalizeOrderCode(route.paramMap.get('code'));
    seo.applyPrivatePage(
      code
        ? fill(content.pay.title, { code })
        : `${content.pay.states.notFound.title} | ${SITE_CONFIG.brandName}`,
    );
  });
