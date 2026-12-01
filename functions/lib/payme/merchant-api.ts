// The six Payme Merchant API methods. Framework-free: everything comes in through `deps`.
//
// Order ↔ transaction rules (Payme docs + decisions agreed with the client):
//  • One active payment per order: CreateTransaction locks the order (lockOrderForPayment's
//    statement, shared with Click later). A second NEW transaction for a locked order gets
//    -31008; CheckPerformTransaction on a locked order gets -31054.
//  • Repeated Create/Perform/Cancel with the same id return the first answer (idempotent).
//  • A created transaction older than 12 h (Payme `time`) is cancelled with reason 4 when
//    Payme touches it again; the call answers -31008.
//  • Cancel of a performed transaction (refund) is always allowed (-31007 is never used):
//    state -2, the order becomes `cancelled`, the managers' group is warned.
import { normalizeOrderCode } from '../../../src/app/core/payments/order-code';
import { findOrderByCode, type Order } from '../orders/repository';
import { PAYME_ERROR, PaymeError } from './errors';
import { fiscalDetail, type FiscalConfig } from './fiscal';
import {
  CANCEL_REASONS,
  PAYME_ACCOUNT_FIELD,
  PAYME_TIMEOUT_MS,
  REASON_TIMEOUT,
  TX_STATE,
  type CancelReason,
  type PaymeMethod,
} from './protocol';
import {
  cancelCreatedTransaction,
  cancelPerformedTransaction,
  findTransaction,
  insertTransaction,
  listTransactions,
  performTransaction,
  type PaymeTransaction,
} from './transactions';

export interface MerchantDeps {
  readonly db: D1Database;
  readonly now: () => number;
  readonly fiscal: FiscalConfig | null;
  /** Fire-and-forget hooks (Telegram); must never throw into the Payme answer. */
  readonly onPerformed: (tx: PaymeTransaction) => void;
  readonly onRefunded: (tx: PaymeTransaction) => void;
}

/** Filled in by the handlers for the one-line request log. */
export interface LogContext {
  orderCode?: string;
  txId?: string;
  state?: number;
}

type Params = Record<string, unknown>;
type Result = Record<string, unknown>;

// ------------------------------------------------------------------ parameter parsing

const invalid = (): PaymeError => new PaymeError(PAYME_ERROR.invalidRequest);

function paymeId(params: Params): string {
  const id = params['id'];
  // Payme ids are 24 characters; accept a little more, but never arbitrary blobs.
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw invalid();
  return id;
}

function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}

function amount(params: Params): number {
  const value = params['amount'];
  if (typeof value !== 'number') throw invalid();
  if (!Number.isSafeInteger(value) || value <= 0) throw new PaymeError(PAYME_ERROR.invalidAmount);
  return value;
}

function account(params: Params): Record<string, unknown> {
  const value = params['account'];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function cancelReason(params: Params): CancelReason {
  const value = params['reason'];
  if (!(CANCEL_REASONS as readonly unknown[]).includes(value)) throw invalid();
  return value as CancelReason;
}

// ------------------------------------------------------------------ order checks

/**
 * The order behind `account.order_id`, if a NEW payment of `amountTiyin` may start on it.
 * Otherwise throws the matching error. `forCreate` only changes the "another payment is in
 * progress" answer: -31054 for CheckPerformTransaction, -31008 for CreateTransaction.
 */
async function payableOrder(
  params: Params,
  amountTiyin: number,
  forCreate: boolean,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Order> {
  const raw = account(params)[PAYME_ACCOUNT_FIELD];
  const code = normalizeOrderCode(raw);
  log.orderCode = code ?? 'invalid';
  if (!code) throw new PaymeError(PAYME_ERROR.orderNotFound);

  const order = await findOrderByCode(deps.db, code, deps.now());
  if (!order) throw new PaymeError(PAYME_ERROR.orderNotFound);
  if (order.status === 'paid') throw new PaymeError(PAYME_ERROR.orderPaid);
  if (order.status === 'cancelled') throw new PaymeError(PAYME_ERROR.orderCancelled);
  if (order.status === 'expired') throw new PaymeError(PAYME_ERROR.orderExpired);
  if (amountTiyin !== order.amountTiyin) throw new PaymeError(PAYME_ERROR.invalidAmount);
  if (order.paymentLock !== null) {
    throw new PaymeError(
      forCreate ? PAYME_ERROR.cannotPerform : PAYME_ERROR.orderPaymentInProgress,
    );
  }
  return order;
}

const isTimedOut = (tx: PaymeTransaction, now: number): boolean =>
  now - tx.paymeTime > PAYME_TIMEOUT_MS;

/** Cancels a timed-out created transaction (reason 4) and answers -31008. */
async function expireByTimeout(tx: PaymeTransaction, deps: MerchantDeps): Promise<never> {
  await cancelCreatedTransaction(deps.db, tx, REASON_TIMEOUT, deps.now());
  throw new PaymeError(PAYME_ERROR.cannotPerform);
}

async function requireTransaction(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<PaymeTransaction> {
  const id = paymeId(params);
  log.txId = id;
  const tx = await findTransaction(deps.db, id);
  if (!tx) throw new PaymeError(PAYME_ERROR.transactionNotFound);
  return tx;
}

const txNumber = (tx: PaymeTransaction): string => String(tx.id);

// ------------------------------------------------------------------ methods

async function checkPerformTransaction(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Result> {
  const order = await payableOrder(params, amount(params), false, deps, log);
  const detail = fiscalDetail(order, deps.fiscal);
  return detail ? { allow: true, detail } : { allow: true };
}

async function createTransaction(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Result> {
  const id = paymeId(params);
  log.txId = id;
  const time = timestamp(params['time']);
  const sum = amount(params);
  account(params);

  const answerExisting = async (tx: PaymeTransaction): Promise<Result> => {
    if (tx.state !== TX_STATE.created) throw new PaymeError(PAYME_ERROR.cannotPerform);
    if (isTimedOut(tx, deps.now())) return expireByTimeout(tx, deps);
    log.state = tx.state;
    return { create_time: tx.createTime, transaction: txNumber(tx), state: tx.state };
  };

  const existing = await findTransaction(deps.db, id);
  if (existing) {
    log.orderCode = normalizeOrderCode(account(params)[PAYME_ACCOUNT_FIELD]) ?? 'invalid';
    return answerExisting(existing);
  }

  // A parallel duplicate of this very call may have locked the order in the meantime: then
  // the order check fails, but the right answer is the duplicate's (idempotency).
  const sameIdOrThrow = async (error: unknown): Promise<Result> => {
    const raced = await findTransaction(deps.db, id);
    if (raced) return answerExisting(raced);
    throw error;
  };

  let order: Order;
  try {
    order = await payableOrder(params, sum, true, deps, log);
  } catch (error) {
    return sameIdOrThrow(error);
  }
  const inserted = await insertTransaction(
    deps.db,
    { paymeId: id, orderId: order.id, amountTiyin: sum, paymeTime: time },
    deps.now(),
  );
  switch (inserted.kind) {
    case 'created':
      log.state = inserted.tx.state;
      return {
        create_time: inserted.tx.createTime,
        transaction: txNumber(inserted.tx),
        state: inserted.tx.state,
      };
    case 'duplicate':
      return sameIdOrThrow(new PaymeError(PAYME_ERROR.cannotPerform));
    case 'order_unavailable':
      // The order changed between the check and the lock: explain why, or -31008.
      return sameIdOrThrow(
        await payableOrder(params, sum, true, deps, log).then(
          () => new PaymeError(PAYME_ERROR.cannotPerform),
          (error: unknown) => error,
        ),
      );
  }
}

async function performTransactionMethod(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Result> {
  let tx = await requireTransaction(params, deps, log);
  for (let attempt = 0; attempt < 2; attempt++) {
    log.state = tx.state;
    if (tx.state === TX_STATE.performed) {
      return { transaction: txNumber(tx), perform_time: tx.performTime, state: tx.state };
    }
    if (tx.state !== TX_STATE.created) throw new PaymeError(PAYME_ERROR.cannotPerform);
    const now = deps.now();
    if (isTimedOut(tx, now)) return expireByTimeout(tx, deps);
    if (await performTransaction(deps.db, tx, now)) {
      const performed = { ...tx, state: TX_STATE.performed, performTime: now } as const;
      log.state = performed.state;
      deps.onPerformed(performed);
      return { transaction: txNumber(tx), perform_time: now, state: performed.state };
    }
    // Lost a race (a parallel Perform/Cancel): answer from the state that won.
    tx = (await findTransaction(deps.db, tx.paymeId)) ?? tx;
  }
  throw new PaymeError(PAYME_ERROR.cannotPerform);
}

async function cancelTransactionMethod(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Result> {
  let tx = await requireTransaction(params, deps, log);
  const reason = cancelReason(params);
  for (let attempt = 0; attempt < 2; attempt++) {
    log.state = tx.state;
    if (tx.state === TX_STATE.cancelled || tx.state === TX_STATE.cancelledAfterPerform) {
      return { transaction: txNumber(tx), cancel_time: tx.cancelTime, state: tx.state };
    }
    const now = deps.now();
    if (tx.state === TX_STATE.created) {
      if (await cancelCreatedTransaction(deps.db, tx, reason, now)) {
        log.state = TX_STATE.cancelled;
        return { transaction: txNumber(tx), cancel_time: now, state: TX_STATE.cancelled };
      }
    } else if (await cancelPerformedTransaction(deps.db, tx, reason, now)) {
      log.state = TX_STATE.cancelledAfterPerform;
      deps.onRefunded({
        ...tx,
        state: TX_STATE.cancelledAfterPerform,
        cancelTime: now,
        reason,
      });
      return {
        transaction: txNumber(tx),
        cancel_time: now,
        state: TX_STATE.cancelledAfterPerform,
      };
    }
    tx = (await findTransaction(deps.db, tx.paymeId)) ?? tx;
  }
  throw new PaymeError(PAYME_ERROR.cannotPerform);
}

async function checkTransaction(
  params: Params,
  deps: MerchantDeps,
  log: LogContext,
): Promise<Result> {
  const tx = await requireTransaction(params, deps, log);
  log.state = tx.state;
  return {
    create_time: tx.createTime,
    perform_time: tx.performTime ?? 0,
    cancel_time: tx.cancelTime ?? 0,
    transaction: txNumber(tx),
    state: tx.state,
    reason: tx.reason,
  };
}

async function getStatement(params: Params, deps: MerchantDeps): Promise<Result> {
  const from = timestamp(params['from']);
  const to = timestamp(params['to']);
  const entries = from <= to ? await listTransactions(deps.db, from, to) : [];
  return {
    transactions: entries.map(({ tx, orderCode }) => ({
      id: tx.paymeId,
      time: tx.paymeTime,
      amount: tx.amountTiyin,
      account: { [PAYME_ACCOUNT_FIELD]: orderCode },
      create_time: tx.createTime,
      perform_time: tx.performTime ?? 0,
      cancel_time: tx.cancelTime ?? 0,
      transaction: txNumber(tx),
      state: tx.state,
      reason: tx.reason,
    })),
  };
}

export const MERCHANT_METHODS: Record<
  PaymeMethod,
  (params: Params, deps: MerchantDeps, log: LogContext) => Promise<Result>
> = {
  CheckPerformTransaction: checkPerformTransaction,
  CreateTransaction: createTransaction,
  PerformTransaction: performTransactionMethod,
  CancelTransaction: cancelTransactionMethod,
  CheckTransaction: checkTransaction,
  GetStatement: getStatement,
};
