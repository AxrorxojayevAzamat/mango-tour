// The two Payme sandbox scenarios (https://developer.help.paycom.uz/pesochnitsa), step by step,
// against a real D1: what test.paycom.uz will send and what it expects back. The sandbox sends
// CreateTransaction / PerformTransaction / CancelTransaction twice and the second answer must
// equal the first, so every such step is sent twice here too. docs/PAYME-TESTING.md §5 walks
// through the same steps in the sandbox UI.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type TestD1 } from '../../test/d1';
import {
  T0,
  createPaymeHarness,
  createTestOrder,
  errorCode,
  type PaymeHarness,
  type RpcBody,
} from '../../test/payme';
import { findOrderByCode } from '../orders/repository';
import { PAYME_ERROR } from './errors';
import { PAYME_METHODS, TX_STATE } from './protocol';
import { findTransaction } from './transactions';

/** A one-time («Одноразовый») invoice of 1 000 so'm, as in the sandbox instructions. */
const ORDER_ID = 'SANDBOX2';
const AMOUNT = 100_000;
const SANDBOX_TX = '6735f0c2e4b0a1b2c3d4e5f6';
const OTHER_TX = '6735f0c2e4b0a1b2c3d4e5f7';

let d1: TestD1;
beforeAll(async () => (d1 = await createTestD1()));
afterAll(() => d1.dispose());

let h: PaymeHarness;
let clock: number;

beforeEach(async () => {
  await d1.reset();
  h = createPaymeHarness(d1.db);
  clock = T0;
  await createTestOrder(d1.db, ORDER_ID, { amountTiyin: AMOUNT, customerName: 'Test' });
});

/** Every sandbox request happens a little later than the previous one. */
function rpc(method: string, params: Record<string, unknown>, headers?: Record<string, string>) {
  clock += 1_000;
  h.setNow(clock);
  return h.rpc(method, params, headers ? { headers } : undefined);
}

const account = (orderId: string = ORDER_ID) => ({ order_id: orderId });
const checkPerform = (amount = AMOUNT, orderId = ORDER_ID) =>
  rpc('CheckPerformTransaction', { amount, account: account(orderId) });
const create = (id = SANDBOX_TX, amount = AMOUNT, orderId = ORDER_ID) =>
  rpc('CreateTransaction', { id, time: clock, amount, account: account(orderId) });
const perform = (id = SANDBOX_TX) => rpc('PerformTransaction', { id });
const cancel = (reason: number, id = SANDBOX_TX) => rpc('CancelTransaction', { id, reason });
const checkTx = (id = SANDBOX_TX) => rpc('CheckTransaction', { id });

/** The sandbox repeats Create/Perform/Cancel: both answers must be identical and error-free. */
async function twice(call: () => Promise<RpcBody>): Promise<Record<string, unknown>> {
  const first = await call();
  const second = await call();
  expect(first.error, JSON.stringify(first.error)).toBeUndefined();
  expect(second.result).toEqual(first.result);
  return first.result!;
}

const orderStatus = async () => (await findOrderByCode(d1.db, ORDER_ID, clock))?.status;

/** CheckPerformTransaction → allow; CreateTransaction (×2); CheckTransaction; a new id → -31008. */
async function checkAndCreate(): Promise<Record<string, unknown>> {
  expect((await checkPerform()).result).toEqual({ allow: true });

  const created = await twice(() => create());
  expect(created).toEqual({
    create_time: expect.any(Number),
    transaction: expect.any(String),
    state: TX_STATE.created,
  });

  expect((await checkTx()).result).toEqual({
    create_time: created['create_time'],
    perform_time: 0,
    cancel_time: 0,
    transaction: created['transaction'],
    state: TX_STATE.created,
    reason: null,
  });

  // A new transaction while the invoice is «В ожидании оплаты».
  expect(errorCode(await create(OTHER_TX))).toBe(PAYME_ERROR.cannotPerform);
  expect(await findTransaction(d1.db, OTHER_TX)).toBeNull();
  return created;
}

describe('sandbox scenario 1: create and cancel an unconfirmed transaction', () => {
  it('passes every step', async () => {
    // 1. «Неверная авторизация»: every implemented method answers -32504.
    const wrongAuth = { authorization: `Basic ${btoa('Paycom:wrong-key')}` };
    for (const method of PAYME_METHODS) {
      const body = await rpc(
        method,
        { id: SANDBOX_TX, amount: AMOUNT, account: account() },
        wrongAuth,
      );
      expect(errorCode(body), method).toBe(PAYME_ERROR.insufficientPrivilege);
    }
    expect(await findTransaction(d1.db, SANDBOX_TX)).toBeNull();

    // 2. «Неверная сумма»: a real invoice number, a wrong amount → -31001.
    expect(errorCode(await checkPerform(AMOUNT + 100))).toBe(PAYME_ERROR.invalidAmount);
    expect(errorCode(await create(SANDBOX_TX, AMOUNT - 100))).toBe(PAYME_ERROR.invalidAmount);

    // 3. «Несуществующий счёт»: the right amount, an unknown invoice number → -31050..-31099.
    for (const body of [
      await checkPerform(AMOUNT, 'ZZZZZZZZ'),
      await create(SANDBOX_TX, AMOUNT, 'ZZZZZZZZ'),
    ]) {
      expect(body.error?.code).toBe(PAYME_ERROR.orderNotFound);
      expect(body.error?.data).toBe('order_id');
      expect(body.error?.message['ru']).toBe('Номер счёта не найден');
    }
    expect(await findTransaction(d1.db, SANDBOX_TX)).toBeNull();
    expect(await orderStatus()).toBe('pending');

    // 4–5. CheckPerformTransaction, CreateTransaction (×2), CheckTransaction, new id → -31008.
    const created = await checkAndCreate();

    // 6. CancelTransaction of the unconfirmed transaction (×2), then CheckTransaction.
    const cancelled = await twice(() => cancel(3));
    expect(cancelled).toEqual({
      transaction: created['transaction'],
      cancel_time: expect.any(Number),
      state: TX_STATE.cancelled,
    });
    expect((await checkTx()).result).toEqual({
      create_time: created['create_time'],
      perform_time: 0,
      cancel_time: cancelled['cancel_time'],
      transaction: created['transaction'],
      state: TX_STATE.cancelled,
      reason: 3,
    });

    // The invoice was never paid: it is free again, and the group heard nothing.
    expect(await orderStatus()).toBe('pending');
    expect((await checkPerform()).result).toEqual({ allow: true });
    await Promise.all(h.pending);
    expect(h.telegram).toEqual([]);
  });
});

describe('sandbox scenario 2: create, perform and cancel a performed transaction', () => {
  it('passes every step', async () => {
    // 1–2. CheckPerformTransaction, CreateTransaction (×2), CheckTransaction, new id → -31008.
    const created = await checkAndCreate();

    // 3. PerformTransaction (×2), then CheckTransaction.
    const performed = await twice(() => perform());
    expect(performed).toEqual({
      transaction: created['transaction'],
      perform_time: expect.any(Number),
      state: TX_STATE.performed,
    });
    expect((await checkTx()).result).toEqual({
      create_time: created['create_time'],
      perform_time: performed['perform_time'],
      cancel_time: 0,
      transaction: created['transaction'],
      state: TX_STATE.performed,
      reason: null,
    });
    expect(await orderStatus()).toBe('paid');

    // 4. CancelTransaction of the performed transaction (refund, ×2), then CheckTransaction.
    const refunded = await twice(() => cancel(5));
    expect(refunded).toEqual({
      transaction: created['transaction'],
      cancel_time: expect.any(Number),
      state: TX_STATE.cancelledAfterPerform,
    });
    expect((await checkTx()).result).toEqual({
      create_time: created['create_time'],
      perform_time: performed['perform_time'],
      cancel_time: refunded['cancel_time'],
      transaction: created['transaction'],
      state: TX_STATE.cancelledAfterPerform,
      reason: 5,
    });

    // The invoice is cancelled (one-time: it cannot be paid again) …
    const order = await findOrderByCode(d1.db, ORDER_ID, clock);
    expect(order).toMatchObject({ status: 'cancelled', paidVia: 'payme' });
    expect(order?.paidAt).toEqual(performed['perform_time']);
    expect(errorCode(await checkPerform())).toBe(PAYME_ERROR.orderCancelled);

    // … and the group got exactly one «paid» message and one refund warning.
    await Promise.all(h.pending);
    expect(h.telegram.map((m) => m.text)).toEqual([
      '✅ Hisob №<b>SANDBOX2</b> to‘landi — 1 000 so‘m, Test, Payme orqali',
      expect.stringContaining('⚠️ Hisob №<b>SANDBOX2</b>: Payme to‘lovi bekor qilindi'),
    ]);
  });
});
