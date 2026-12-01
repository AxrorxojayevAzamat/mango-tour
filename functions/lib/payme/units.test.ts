import { describe, expect, it } from 'vitest';
import { timingSafeEqualStrings } from '../timing-safe';
import { isAllowedIp, isAuthorized, readPaymeAuthConfig } from './auth';
import { PAYME_ERROR, rpcError } from './errors';
import { fiscalDetail, readFiscalConfig } from './fiscal';
import { formatPaidMessage, formatRefundMessage } from './notify';
import type { Order } from '../orders/repository';

describe('timingSafeEqualStrings', () => {
  it('compares strings of any length', async () => {
    expect(await timingSafeEqualStrings('abc', 'abc')).toBe(true);
    expect(await timingSafeEqualStrings('abc', 'abd')).toBe(false);
    expect(await timingSafeEqualStrings('abc', 'abcd')).toBe(false);
    expect(await timingSafeEqualStrings('', '')).toBe(true);
  });
});

describe('Payme auth config', () => {
  it('needs both PAYME_KEY and PAYME_MERCHANT_ID', () => {
    expect(readPaymeAuthConfig({ PAYME_KEY: 'k' })).toBeNull();
    expect(readPaymeAuthConfig({ PAYME_MERCHANT_ID: 'm' })).toBeNull();
    expect(readPaymeAuthConfig({ PAYME_KEY: ' ', PAYME_MERCHANT_ID: 'm' })).toBeNull();
  });

  it('defaults the login to Paycom and parses the IP allowlist', () => {
    expect(readPaymeAuthConfig({ PAYME_KEY: 'k', PAYME_MERCHANT_ID: 'm' })).toEqual({
      login: 'Paycom',
      key: 'k',
      allowedIps: null,
    });
    const config = readPaymeAuthConfig({
      PAYME_KEY: 'k',
      PAYME_MERCHANT_ID: 'm',
      PAYME_LOGIN: 'Other',
      PAYME_ALLOWED_IPS: ' 185.234.113.1 ,185.234.113.2,, ',
    });
    expect(config?.login).toBe('Other');
    expect(isAllowedIp('185.234.113.2', config!)).toBe(true);
    expect(isAllowedIp('185.234.113.3', config!)).toBe(false);
    expect(isAllowedIp(null, config!)).toBe(false);
  });

  it('accepts only the exact Basic credentials', async () => {
    const config = readPaymeAuthConfig({ PAYME_KEY: 'secret', PAYME_MERCHANT_ID: 'm' })!;
    expect(await isAuthorized(`Basic ${btoa('Paycom:secret')}`, config)).toBe(true);
    expect(await isAuthorized(`basic   ${btoa('Paycom:secret')}`, config)).toBe(true);
    expect(await isAuthorized(`Basic ${btoa('Paycom:secret2')}`, config)).toBe(false);
    expect(await isAuthorized(`Basic ${btoa('paycom:secret')}`, config)).toBe(false);
    expect(await isAuthorized(null, config)).toBe(false);
    expect(await isAuthorized('Basic', config)).toBe(false);
  });
});

describe('rpcError', () => {
  it('localizes every error in uz, ru and en', () => {
    for (const code of Object.values(PAYME_ERROR)) {
      const { message } = rpcError(code);
      for (const lang of ['uz', 'ru', 'en'] as const)
        expect(message[lang], `${code} ${lang}`).toBeTruthy();
      expect(message.uz, 'Uzbek apostrophes are U+2018').not.toContain("'");
    }
  });

  it('account errors carry data "order_id", others none unless given', () => {
    for (const code of [-31050, -31051, -31052, -31053, -31054] as const) {
      expect(rpcError(code).data).toBe('order_id');
    }
    expect(rpcError(PAYME_ERROR.invalidAmount)).not.toHaveProperty('data');
    expect(rpcError(PAYME_ERROR.methodNotFound, 'Foo').data).toBe('Foo');
  });

  it('uses the agreed labels for the invoice number', () => {
    expect(rpcError(PAYME_ERROR.orderNotFound).message).toEqual({
      uz: 'Hisob raqami topilmadi',
      ru: 'Номер счёта не найден',
      en: 'Invoice number not found',
    });
  });
});

const ORDER: Order = {
  id: 1,
  code: 'ABCD2345',
  amountTiyin: 450_000_000,
  customerName: 'Ali & <Vali>',
  description: '',
  status: 'paid',
  paidVia: 'payme',
  paymentLock: null,
  createdById: 1,
  createdByName: 'M',
  createdAt: 0,
  expiresAt: 1,
  paidAt: 0,
  cancelledAt: null,
};

describe('fiscal detail', () => {
  it('is off unless IKPU, package code and VAT are all set', () => {
    expect(readFiscalConfig({})).toBeNull();
    expect(readFiscalConfig({ PAYME_FISCAL_IKPU: '1', PAYME_FISCAL_PACKAGE_CODE: '2' })).toBeNull();
    expect(
      readFiscalConfig({
        PAYME_FISCAL_IKPU: '1',
        PAYME_FISCAL_PACKAGE_CODE: '2',
        PAYME_FISCAL_VAT_PERCENT: 'abc',
      }),
    ).toBeNull();
    expect(fiscalDetail(ORDER, null)).toBeNull();
  });

  it('builds one item for the whole invoice', () => {
    const config = readFiscalConfig({
      PAYME_FISCAL_IKPU: '10399002001000000',
      PAYME_FISCAL_PACKAGE_CODE: '1500105',
      PAYME_FISCAL_VAT_PERCENT: '0',
      PAYME_FISCAL_UNITS: '241092',
      PAYME_FISCAL_TITLE: 'Turistik xizmatlar',
    });
    expect(fiscalDetail(ORDER, config)).toEqual({
      receipt_type: 0,
      items: [
        {
          title: 'Turistik xizmatlar',
          price: 450_000_000,
          count: 1,
          code: '10399002001000000',
          package_code: '1500105',
          vat_percent: 0,
          units: 241092,
        },
      ],
    });
    const noTitle = readFiscalConfig({
      PAYME_FISCAL_IKPU: '1',
      PAYME_FISCAL_PACKAGE_CODE: '2',
      PAYME_FISCAL_VAT_PERCENT: '12',
    });
    expect(fiscalDetail(ORDER, noTitle)?.items[0].title).toBe('Hisob №ABCD2345');
  });
});

describe('Telegram messages', () => {
  it('escapes every value', () => {
    expect(formatPaidMessage(ORDER)).toBe(
      '✅ Hisob №<b>ABCD2345</b> to‘landi — 4 500 000 so‘m, Ali &amp; &lt;Vali&gt;, Payme orqali',
    );
    expect(formatRefundMessage(ORDER, 5)).toContain('Ali &amp; &lt;Vali&gt;');
    expect(formatRefundMessage(ORDER, null)).not.toContain('sabab');
  });
});
