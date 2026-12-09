// Click payments in D1. As with Payme, every change that touches both a payment and its order
// is ONE `db.batch()` (one SQL transaction) of conditional statements.
import {
  lockOrderStatement,
  markOrderPaidStatement,
  paymentLockKey,
  releasePaymentLockStatement,
} from '../orders/repository';

export type ClickTxState = 'prepared' | 'completed' | 'cancelled';

export interface ClickTransaction {
  /** Our id — merchant_prepare_id and merchant_confirm_id. */
  readonly id: number;
  readonly clickTransId: string;
  readonly clickPaydocId: string;
  readonly orderId: number;
  readonly amountTiyin: number;
  readonly state: ClickTxState;
  readonly prepareTime: number;
  readonly completeTime: number | null;
  readonly cancelTime: number | null;
  readonly clickError: number | null;
}

interface TxRow {
  id: number;
  click_trans_id: string;
  click_paydoc_id: string;
  order_id: number;
  amount_tiyin: number;
  state: ClickTxState;
  prepare_time: number;
  complete_time: number | null;
  cancel_time: number | null;
  click_error: number | null;
}

const rowToTx = (row: TxRow): ClickTransaction => ({
  id: row.id,
  clickTransId: row.click_trans_id,
  clickPaydocId: row.click_paydoc_id,
  orderId: row.order_id,
  amountTiyin: row.amount_tiyin,
  state: row.state,
  prepareTime: row.prepare_time,
  completeTime: row.complete_time,
  cancelTime: row.cancel_time,
  clickError: row.click_error,
});

export const clickLockKey = (clickTransId: string): string => paymentLockKey('click', clickTransId);

export async function findClickTransaction(
  db: D1Database,
  clickTransId: string,
): Promise<ClickTransaction | null> {
  const row = await db
    .prepare('SELECT * FROM click_transactions WHERE click_trans_id = ?')
    .bind(clickTransId)
    .first<TxRow>();
  return row ? rowToTx(row) : null;
}

export async function findClickTransactionById(
  db: D1Database,
  id: number,
): Promise<ClickTransaction | null> {
  const row = await db
    .prepare('SELECT * FROM click_transactions WHERE id = ?')
    .bind(id)
    .first<TxRow>();
  return row ? rowToTx(row) : null;
}

export interface NewClickTransaction {
  readonly clickTransId: string;
  readonly clickPaydocId: string;
  readonly orderId: number;
  readonly amountTiyin: number;
}

export type InsertClickResult =
  | { readonly kind: 'created'; readonly tx: ClickTransaction }
  /** The order could not be locked (paid, cancelled, expired or another payment holds it). */
  | { readonly kind: 'order_unavailable' }
  /** A concurrent Prepare won (same click_trans_id, or the one-active-per-order backstop). */
  | { readonly kind: 'duplicate' };

const isConcurrentInsert = (error: unknown): boolean =>
  /UNIQUE constraint failed: click_transactions\.(click_trans_id|order_id)/i.test(
    String((error as Error)?.message ?? error),
  );

/** Prepare: lock the order for this Click payment and record it, atomically. */
export async function insertClickTransaction(
  db: D1Database,
  input: NewClickTransaction,
  now: number,
): Promise<InsertClickResult> {
  const lockKey = clickLockKey(input.clickTransId);
  try {
    const [, insert] = await db.batch<TxRow>([
      lockOrderStatement(db, input.orderId, lockKey, now),
      db
        .prepare(
          'INSERT INTO click_transactions ' +
            '(click_trans_id, click_paydoc_id, order_id, amount_tiyin, state, prepare_time) ' +
            "SELECT ?, ?, ?, ?, 'prepared', ? " +
            'WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND payment_lock = ?) RETURNING *',
        )
        .bind(
          input.clickTransId,
          input.clickPaydocId,
          input.orderId,
          input.amountTiyin,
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

/** Complete with error 0: prepared → completed and the order → paid, together or not at all. */
export async function completeClickTransaction(
  db: D1Database,
  tx: ClickTransaction,
  now: number,
): Promise<boolean> {
  const lockKey = clickLockKey(tx.clickTransId);
  const [complete] = await db.batch([
    db
      .prepare(
        "UPDATE click_transactions SET state = 'completed', complete_time = ? " +
          "WHERE id = ? AND state = 'prepared' AND EXISTS (" +
          "SELECT 1 FROM orders WHERE id = ? AND payment_lock = ? AND status = 'pending')",
      )
      .bind(now, tx.id, tx.orderId, lockKey),
    markOrderPaidStatement(db, tx.orderId, lockKey, 'click', now),
  ]);
  return complete.meta.changes === 1;
}

/** Complete with error < 0 (payment failed at Click): prepared → cancelled, lock released. */
export async function cancelClickTransaction(
  db: D1Database,
  tx: ClickTransaction,
  clickError: number,
  now: number,
): Promise<boolean> {
  const [cancel] = await db.batch([
    db
      .prepare(
        "UPDATE click_transactions SET state = 'cancelled', cancel_time = ?, click_error = ? " +
          "WHERE id = ? AND state = 'prepared'",
      )
      .bind(now, clickError, tx.id),
    releasePaymentLockStatement(db, tx.orderId, clickLockKey(tx.clickTransId)),
  ]);
  return cancel.meta.changes === 1;
}
