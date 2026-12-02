import { describe, expect, it } from 'vitest';
import { buildPaymeCheckoutUrl, payPageUrl, readCheckoutConfig } from './checkout';

const decode = (url: string) => atob(url.slice(url.lastIndexOf('/') + 1));

describe('readCheckoutConfig', () => {
  it('needs both PAYME_MERCHANT_ID and PAYME_CHECKOUT_URL', () => {
    expect(readCheckoutConfig({})).toEqual({
      ok: false,
      missing: ['PAYME_MERCHANT_ID', 'PAYME_CHECKOUT_URL'],
      invalid: [],
    });
    expect(
      readCheckoutConfig({ PAYME_MERCHANT_ID: 'a;b', PAYME_CHECKOUT_URL: 'http://x.uz' }),
    ).toEqual({ ok: false, missing: [], invalid: ['PAYME_MERCHANT_ID', 'PAYME_CHECKOUT_URL'] });
    expect(
      readCheckoutConfig({ PAYME_MERCHANT_ID: 'm', PAYME_CHECKOUT_URL: 'https://x.uz/path' }).ok,
    ).toBe(false);
  });

  it('flags the sandbox host and trims a trailing slash', () => {
    const test = readCheckoutConfig({
      PAYME_MERCHANT_ID: ' 587f72c72cac0d162c722ae2 ',
      PAYME_CHECKOUT_URL: 'https://test.paycom.uz/',
    });
    expect(test).toEqual({
      ok: true,
      config: {
        checkoutUrl: 'https://test.paycom.uz',
        merchantId: '587f72c72cac0d162c722ae2',
        isTest: true,
      },
    });
    const live = readCheckoutConfig({
      PAYME_MERCHANT_ID: 'm',
      PAYME_CHECKOUT_URL: 'https://checkout.paycom.uz',
    });
    expect(live.ok && live.config.isTest).toBe(false);
  });
});

describe('buildPaymeCheckoutUrl', () => {
  const config = {
    checkoutUrl: 'https://checkout.paycom.uz',
    merchantId: '587f72c72cac0d162c722ae2',
    isTest: false,
  };

  it('matches the example in the Payme documentation (m, ac.order_id, a)', () => {
    // Doc example: base64(m=587f72c72cac0d162c722ae2;ac.order_id=197;a=500)
    expect(btoa('m=587f72c72cac0d162c722ae2;ac.order_id=197;a=500')).toBe(
      'bT01ODdmNzJjNzJjYWMwZDE2MmM3MjJhZTI7YWMub3JkZXJfaWQ9MTk3O2E9NTAw',
    );
    const url = buildPaymeCheckoutUrl(config, {
      orderCode: '197',
      amountTiyin: 500,
      lang: 'ru',
      returnUrl: 'https://mango-tour.pages.dev/ru/pay/197',
    });
    expect(
      url.startsWith(
        'https://checkout.paycom.uz/bT01ODdmNzJjNzJjYWMwZDE2MmM3MjJhZTI7YWMub3JkZXJfaWQ9MTk3O2E9NTAw',
      ),
    ).toBe(true);
    expect(decode(url)).toBe(
      'm=587f72c72cac0d162c722ae2;ac.order_id=197;a=500;l=ru;c=https://mango-tour.pages.dev/ru/pay/197',
    );
  });

  it('rejects values that would corrupt the parameter list', () => {
    const params = { orderCode: 'ABCD2345', amountTiyin: 100, lang: 'uz' as const, returnUrl: 'x' };
    expect(() => buildPaymeCheckoutUrl(config, { ...params, amountTiyin: 0 })).toThrow();
    expect(() => buildPaymeCheckoutUrl(config, { ...params, amountTiyin: 1.5 })).toThrow();
    expect(() => buildPaymeCheckoutUrl(config, { ...params, orderCode: 'A;a=1' })).toThrow();
    expect(() =>
      buildPaymeCheckoutUrl(config, { ...params, returnUrl: 'https://x/a b' }),
    ).toThrow();
  });
});

describe('payPageUrl', () => {
  it('is {SITE_URL}/<lang>/pay/<code>', () => {
    expect(payPageUrl('https://mango-tour.uz/', 'en', 'ABCD2345')).toBe(
      'https://mango-tour.uz/en/pay/ABCD2345',
    );
  });
});
