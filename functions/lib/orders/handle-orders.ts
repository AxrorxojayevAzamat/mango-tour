// Public order endpoints used by the pay page (/:lang/pay/:code):
//
//   GET  /api/orders/<code>                 → code, description, amount, status — nothing else
//   POST /api/orders/<code>/checkout/payme  → { url } of the Payme checkout for this invoice
//   POST /api/orders/<code>/checkout/click  → { url } of the Click checkout for this invoice
//
// The checkout link is built HERE from the amount stored in D1; the browser only says which
// language the customer reads. Return URL: {SITE_URL}/<lang>/pay/<code>.
//
// Rate limits (the existing KV limiter, binding LEAD_RATE_LIMIT, soft-fails open):
// - GET counts only MISSES (unknown / malformed codes) — code guessing is what we stop; the
//   page's status polling is never limited and costs no KV writes;
// - POST counts every checkout request.
import { normalizeOrderCode } from '../../../src/app/core/payments/order-code';
import type { OrderPublicView } from '../../../src/app/core/payments/order-status';
import type {
  CheckoutApiError,
  CheckoutApiResponse,
  OrderApiError,
  OrderApiResponse,
} from '../../../src/app/core/payments/order-api';
import {
  buildPaymeCheckoutUrl,
  payPageUrl,
  type CheckoutLang,
  readCheckoutConfig,
  type CheckoutEnv,
} from '../payme/checkout';
import {
  isRateLimited,
  recordRateLimitHit,
  takeRateLimitSlot,
  type RateLimitRule,
} from '../rate-limit';
import { buildClickCheckoutUrl, readClickConfig } from '../click/config';
import type { ClickEnv } from '../env';
import type { PaymentProvider } from '../../../src/app/core/payments/order-status';
import { siteUrlFrom, type SiteEnv } from '../site-url';
import { findOrderByCode, isPayable, type Order } from './repository';

export type OrdersFunctionEnv = CheckoutEnv &
  ClickEnv &
  SiteEnv & {
    DB?: D1Database;
    LEAD_RATE_LIMIT?: KVNamespace;
  };

export interface OrdersDeps {
  readonly now: () => number;
  readonly log: (line: string) => void;
}

/** 30 lookups of codes that do not exist per IP per 10 minutes. */
export const ORDER_MISS_RATE_LIMIT: RateLimitRule = {
  prefix: 'orders-miss',
  max: 30,
  windowSeconds: 600,
};

/** 10 checkout links per IP per 10 minutes (a customer needs one or two). */
export const CHECKOUT_RATE_LIMIT: RateLimitRule = {
  prefix: 'orders-checkout',
  max: 10,
  windowSeconds: 600,
};

/** `{"lang":"ru"}` — anything bigger is not our page. */
export const MAX_CHECKOUT_BODY_BYTES = 1024;

const CHECKOUT_LANGS = ['uz', 'en', 'ru'] as const satisfies readonly CheckoutLang[];

const STATUS: Record<CheckoutApiError, number> = {
  method_not_allowed: 405,
  forbidden_origin: 403,
  bad_request: 400,
  not_found: 404,
  not_payable: 409,
  payment_in_progress: 409,
  rate_limited: 429,
  not_configured: 503,
  server_error: 500,
};

function json(
  body: OrderApiResponse | CheckoutApiResponse,
  status = 200,
  allow?: string,
): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex',
  };
  if (allow) headers['allow'] = allow;
  return new Response(JSON.stringify(body), { status, headers });
}

const fail = (error: CheckoutApiError, extra: { status?: OrderPublicView['status'] } = {}) =>
  json({ ok: false, error, ...extra } as CheckoutApiResponse, STATUS[error]);

/** The four public fields — the customer's name, managers and timestamps stay private. */
export const toPublicView = (order: Order): OrderPublicView => ({
  code: order.code,
  description: order.description,
  amountTiyin: order.amountTiyin,
  status: order.status,
});

/** False for other sites and for unparsable origins such as the literal `null`. */
function sameHost(origin: string, requestUrl: string): boolean {
  try {
    return new URL(origin).host === new URL(requestUrl).host;
  } catch {
    return false;
  }
}

const message = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 300);

/** KV is best effort: an outage must not take the pay page down. */
async function softKv<T>(work: () => Promise<T>, fallback: T, log: (l: string) => void) {
  try {
    return await work();
  } catch (error) {
    log(`orders rate_limit_unavailable: ${message(error)}`);
    return fallback;
  }
}

// ------------------------------------------------------------------ GET /api/orders/<code>

export async function handleOrderGet(
  request: Request,
  env: OrdersFunctionEnv,
  deps: OrdersDeps,
  rawCode: unknown,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ ok: false, error: 'method_not_allowed' }, 405, 'GET, HEAD');
  }
  const fail = (error: OrderApiError) => json({ ok: false, error }, STATUS[error]);
  if (!env.DB) {
    deps.log('orders not_configured: DB binding missing');
    return fail('not_configured');
  }

  const kv = env.LEAD_RATE_LIMIT;
  const ip = request.headers.get('cf-connecting-ip');
  if (
    kv &&
    ip &&
    (await softKv(() => isRateLimited(kv, ip, ORDER_MISS_RATE_LIMIT), false, deps.log))
  ) {
    deps.log('orders get -> rate_limited');
    return fail('rate_limited');
  }
  const miss = async () => {
    if (kv && ip)
      await softKv(() => recordRateLimitHit(kv, ip, ORDER_MISS_RATE_LIMIT), undefined, deps.log);
    return fail('not_found');
  };

  const code = normalizeOrderCode(rawCode);
  if (!code) return miss();
  try {
    const order = await findOrderByCode(env.DB, code, deps.now());
    if (!order) return miss();
    return json({ ok: true, order: toPublicView(order) });
  } catch (error) {
    deps.log(`orders internal_error: ${message(error)}`);
    return fail('server_error');
  }
}

// ------------------------------------------------------------------ POST …/checkout/<provider>

/** The production site is the SITE_URL host; preview deployments (<hash>.….pages.dev) are not. */
export const isProductionRequest = (requestUrl: string, siteUrl: string): boolean => {
  try {
    return new URL(requestUrl).host === new URL(siteUrl).host;
  } catch {
    return false;
  }
};

function readLang(raw: string): CheckoutLang | null {
  try {
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const lang = (body as Record<string, unknown>)['lang'];
    return (CHECKOUT_LANGS as readonly unknown[]).includes(lang) ? (lang as CheckoutLang) : null;
  } catch {
    return null;
  }
}

/** Builds the provider's checkout link for an order that may be paid now. */
type LinkBuilder = (order: Order, lang: CheckoutLang, returnUrl: string) => string;

/** Provider configuration problems (names only, never values), or the link builder. */
function checkoutLinkFor(
  provider: PaymentProvider,
  env: OrdersFunctionEnv,
  request: Request,
  deps: OrdersDeps,
): { ok: true; build: LinkBuilder; note: string } | { ok: false; problems: string[] } {
  if (provider === 'click') {
    const click = readClickConfig(env);
    if (!click.ok) {
      return {
        ok: false,
        problems: [
          ...click.missing.map((name) => `${name} missing`),
          ...click.invalid.map((name) => `${name} invalid`),
        ],
      };
    }
    return {
      ok: true,
      note: '',
      build: (order, _lang, returnUrl) =>
        buildClickCheckoutUrl(click.config, {
          orderCode: order.code,
          amountTiyin: order.amountTiyin,
          returnUrl,
        }),
    };
  }

  const checkout = readCheckoutConfig(env);
  if (!checkout.ok) {
    return {
      ok: false,
      problems: [
        ...checkout.missing.map((name) => `${name} missing`),
        ...checkout.invalid.map((name) => `${name} invalid`),
      ],
    };
  }
  return {
    ok: true,
    note: checkout.config.isTest ? ' (sandbox)' : '',
    build: (order, lang, returnUrl) => {
      const siteUrl = siteUrlFrom(env);
      if (checkout.config.isTest && isProductionRequest(request.url, siteUrl)) {
        deps.log(
          'orders WARNING: PAYME_CHECKOUT_URL is the Payme sandbox (test.paycom.uz) on the ' +
            `production site ${siteUrl} — customers cannot really pay. Set ` +
            'https://checkout.paycom.uz and the production PAYME_KEY when the cash desk goes live.',
        );
      }
      return buildPaymeCheckoutUrl(checkout.config, {
        orderCode: order.code,
        amountTiyin: order.amountTiyin,
        lang,
        returnUrl,
      });
    },
  };
}

export const handlePaymeCheckout = (
  request: Request,
  env: OrdersFunctionEnv,
  deps: OrdersDeps,
  rawCode: unknown,
): Promise<Response> => handleCheckout('payme', request, env, deps, rawCode);

export const handleClickCheckout = (
  request: Request,
  env: OrdersFunctionEnv,
  deps: OrdersDeps,
  rawCode: unknown,
): Promise<Response> => handleCheckout('click', request, env, deps, rawCode);

export async function handleCheckout(
  provider: PaymentProvider,
  request: Request,
  env: OrdersFunctionEnv,
  deps: OrdersDeps,
  rawCode: unknown,
): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405, 'POST');
  }
  const log = (outcome: string) =>
    deps.log(
      `orders checkout ${provider} order=${normalizeOrderCode(rawCode) ?? '-'} -> ${outcome}`,
    );

  // Browsers send Origin on POST: only our own pages may ask for checkout links.
  const origin = request.headers.get('origin');
  if (origin && !sameHost(origin, request.url)) {
    log('forbidden_origin');
    return fail('forbidden_origin');
  }

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_CHECKOUT_BODY_BYTES) return fail('bad_request');
  const raw = await request.text().catch(() => '');
  const lang = raw.length <= MAX_CHECKOUT_BODY_BYTES ? readLang(raw) : null;
  if (!lang) return fail('bad_request');

  const link = checkoutLinkFor(provider, env, request, deps);
  if (!link.ok || !env.DB) {
    const problems = [...(link.ok ? [] : link.problems), ...(env.DB ? [] : ['DB binding missing'])];
    log(`not_configured (${problems.join(', ')})`);
    return fail('not_configured');
  }

  const kv = env.LEAD_RATE_LIMIT;
  const ip = request.headers.get('cf-connecting-ip');
  if (
    kv &&
    ip &&
    !(await softKv(() => takeRateLimitSlot(kv, ip, CHECKOUT_RATE_LIMIT), true, deps.log))
  ) {
    log('rate_limited');
    return fail('rate_limited');
  }

  const code = normalizeOrderCode(rawCode);
  if (!code) return fail('not_found');
  const now = deps.now();
  let order: Order | null;
  try {
    order = await findOrderByCode(env.DB, code, now);
  } catch (error) {
    deps.log(`orders internal_error: ${message(error)}`);
    return fail('server_error');
  }
  if (!order) {
    log('not_found');
    return fail('not_found');
  }
  if (order.status !== 'pending') {
    log(`not_payable ${order.status}`);
    return fail('not_payable', { status: order.status });
  }
  if (order.paymentLock !== null) {
    log('payment_in_progress');
    return fail('payment_in_progress');
  }
  if (!isPayable(order, now)) {
    // Pending, unlocked, but its time is up this very millisecond.
    log('not_payable expired');
    return fail('not_payable', { status: 'expired' });
  }

  const url = link.build(order, lang, payPageUrl(siteUrlFrom(env), lang, order.code));
  log(`ok lang=${lang}${link.note}`);
  return json({ ok: true, url });
}
