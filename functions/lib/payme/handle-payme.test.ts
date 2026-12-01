// End-to-end tests of POST /api/payme against a real D1 (Miniflare): every method, every
// error, idempotency, timeout, refunds and races. Scenarios mirror the Payme sandbox
// (docs/PAYME-TESTING.md).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type TestD1 } from '../../test/d1';
import { createOrder, findOrderByCode, type Order } from '../orders/repository';
import { PAYME_ERROR } from './errors';
import {
  MAX_PAYME_BODY_BYTES,
  PAYME_AUTH_RATE_LIMIT,
  handlePayme,
  type PaymeDeps,
  type PaymeFunctionEnv,
} from './handle-payme';
import { PAYME_TIMEOUT_MS } from './protocol';
import { findTransaction } from './transactions';

const SITE = 'https://mango-tour.pages.dev';
const KEY = 'Sandbox-Key-0123456789abcdefghijklmn';
const AUTH = `Basic ${btoa(`Paycom:${KEY}`)}`;
const PAYME_IP = '185.234.113.7';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const AMOUNT = 450_000_000; // 4 500 000 so'm
const CODE = 'ABCD2345';
const TX = '5305e3bab097f420a62ced0b';
const TX2 = '5305e3bab097f420a62ced0c';

let d1: TestD1;
beforeAll(async () => (d1 = await createTestD1()));
afterAll(() => d1.dispose());

/** In-memory stand-in for a KV namespace (only what the rate limiter uses). */
function fakeKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => void store.set(key, value),
  } as unknown as KVNamespace;
}

interface Harness {
  env: PaymeFunctionEnv;
  deps: PaymeDeps;
  logs: string[];
  telegram: { text: string; chat_id: string }[];
  pending: Promise<unknown>[];
  setNow(ms: number): void;
  telegramOk: boolean;
}

let h: Harness;

function harness(): Harness {
  let now = T0;
  const result: Harness = {
    env: {
      PAYME_KEY: KEY,
      PAYME_MERCHANT_ID: 'merchant-id',
      DB: d1.db,
      LEAD_RATE_LIMIT: fakeKv(),
      TELEGRAM_BOT_TOKEN: 'bot-token',
      TELEGRAM_CHAT_ID: '-1001',
    },
    logs: [],
    telegram: [],
    pending: [],
    telegramOk: true,
    setNow: (ms) => void (now = ms),
    deps: undefined as unknown as PaymeDeps,
  };
  result.deps = {
    now: () => now,
    log: (line) => void result.logs.push(line),
    waitUntil: (promise) => void result.pending.push(promise),
    fetch: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      result.telegram.push(JSON.parse(String(init?.body)));
      return result.telegramOk
        ? Response.json({ ok: true })
        : Response.json({ ok: false }, { status: 500 });
    }) as unknown as typeof fetch,
  };
  return result;
}

beforeEach(async () => {
  await d1.reset();
  h = harness();
});

async function newOrder(code = CODE, overrides: { amountTiyin?: number } = {}): Promise<Order> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const result = await createOrder(
    d1.db,
    {
      amountTiyin: overrides.amountTiyin ?? AMOUNT,
      customerName: 'Aliyev <b>',
      description: 'Samarqand turi',
      createdById: 1,
      createdByName: 'Menejer',
    },
    {
      config: { minTiyin: 100, maxTiyin: 10_000_000_000, ttlMs: 3 * DAY },
      now: T0,
      randomBytes: () => Uint8Array.from([...code].map((ch) => alphabet.indexOf(ch))),
    },
  );
  if (!result.ok) throw new Error('setup');
  return result.order;
}

type RpcBody = {
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: Record<string, string>; data?: string };
};

async function send(
  body: unknown,
  init: { method?: string; headers?: Record<string, string>; raw?: string } = {},
): Promise<RpcBody> {
  const method = init.method ?? 'POST';
  const request = new Request(`${SITE}/api/payme`, {
    method,
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      authorization: AUTH,
      'cf-connecting-ip': PAYME_IP,
      ...init.headers,
    },
    body: method === 'GET' ? undefined : (init.raw ?? JSON.stringify(body)),
  });
  const response = await handlePayme(request, h.env, h.deps);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/application\/json/);
  return response.json();
}

let rpcId = 1000;
const rpc = (method: string, params: Record<string, unknown>) =>
  send({ method, params, id: ++rpcId });

const check = (amount = AMOUNT, orderId: unknown = CODE) =>
  rpc('CheckPerformTransaction', { amount, account: { order_id: orderId } });
const create = (id = TX, amount = AMOUNT, orderId: unknown = CODE, time = T0) =>
  rpc('CreateTransaction', { id, time, amount, account: { order_id: orderId } });
const perform = (id = TX) => rpc('PerformTransaction', { id });
const cancel = (id = TX, reason = 5) => rpc('CancelTransaction', { id, reason });
const checkTx = (id = TX) => rpc('CheckTransaction', { id });

const errorCode = (body: RpcBody) => body.error?.code;

// ====================================================================== transport & auth

describe('transport and authentication', () => {
  it('answers -32504 to everything and logs "payme not_configured" without key or merchant id', async () => {
    await newOrder();
    for (const missing of ['PAYME_KEY', 'PAYME_MERCHANT_ID'] as const) {
      h.env = { ...h.env, [missing]: '' };
      expect(errorCode(await check())).toBe(PAYME_ERROR.insufficientPrivilege);
      expect(errorCode(await send(null, { method: 'GET' }))).toBe(
        PAYME_ERROR.insufficientPrivilege,
      );
      expect(h.logs.some((l) => l.startsWith('payme not_configured'))).toBe(true);
      h = harness();
    }
  });

  it('rejects non-POST requests with -32300', async () => {
    expect(errorCode(await send(null, { method: 'GET' }))).toBe(PAYME_ERROR.notPost);
  });

  it.each([
    ['missing header', {}],
    ['wrong key', { authorization: `Basic ${btoa('Paycom:wrong')}` }],
    ['wrong login', { authorization: `Basic ${btoa(`Other:${KEY}`)}` }],
    ['not basic', { authorization: `Bearer ${KEY}` }],
    ['garbage base64', { authorization: 'Basic %%%' }],
  ])('answers -32504 on bad Basic Auth (%s) and echoes the id', async (_name, headers) => {
    const init = { headers: { authorization: '', ...headers } };
    const body = await send({ method: 'CheckTransaction', params: { id: TX }, id: 77 }, init);
    expect(body).toEqual({
      error: {
        code: PAYME_ERROR.insufficientPrivilege,
        message: expect.objectContaining({ uz: expect.any(String), ru: expect.any(String) }),
      },
      id: 77,
    });
  });

  it('checks auth before anything else in the body (even unparsable JSON)', async () => {
    const body = await send(null, { raw: '{not json', headers: { authorization: '' } });
    expect(errorCode(body)).toBe(PAYME_ERROR.insufficientPrivilege);
  });

  it('supports a custom PAYME_LOGIN', async () => {
    h.env.PAYME_LOGIN = 'Merchant';
    expect(errorCode(await checkTx())).toBe(PAYME_ERROR.insufficientPrivilege);
    const headers = { authorization: `Basic ${btoa(`Merchant:${KEY}`)}` };
    const body = await send({ method: 'CheckTransaction', params: { id: TX }, id: 1 }, { headers });
    expect(errorCode(body)).toBe(PAYME_ERROR.transactionNotFound);
  });

  it('enforces PAYME_ALLOWED_IPS when set', async () => {
    h.env.PAYME_ALLOWED_IPS = '185.234.113.1, 185.234.113.7';
    expect(errorCode(await checkTx())).toBe(PAYME_ERROR.transactionNotFound);
    const other = { 'cf-connecting-ip': '203.0.113.9' };
    const body = await send(
      { method: 'CheckTransaction', params: { id: TX }, id: 1 },
      { headers: other },
    );
    expect(errorCode(body)).toBe(PAYME_ERROR.insufficientPrivilege);
    expect(h.logs).toContain('payme ip_denied');
  });

  it('locks out an IP after repeated failed logins, but never Payme’s own addresses', async () => {
    const attacker = { 'cf-connecting-ip': '203.0.113.9' };
    const bad = { ...attacker, authorization: `Basic ${btoa('Paycom:guess')}` };
    const payload = { method: 'CheckTransaction', params: { id: TX }, id: 1 };
    for (let i = 0; i < PAYME_AUTH_RATE_LIMIT.max; i++) await send(payload, { headers: bad });
    // Even the right key is refused from that IP now.
    expect(errorCode(await send(payload, { headers: attacker }))).toBe(
      PAYME_ERROR.insufficientPrivilege,
    );
    expect(h.logs).toContain('payme auth_rate_limited');

    const paymeBad = { authorization: `Basic ${btoa('Paycom:guess')}` };
    for (let i = 0; i < PAYME_AUTH_RATE_LIMIT.max + 5; i++)
      await send(payload, { headers: paymeBad });
    expect(errorCode(await send(payload))).toBe(PAYME_ERROR.transactionNotFound);
  });

  it('never logs the Authorization header or the key', async () => {
    await newOrder();
    await check();
    await send(
      { method: 'CheckTransaction', params: { id: TX }, id: 1 },
      {
        headers: { authorization: `Basic ${btoa('Paycom:wrong-key-value')}` },
      },
    );
    const all = h.logs.join('\n');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(btoa(`Paycom:${KEY}`));
    expect(all).not.toContain('wrong-key-value');
    expect(all).not.toMatch(/basic/i);
    expect(all).not.toContain('Aliyev');
  });

  it('answers -32700 to invalid JSON and -32600 to a malformed RPC request', async () => {
    expect(await send(null, { raw: '{"method":' })).toEqual({
      error: expect.objectContaining({ code: PAYME_ERROR.parse }),
      id: null,
    });
    expect(errorCode(await send([1, 2]))).toBe(PAYME_ERROR.invalidRequest);
    expect(errorCode(await send({ method: 'CheckTransaction', id: 1 }))).toBe(
      PAYME_ERROR.invalidRequest,
    );
    expect(errorCode(await send({ params: {}, id: 1 }))).toBe(PAYME_ERROR.invalidRequest);
    const huge = JSON.stringify({ method: 'x', params: { pad: 'x'.repeat(MAX_PAYME_BODY_BYTES) } });
    expect(errorCode(await send(null, { raw: huge }))).toBe(PAYME_ERROR.invalidRequest);
  });

  it('answers -32601 with the method name in data', async () => {
    const body = await rpc('ChangePassword', { password: 'x' });
    expect(body.error).toEqual(
      expect.objectContaining({ code: PAYME_ERROR.methodNotFound, data: 'ChangePassword' }),
    );
  });

  it('answers -32400 without details when the D1 binding is missing', async () => {
    h.env.DB = undefined;
    const body = await check();
    expect(body.error).toEqual({
      code: PAYME_ERROR.system,
      message: expect.objectContaining({ en: 'System error' }),
    });
    expect(h.logs.some((l) => l.startsWith('payme db_missing'))).toBe(true);
  });

  it('answers -32400 when the database fails, without leaking the error', async () => {
    h.env.DB = {
      prepare: () => {
        throw new Error('D1_ERROR: secret internals');
      },
    } as unknown as D1Database;
    const body = await check();
    expect(body.error).toEqual({ code: PAYME_ERROR.system, message: expect.any(Object) });
    expect(JSON.stringify(body)).not.toContain('internals');
  });

  it('logs one short line per request', async () => {
    await newOrder();
    await create();
    await check(1);
    expect(h.logs).toEqual([
      `payme CreateTransaction order_id=${CODE} tx=${TX} -> ok state=1`,
      `payme CheckPerformTransaction order_id=${CODE} tx=- -> error ${PAYME_ERROR.invalidAmount}`,
    ]);
  });
});

// ====================================================================== CheckPerformTransaction

describe('CheckPerformTransaction', () => {
  it('allows a pending invoice with the exact amount', async () => {
    await newOrder();
    expect(await check()).toEqual({ result: { allow: true }, id: rpcId });
  });

  it('accepts the code in any case and with surrounding spaces', async () => {
    await newOrder();
    expect((await check(AMOUNT, '  abcd2345 ')).result).toEqual({ allow: true });
  });

  it('-31001 for a wrong amount', async () => {
    await newOrder();
    expect(errorCode(await check(AMOUNT - 100))).toBe(PAYME_ERROR.invalidAmount);
    expect(errorCode(await check(0))).toBe(PAYME_ERROR.invalidAmount);
    expect(errorCode(await check(1.5))).toBe(PAYME_ERROR.invalidAmount);
    expect(errorCode(await check('100' as unknown as number))).toBe(PAYME_ERROR.invalidRequest);
  });

  it.each([['ZZZZZZZZ'], ['ABCD234'], ['ABCD2341'], [12345678], [null]])(
    '-31050 with data "order_id" for unknown or malformed order_id %j',
    async (orderId) => {
      await newOrder();
      const body = await check(AMOUNT, orderId);
      expect(body.error).toEqual({
        code: -31050,
        message: {
          uz: 'Hisob raqami topilmadi',
          ru: 'Номер счёта не найден',
          en: 'Invoice number not found',
        },
        data: 'order_id',
      });
    },
  );

  it('-32600 when account is missing', async () => {
    expect(errorCode(await rpc('CheckPerformTransaction', { amount: AMOUNT }))).toBe(
      PAYME_ERROR.invalidRequest,
    );
  });

  it('-31051 paid, -31052 cancelled, -31053 expired, -31054 another payment in progress', async () => {
    await newOrder('PAIDPAID');
    await create(TX, AMOUNT, 'PAIDPAID');
    await perform(TX);
    expect((await check(AMOUNT, 'PAIDPAID')).error).toEqual(
      expect.objectContaining({ code: PAYME_ERROR.orderPaid, data: 'order_id' }),
    );

    await newOrder('CANCELED');
    await create(TX2, AMOUNT, 'CANCELED');
    await perform(TX2);
    await cancel(TX2, 5);
    expect(errorCode(await check(AMOUNT, 'CANCELED'))).toBe(PAYME_ERROR.orderCancelled);

    await newOrder('LOCKEDAA');
    await create('5305e3bab097f420a62ced0d', AMOUNT, 'LOCKEDAA');
    expect(errorCode(await check(AMOUNT, 'LOCKEDAA'))).toBe(PAYME_ERROR.orderPaymentInProgress);

    await newOrder('EXPIREDA');
    h.setNow(T0 + 3 * DAY);
    expect(errorCode(await check(AMOUNT, 'EXPIREDA'))).toBe(PAYME_ERROR.orderExpired);
  });

  it('adds fiscal detail only when it is configured', async () => {
    await newOrder();
    Object.assign(h.env, {
      PAYME_FISCAL_IKPU: '10399002001000000',
      PAYME_FISCAL_PACKAGE_CODE: '1500105',
      PAYME_FISCAL_VAT_PERCENT: '12',
    });
    expect((await check()).result).toEqual({
      allow: true,
      detail: {
        receipt_type: 0,
        items: [
          {
            title: 'Samarqand turi',
            price: AMOUNT,
            count: 1,
            code: '10399002001000000',
            package_code: '1500105',
            vat_percent: 12,
          },
        ],
      },
    });
  });
});

// ====================================================================== CreateTransaction

describe('CreateTransaction', () => {
  it('creates a transaction (state 1) and reserves the order', async () => {
    const order = await newOrder();
    h.setNow(T0 + 50);
    const body = await create(TX, AMOUNT, CODE, T0 + 10);
    expect(body.result).toEqual({
      create_time: T0 + 50,
      transaction: expect.any(String),
      state: 1,
    });
    const tx = await findTransaction(d1.db, TX);
    expect(tx).toEqual(
      expect.objectContaining({
        orderId: order.id,
        state: 1,
        paymeTime: T0 + 10,
        amountTiyin: AMOUNT,
      }),
    );
    expect(body.result?.['transaction']).toBe(String(tx?.id));
    expect((await findOrderByCode(d1.db, CODE, T0))?.paymentLock).toBe(`payme:${TX}`);
  });

  it('a repeated call returns exactly the first answer', async () => {
    await newOrder();
    const first = await create();
    h.setNow(T0 + 5000);
    const second = await create();
    expect(second.result).toEqual(first.result);
  });

  it('-31008 for a NEW transaction while the invoice awaits another payment', async () => {
    await newOrder();
    await create(TX);
    expect(errorCode(await create(TX2))).toBe(PAYME_ERROR.cannotPerform);
    expect(await findTransaction(d1.db, TX2)).toBeNull();
  });

  it('-31001 wrong amount and -31050 unknown invoice, nothing stored', async () => {
    await newOrder();
    expect(errorCode(await create(TX, AMOUNT + 100))).toBe(PAYME_ERROR.invalidAmount);
    expect(errorCode(await create(TX, AMOUNT, 'ZZZZZZZZ'))).toBe(PAYME_ERROR.orderNotFound);
    expect(await findTransaction(d1.db, TX)).toBeNull();
  });

  it('-32600 for malformed parameters', async () => {
    await newOrder();
    const base = { id: TX, time: T0, amount: AMOUNT, account: { order_id: CODE } };
    for (const patch of [{ id: 5 }, { id: '' }, { time: '1' }, { time: -1 }, { account: 'x' }]) {
      expect(errorCode(await rpc('CreateTransaction', { ...base, ...patch }))).toBe(
        PAYME_ERROR.invalidRequest,
      );
    }
  });

  it('cancels a timed-out transaction (reason 4) and answers -31008', async () => {
    await newOrder();
    await create(TX, AMOUNT, CODE, T0);
    h.setNow(T0 + PAYME_TIMEOUT_MS + 1);
    expect(errorCode(await create(TX, AMOUNT, CODE, T0))).toBe(PAYME_ERROR.cannotPerform);
    expect(await findTransaction(d1.db, TX)).toEqual(
      expect.objectContaining({ state: -1, reason: 4, cancelTime: T0 + PAYME_TIMEOUT_MS + 1 }),
    );
    // The invoice is free again (and still within its 3-day life).
    expect((await create(TX2, AMOUNT, CODE, T0 + PAYME_TIMEOUT_MS)).result?.['state']).toBe(1);
  });

  it('exactly at 12 h the transaction is not yet timed out', async () => {
    await newOrder();
    await create(TX, AMOUNT, CODE, T0);
    h.setNow(T0 + PAYME_TIMEOUT_MS);
    expect((await create(TX, AMOUNT, CODE, T0)).result?.['state']).toBe(1);
  });

  it('-31008 when the existing transaction is no longer in state 1', async () => {
    await newOrder();
    await create();
    await perform();
    expect(errorCode(await create())).toBe(PAYME_ERROR.cannotPerform);
  });

  it('concurrent duplicates of one transaction both succeed with the same answer', async () => {
    await newOrder();
    const [a, b] = await Promise.all([create(), create()]);
    expect(a.result).toBeDefined();
    expect(b.result).toEqual(a.result);
  });

  it('of two concurrent NEW transactions exactly one wins', async () => {
    await newOrder();
    const results = await Promise.all([create(TX), create(TX2)]);
    expect(results.filter((r) => r.result).length).toBe(1);
    expect(results.map(errorCode).filter(Boolean)).toEqual([PAYME_ERROR.cannotPerform]);
  });
});

// ====================================================================== PerformTransaction

describe('PerformTransaction', () => {
  it('-31003 for an unknown transaction', async () => {
    expect(errorCode(await perform())).toBe(PAYME_ERROR.transactionNotFound);
  });

  it('performs: state 2, order paid, the group is told — and a repeat returns the same', async () => {
    await newOrder();
    const created = await create();
    h.setNow(T0 + 1000);
    const body = await perform();
    expect(body.result).toEqual({
      transaction: created.result?.['transaction'],
      perform_time: T0 + 1000,
      state: 2,
    });
    expect(await findOrderByCode(d1.db, CODE, T0 + 1000)).toEqual(
      expect.objectContaining({
        status: 'paid',
        paidVia: 'payme',
        paidAt: T0 + 1000,
        paymentLock: null,
      }),
    );

    await Promise.all(h.pending);
    expect(h.telegram).toEqual([
      expect.objectContaining({
        chat_id: '-1001',
        text: `✅ Hisob №<b>${CODE}</b> to‘landi — 4 500 000 so‘m, Aliyev &lt;b&gt;, Payme orqali`,
      }),
    ]);

    h.setNow(T0 + 9000);
    expect((await perform()).result).toEqual(body.result);
    await Promise.all(h.pending);
    expect(h.telegram).toHaveLength(1);
  });

  it('cancels a timed-out transaction instead of performing it', async () => {
    await newOrder();
    await create(TX, AMOUNT, CODE, T0);
    h.setNow(T0 + PAYME_TIMEOUT_MS + 1);
    expect(errorCode(await perform())).toBe(PAYME_ERROR.cannotPerform);
    expect(await findTransaction(d1.db, TX)).toEqual(
      expect.objectContaining({ state: -1, reason: 4 }),
    );
    expect((await findOrderByCode(d1.db, CODE, T0 + PAYME_TIMEOUT_MS + 1))?.status).toBe('pending');
  });

  it('-31008 for a cancelled transaction', async () => {
    await newOrder();
    await create();
    await cancel(TX, 3);
    expect(errorCode(await perform())).toBe(PAYME_ERROR.cannotPerform);
  });

  it('a Telegram failure never changes the Payme answer', async () => {
    await newOrder();
    await create();
    h.telegramOk = false;
    expect((await perform()).result?.['state']).toBe(2);
    await Promise.all(h.pending);
    expect(h.logs.some((l) => l.startsWith('payme notify_failed'))).toBe(true);
  });

  it('without Telegram settings it still performs and logs notify_skipped', async () => {
    await newOrder();
    await create();
    h.env.TELEGRAM_BOT_TOKEN = undefined;
    expect((await perform()).result?.['state']).toBe(2);
    await Promise.all(h.pending);
    expect(h.logs.some((l) => l.startsWith('payme notify_skipped'))).toBe(true);
    expect(h.telegram).toHaveLength(0);
  });

  it('concurrent repeats perform once and answer the same', async () => {
    await newOrder();
    await create();
    const [a, b] = await Promise.all([perform(), perform()]);
    expect(a.result?.['state']).toBe(2);
    expect(b.result).toEqual(a.result);
    await Promise.all(h.pending);
    expect(h.telegram).toHaveLength(1);
  });

  it('a paid invoice can never be paid a second time', async () => {
    await newOrder();
    await create(TX);
    await perform(TX);
    expect(errorCode(await check())).toBe(PAYME_ERROR.orderPaid);
    expect(errorCode(await create(TX2))).toBe(PAYME_ERROR.orderPaid);
  });
});

// ====================================================================== CancelTransaction

describe('CancelTransaction', () => {
  it('-31003 for an unknown transaction', async () => {
    expect(errorCode(await cancel())).toBe(PAYME_ERROR.transactionNotFound);
  });

  it('-32600 for an invalid reason', async () => {
    await newOrder();
    await create();
    for (const reason of [0, 6, '5', null]) {
      expect(errorCode(await rpc('CancelTransaction', { id: TX, reason }))).toBe(
        PAYME_ERROR.invalidRequest,
      );
    }
  });

  it('before perform: state -1, the invoice can be paid again; repeats return the same', async () => {
    await newOrder();
    const created = await create();
    h.setNow(T0 + 700);
    const body = await cancel(TX, 3);
    expect(body.result).toEqual({
      transaction: created.result?.['transaction'],
      cancel_time: T0 + 700,
      state: -1,
    });
    const order = await findOrderByCode(d1.db, CODE, T0 + 700);
    expect(order).toEqual(expect.objectContaining({ status: 'pending', paymentLock: null }));

    h.setNow(T0 + 900);
    expect((await cancel(TX, 3)).result).toEqual(body.result);
    expect((await create(TX2)).result?.['state']).toBe(1);
  });

  it('after perform (refund): state -2, invoice cancelled, group warned; repeats return the same', async () => {
    await newOrder();
    await create();
    h.setNow(T0 + 100);
    await perform();
    h.setNow(T0 + 200);
    const body = await cancel(TX, 5);
    expect(body.result).toEqual(expect.objectContaining({ cancel_time: T0 + 200, state: -2 }));
    expect(await findOrderByCode(d1.db, CODE, T0 + 200)).toEqual(
      expect.objectContaining({
        status: 'cancelled',
        cancelledAt: T0 + 200,
        paidAt: T0 + 100,
        paidVia: 'payme',
      }),
    );

    h.setNow(T0 + 300);
    expect((await cancel(TX, 5)).result).toEqual(body.result);

    await Promise.all(h.pending);
    expect(h.telegram.map((m) => m.text)).toEqual([
      expect.stringContaining('to‘landi'),
      expect.stringMatching(
        /^⚠️ Hisob №<b>ABCD2345<\/b>: Payme to‘lovi bekor qilindi.*sabab kodi: 5/s,
      ),
    ]);
  });
});

// ====================================================================== CheckTransaction

describe('CheckTransaction', () => {
  it('-31003 for an unknown transaction', async () => {
    expect(errorCode(await checkTx())).toBe(PAYME_ERROR.transactionNotFound);
  });

  it('reports times (0 when not set), state and reason through the lifecycle', async () => {
    await newOrder();
    h.setNow(T0 + 1);
    const created = await create();
    const transaction = created.result?.['transaction'];
    expect((await checkTx()).result).toEqual({
      create_time: T0 + 1,
      perform_time: 0,
      cancel_time: 0,
      transaction,
      state: 1,
      reason: null,
    });
    h.setNow(T0 + 2);
    await perform();
    h.setNow(T0 + 3);
    await cancel(TX, 5);
    expect((await checkTx()).result).toEqual({
      create_time: T0 + 1,
      perform_time: T0 + 2,
      cancel_time: T0 + 3,
      transaction,
      state: -2,
      reason: 5,
    });
  });
});

// ====================================================================== GetStatement

describe('GetStatement', () => {
  it('lists transactions with from <= time <= to, oldest first; failed creates are absent', async () => {
    await newOrder('AAAAAAAA');
    await newOrder('BBBBBBBB');
    await create('tx-b', AMOUNT, 'BBBBBBBB', T0 + 20);
    await create('tx-a', AMOUNT, 'AAAAAAAA', T0 + 10);
    await create('tx-bad', AMOUNT + 1, 'AAAAAAAA', T0 + 15); // -31001: never stored
    await perform('tx-a');

    const body = await rpc('GetStatement', { from: T0 + 10, to: T0 + 20 });
    const list = body.result?.['transactions'] as Record<string, unknown>[];
    expect(list.map((t) => t['id'])).toEqual(['tx-a', 'tx-b']);
    expect(list[0]).toEqual({
      id: 'tx-a',
      time: T0 + 10,
      amount: AMOUNT,
      account: { order_id: 'AAAAAAAA' },
      create_time: T0,
      perform_time: T0,
      cancel_time: 0,
      transaction: expect.any(String),
      state: 2,
      reason: null,
    });

    expect((await rpc('GetStatement', { from: T0 + 11, to: T0 + 19 })).result).toEqual({
      transactions: [],
    });
    expect((await rpc('GetStatement', { from: T0 + 30, to: T0 })).result).toEqual({
      transactions: [],
    });
    expect(errorCode(await rpc('GetStatement', { from: 'x', to: T0 }))).toBe(
      PAYME_ERROR.invalidRequest,
    );
  });
});
