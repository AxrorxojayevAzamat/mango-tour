// Orders: provider-agnostic persistence in D1. Payme and Click only ever change an
// order through the statements below, so the lifecycle rules live in one place.
//
// Concurrency model: every state change is ONE conditional UPDATE whose WHERE clause states
// the precondition ("still pending and unlocked", "still locked by me", …). D1 serialises
// writes, so the precondition and the change are atomic; `meta.changes` tells the caller
// whether it won. Callers that must change several rows at once put these statements into a
// single `db.batch()` (a D1 batch is one SQL transaction).
import { normalizeOrderCode, orderCodeFromBytes } from '../../../src/app/core/payments/order-code';
import type { OrderStatus, PaymentProvider } from '../../../src/app/core/payments/order-status';
import { cleanText } from '../../../src/app/core/lead/lead-rules';
import { CLICK_PREPARE_TTL_MS } from '../click/config';
import { ORDER_TEXT_LIMITS, type InvoiceConfig } from './config';

export interface Order {
  readonly id: number;
  readonly code: string;
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description: string;
  readonly status: OrderStatus;
  readonly paidVia: PaymentProvider | null;
  readonly paymentLock: string | null;
  readonly createdById: number;
  readonly createdByName: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly paidAt: number | null;
  readonly cancelledAt: number | null;
}

interface OrderRow {
  id: number;
  code: string;
  amount_tiyin: number;
  customer_name: string;
  description: string;
  status: OrderStatus;
  paid_via: PaymentProvider | null;
  payment_lock: string | null;
  created_by_id: number;
  created_by_name: string;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
  cancelled_at: number | null;
}

export function rowToOrder(row: OrderRow): Order {
  return {
    id: row.id,
    code: row.code,
    amountTiyin: row.amount_tiyin,
    customerName: row.customer_name,
    description: row.description,
    status: row.status,
    paidVia: row.paid_via,
    paymentLock: row.payment_lock,
    createdById: row.created_by_id,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    paidAt: row.paid_at,
    cancelledAt: row.cancelled_at,
  };
}

// ------------------------------------------------------------------ creating

export interface NewOrderInput {
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description?: string;
  readonly createdById: number;
  readonly createdByName: string;
}

export type NewOrderError =
  | 'amount_invalid'
  | 'amount_too_small'
  | 'amount_too_large'
  | 'name_required'
  | 'name_too_long'
  | 'description_too_long'
  | 'creator_invalid';

/** A validated order ready to be written (by the Worker via D1, or by a CLI script). */
export interface NewOrderRecord {
  readonly code: string;
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description: string;
  readonly createdById: number;
  readonly createdByName: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type RandomBytes = (length: number) => Uint8Array;
export const cryptoRandomBytes: RandomBytes = (length) =>
  crypto.getRandomValues(new Uint8Array(length));

export interface CreateOrderDeps {
  readonly config: Pick<InvoiceConfig, 'minTiyin' | 'maxTiyin' | 'ttlMs'>;
  readonly now: number;
  readonly randomBytes: RandomBytes;
}

/**
 * Pure validation + code generation. Shared by `createOrder` (Telegram bot) and the
 * `invoice:create` CLI script, so the rules exist exactly once.
 */
export function prepareNewOrder(
  input: NewOrderInput,
  deps: CreateOrderDeps,
): { ok: true; record: NewOrderRecord } | { ok: false; error: NewOrderError } {
  const { config, now } = deps;
  if (!Number.isSafeInteger(input.amountTiyin) || input.amountTiyin <= 0) {
    return { ok: false, error: 'amount_invalid' };
  }
  if (input.amountTiyin < config.minTiyin) return { ok: false, error: 'amount_too_small' };
  if (input.amountTiyin > config.maxTiyin) return { ok: false, error: 'amount_too_large' };

  const customerName = cleanText(input.customerName ?? '');
  if (!customerName) return { ok: false, error: 'name_required' };
  if (customerName.length > ORDER_TEXT_LIMITS.nameMax) return { ok: false, error: 'name_too_long' };

  const description = cleanText(input.description ?? '');
  if (description.length > ORDER_TEXT_LIMITS.descriptionMax) {
    return { ok: false, error: 'description_too_long' };
  }

  const createdByName = cleanText(input.createdByName ?? '') || '—';
  if (!Number.isSafeInteger(input.createdById)) return { ok: false, error: 'creator_invalid' };

  return {
    ok: true,
    record: {
      code: orderCodeFromBytes(deps.randomBytes(8)),
      amountTiyin: input.amountTiyin,
      customerName,
      description,
      createdById: input.createdById,
      createdByName,
      createdAt: now,
      expiresAt: now + config.ttlMs,
    },
  };
}

/** Parameterised INSERT; `insertOrderParams` gives the values in placeholder order. */
export const INSERT_ORDER_SQL =
  'INSERT INTO orders (code, amount_tiyin, customer_name, description, status, ' +
  'created_by_id, created_by_name, created_at, expires_at) ' +
  "VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?) RETURNING *";

export const insertOrderParams = (r: NewOrderRecord): (string | number)[] => [
  r.code,
  r.amountTiyin,
  r.customerName,
  r.description,
  r.createdById,
  r.createdByName,
  r.createdAt,
  r.expiresAt,
];

/** A random 40-bit code almost never collides; if it does, draw a new one. */
export const MAX_CODE_ATTEMPTS = 5;

const isCodeCollision = (error: unknown): boolean =>
  /UNIQUE constraint failed: orders\.code/i.test(String((error as Error)?.message ?? error));

export async function createOrder(
  db: D1Database,
  input: NewOrderInput,
  deps: CreateOrderDeps,
): Promise<{ ok: true; order: Order } | { ok: false; error: NewOrderError }> {
  for (let attempt = 1; ; attempt++) {
    const prepared = prepareNewOrder(input, deps);
    if (!prepared.ok) return prepared;
    try {
      const row = await db
        .prepare(INSERT_ORDER_SQL)
        .bind(...insertOrderParams(prepared.record))
        .first<OrderRow>();
      if (!row) throw new Error('createOrder: INSERT returned no row');
      return { ok: true, order: rowToOrder(row) };
    } catch (error) {
      if (!isCodeCollision(error) || attempt >= MAX_CODE_ATTEMPTS) throw error;
    }
  }
}

// ------------------------------------------------------------------ reading

/**
 * Pages Functions have no cron, so expiry is applied lazily: before an order is read, a
 * pending, unlocked order whose time is up becomes 'expired'. An order with a payment in
 * flight is never expired underneath it — the payment provider decides its fate.
 */
const EXPIRE_WHERE = "status = 'pending' AND payment_lock IS NULL AND expires_at <= ?";

export function expireOrderStatement(db: D1Database, code: string, now: number) {
  return db
    .prepare(`UPDATE orders SET status = 'expired' WHERE code = ? AND ${EXPIRE_WHERE}`)
    .bind(code, now);
}

/**
 * Click has no "transaction timed out" callback: a payment that was prepared but never
 * completed would hold the order's lock forever. Before an order is read, such payments
 * (older than CLICK_PREPARE_TTL_MS) are cancelled and their locks released — in this order,
 * inside the caller's batch, so the expiry that follows can see the freed order.
 */
export function releaseStaleClickPaymentsStatements(db: D1Database, now: number) {
  const cutoff = now - CLICK_PREPARE_TTL_MS;
  return [
    db
      .prepare(
        'UPDATE orders SET payment_lock = NULL WHERE payment_lock IN (' +
          "SELECT 'click:' || click_trans_id FROM click_transactions " +
          "WHERE state = 'prepared' AND prepare_time <= ?)",
      )
      .bind(cutoff),
    db
      .prepare(
        "UPDATE click_transactions SET state = 'cancelled', cancel_time = ? " +
          "WHERE state = 'prepared' AND prepare_time <= ?",
      )
      .bind(now, cutoff),
  ];
}

export async function expireStaleOrders(db: D1Database, now: number): Promise<number> {
  const results = await db.batch([
    ...releaseStaleClickPaymentsStatements(db, now),
    db.prepare(`UPDATE orders SET status = 'expired' WHERE ${EXPIRE_WHERE}`).bind(now),
  ]);
  return results[results.length - 1].meta.changes ?? 0;
}

/** Looks an order up by its public code (raw input is normalised; invalid → null). */
export async function findOrderByCode(
  db: D1Database,
  rawCode: unknown,
  now: number,
): Promise<Order | null> {
  const code = normalizeOrderCode(rawCode);
  if (!code) return null;
  const results = await db.batch<OrderRow>([
    ...releaseStaleClickPaymentsStatements(db, now),
    expireOrderStatement(db, code, now),
    db.prepare('SELECT * FROM orders WHERE code = ?').bind(code),
  ]);
  const row = results[results.length - 1].results[0];
  return row ? rowToOrder(row) : null;
}

export async function findOrderById(db: D1Database, id: number): Promise<Order | null> {
  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
  return row ? rowToOrder(row) : null;
}

/** Most recent unpaid, unexpired invoices (for the managers' /invoices command). */
export async function listPendingOrders(db: D1Database, now: number, limit = 10): Promise<Order[]> {
  await expireStaleOrders(db, now);
  const { results } = await db
    .prepare(
      "SELECT * FROM orders WHERE status = 'pending' ORDER BY created_at DESC, id DESC LIMIT ?",
    )
    .bind(limit)
    .all<OrderRow>();
  return results.map(rowToOrder);
}

/** True when a new payment may start: pending, not expired, no other payment in flight. */
export const isPayable = (order: Order, now: number): boolean =>
  order.status === 'pending' && order.paymentLock === null && order.expiresAt > now;

// ------------------------------------------------------------------ cancelling (managers)

export type CancelOrderResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'not_found' | 'paid' | 'cancelled' | 'expired' | 'payment_in_progress' };

/** /cancel <code>: only a pending invoice with no payment in flight can be cancelled. */
export async function cancelPendingOrder(
  db: D1Database,
  rawCode: unknown,
  now: number,
): Promise<CancelOrderResult> {
  const code = normalizeOrderCode(rawCode);
  if (!code) return { ok: false, reason: 'not_found' };
  const results = await db.batch<OrderRow>([
    ...releaseStaleClickPaymentsStatements(db, now),
    expireOrderStatement(db, code, now),
    db
      .prepare(
        "UPDATE orders SET status = 'cancelled', cancelled_at = ? " +
          "WHERE code = ? AND status = 'pending' AND payment_lock IS NULL RETURNING *",
      )
      .bind(now, code),
  ]);
  const row = results[results.length - 1].results[0];
  if (row) return { ok: true, order: rowToOrder(row) };

  const order = await findOrderByCode(db, code, now);
  if (!order) return { ok: false, reason: 'not_found' };
  if (order.status === 'pending') return { ok: false, reason: 'payment_in_progress' };
  return { ok: false, reason: order.status };
}

// ------------------------------------------------------------------ payment lock (all providers)

/** Value stored in orders.payment_lock while a provider's transaction is in flight. */
export const paymentLockKey = (provider: PaymentProvider, transactionId: string): string =>
  `${provider}:${transactionId}`;

/**
 * Take the order for one payment: succeeds (changes = 1) only if the order is pending, not
 * expired and nobody else holds it. Use inside a batch together with the provider's own
 * transaction INSERT, or via `lockOrderForPayment`.
 */
export function lockOrderStatement(db: D1Database, orderId: number, lockKey: string, now: number) {
  return db
    .prepare(
      'UPDATE orders SET payment_lock = ? ' +
        "WHERE id = ? AND status = 'pending' AND payment_lock IS NULL AND expires_at > ?",
    )
    .bind(lockKey, orderId, now);
}

export async function lockOrderForPayment(
  db: D1Database,
  orderId: number,
  provider: PaymentProvider,
  transactionId: string,
  now: number,
): Promise<boolean> {
  const result = await lockOrderStatement(
    db,
    orderId,
    paymentLockKey(provider, transactionId),
    now,
  ).run();
  return result.meta.changes === 1;
}

/** Payment abandoned/cancelled before it was performed: the order is free to be paid again. */
export function releasePaymentLockStatement(db: D1Database, orderId: number, lockKey: string) {
  return db
    .prepare('UPDATE orders SET payment_lock = NULL WHERE id = ? AND payment_lock = ?')
    .bind(orderId, lockKey);
}

/** Payment performed: only the lock holder can mark the order paid. */
export function markOrderPaidStatement(
  db: D1Database,
  orderId: number,
  lockKey: string,
  provider: PaymentProvider,
  now: number,
) {
  return db
    .prepare(
      "UPDATE orders SET status = 'paid', paid_via = ?, paid_at = ?, payment_lock = NULL " +
        "WHERE id = ? AND payment_lock = ? AND status = 'pending'",
    )
    .bind(provider, now, orderId, lockKey);
}

/**
 * Refund (performed payment cancelled by the provider): the order becomes 'cancelled';
 * paid_at / paid_via stay as a record of what happened.
 */
export function markPaidOrderCancelledStatement(
  db: D1Database,
  orderId: number,
  provider: PaymentProvider,
  now: number,
) {
  return db
    .prepare(
      "UPDATE orders SET status = 'cancelled', cancelled_at = ? " +
        "WHERE id = ? AND status = 'paid' AND paid_via = ?",
    )
    .bind(now, orderId, provider);
}
