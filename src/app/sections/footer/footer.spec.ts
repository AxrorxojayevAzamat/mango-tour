import { TestBed } from '@angular/core/testing';
import { en } from '../../../content/en';
import { provideWebpImageLoader } from '../../core/images/image-loader';
import { Footer } from './footer';

describe('Footer', () => {
  function render() {
    TestBed.configureTestingModule({ providers: [provideWebpImageLoader()] });
    const fixture = TestBed.createComponent(Footer);
    fixture.componentRef.setInput('lang', 'en');
    fixture.componentRef.setInput('content', en.footer);
    fixture.componentRef.setInput('nav', en.nav);
    fixture.componentRef.setInput('messengerLabels', en.floating);
    fixture.componentRef.setInput('year', 2031);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('fills the year into the copyright line', () => {
    expect(render().querySelector('.footer__copyright')!.textContent).toBe(
      '© 2031 mango_tour. All rights reserved.',
    );
  });

  it('renders the menu with section anchors', () => {
    const hrefs = [...render().querySelectorAll('nav .footer__link')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toEqual([
      '/en#services',
      '/en#cities',
      '/en#countries',
      '/en#faq',
      '/en#contact',
    ]);
  });

  it('gives every icon-only social link an accessible name', () => {
    const links = [...render().querySelectorAll('.footer__social')];
    expect(links).toHaveLength(3);
    for (const link of links) {
      expect(link.getAttribute('aria-label')?.length).toBeGreaterThan(0);
      expect(link.getAttribute('rel')).toBe('noopener');
    }
  });

  it('shows company details and the public offer placeholder', () => {
    const el = render();
    const details = [...el.querySelectorAll('.footer__detail')].map((li) => li.textContent);
    expect(details).toEqual([
      '“MANGOTOUR TRAVEL” LLC',
      'TIN: 313 479 851',
      'Director: Jabborberganova Erkinoy Omonboy qizi',
    ]);
    expect(el.textContent).toContain(en.footer.offerLink);
  });

  it('hides the licence line while its number is a placeholder', () => {
    expect(render().textContent).not.toContain('XXXX');
  });

  it('shows the phone and hides the placeholder e-mail', () => {
    const el = render();
    const phone = el.querySelector('a[href^="tel:"]')!;
    expect(phone.getAttribute('href')).toBe('tel:+998990601434');
    expect(phone.textContent).toContain('+998 (99) 060-14-34');
    expect(el.querySelector('a[href="mailto:info@example.com"]')).toBeNull();
    expect(el.textContent).not.toContain('example.com');
  });

  it('shows the director with phones and e-mail in the company details', () => {
    const el = render();
    const details = [...el.querySelectorAll('.footer__detail')].map((li) => li.textContent);
    expect(details).toContain('Director: Jabborberganova Erkinoy Omonboy qizi');
    const tel = [...el.querySelectorAll('a[href^="tel:"]')].map((a) => a.getAttribute('href'));
    expect(tel).toContain('tel:+998200040800');
    const mail = el.querySelector('a[href^="mailto:"]')!;
    expect(mail.getAttribute('href')).toBe('mailto:jabborberganovaerkinoy@gmail.com');
    expect(mail.textContent).toContain('jabborberganovaerkinoy@gmail.com');
  });
});
