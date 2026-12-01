// Payme transactions in D1. Every change that touches both a transaction and its order is ONE
// `db.batch()` (one SQL transaction) of conditional statements, so concurrent / repeated Payme
// calls can never leave the two out of step.
import {
  lockOrderStatement,
  markOrderPaidStatement,
  markPaidOrderCancelledStatement,
  paymentLockKey,
  releasePaymentLockStatement,
} from '../orders/repository';
import { TX_STATE, type CancelReason, type TxState } from './protocol';

export interface PaymeTransaction {
  /** Our transaction number — returned to Payme as `transaction` (a string). */
  readonly id: number;
  /** Payme's transaction id (params.id). */
  readonly paymeId: string;
  readonly orderId: number;
  readonly amountTiyin: number;
  readonly state: TxState;
  /** params.time of CreateTransaction: Payme's creation time (timeout, GetStatement). */
  readonly paymeTime: number;
  readonly createTime: number;
  readonly performTime: number | null;
  readonly cancelTime: number | null;
  readonly reason: CancelReason | null;
}

interface TxRow {
  id: number;
  payme_id: string;
  order_id: number;
  amount_tiyin: number;
  state: TxState;
  payme_time: number;
  create_time: number;
  perform_time: number | null;
  cancel_time: number | null;
  reason: CancelReason | null;
}

const rowToTx = (row: TxRow): PaymeTransaction => ({
  id: row.id,
  paymeId: row.payme_id,
  orderId: row.order_id,
  amountTiyin: row.amount_tiyin,
  state: row.state,
  paymeTime: row.payme_time,
  createTime: row.create_time,
  performTime: row.perform_time,
  cancelTime: row.cancel_time,
  reason: row.reason,
});

export const paymeLockKey = (paymeId: string): string => paymentLockKey('payme', paymeId);

export async function findTransaction(
  db: D1Database,
  paymeId: string,
): Promise<PaymeTransaction | null> {
  const row = await db
    .prepare('SELECT * FROM payme_transactions WHERE payme_id = ?')
    .bind(paymeId)
    .first<TxRow>();
  return row ? rowToTx(row) : null;
}

export interface NewTransaction {
  readonly paymeId: string;
  readonly orderId: number;
  readonly amountTiyin: number;
  readonly paymeTime: number;
}

export type InsertTransactionResult =
  | { readonly kind: 'created'; readonly tx: PaymeTransaction }
  /** The order could not be locked (paid, cancelled, expired or another payment holds it). */
  | { readonly kind: 'order_unavailable' }
  /**
   * A concurrent insert won (the same Payme id, or the one-active-per-order backstop):
   * read back by id and answer idempotently, else the order is taken.
   */
  | { readonly kind: 'duplicate' };

const isConcurrentInsert = (error: unknown): boolean =>
  /UNIQUE constraint failed: payme_transactions\.(payme_id|order_id)/i.test(
    String((error as Error)?.message ?? error),
  );

/**
 * Locks the order for this transaction and inserts it, atomically. The INSERT only happens
 * if, after the UPDATE, the order is locked by exactly this transaction.
 */
export async function insertTransaction(
  db: D1Database,
  input: NewTransaction,
  now: number,
): Promise<InsertTransactionResult> {
  const lockKey = paymeLockKey(input.paymeId);
  try {
    const [, insert] = await db.batch<TxRow>([
      lockOrderStatement(db, input.orderId, lockKey, now),
      db
        .prepare(
          'INSERT INTO payme_transactions ' +
            '(payme_id, order_id, amount_tiyin, state, payme_time, create_time) ' +
            'SELECT ?, ?, ?, ?, ?, ? ' +
            'WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND payment_lock = ?) RETURNING *',
        )
        .bind(
          input.paymeId,
          input.orderId,
          input.amountTiyin,
          TX_STATE.created,
          input.paymeTime,
          now,
          input.orderId,
          lockKey,
        ),
    ]);
    const row = insert.results[0];
    return row ? { kind: 'created', tx: rowToTx(row) } : { kind: 'order_unavailable' };
  } catch (error) {
    if (isConcurrentInsert(error)) return { kind: 'duplicate' };
    throw error;
  }
}

/**
 * state 1 → 2 and order → paid, in one transaction. The transaction row only changes while
 * its order is still pending and locked by it, so the two updates succeed or fail together.
 * Returns false when nothing changed (lost a race — re-read and answer from the new state).
 */
export async function performTransaction(
  db: D1Database,
  tx: PaymeTransaction,
  now: number,
): Promise<boolean> {
  const lockKey = paymeLockKey(tx.paymeId);
  const [perform] = await db.batch([
    db
      .prepare(
        'UPDATE payme_transactions SET state = ?, perform_time = ? ' +
          'WHERE id = ? AND state = ? AND EXISTS (' +
          "SELECT 1 FROM orders WHERE id = ? AND payment_lock = ? AND status = 'pending')",
      )
      .bind(TX_STATE.performed, now, tx.id, TX_STATE.created, tx.orderId, lockKey),
    markOrderPaidStatement(db, tx.orderId, lockKey, 'payme', now),
  ]);
  return perform.meta.changes === 1;
}

/** state 1 → -1 (cancelled before perform, incl. timeout) and the order lock is released. */
export async function cancelCreatedTransaction(
  db: D1Database,
  tx: PaymeTransaction,
  reason: CancelReason,
  now: number,
): Promise<boolean> {
  const [cancel] = await db.batch([
    db
      .prepare(
        'UPDATE payme_transactions SET state = ?, reason = ?, cancel_time = ? ' +
          'WHERE id = ? AND state = ?',
      )
      .bind(TX_STATE.cancelled, reason, now, tx.id, TX_STATE.created),
    releasePaymentLockStatement(db, tx.orderId, paymeLockKey(tx.paymeId)),
  ]);
  return cancel.meta.changes === 1;
}

/** state 2 → -2 (refund) and the paid order becomes cancelled. */
export async function cancelPerformedTransaction(
  db: D1Database,
  tx: PaymeTransaction,
  reason: CancelReason,
  now: number,
): Promise<boolean> {
  const [cancel] = await db.batch([
    db
      .prepare(
        'UPDATE payme_transactions SET state = ?, reason = ?, cancel_time = ? ' +
          'WHERE id = ? AND state = ?',
      )
      .bind(TX_STATE.cancelledAfterPerform, reason, now, tx.id, TX_STATE.performed),
    markPaidOrderCancelledStatement(db, tx.orderId, 'payme', now),
  ]);
  return cancel.meta.changes === 1;
}

export interface StatementEntry {
  readonly tx: PaymeTransaction;
  readonly orderCode: string;
}

/** Transactions with from <= Payme time <= to, oldest first (GetStatement). */
export async function listTransactions(
  db: D1Database,
  from: number,
  to: number,
): Promise<StatementEntry[]> {
  const { results } = await db
    .prepare(
      'SELECT t.*, o.code AS order_code FROM payme_transactions t ' +
        'JOIN orders o ON o.id = t.order_id ' +
        'WHERE t.payme_time >= ? AND t.payme_time <= ? ORDER BY t.payme_time ASC, t.id ASC',
    )
    .bind(from, to)
    .all<TxRow & { order_code: string }>();
  return results.map((row) => ({ tx: rowToTx(row), orderCode: row.order_code }));
}
