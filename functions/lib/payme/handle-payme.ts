// POST /api/payme — Payme Business Merchant API endpoint (JSON-RPC, always HTTP 200).
//
// Order of checks:
//   not configured → -32504 · not POST → -32300 · IP allowlist / failed-auth rate limit /
//   Basic Auth → -32504 · JSON → -32700 · RPC shape → -32600 · method → -32601 ·
//   no DB binding → -32400 · method handler (its own errors) · anything unexpected → -32400.
//
// Logging: one line per request (method, order_id, Payme transaction id, outcome). The
// Authorization header, the key and customer data are never logged.
import type { Fetch, PaymeEnv, TelegramEnv } from '../env';
import { findOrderById } from '../orders/repository';
import { isRateLimited, recordRateLimitHit, type RateLimitRule } from '../rate-limit';
import { sendTelegramMessage } from '../telegram';
import { isAllowedIp, isAuthorized, readPaymeAuthConfig } from './auth';
import { PAYME_ERROR, PaymeError, rpcError, type PaymeErrorCode } from './errors';
import { readFiscalConfig, type FiscalEnv } from './fiscal';
import { MERCHANT_METHODS, type LogContext, type MerchantDeps } from './merchant-api';
import { formatPaidMessage, formatRefundMessage } from './notify';
import { PAYME_METHODS, type PaymeMethod, type RpcId, type RpcResponse } from './protocol';
import type { PaymeTransaction } from './transactions';

export type PaymeFunctionEnv = PaymeEnv &
  FiscalEnv &
  TelegramEnv & {
    DB?: D1Database;
    LEAD_RATE_LIMIT?: KVNamespace;
  };

export interface PaymeDeps {
  readonly fetch: Fetch;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** Keeps background work (Telegram) alive after the response: `context.waitUntil`. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

/** Real Payme requests are a few hundred bytes. */
export const MAX_PAYME_BODY_BYTES = 64 * 1024;

/**
 * Failed-auth limiter for addresses that are NOT Payme's (brute force protection). Payme's
 * documented addresses are exempt, so the sandbox's "wrong authorization" test can never lock
 * Payme itself out.
 */
export const PAYME_AUTH_RATE_LIMIT: RateLimitRule = {
  prefix: 'payme-auth',
  max: 20,
  windowSeconds: 600,
};

/** Payme docs → Схема взаимодействия: requests come only from 185.234.113.1 – .15. */
export const PAYME_DOCUMENTED_IPS: ReadonlySet<string> = new Set(
  Array.from({ length: 15 }, (_, i) => `185.234.113.${i + 1}`),
);

function respond(body: RpcResponse): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      'cache-control': 'no-store',
    },
  });
}

function requestId(body: unknown): RpcId {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const id = (body as Record<string, unknown>)['id'];
    if (typeof id === 'number' || typeof id === 'string') return id;
  }
  return null;
}

const isPaymeMethod = (method: unknown): method is PaymeMethod =>
  typeof method === 'string' && (PAYME_METHODS as readonly string[]).includes(method);

/** Log-safe method name: known names as-is, anything else reduced to a short token. */
const logMethod = (method: unknown): string =>
  isPaymeMethod(method)
    ? method
    : typeof method === 'string'
      ? method.replace(/[^A-Za-z]/g, '').slice(0, 32) || '?'
      : '?';

export async function handlePayme(
  request: Request,
  env: PaymeFunctionEnv,
  deps: PaymeDeps,
): Promise<Response> {
  const config = readPaymeAuthConfig(env);

  // Read the body first (bounded) so every answer can echo the request id.
  const declared = Number(request.headers.get('content-length') ?? 0);
  const raw = declared > MAX_PAYME_BODY_BYTES ? null : await request.text().catch(() => null);
  const tooLarge = raw === null || raw.length > MAX_PAYME_BODY_BYTES;
  let body: unknown;
  let parsed = false;
  if (!tooLarge) {
    try {
      body = JSON.parse(raw);
      parsed = true;
    } catch {
      // answered below, after authentication
    }
  }
  const id = requestId(body);
  const rpcMethod = (body as Record<string, unknown> | undefined)?.['method'];
  const ctx: LogContext = {};

  const finish = (outcome: { error: PaymeErrorCode; data?: string } | { ok: true }) => {
    const parts = [`payme ${logMethod(rpcMethod)}`];
    parts.push(`order_id=${ctx.orderCode ?? '-'}`, `tx=${ctx.txId ?? '-'}`);
    if ('ok' in outcome) parts.push(`-> ok${ctx.state === undefined ? '' : ` state=${ctx.state}`}`);
    else parts.push(`-> error ${outcome.error}`);
    deps.log(parts.join(' '));
  };
  const fail = (code: PaymeErrorCode, data?: string): Response => {
    finish({ error: code, data });
    return respond({ error: rpcError(code, data), id });
  };

  if (!config) {
    deps.log('payme not_configured: PAYME_KEY or PAYME_MERCHANT_ID is missing');
    return fail(PAYME_ERROR.insufficientPrivilege);
  }
  if (request.method !== 'POST') return fail(PAYME_ERROR.notPost);

  const ip = request.headers.get('cf-connecting-ip');
  if (!isAllowedIp(ip, config)) {
    deps.log('payme ip_denied');
    return fail(PAYME_ERROR.insufficientPrivilege);
  }
  const limiter = ip && !PAYME_DOCUMENTED_IPS.has(ip) ? env.LEAD_RATE_LIMIT : undefined;
  if (
    limiter &&
    ip &&
    (await isRateLimited(limiter, ip, PAYME_AUTH_RATE_LIMIT).catch(() => false))
  ) {
    deps.log('payme auth_rate_limited');
    return fail(PAYME_ERROR.insufficientPrivilege);
  }
  if (!(await isAuthorized(request.headers.get('authorization'), config))) {
    if (limiter && ip) {
      await recordRateLimitHit(limiter, ip, PAYME_AUTH_RATE_LIMIT).catch(() => undefined);
    }
    deps.log('payme auth_failed');
    return fail(PAYME_ERROR.insufficientPrivilege);
  }

  if (!parsed) return fail(tooLarge ? PAYME_ERROR.invalidRequest : PAYME_ERROR.parse);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail(PAYME_ERROR.invalidRequest);
  }
  const params = (body as Record<string, unknown>)['params'];
  if (
    typeof rpcMethod !== 'string' ||
    !params ||
    typeof params !== 'object' ||
    Array.isArray(params)
  ) {
    return fail(PAYME_ERROR.invalidRequest);
  }
  if (!isPaymeMethod(rpcMethod)) return fail(PAYME_ERROR.methodNotFound, logMethod(rpcMethod));

  const db = env.DB;
  if (!db) {
    deps.log('payme db_missing: the D1 binding DB is not configured for this environment');
    return fail(PAYME_ERROR.system);
  }

  const notify = (tx: PaymeTransaction, format: Parameters<typeof notifyGroup>[3]) =>
    deps.waitUntil(notifyGroup(db, env, deps, format, tx));
  const merchantDeps: MerchantDeps = {
    db,
    now: deps.now,
    fiscal: readFiscalConfig(env),
    onPerformed: (tx) => notify(tx, 'paid'),
    onRefunded: (tx) => notify(tx, 'refund'),
  };

  try {
    const result = await MERCHANT_METHODS[rpcMethod](
      params as Record<string, unknown>,
      merchantDeps,
      ctx,
    );
    finish({ ok: true });
    return respond({ result, id });
  } catch (error) {
    if (error instanceof PaymeError) return fail(error.code, error.data);
    deps.log(`payme internal_error: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return fail(PAYME_ERROR.system);
  }
}

/** Telegram message to the managers' group. Failures are logged and swallowed. */
async function notifyGroup(
  db: D1Database,
  env: PaymeFunctionEnv,
  deps: PaymeDeps,
  kind: 'paid' | 'refund',
  tx: PaymeTransaction,
): Promise<void> {
  try {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
      deps.log('payme notify_skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing');
      return;
    }
    const order = await findOrderById(db, tx.orderId);
    if (!order) throw new Error(`order ${tx.orderId} not found`);
    const text = kind === 'paid' ? formatPaidMessage(order) : formatRefundMessage(order, tx.reason);
    const sent = await sendTelegramMessage({
      token: env.TELEGRAM_BOT_TOKEN,
      chatId: env.TELEGRAM_CHAT_ID,
      text,
      fetch: deps.fetch,
      apiBase: env.TELEGRAM_API_BASE,
    });
    if (!sent) deps.log(`payme notify_failed: order_id=${order.code} tx=${tx.paymeId}`);
  } catch (error) {
    deps.log(`payme notify_failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}
