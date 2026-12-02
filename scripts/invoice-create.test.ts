import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type TestD1 } from '../functions/test/d1';
import { findOrderByCode } from '../functions/lib/orders/repository';
import {
  createInvoice,
  explainFailure,
  parseInvoiceArgs,
  type CliEnv,
  type InvoiceArgs,
} from './invoice-create.mts';

const NOW = Date.UTC(2026, 11, 1, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const ENV: CliEnv = {
  PAYME_MERCHANT_ID: '587f72c72cac0d162c722ae2',
  PAYME_CHECKOUT_URL: 'https://test.paycom.uz',
};
const ARGS: InvoiceArgs = {
  amountUzs: 1000,
  name: 'Test',
  description: 'Sandbox',
  local: true,
  lang: 'uz',
};
/** Bytes that encode the order code "SANDBOX2" (base32 alphabet A–Z, 2–7). */
const sandbox2 = () =>
  Uint8Array.from([...'SANDBOX2'].map((ch) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch)));

let d1: TestD1;
beforeAll(async () => (d1 = await createTestD1()));
afterAll(() => d1.dispose());
beforeEach(() => d1.reset());

describe('parseInvoiceArgs', () => {
  it('parses the documented command', () => {
    expect(
      parseInvoiceArgs(['--amount', '1000', '--name', 'Test', '--description', 'Sandbox']),
    ).toEqual({
      kind: 'ok',
      args: { amountUzs: 1000, name: 'Test', description: 'Sandbox', local: false, lang: 'uz' },
    });
    expect(
      parseInvoiceArgs(['--amount', '4 500 000', '--name', 'Aliyev', '--local', '--lang', 'ru']),
    ).toMatchObject({ kind: 'ok', args: { amountUzs: 4_500_000, local: true, lang: 'ru' } });
  });

  it('reports what is wrong', () => {
    expect(parseInvoiceArgs(['--help'])).toEqual({ kind: 'help' });
    const error = (argv: string[]) => {
      const parsed = parseInvoiceArgs(argv);
      return parsed.kind === 'error' ? parsed.message : null;
    };
    expect(error(['--name', 'T'])).toContain('--amount');
    expect(error(['--amount', '10.5', '--name', 'T'])).toContain('--amount');
    expect(error(['--amount', '1000'])).toContain('--name');
    expect(error(['--amount', '1000', '--name', '  '])).toContain('--name');
    expect(error(['--amount', '1000', '--name', 'T', '--lang', 'de'])).toContain('--lang');
    expect(error(['--amount', '1000', '--name', 'T', '--unknown'])).not.toBeNull();
  });
});

describe('createInvoice', () => {
  it('stores the order through createOrder and prints code, amount and links', async () => {
    const result = await createInvoice(d1.db, ARGS, ENV, { now: NOW, randomBytes: sandbox2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.code).toBe('SANDBOX2');
    const order = await findOrderByCode(d1.db, 'SANDBOX2', NOW);
    expect(order).toMatchObject({
      amountTiyin: 100_000,
      customerName: 'Test',
      description: 'Sandbox',
      status: 'pending',
      createdById: 0,
      createdByName: 'CLI',
      expiresAt: NOW + 3 * DAY,
    });

    const text = result.lines.join('\n');
    expect(text).toContain('LOKAL D1');
    expect(text).toContain('Kod:           SANDBOX2');
    expect(text).toContain('1 000 so‘m (100000 tiyin)');
    expect(text).toContain('https://mango-tour.pages.dev/uz/pay/SANDBOX2');
    const checkout = result.lines.find((l) => l.includes('Payme checkout (TEST, sandbox)'));
    const url = checkout!.slice(checkout!.indexOf('https://'));
    expect(url.startsWith('https://test.paycom.uz/')).toBe(true);
    expect(atob(url.slice('https://test.paycom.uz/'.length))).toBe(
      'm=587f72c72cac0d162c722ae2;ac.order_id=SANDBOX2;a=100000;l=uz;' +
        'c=https://mango-tour.pages.dev/uz/pay/SANDBOX2',
    );
  });

  it('uses SITE_URL and the chosen language, and marks a production checkout as such', async () => {
    const result = await createInvoice(
      d1.db,
      { ...ARGS, local: false, lang: 'ru' },
      {
        ...ENV,
        SITE_URL: 'https://mango-tour.uz',
        PAYME_CHECKOUT_URL: 'https://checkout.paycom.uz',
      },
      { now: NOW, randomBytes: sandbox2 },
    );
    const text = result.ok ? result.lines.join('\n') : '';
    expect(text).toContain('PRODUCTION D1');
    expect(text).toContain('https://mango-tour.uz/ru/pay/SANDBOX2');
    expect(text).toContain('Payme checkout: https://checkout.paycom.uz/');
    expect(text).not.toContain('TEST');
  });

  it('still creates the invoice without checkout settings, and says what is missing', async () => {
    const result = await createInvoice(d1.db, ARGS, {}, { now: NOW, randomBytes: sandbox2 });
    expect(result.ok && result.lines.join('\n')).toContain(
      'havola yo‘q — PAYME_MERCHANT_ID, PAYME_CHECKOUT_URL',
    );
  });

  it('applies the same limits as the Telegram command (INVOICE_MIN_UZS / INVOICE_MAX_UZS)', async () => {
    const deps = { now: NOW, randomBytes: sandbox2 };
    expect(await createInvoice(d1.db, { ...ARGS, amountUzs: 999 }, ENV, deps)).toEqual({
      ok: false,
      message: 'Summa juda kichik: kamida 1 000 so‘m (INVOICE_MIN_UZS).',
    });
    expect(
      await createInvoice(d1.db, ARGS, { ...ENV, INVOICE_MIN_UZS: '5000' }, deps),
    ).toMatchObject({ ok: false, message: expect.stringContaining('5 000 so‘m') });
    expect(await findOrderByCode(d1.db, 'SANDBOX2', NOW)).toBeNull();
  });

  it('regenerates the code on a collision', async () => {
    let call = 0;
    const randomBytes = (n: number) => (call++ === 0 ? sandbox2() : new Uint8Array(n).fill(1));
    await createInvoice(d1.db, ARGS, ENV, { now: NOW, randomBytes: sandbox2 });
    const second = await createInvoice(d1.db, ARGS, ENV, { now: NOW, randomBytes });
    expect(second).toMatchObject({ ok: true, code: 'BBBBBBBB' });
  });
});

describe('explainFailure', () => {
  it('points to the migration or the credentials', () => {
    expect(explainFailure(new Error('D1_ERROR: no such table: orders'), true)).toContain(
      'npm run db:migrate:local',
    );
    expect(explainFailure(new Error('no such table: orders'), false)).toContain(
      'npm run db:migrate',
    );
    expect(
      explainFailure(new Error('it is necessary to set a CLOUDFLARE_API_TOKEN'), false),
    ).toContain('CLOUDFLARE_ACCOUNT_ID');
  });
});
