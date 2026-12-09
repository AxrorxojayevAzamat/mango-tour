// POST /api/click/prepare and /api/click/complete — Click SHOP API endpoints.
//
// Order of checks (both endpoints):
//   not configured → -8 · not POST → -8 · IP allowlist → -8 · body/fields → -8 ·
//   service_id → -1 · sign_string → -1 · action of this endpoint → -3 · no DB binding → -7 ·
//   the step's own rules · anything unexpected → -7.
//
// Always HTTP 200 with JSON, like Click's samples. One log line per request (step,
// order code, click_trans_id, outcome); the secret key, signature and customer data are never
// logged.
import { normalizeOrderCode } from '../../../src/app/core/payments/order-code';
import type { Fetch, ClickEnv, TelegramEnv } from '../env';
import { findOrderByCode, findOrderById, isPayable } from '../orders/repository';
import { formatPaidMessage } from '../payme/notify';
import { sendTelegramMessage } from '../telegram';
import { isAllowedClickIp, readClickConfig } from './config';
import {
  CLICK_ACTION,
  CLICK_ERROR,
  CLICK_ERROR_NOTE,
  clickAmountToTiyin,
  echoId,
  isValidSignature,
  parseClickRequest,
  type ClickErrorCode,
  type ClickRequest,
  type CompleteResponse,
  type PrepareResponse,
} from './protocol';
import {
  cancelClickTransaction,
  completeClickTransaction,
  findClickTransaction,
  findClickTransactionById,
  insertClickTransaction,
  type ClickTransaction,
} from './transactions';

export type ClickFunctionEnv = ClickEnv &
  TelegramEnv & {
    DB?: D1Database;
  };

export interface ClickDeps {
  readonly fetch: Fetch;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

export type ClickStep = 'prepare' | 'complete';

/** Real Click requests are well under 1 KB. */
export const MAX_CLICK_BODY_BYTES = 8 * 1024;

type Answer = PrepareResponse | CompleteResponse;

function respond(body: Answer): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=UTF-8', 'cache-control': 'no-store' },
  });
}

export async function handleClick(
  step: ClickStep,
  request: Request,
  env: ClickFunctionEnv,
  deps: ClickDeps,
): Promise<Response> {
  let req: ClickRequest | null = null;
  const log = (outcome: string) =>
    deps.log(
      `click ${step} order=${req ? (normalizeOrderCode(req.merchantTransId) ?? '?') : '-'} ` +
        `click_trans_id=${req?.clickTransId ?? '-'} -> ${outcome}`,
    );
  const answer = (code: ClickErrorCode, ourId: number | null = null): Response => {
    log(code === CLICK_ERROR.success ? 'ok' : `error ${code}`);
    const base = {
      click_trans_id: req ? echoId(req.clickTransId) : 0,
      merchant_trans_id: req?.merchantTransId ?? '',
      error: code,
      error_note: CLICK_ERROR_NOTE[code],
    };
    return respond(
      step === 'prepare'
        ? { ...base, merchant_prepare_id: ourId }
        : { ...base, merchant_confirm_id: ourId },
    );
  };

  const configured = readClickConfig(env);
  if (!configured.ok) {
    deps.log(`click not_configured: ${[...configured.missing, ...configured.invalid].join(', ')}`);
    return answer(CLICK_ERROR.badRequest);
  }
  const config = configured.config;
  if (request.method !== 'POST') return answer(CLICK_ERROR.badRequest);
  if (!isAllowedClickIp(request.headers.get('cf-connecting-ip'), config)) {
    deps.log('click ip_denied');
    return answer(CLICK_ERROR.badRequest);
  }

  const declared = Number(request.headers.get('content-length') ?? 0);
  const raw = declared > MAX_CLICK_BODY_BYTES ? null : await request.text().catch(() => null);
  if (raw === null || raw.length > MAX_CLICK_BODY_BYTES) return answer(CLICK_ERROR.badRequest);
  req = parseClickRequest(raw, request.headers.get('content-type'));
  if (!req) return answer(CLICK_ERROR.badRequest);
  if (step === 'complete' && req.merchantPrepareId === null) {
    return answer(CLICK_ERROR.badRequest);
  }

  if (req.serviceId !== config.serviceId) return answer(CLICK_ERROR.signFailed);
  if (!(await isValidSignature(req, config.secretKey))) return answer(CLICK_ERROR.signFailed);
  if (req.action !== CLICK_ACTION[step]) return answer(CLICK_ERROR.actionNotFound);

  const db = env.DB;
  if (!db) {
    deps.log('click db_missing: the D1 binding DB is not configured for this environment');
    return answer(CLICK_ERROR.updateFailed);
  }

  try {
    const result =
      step === 'prepare' ? await prepare(db, req, deps.now()) : await complete(db, req, deps.now());
    if (result.completed) {
      deps.waitUntil(notifyPaid(db, env, deps, result.completed));
    }
    return answer(result.code, result.ourId ?? null);
  } catch (error) {
    deps.log(`click internal_error: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return answer(CLICK_ERROR.updateFailed);
  }
}

interface StepResult {
  readonly code: ClickErrorCode;
  readonly ourId?: number;
  /** Set when this request completed the payment — the managers get a message. */
  readonly completed?: ClickTransaction;
}

const fromExisting = (tx: ClickTransaction): StepResult => {
  switch (tx.state) {
    case 'prepared':
      return { code: CLICK_ERROR.success, ourId: tx.id };
    case 'completed':
      return { code: CLICK_ERROR.alreadyPaid, ourId: tx.id };
    case 'cancelled':
      return { code: CLICK_ERROR.transactionCancelled, ourId: tx.id };
  }
};

// ------------------------------------------------------------------ Prepare (action = 0)

async function prepare(db: D1Database, req: ClickRequest, now: number): Promise<StepResult> {
  // A repeated Prepare for the same attempt is answered from what we already recorded.
  const existing = await findClickTransaction(db, req.clickTransId);
  if (existing) return fromExisting(existing);

  const order = await findOrderByCode(db, req.merchantTransId, now);
  if (!order) return { code: CLICK_ERROR.orderNotFound };
  if (clickAmountToTiyin(req.amount) !== order.amountTiyin) return { code: CLICK_ERROR.badAmount };
  if (order.status === 'paid') return { code: CLICK_ERROR.alreadyPaid };
  // ⚠️ TAXMIN: Click has no dedicated code for "cancelled/expired invoice" or "another payment
  // in flight"; -9 tells Click not to take the money, which is what we need.
  if (!isPayable(order, now)) return { code: CLICK_ERROR.transactionCancelled };

  const inserted = await insertClickTransaction(
    db,
    {
      clickTransId: req.clickTransId,
      clickPaydocId: req.clickPaydocId,
      orderId: order.id,
      amountTiyin: order.amountTiyin,
    },
    now,
  );
  switch (inserted.kind) {
    case 'created':
      return { code: CLICK_ERROR.success, ourId: inserted.tx.id };
    case 'order_unavailable':
      return { code: CLICK_ERROR.transactionCancelled };
    case 'duplicate': {
      const raced = await findClickTransaction(db, req.clickTransId);
      return raced ? fromExisting(raced) : { code: CLICK_ERROR.transactionCancelled };
    }
  }
}

// ------------------------------------------------------------------ Complete (action = 1)

async function complete(db: D1Database, req: ClickRequest, now: number): Promise<StepResult> {
  const tx = await findClickTransactionById(db, Number(req.merchantPrepareId));
  if (!tx || tx.clickTransId !== req.clickTransId) {
    return { code: CLICK_ERROR.transactionNotFound };
  }
  const order = await findOrderById(db, tx.orderId);
  if (!order || order.code !== normalizeOrderCode(req.merchantTransId)) {
    return { code: CLICK_ERROR.transactionNotFound };
  }
  if (clickAmountToTiyin(req.amount) !== tx.amountTiyin) return { code: CLICK_ERROR.badAmount };

  if (tx.state === 'completed') return { code: CLICK_ERROR.alreadyPaid, ourId: tx.id };
  if (tx.state === 'cancelled') return { code: CLICK_ERROR.transactionCancelled, ourId: tx.id };

  if (req.error < 0) {
    // The payment failed at Click: release the order so it can be paid again.
    await cancelClickTransaction(db, tx, req.error, now);
    return { code: CLICK_ERROR.transactionCancelled, ourId: tx.id };
  }

  if (await completeClickTransaction(db, tx, now)) {
    return { code: CLICK_ERROR.success, ourId: tx.id, completed: tx };
  }
  // Lost a race (a parallel Complete, or the prepare timeout released it): answer from now.
  const current = await findClickTransactionById(db, tx.id);
  if (current?.state === 'completed') return { code: CLICK_ERROR.alreadyPaid, ourId: tx.id };
  return { code: CLICK_ERROR.transactionCancelled, ourId: tx.id };
}

/** Telegram message to the managers' group. Failures are logged and swallowed. */
async function notifyPaid(
  db: D1Database,
  env: ClickFunctionEnv,
  deps: ClickDeps,
  tx: ClickTransaction,
): Promise<void> {
  try {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
      deps.log('click notify_skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing');
      return;
    }
    const order = await findOrderById(db, tx.orderId);
    if (!order) throw new Error(`order ${tx.orderId} not found`);
    const sent = await sendTelegramMessage({
      token: env.TELEGRAM_BOT_TOKEN,
      chatId: env.TELEGRAM_CHAT_ID,
      text: formatPaidMessage(order, 'Click'),
      fetch: deps.fetch,
      apiBase: env.TELEGRAM_API_BASE,
    });
    if (!sent)
      deps.log(`click notify_failed: order=${order.code} click_trans_id=${tx.clickTransId}`);
  } catch (error) {
    deps.log(`click notify_failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}
