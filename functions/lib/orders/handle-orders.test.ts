import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type TestD1 } from '../../test/d1';
import { AMOUNT, CODE, DAY, T0, createTestOrder, fakeKv } from '../../test/payme';
import {
  CHECKOUT_RATE_LIMIT,
  ORDER_MISS_RATE_LIMIT,
  handleClickCheckout,
  handleOrderGet,
  handlePaymeCheckout,
  isProductionRequest,
  type OrdersFunctionEnv,
} from './handle-orders';

const SITE = 'https://mango-tour.pages.dev';
const SANDBOX = 'https://test.paycom.uz';
const LIVE = 'https://checkout.paycom.uz';

let d1: TestD1;
beforeAll(async () => {
  d1 = await createTestD1();
});
afterAll(() => d1.dispose());

let env: OrdersFunctionEnv;
let logs: string[];
let now: number;
const deps = { now: () => now, log: (line: string) => void logs.push(line) };

beforeEach(async () => {
  await d1.reset();
  now = T0;
  logs = [];
  env = {
    DB: d1.db,
    LEAD_RATE_LIMIT: fakeKv(),
    PAYME_MERCHANT_ID: 'merchant-id',
    PAYME_CHECKOUT_URL: LIVE,
  };
});

const get = (code: string, init: RequestInit & { ip?: string } = {}) =>
  handleOrderGet(
    new Request(`${SITE}/api/orders/${code}`, {
      ...init,
      headers: { 'cf-connecting-ip': init.ip ?? '203.0.113.5', ...(init.headers ?? {}) },
    }),
    env,
    deps,
    code,
  );

const checkout = (
  code: string,
  body: unknown = { lang: 'ru' },
  init: { origin?: string | null; ip?: string; method?: string; url?: string } = {},
) => {
  const headers: Record<string, string> = { 'cf-connecting-ip': init.ip ?? '203.0.113.5' };
  if (init.origin !== null) headers['origin'] = init.origin ?? SITE;
  const method = init.method ?? 'POST';
  return handlePaymeCheckout(
    new Request(init.url ?? `${SITE}/api/orders/${code}/checkout/payme`, {
      method,
      headers,
      body:
        method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    }),
    env,
    deps,
    code,
  );
};

/** base64 part of the Payme link → "m=…;ac.order_id=…;…" */
const decodeCheckout = (url: string) => atob(url.slice(url.lastIndexOf('/') + 1));

describe('GET /api/orders/<code>', () => {
  it('returns exactly code, description, amount and status', async () => {
    await createTestOrder(d1.db, CODE, { customerName: 'Aliyev Vali' });
    const res = await get(CODE.toLowerCase());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      order: {
        code: CODE,
        description: expect.any(String),
        amountTiyin: AMOUNT,
        status: 'pending',
      },
    });
    expect(Object.keys((body as { order: object }).order).sort()).toEqual([
      'amountTiyin',
      'code',
      'description',
      'status',
    ]);
    expect(JSON.stringify(body)).not.toContain('Aliyev');
  });

  it('applies expiry lazily', async () => {
    await createTestOrder(d1.db, CODE);
    now = T0 + 4 * DAY;
    expect(await (await get(CODE)).json()).toMatchObject({ order: { status: 'expired' } });
  });

  it('answers 404 for unknown and malformed codes', async () => {
    for (const code of ['ABCD2346', 'ABC', '../../etc', 'ABCD234!']) {
      const res = await get(code);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: 'not_found' });
    }
  });

  it('limits code guessing per IP, but never limits polling of a real invoice', async () => {
    await createTestOrder(d1.db, CODE);
    for (let i = 0; i < ORDER_MISS_RATE_LIMIT.max; i++)
      expect((await get('ZZZZ2222')).status).toBe(404);
    expect((await get('ZZZZ2223')).status).toBe(429);
    expect((await get(CODE)).status).toBe(429); // the guessing IP is blocked for everything
    for (let i = 0; i < 100; i++)
      expect((await get(CODE, { ip: '198.51.100.9' })).status).toBe(200);
    expect(logs).toContain('orders get -> rate_limited');
  });

  it('keeps working when KV fails', async () => {
    await createTestOrder(d1.db, CODE);
    env.LEAD_RATE_LIMIT = {
      get: () => Promise.reject(new Error('kv down')),
      put: () => Promise.reject(new Error('kv down')),
    } as unknown as KVNamespace;
    expect((await get(CODE)).status).toBe(200);
    expect((await get('ZZZZ2222')).status).toBe(404);
    expect(logs.some((l) => l.startsWith('orders rate_limit_unavailable'))).toBe(true);
  });

  it('refuses other methods and a missing DB binding', async () => {
    const post = await get(CODE, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    env.DB = undefined;
    expect((await get(CODE)).status).toBe(503);
    expect(logs).toContain('orders not_configured: DB binding missing');
  });
});

describe('POST /api/orders/<code>/checkout/payme', () => {
  it('builds the Payme link from the amount in D1, with the page language and return URL', async () => {
    await createTestOrder(d1.db, CODE);
    for (const lang of ['uz', 'ru', 'en'] as const) {
      const res = await checkout(CODE.toLowerCase(), { lang, amountTiyin: 1 });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: true; url: string };
      expect(body.url.startsWith(`${LIVE}/`)).toBe(true);
      expect(decodeCheckout(body.url)).toBe(
        `m=merchant-id;ac.order_id=${CODE};a=${AMOUNT};l=${lang};c=${SITE}/${lang}/pay/${CODE}`,
      );
    }
    expect(logs.at(-1)).toBe(`orders checkout payme order=${CODE} -> ok lang=en`);
  });

  it('uses SITE_URL for the return URL', async () => {
    await createTestOrder(d1.db, CODE);
    env.SITE_URL = 'https://mango-tour.uz';
    const body = (await (await checkout(CODE, { lang: 'uz' })).json()) as { url: string };
    expect(decodeCheckout(body.url)).toContain(`;c=https://mango-tour.uz/uz/pay/${CODE}`);
  });

  it('warns when the sandbox checkout is used on the production site only', async () => {
    await createTestOrder(d1.db, CODE);
    env.PAYME_CHECKOUT_URL = SANDBOX;
    const res = await checkout(CODE);
    expect(((await res.json()) as { url: string }).url.startsWith(`${SANDBOX}/`)).toBe(true);
    expect(logs.filter((l) => l.startsWith('orders WARNING: PAYME_CHECKOUT_URL'))).toHaveLength(1);
    expect(logs.at(-1)).toContain('(sandbox)');

    logs = [];
    const preview = 'https://1a2b3c4d.mango-tour.pages.dev';
    await checkout(
      CODE,
      { lang: 'uz' },
      { origin: preview, url: `${preview}/api/orders/${CODE}/checkout/payme` },
    );
    expect(logs.some((l) => l.includes('WARNING'))).toBe(false);

    logs = [];
    env.PAYME_CHECKOUT_URL = LIVE;
    await checkout(CODE);
    expect(logs.some((l) => l.includes('WARNING'))).toBe(false);
  });

  it('tells the page why an invoice cannot be paid', async () => {
    await createTestOrder(d1.db, CODE);
    await d1.db
      .prepare("UPDATE orders SET payment_lock = 'payme:tx' WHERE code = ?")
      .bind(CODE)
      .run();
    let res = await checkout(CODE);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: 'payment_in_progress' });

    for (const status of ['paid', 'cancelled'] as const) {
      await d1.db
        .prepare('UPDATE orders SET status = ?, payment_lock = NULL WHERE code = ?')
        .bind(status, CODE)
        .run();
      res = await checkout(CODE);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, error: 'not_payable', status });
    }

    await d1.reset();
    await createTestOrder(d1.db, CODE);
    now = T0 + 4 * DAY;
    expect(await (await checkout(CODE)).json()).toEqual({
      ok: false,
      error: 'not_payable',
      status: 'expired',
    });

    expect((await checkout('ZZZZ2222')).status).toBe(404);
    expect((await checkout('bad')).status).toBe(404);
  });

  it('rejects other sites, bad bodies and other methods', async () => {
    await createTestOrder(d1.db, CODE);
    expect((await checkout(CODE, { lang: 'uz' }, { origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect((await checkout(CODE, { lang: 'uz' }, { origin: 'null' })).status).toBe(403);
    expect((await checkout(CODE, { lang: 'uz' }, { origin: null })).status).toBe(200);
    for (const body of [
      '',
      'not json',
      '[]',
      { lang: 'de' },
      {},
      { lang: 'uz', pad: 'x'.repeat(2000) },
    ]) {
      const res = await checkout(CODE, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'bad_request' });
    }
    const getRes = await checkout(CODE, undefined, { method: 'GET' });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toBe('POST');
  });

  it('reports missing configuration without leaking it to the browser', async () => {
    await createTestOrder(d1.db, CODE);
    env.PAYME_MERCHANT_ID = undefined;
    env.PAYME_CHECKOUT_URL = 'http://insecure.example';
    const res = await checkout(CODE);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'not_configured' });
    expect(logs.at(-1)).toBe(
      `orders checkout payme order=${CODE} -> not_configured (PAYME_MERCHANT_ID missing, PAYME_CHECKOUT_URL invalid)`,
    );
  });

  it('rate-limits checkout requests per IP', async () => {
    await createTestOrder(d1.db, CODE);
    for (let i = 0; i < CHECKOUT_RATE_LIMIT.max; i++)
      expect((await checkout(CODE)).status).toBe(200);
    const res = await checkout(CODE);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, error: 'rate_limited' });
    expect((await checkout(CODE, { lang: 'uz' }, { ip: '198.51.100.9' })).status).toBe(200);
  });

  it('never logs the merchant id or the checkout link', async () => {
    await createTestOrder(d1.db, CODE);
    env.PAYME_CHECKOUT_URL = SANDBOX;
    const { url } = (await (await checkout(CODE)).json()) as { url: string };
    for (const line of logs) {
      expect(line).not.toContain('merchant-id');
      expect(line).not.toContain(url.slice(url.lastIndexOf('/') + 1));
    }
  });
});

describe('isProductionRequest', () => {
  it('compares the request host with SITE_URL', () => {
    expect(isProductionRequest(`${SITE}/api/x`, SITE)).toBe(true);
    expect(isProductionRequest('https://abc.mango-tour.pages.dev/api/x', SITE)).toBe(false);
    expect(isProductionRequest('https://mango-tour.uz/api/x', 'https://mango-tour.uz')).toBe(true);
    expect(isProductionRequest('not a url', SITE)).toBe(false);
  });
});

describe('POST /api/orders/<code>/checkout/click', () => {
  const clickCheckout = (code: string) =>
    handleClickCheckout(
      new Request(`${SITE}/api/orders/${code}/checkout/click`, {
        method: 'POST',
        headers: { origin: SITE, 'cf-connecting-ip': '203.0.113.5' },
        body: JSON.stringify({ lang: 'en' }),
      }),
      env,
      deps,
      code,
    );

  it('is not_configured until the Click settings exist', async () => {
    await createTestOrder(d1.db, CODE);
    const res = await clickCheckout(CODE);
    expect(res.status).toBe(503);
    expect(logs.at(-1)).toContain('CLICK_SERVICE_ID missing');
    expect(logs.at(-1)).not.toContain('PAYME');
  });

  it('builds the Click link from the amount in D1', async () => {
    await createTestOrder(d1.db, CODE);
    env = { ...env, CLICK_SERVICE_ID: '12345', CLICK_MERCHANT_ID: '777', CLICK_SECRET_KEY: 's' };
    const res = await clickCheckout(CODE);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; url: string };
    const url = new URL(body.url);
    expect(url.host).toBe('my.click.uz');
    expect(url.searchParams.get('amount')).toBe((AMOUNT / 100).toFixed(2));
    expect(url.searchParams.get('transaction_param')).toBe(CODE);
    expect(url.searchParams.get('return_url')).toBe(`${SITE}/en/pay/${CODE}`);
    expect(url.searchParams.has('secret')).toBe(false);
  });
});
