import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { SiteContent } from '../../../content/content.model';
import { en } from '../../../content/en';
import { ru } from '../../../content/ru';
import { uz } from '../../../content/uz';
import type { CheckoutApiResponse, OrderApiResponse } from '../../core/payments/order-api';
import type { OrderPublicView } from '../../core/payments/order-status';
import { PAY_CLICK_ENABLED, PAY_NAVIGATE, PAY_POLLING, PayPage } from './pay-page';

const CODE = 'ABCD2345';
const ORDER: OrderPublicView = {
  code: CODE,
  description: 'Samarqand-Buxoro, 2 kishi',
  amountTiyin: 450_000_000,
  status: 'pending',
};
const CONTENT: Record<'uz' | 'en' | 'ru', SiteContent> = { uz, en, ru };
const NBSP = ' ';

type Reply = { status: number; body: OrderApiResponse | CheckoutApiResponse };
type Handler = (url: string, init: RequestInit | undefined) => Reply | Promise<Reply>;

/** Fake backend: every fetch goes through `handler`; calls are recorded. */
function mockApi(handler: Handler) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const reply = await handler(String(url), init);
    return { status: reply.status, ok: reply.status < 400, json: async () => reply.body };
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const orderReply = (order: Partial<OrderPublicView> = {}): Reply => ({
  status: 200,
  body: { ok: true, order: { ...ORDER, ...order } },
});

/** Lets pending fetches and signal effects settle. */
async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) {
  for (let i = 0; i < 3; i++) {
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
  }
}

async function setup(
  options: { lang?: 'uz' | 'en' | 'ru'; code?: string; clickEnabled?: boolean } = {},
) {
  const navigate = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PAY_NAVIGATE, useValue: navigate },
      { provide: PAY_CLICK_ENABLED, useValue: options.clickEnabled ?? false },
    ],
  });
  const lang = options.lang ?? 'uz';
  const fixture = TestBed.createComponent(PayPage);
  fixture.componentRef.setInput('lang', lang);
  fixture.componentRef.setInput('code', options.code ?? CODE);
  fixture.componentRef.setInput('content', CONTENT[lang]);
  fixture.detectChanges();
  await settle(fixture);
  const el: HTMLElement = fixture.nativeElement;
  const text = () => el.textContent!.replace(/\s+/g, ' ');
  const payButton = () =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent!.includes(CONTENT[lang].pay.payWithPayme),
    );
  return { fixture, el, text, navigate, payButton };
}

describe('PayPage', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows code, description and formatted amount, with the Payme button', async () => {
    const fetch = mockApi(() => orderReply());
    const { el, text, payButton } = await setup({ code: 'abcd2345' });

    expect(fetch).toHaveBeenCalledWith(`/api/orders/${CODE}`, expect.anything());
    expect(el.querySelector('h1')!.textContent).toContain('Hisobni to‘lash');
    expect(text()).toContain(`Hisob raqami${CODE}`);
    expect(text()).toContain('Samarqand-Buxoro, 2 kishi');
    expect(el.querySelector('.pay-page__value--amount')!.textContent!.trim()).toBe(
      `4${NBSP}500${NBSP}000 so‘m`,
    );
    expect(payButton()).toBeDefined();
    const logo = payButton()!.querySelector('img')!;
    expect(logo.getAttribute('src')).toBe('payments/payme.svg');
    expect(text()).not.toContain('Click');
  });

  it('labels the invoice number per language', async () => {
    mockApi(() => orderReply());
    const { el, text } = await setup({ lang: 'ru' });
    expect(text()).toContain('Номер счёта');
    expect(el.querySelector('.pay-page__value--amount')!.textContent!.trim()).toBe(
      `4${NBSP}500${NBSP}000 сум`,
    );
  });

  it('shows the Click button only when CLICK_ENABLED is on', async () => {
    mockApi(() => orderReply());
    const { text } = await setup({ lang: 'en', clickEnabled: true });
    expect(text()).toContain('Pay with Click');
  });

  it('leaves for Click through POST …/checkout/click', async () => {
    const url = 'https://my.click.uz/services/pay?service_id=1';
    const fetch = mockApi((_requestUrl, init) =>
      init?.method === 'POST' ? { status: 200, body: { ok: true, url } } : orderReply(),
    );
    const { fixture, navigate, el } = await setup({ lang: 'uz', clickEnabled: true });
    const click = [...el.querySelectorAll<HTMLButtonElement>('.pay-page__provider')].find((b) =>
      b.textContent!.includes('Click orqali to‘lash'),
    )!;
    click.click();
    fixture.detectChanges();
    expect(click.textContent).toContain('Click sahifasiga o‘tilmoqda…');
    await settle(fixture);
    expect(fetch.mock.calls.at(-1)![0]).toBe(`/api/orders/${CODE}/checkout/click`);
    expect(navigate).toHaveBeenCalledWith(url);
  });

  it('hides the description row when the invoice has none', async () => {
    mockApi(() => orderReply({ description: '' }));
    const { text } = await setup({ lang: 'en' });
    expect(text()).not.toContain('Description');
  });

  it.each([
    ['paid', 'Hisob to‘langan'],
    ['cancelled', 'Hisob bekor qilingan'],
    ['expired', 'Hisob muddati o‘tgan'],
  ] as const)('renders the %s state without a pay button', async (status, title) => {
    mockApi(() => orderReply({ status }));
    const { el, text, payButton } = await setup();
    expect(el.querySelector('h1')!.textContent).toBe(title);
    expect(text()).toContain(CODE);
    expect(payButton()).toBeUndefined();
  });

  it('renders "not found" for unknown codes, and for malformed ones without a request', async () => {
    let fetch = mockApi(() => ({ status: 404, body: { ok: false, error: 'not_found' } }));
    let page = await setup();
    expect(page.el.querySelector('h1')!.textContent).toBe('Hisob topilmadi');
    expect(fetch).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    fetch = mockApi(() => orderReply());
    page = await setup({ code: 'not-a-code' });
    expect(page.el.querySelector('h1')!.textContent).toBe('Hisob topilmadi');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('renders the error state and retries', async () => {
    let fail = true;
    const fetch = mockApi(() => {
      if (fail) throw new TypeError('offline');
      return orderReply();
    });
    const { el, fixture, payButton } = await setup({ lang: 'en' });
    expect(el.querySelector('h1')!.textContent).toBe('Could not load the invoice');

    fail = false;
    el.querySelector<HTMLButtonElement>('.pay-page__retry')!.click();
    await settle(fixture);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(payButton()).toBeDefined();
  });

  it('asks the server for the checkout link in the page language and leaves for Payme', async () => {
    const url = 'https://checkout.paycom.uz/bT1tZXJjaGFudA==';
    const fetch = mockApi((requestUrl, init) =>
      init?.method === 'POST' ? { status: 200, body: { ok: true, url } } : orderReply(),
    );
    const { fixture, navigate, payButton } = await setup({ lang: 'ru' });

    payButton()!.click();
    fixture.detectChanges();
    const busy = fixture.nativeElement.querySelector('.pay-page__provider') as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.textContent).toContain('Переходим на страницу Payme…');
    await settle(fixture);

    const [postUrl, init] = fetch.mock.calls.at(-1)!;
    expect(postUrl).toBe(`/api/orders/${CODE}/checkout/payme`);
    expect(init).toMatchObject({ method: 'POST' });
    // The browser never sends an amount: only the language.
    expect(JSON.parse(String(init!.body))).toEqual({ lang: 'ru' });
    expect(navigate).toHaveBeenCalledWith(url);
    expect(sessionStorage.getItem(`mango-pay:${CODE}`)).not.toBeNull();
  });

  it.each([
    [
      { ok: false, error: 'payment_in_progress' },
      409,
      'Bu hisob bo‘yicha to‘lov allaqachon boshlangan',
    ],
    [{ ok: false, error: 'rate_limited' }, 429, 'Urinishlar juda ko‘p'],
    [{ ok: false, error: 'not_configured' }, 503, 'Hozir to‘lovni boshlab bo‘lmadi'],
  ] as const)('explains a failed checkout (%j)', async (body, status, message) => {
    mockApi((_url, init) => (init?.method === 'POST' ? { status, body } : orderReply()));
    const { el, fixture, navigate, payButton } = await setup();
    payButton()!.click();
    await settle(fixture);
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(message);
    expect(payButton()!.disabled).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('switches to the final state when the invoice was paid meanwhile', async () => {
    mockApi((_url, init) =>
      init?.method === 'POST'
        ? { status: 409, body: { ok: false, error: 'not_payable', status: 'paid' } }
        : orderReply(),
    );
    const { el, fixture, payButton } = await setup();
    payButton()!.click();
    await settle(fixture);
    expect(el.querySelector('h1')!.textContent).toBe('Hisob to‘langan');
  });

  it('polls the status after returning from Payme until it is paid', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sessionStorage.setItem(`mango-pay:${CODE}`, String(Date.now()));
    let polls = 0;
    const fetch = mockApi(() => orderReply({ status: ++polls >= 3 ? 'paid' : 'pending' }));
    const { el, fixture, text } = await setup({ lang: 'en' });
    expect(text()).toContain('Checking your payment');

    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs);
    await settle(fixture);
    expect(el.querySelector('h1')!.textContent).toBe('Pay your invoice');

    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs);
    await settle(fixture);
    expect(el.querySelector('h1')!.textContent).toBe('Invoice paid');
    expect(text()).not.toContain('Checking your payment');
    expect(sessionStorage.getItem(`mango-pay:${CODE}`)).toBeNull();

    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs * 5);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('stops polling after the time limit and says the payment is not confirmed yet', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sessionStorage.setItem(`mango-pay:${CODE}`, String(Date.now()));
    const fetch = mockApi(() => orderReply());
    const { fixture, text } = await setup({ lang: 'en' });

    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs * PAY_POLLING.maxAttempts);
    await settle(fixture);
    expect(fetch).toHaveBeenCalledTimes(1 + PAY_POLLING.maxAttempts);
    expect(text()).toContain('The payment is not confirmed yet');
    expect(text()).not.toContain('Checking your payment');

    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs * 10);
    expect(fetch).toHaveBeenCalledTimes(1 + PAY_POLLING.maxAttempts);
  });

  it('does not poll without a recent checkout in this tab', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sessionStorage.setItem(
      `mango-pay:${CODE}`,
      String(Date.now() - PAY_POLLING.returnWindowMs - 1),
    );
    const fetch = mockApi(() => orderReply());
    await setup();
    await vi.advanceTimersByTimeAsync(PAY_POLLING.intervalMs * 5);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('links the language switcher to the same invoice', async () => {
    mockApi(() => orderReply());
    const { el } = await setup({ code: 'abcd2345' });
    const hrefs = [...el.querySelectorAll('.lang-switcher__link')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toEqual([`/uz/pay/${CODE}`, `/en/pay/${CODE}`, `/ru/pay/${CODE}`]);
  });
});
