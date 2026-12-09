// Click configuration (server-only) and the checkout link
// (https://docs.click.uz/en/?p=101 «Payment button»):
//   https://my.click.uz/services/pay?service_id=…&merchant_id=…&amount=1000.00
//     &transaction_param=<invoice code>&return_url=<pay page>[&merchant_user_id=…]
import type { ClickEnv } from '../env';
import { tiyinToClickAmount } from './protocol';

export const DEFAULT_CLICK_CHECKOUT_URL = 'https://my.click.uz/services/pay';

/**
 * A Click payment that was prepared but never completed holds the order's payment lock. After
 * this long the lock is released (lazily, the next time the order is read) so the customer can
 * pay again. ⚠️ TAXMIN: Click does not document how long Complete may lag behind Prepare;
 * a late Complete for a released payment is answered -9 (Click then reverses the payment).
 */
export const CLICK_PREPARE_TTL_MS = 60 * 60 * 1000;

export interface ClickConfig {
  readonly serviceId: string;
  readonly merchantId: string;
  readonly secretKey: string;
  readonly merchantUserId: string | null;
  readonly allowedIps: ReadonlySet<string>;
  readonly checkoutUrl: string;
}

export type ClickConfigResult =
  | { readonly ok: true; readonly config: ClickConfig }
  | {
      readonly ok: false;
      readonly missing: readonly string[];
      readonly invalid: readonly string[];
    };

const ID = /^\d{1,20}$/;
const URL_RE = /^https:\/\/[a-z0-9.-]+(?::\d+)?(\/[A-Za-z0-9._~/-]*)?$/i;

export function readClickConfig(env: ClickEnv): ClickConfigResult {
  const serviceId = env.CLICK_SERVICE_ID?.trim() ?? '';
  const merchantId = env.CLICK_MERCHANT_ID?.trim() ?? '';
  const secretKey = env.CLICK_SECRET_KEY?.trim() ?? '';
  const merchantUserId = env.CLICK_MERCHANT_USER_ID?.trim() ?? '';
  const checkoutUrl = env.CLICK_CHECKOUT_URL?.trim() || DEFAULT_CLICK_CHECKOUT_URL;
  const missing: string[] = [];
  const invalid: string[] = [];
  const check = (name: string, value: string, re: RegExp, required = true) => {
    if (!value) {
      if (required) missing.push(name);
    } else if (!re.test(value)) invalid.push(name);
  };
  check('CLICK_SERVICE_ID', serviceId, ID);
  check('CLICK_MERCHANT_ID', merchantId, ID);
  check('CLICK_SECRET_KEY', secretKey, /^\S{1,256}$/);
  check('CLICK_MERCHANT_USER_ID', merchantUserId, ID, false);
  check('CLICK_CHECKOUT_URL', checkoutUrl, URL_RE);
  if (missing.length || invalid.length) return { ok: false, missing, invalid };
  return {
    ok: true,
    config: {
      serviceId,
      merchantId,
      secretKey,
      merchantUserId: merchantUserId || null,
      allowedIps: new Set(
        (env.CLICK_ALLOWED_IPS ?? '')
          .split(',')
          .map((ip) => ip.trim())
          .filter(Boolean),
      ),
      checkoutUrl,
    },
  };
}

export const isAllowedClickIp = (ip: string | null, config: ClickConfig): boolean =>
  config.allowedIps.size === 0 || (ip !== null && config.allowedIps.has(ip));

export interface ClickCheckoutParams {
  readonly orderCode: string;
  readonly amountTiyin: number;
  readonly returnUrl: string;
}

export function buildClickCheckoutUrl(config: ClickConfig, params: ClickCheckoutParams): string {
  const url = new URL(config.checkoutUrl);
  url.searchParams.set('service_id', config.serviceId);
  url.searchParams.set('merchant_id', config.merchantId);
  url.searchParams.set('amount', tiyinToClickAmount(params.amountTiyin));
  url.searchParams.set('transaction_param', params.orderCode);
  url.searchParams.set('return_url', params.returnUrl);
  if (config.merchantUserId) url.searchParams.set('merchant_user_id', config.merchantUserId);
  return url.toString();
}
