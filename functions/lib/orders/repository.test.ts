import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ORDER_CODE_PATTERN } from '../../../src/app/core/payments/order-code';
import { createTestD1, type TestD1 } from '../../test/d1';
import {
  MAX_CODE_ATTEMPTS,
  cancelPendingOrder,
  createOrder,
  expireStaleOrders,
  findOrderByCode,
  isPayable,
  listPendingOrders,
  lockOrderForPayment,
  markOrderPaidStatement,
  markPaidOrderCancelledStatement,
  paymentLockKey,
  prepareNewOrder,
  releasePaymentLockStatement,
  type CreateOrderDeps,
  type NewOrderInput,
  type RandomBytes,
} from './repository';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const CONFIG = { minTiyin: 100_000, maxTiyin: 10_000_000_000, ttlMs: 3 * DAY };

const INPUT: NewOrderInput = {
  amountTiyin: 450_000_000,
  customerName: '  Aliyev  ',
  description: 'Samarqand-Buxoro,   2 kishi',
  createdById: 111,
  createdByName: 'Menejer',
};

/** Deterministic "random" bytes: each call yields the next queued code's bytes. */
function bytesFor(...codes: string[]): RandomBytes {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const queue = [...codes];
  return () => {
    const code = queue.shift();
    if (!code) throw new Error('no more codes queued');
    return Uint8Array.from([...code].map((ch) => alphabet.indexOf(ch)));
  };
}

const deps = (overrides: Partial<CreateOrderDeps> = {}): CreateOrderDeps => ({
  config: CONFIG,
  now: T0,
  randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  ...overrides,
});

let d1: TestD1;
beforeAll(async () => (d1 = await createTestD1()));
afterAll(() => d1.dispose());
beforeEach(() => d1.reset());

describe('prepareNewOrder', () => {
  it('cleans text, computes expiry and draws an RFC 4648 base32 code', () => {
    const result = prepareNewOrder(INPUT, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record).toEqual(
      expect.objectContaining({
        amountTiyin: 450_000_000,
        customerName: 'Aliyev',
        description: 'Samarqand-Buxoro, 2 kishi',
        createdAt: T0,
        expiresAt: T0 + 3 * DAY,
      }),
    );
    expect(result.record.code).toMatch(ORDER_CODE_PATTERN);
  });

  it.each([
    [{ amountTiyin: 0 }, 'amount_invalid'],
    [{ amountTiyin: 1.5 }, 'amount_invalid'],
    [{ amountTiyin: 99_999 }, 'amount_too_small'],
    [{ amountTiyin: 10_000_000_001 }, 'amount_too_large'],
    [{ customerName: '   ' }, 'name_required'],
    [{ customerName: 'x'.repeat(81) }, 'name_too_long'],
    [{ description: 'x'.repeat(301) }, 'description_too_long'],
  ] as const)('rejects %j with %s', (patch, error) => {
    expect(prepareNewOrder({ ...INPUT, ...patch }, deps())).toEqual({ ok: false, error });
  });
});

describe('createOrder', () => {
  it('stores a pending order and returns it', async () => {
    const result = await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('ABCD2345') }));
    expect(result).toEqual({
      ok: true,
      order: expect.objectContaining({
        id: expect.any(Number),
        code: 'ABCD2345',
        amountTiyin: 450_000_000,
        customerName: 'Aliyev',
        status: 'pending',
        paidVia: null,
        paymentLock: null,
        createdById: 111,
        createdByName: 'Menejer',
        createdAt: T0,
        expiresAt: T0 + 3 * DAY,
      }),
    });
  });

  it('draws a new code when the first one collides', async () => {
    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('AAAAAAAA') }));
    const second = await createOrder(
      d1.db,
      INPUT,
      deps({ randomBytes: bytesFor('AAAAAAAA', 'BBBBBBBB') }),
    );
    expect(second.ok && second.order.code).toBe('BBBBBBBB');
  });

  it(`gives up after ${MAX_CODE_ATTEMPTS} collisions instead of looping forever`, async () => {
    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('AAAAAAAA') }));
    const always = bytesFor(...Array(MAX_CODE_ATTEMPTS).fill('AAAAAAAA'));
    await expect(createOrder(d1.db, INPUT, deps({ randomBytes: always }))).rejects.toThrow(
      /UNIQUE/,
    );
  });

  it('does not write anything for invalid input', async () => {
    const result = await createOrder(d1.db, { ...INPUT, customerName: '' }, deps());
    expect(result).toEqual({ ok: false, error: 'name_required' });
    expect(await listPendingOrders(d1.db, T0)).toEqual([]);
  });
});

describe('reading and lazy expiry', () => {
  it('finds by code case-insensitively and rejects malformed codes', async () => {
    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('ABCD2345') }));
    expect((await findOrderByCode(d1.db, ' abcd2345 ', T0))?.code).toBe('ABCD2345');
    expect(await findOrderByCode(d1.db, 'ABCD234', T0)).toBeNull();
    expect(await findOrderByCode(d1.db, 'ZZZZZZZZ', T0)).toBeNull();
  });

  it('expires a pending order once its time is up', async () => {
    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('ABCD2345') }));
    expect((await findOrderByCode(d1.db, 'ABCD2345', T0 + 3 * DAY - 1))?.status).toBe('pending');
    expect((await findOrderByCode(d1.db, 'ABCD2345', T0 + 3 * DAY))?.status).toBe('expired');
  });

  it('never expires an order while a payment is in flight', async () => {
    const created = await createOrder(d1.db, INPUT, deps());
    if (!created.ok) throw new Error('setup');
    await lockOrderForPayment(d1.db, created.order.id, 'payme', 'tx-1', T0);
    expect(await expireStaleOrders(d1.db, T0 + 10 * DAY)).toBe(0);
    const order = await findOrderByCode(d1.db, created.order.code, T0 + 10 * DAY);
    expect(order?.status).toBe('pending');
    expect(isPayable(order!, T0 + 10 * DAY)).toBe(false);
  });

  it('lists only pending orders, newest first', async () => {
    await createOrder(d1.db, INPUT, deps({ now: T0, randomBytes: bytesFor('AAAAAAAA') }));
    await createOrder(d1.db, INPUT, deps({ now: T0 + 1000, randomBytes: bytesFor('BBBBBBBB') }));
    await createOrder(d1.db, INPUT, deps({ now: T0 + 2000, randomBytes: bytesFor('CCCCCCCC') }));
    await cancelPendingOrder(d1.db, 'BBBBBBBB', T0 + 3000);
    const codes = (await listPendingOrders(d1.db, T0 + 4000)).map((o) => o.code);
    expect(codes).toEqual(['CCCCCCCC', 'AAAAAAAA']);
  });
});

describe('cancelPendingOrder', () => {
  it('cancels a pending invoice', async () => {
    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('ABCD2345') }));
    const result = await cancelPendingOrder(d1.db, 'abcd2345', T0 + 5);
    expect(result).toEqual({
      ok: true,
      order: expect.objectContaining({ status: 'cancelled', cancelledAt: T0 + 5 }),
    });
  });

  it('explains why it cannot cancel', async () => {
    expect(await cancelPendingOrder(d1.db, 'NOPE2345', T0)).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await cancelPendingOrder(d1.db, 'bad', T0)).toEqual({ ok: false, reason: 'not_found' });

    const created = await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('LOCKED22') }));
    if (!created.ok) throw new Error('setup');
    await lockOrderForPayment(d1.db, created.order.id, 'payme', 'tx-1', T0);
    expect(await cancelPendingOrder(d1.db, 'LOCKED22', T0)).toEqual({
      ok: false,
      reason: 'payment_in_progress',
    });

    await createOrder(d1.db, INPUT, deps({ randomBytes: bytesFor('OLDORDER') }));
    expect(await cancelPendingOrder(d1.db, 'OLDORDER', T0 + 4 * DAY)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });
});

describe('payment lock', () => {
  async function newOrder() {
    const created = await createOrder(d1.db, INPUT, deps());
    if (!created.ok) throw new Error('setup');
    return created.order;
  }

  it('lets exactly one of two concurrent payments take the order', async () => {
    const order = await newOrder();
    const results = await Promise.all([
      lockOrderForPayment(d1.db, order.id, 'payme', 'tx-A', T0),
      lockOrderForPayment(d1.db, order.id, 'click', 'tx-B', T0),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('refuses expired, cancelled and already-locked orders', async () => {
    const order = await newOrder();
    expect(await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-1', T0 + 3 * DAY)).toBe(false);
    expect(await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-1', T0)).toBe(true);
    expect(await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-2', T0)).toBe(false);

    const other = await newOrder();
    await cancelPendingOrder(d1.db, other.code, T0);
    expect(await lockOrderForPayment(d1.db, other.id, 'payme', 'tx-3', T0)).toBe(false);
  });

  it('only the lock holder can release it or mark the order paid', async () => {
    const order = await newOrder();
    const mine = paymentLockKey('payme', 'tx-1');
    await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-1', T0);

    const foreign = paymentLockKey('payme', 'tx-2');
    expect((await releasePaymentLockStatement(d1.db, order.id, foreign).run()).meta.changes).toBe(
      0,
    );
    expect(
      (await markOrderPaidStatement(d1.db, order.id, foreign, 'payme', T0).run()).meta.changes,
    ).toBe(0);

    const paid = await markOrderPaidStatement(d1.db, order.id, mine, 'payme', T0 + 7).run();
    expect(paid.meta.changes).toBe(1);
    const after = await findOrderByCode(d1.db, order.code, T0 + 8);
    expect(after).toEqual(
      expect.objectContaining({
        status: 'paid',
        paidVia: 'payme',
        paidAt: T0 + 7,
        paymentLock: null,
      }),
    );
  });

  it('a released order can be paid again; a refunded one becomes cancelled for good', async () => {
    const order = await newOrder();
    await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-1', T0);
    await releasePaymentLockStatement(d1.db, order.id, paymentLockKey('payme', 'tx-1')).run();
    expect(await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-2', T0)).toBe(true);
    await markOrderPaidStatement(
      d1.db,
      order.id,
      paymentLockKey('payme', 'tx-2'),
      'payme',
      T0,
    ).run();

    const refund = await markPaidOrderCancelledStatement(d1.db, order.id, 'payme', T0 + 9).run();
    expect(refund.meta.changes).toBe(1);
    const after = await findOrderByCode(d1.db, order.code, T0 + 10);
    expect(after).toEqual(
      expect.objectContaining({
        status: 'cancelled',
        cancelledAt: T0 + 9,
        paidVia: 'payme',
        paidAt: T0,
      }),
    );
    expect(await lockOrderForPayment(d1.db, order.id, 'payme', 'tx-3', T0 + 10)).toBe(false);
  });
});
