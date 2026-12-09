import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type TestD1 } from '../../test/d1';
import { AMOUNT, CODE, DAY, T0, createTestOrder } from '../../test/payme';
import { findOrderByCode } from '../orders/repository';
import { insertTransaction } from '../payme/transactions';
import { CLICK_PREPARE_TTL_MS, buildClickCheckoutUrl, readClickConfig } from './config';
import { handleClick, type ClickDeps, type ClickFunctionEnv, type ClickStep } from './handle-click';
import { md5Hex } from './md5';
import { CLICK_ERROR, clickAmountToTiyin, parseClickRequest, tiyinToClickAmount } from './protocol';
import { findClickTransaction } from './transactions';

const SECRET = 'click-secret-key';
const SERVICE = '12345';
const SITE = 'https://mango-tour.pages.dev';
const SIGN_TIME = '2026-12-01 14:00:00';

let d1: TestD1;
beforeAll(async () => {
  d1 = await createTestD1();
});
afterAll(() => d1.dispose());

let env: ClickFunctionEnv;
let logs: string[];
let telegram: { text: string }[];
let pending: Promise<unknown>[];
let now: number;
let deps: ClickDeps;

beforeEach(async () => {
  await d1.reset();
  now = T0;
  logs = [];
  telegram = [];
  pending = [];
  env = {
    DB: d1.db,
    CLICK_SERVICE_ID: SERVICE,
    CLICK_MERCHANT_ID: '777',
    CLICK_SECRET_KEY: SECRET,
    TELEGRAM_BOT_TOKEN: 'bot-token',
    TELEGRAM_CHAT_ID: '-1001',
  };
  deps = {
    now: () => now,
    log: (line) => void logs.push(line),
    waitUntil: (p) => void pending.push(p),
    fetch: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      telegram.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  };
});

interface Params {
  click_trans_id?: string;
  service_id?: string;
  click_paydoc_id?: string;
  merchant_trans_id?: string;
  merchant_prepare_id?: string;
  amount?: string;
  action?: string;
  error?: string;
  error_note?: string;
  sign_time?: string;
  sign_string?: string;
}

/** A request the way Click sends it: form-encoded, correctly signed unless overridden. */
function clickParams(step: ClickStep, p: Params = {}): Record<string, string> {
  const base = {
    click_trans_id: p.click_trans_id ?? '2001',
    service_id: p.service_id ?? SERVICE,
    click_paydoc_id: p.click_paydoc_id ?? '3001',
    merchant_trans_id: p.merchant_trans_id ?? CODE,
    amount: p.amount ?? tiyinToClickAmount(AMOUNT),
    action: p.action ?? (step === 'prepare' ? '0' : '1'),
    error: p.error ?? '0',
    error_note: p.error_note ?? 'Success',
    sign_time: p.sign_time ?? SIGN_TIME,
  };
  const prepareId = step === 'complete' ? (p.merchant_prepare_id ?? '1') : undefined;
  const sign = md5Hex(
    base.click_trans_id +
      base.service_id +
      SECRET +
      base.merchant_trans_id +
      (prepareId ?? '') +
      base.amount +
      base.action +
      base.sign_time,
  );
  return {
    ...base,
    ...(prepareId === undefined ? {} : { merchant_prepare_id: prepareId }),
    sign_string: p.sign_string ?? sign,
  };
}

async function call(step: ClickStep, p: Params = {}, init: { method?: string; ip?: string } = {}) {
  const res = await handleClick(
    step,
    new Request(`${SITE}/api/click/${step}`, {
      method: init.method ?? 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': init.ip ?? '203.0.113.9',
      },
      body:
        (init.method ?? 'POST') === 'POST'
          ? new URLSearchParams(clickParams(step, p)).toString()
          : undefined,
    }),
    env,
    deps,
  );
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('application/json');
  return (await res.json()) as Record<string, unknown>;
}

describe('Click amounts', () => {
  it('converts between so‘m strings and tiyin', () => {
    expect(clickAmountToTiyin('4500000')).toBe(450_000_000);
    expect(clickAmountToTiyin('4500000.00')).toBe(450_000_000);
    expect(clickAmountToTiyin('1000.5')).toBe(100_050);
    expect(clickAmountToTiyin('1000.05')).toBe(100_005);
    expect(clickAmountToTiyin('1,000')).toBeNull();
    expect(clickAmountToTiyin('-1')).toBeNull();
    expect(tiyinToClickAmount(100_005)).toBe('1000.05');
    expect(tiyinToClickAmount(450_000_000)).toBe('4500000.00');
  });

  it('rejects malformed requests', () => {
    const good = new URLSearchParams(clickParams('prepare')).toString();
    expect(parseClickRequest(good, 'application/x-www-form-urlencoded')).not.toBeNull();
    expect(parseClickRequest(good.replace('amount=', 'amount=x'), null)).toBeNull();
    expect(parseClickRequest('click_trans_id=1', null)).toBeNull();
    expect(
      parseClickRequest(JSON.stringify(clickParams('prepare')), 'application/json'),
    ).not.toBeNull();
  });
});

describe('Click checkout link', () => {
  it('builds my.click.uz/services/pay with the invoice code and amount from D1', () => {
    const config = readClickConfig(env);
    if (!config.ok) throw new Error('config');
    const url = new URL(
      buildClickCheckoutUrl(config.config, {
        orderCode: CODE,
        amountTiyin: 100_050,
        returnUrl: `${SITE}/uz/pay/${CODE}`,
      }),
    );
    expect(url.origin + url.pathname).toBe('https://my.click.uz/services/pay');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      service_id: SERVICE,
      merchant_id: '777',
      amount: '1000.50',
      transaction_param: CODE,
      return_url: `${SITE}/uz/pay/${CODE}`,
    });
  });

  it('lists missing settings by name', () => {
    expect(readClickConfig({})).toEqual({
      ok: false,
      missing: ['CLICK_SERVICE_ID', 'CLICK_MERCHANT_ID', 'CLICK_SECRET_KEY'],
      invalid: [],
    });
  });
});

describe('POST /api/click/prepare + complete', () => {
  it('happy path: prepare locks the order, complete marks it paid and notifies managers', async () => {
    await createTestOrder(d1.db);
    const prepared = await call('prepare');
    expect(prepared).toEqual({
      click_trans_id: 2001,
      merchant_trans_id: CODE,
      merchant_prepare_id: expect.any(Number),
      error: 0,
      error_note: 'Success',
    });
    const prepareId = String(prepared['merchant_prepare_id']);
    let order = await findOrderByCode(d1.db, CODE, now);
    expect(order?.paymentLock).toBe('click:2001');

    now += 60_000;
    const completed = await call('complete', { merchant_prepare_id: prepareId });
    expect(completed).toMatchObject({ error: 0, merchant_confirm_id: Number(prepareId) });
    order = await findOrderByCode(d1.db, CODE, now);
    expect(order).toMatchObject({ status: 'paid', paidVia: 'click', paymentLock: null });

    await Promise.all(pending);
    expect(telegram).toHaveLength(1);
    expect(telegram[0].text).toBe(
      `✅ Hisob №<b>${CODE}</b> to‘landi — 4 500 000 so‘m, Aliyev &lt;b&gt;, Click orqali`,
    );

    // Repeats are idempotent: Complete again → -4, Prepare again → -4.
    expect((await call('complete', { merchant_prepare_id: prepareId }))['error']).toBe(-4);
    expect((await call('prepare'))['error']).toBe(-4);
    expect(telegram).toHaveLength(1);
  });

  it('a repeated Prepare returns the same merchant_prepare_id', async () => {
    await createTestOrder(d1.db);
    const first = await call('prepare');
    const second = await call('prepare');
    expect(second).toEqual(first);
  });

  it('checks the signature, service id and action', async () => {
    await createTestOrder(d1.db);
    expect((await call('prepare', { sign_string: 'a'.repeat(32) }))['error']).toBe(-1);
    expect((await call('prepare', { service_id: '999' }))['error']).toBe(-1);
    expect((await call('prepare', { action: '1' }))['error']).toBe(-3);
    expect((await call('prepare', {}, { method: 'GET' }))['error']).toBe(-8);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('answers -8 when Click is not configured, and -8 from a foreign IP when allowlisted', async () => {
    await createTestOrder(d1.db);
    env.CLICK_ALLOWED_IPS = '198.51.100.1';
    expect((await call('prepare'))['error']).toBe(-8);
    expect((await call('prepare', {}, { ip: '198.51.100.1' }))['error']).toBe(0);
    delete env.CLICK_SECRET_KEY;
    expect((await call('prepare'))['error']).toBe(-8);
  });

  it('rejects unknown invoices and wrong amounts', async () => {
    await createTestOrder(d1.db);
    expect((await call('prepare', { merchant_trans_id: 'ZZZZ2222' }))['error']).toBe(-5);
    expect((await call('prepare', { amount: '4500001' }))['error']).toBe(-2);
    expect((await call('prepare', { amount: '4500000' }))['error']).toBe(0); // no decimals is fine
  });

  it('refuses expired invoices and invoices with a Payme payment in flight', async () => {
    const order = await createTestOrder(d1.db);
    await insertTransaction(
      d1.db,
      { paymeId: 'p1', orderId: order.id, amountTiyin: AMOUNT, paymeTime: now },
      now,
    );
    expect((await call('prepare'))['error']).toBe(-9);

    await createTestOrder(d1.db, 'EFGH2345');
    now = T0 + 4 * DAY;
    expect((await call('prepare', { merchant_trans_id: 'EFGH2345' }))['error']).toBe(-9);
  });

  it('a failed payment at Click (error < 0) cancels the attempt and frees the invoice', async () => {
    await createTestOrder(d1.db);
    const prepareId = String((await call('prepare'))['merchant_prepare_id']);
    const failed = await call('complete', {
      merchant_prepare_id: prepareId,
      error: '-5017',
      error_note: 'Insufficient funds',
    });
    expect(failed['error']).toBe(-9);
    expect(await findClickTransaction(d1.db, '2001')).toMatchObject({
      state: 'cancelled',
      clickError: -5017,
    });
    expect((await findOrderByCode(d1.db, CODE, now))?.paymentLock).toBeNull();

    // A second attempt with a new click_trans_id can pay it.
    const again = await call('prepare', { click_trans_id: '2002' });
    expect(again['error']).toBe(0);
    const done = await call('complete', {
      click_trans_id: '2002',
      merchant_prepare_id: String(again['merchant_prepare_id']),
    });
    expect(done['error']).toBe(0);
    // The cancelled attempt stays cancelled.
    expect((await call('complete', { merchant_prepare_id: prepareId }))['error']).toBe(-9);
  });

  it('complete checks merchant_prepare_id, click_trans_id and amount', async () => {
    await createTestOrder(d1.db);
    const prepareId = String((await call('prepare'))['merchant_prepare_id']);
    expect((await call('complete', { merchant_prepare_id: '999' }))['error']).toBe(-6);
    expect(
      (await call('complete', { merchant_prepare_id: prepareId, click_trans_id: '2999' }))['error'],
    ).toBe(-6);
    expect(
      (await call('complete', { merchant_prepare_id: prepareId, amount: '1.00' }))['error'],
    ).toBe(-2);
    expect((await findOrderByCode(d1.db, CODE, now))?.status).toBe('pending');
  });

  it('a prepared payment that never completes releases the invoice after the timeout', async () => {
    await createTestOrder(d1.db);
    const prepareId = String((await call('prepare'))['merchant_prepare_id']);
    now += CLICK_PREPARE_TTL_MS - 1;
    expect((await findOrderByCode(d1.db, CODE, now))?.paymentLock).toBe('click:2001');
    now += 1;
    expect((await findOrderByCode(d1.db, CODE, now))?.paymentLock).toBeNull();
    expect((await findClickTransaction(d1.db, '2001'))?.state).toBe('cancelled');
    // Click's late Complete is refused; the invoice is still unpaid.
    expect((await call('complete', { merchant_prepare_id: prepareId }))['error']).toBe(-9);
    expect((await findOrderByCode(d1.db, CODE, now))?.status).toBe('pending');
  });
});
