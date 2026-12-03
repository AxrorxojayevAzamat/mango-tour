import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PAY_SHELL, payShellHtml, robotsTxt, sitemapXml } from './postbuild.mjs';

describe('sitemapXml', () => {
  const xml = sitemapXml('https://example.uz', '2026-11-16');

  it('lists the three language pages', () => {
    expect(xml.match(/<loc>/g)).toHaveLength(3);
    for (const lang of ['uz', 'en', 'ru'])
      expect(xml).toContain(`<loc>https://example.uz/${lang}</loc>`);
  });

  it('never lists pay pages', () => {
    expect(xml).not.toContain('/pay');
  });

  it('cross-links every page with hreflang alternates and x-default', () => {
    expect(xml.match(/hreflang="x-default" href="https:\/\/example.uz\/uz"/g)).toHaveLength(3);
    expect(xml.match(/<xhtml:link /g)).toHaveLength(12);
  });
});

describe('robotsTxt', () => {
  it('allows the site, blocks the API and points to the sitemap', () => {
    const txt = robotsTxt('https://example.uz');
    expect(txt).toContain('Disallow: /api/');
    expect(txt).toContain('Sitemap: https://example.uz/sitemap.xml');
  });
});

describe('pay page shell', () => {
  const csr = `<!doctype html><html><head><title>Mango Tour</title></head><body><app-root></app-root></body></html>`;

  it('adds a robots noindex meta to the client-side shell', () => {
    const html = payShellHtml(csr);
    expect(html).toContain('<meta name="robots" content="noindex, nofollow"/>');
    expect(html.indexOf('noindex')).toBeLessThan(html.indexOf('</head>'));
    expect(html).toContain('<app-root></app-root>');
  });

  it('refuses something that is not the Angular shell', () => {
    expect(() => payShellHtml('<html><head></head><body></body></html>')).toThrow(/app-root/);
  });

  it("is what public/_redirects rewrites every language's pay URL to", () => {
    const rules = readFileSync('public/_redirects', 'utf8')
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length === 3);
    const target = `/${PAY_SHELL.replace(/\.html$/, '')}`;
    for (const lang of ['uz', 'en', 'ru']) {
      expect(rules).toContainEqual([`/${lang}/pay/:code`, target, '200']);
    }
  });
});
