// Payme checkout links ("Отправка чека по методу GET",
// https://developer.help.paycom.uz/initsializatsiya-platezhey/otpravka-cheka-po-metodu-get):
//   <checkout_url>/base64(m=<merchant id>;ac.order_id=<code>;a=<tiyin>;l=<lang>;c=<return url>)
// Parameters are `key=value`, separated by `;`. The checkout origin is NEVER hardcoded: it comes
// from PAYME_CHECKOUT_URL (sandbox https://test.paycom.uz, production https://checkout.paycom.uz).
import { PAYME_ACCOUNT_FIELD } from './protocol';

export type CheckoutLang = 'uz' | 'ru' | 'en';

/** The sandbox checkout host (Payme «Песочница»: «URL отправки чека в песочницу»). */
export const PAYME_TEST_CHECKOUT_HOST = 'test.paycom.uz';

export interface CheckoutEnv {
  PAYME_MERCHANT_ID?: string;
  PAYME_CHECKOUT_URL?: string;
}

export interface CheckoutConfig {
  /** Origin without a trailing slash, e.g. https://checkout.paycom.uz */
  readonly checkoutUrl: string;
  readonly merchantId: string;
  /** true for the sandbox host — production must warn when it sees this. */
  readonly isTest: boolean;
}

export type CheckoutConfigResult =
  | { readonly ok: true; readonly config: CheckoutConfig }
  | {
      readonly ok: false;
      readonly missing: readonly string[];
      readonly invalid: readonly string[];
    };

// A merchant id / alias is a plain token; anything with `;` or `=` would corrupt the parameters.
const MERCHANT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ORIGIN = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i;

export function readCheckoutConfig(env: CheckoutEnv): CheckoutConfigResult {
  const merchantId = env.PAYME_MERCHANT_ID?.trim() ?? '';
  const checkoutUrl = (env.PAYME_CHECKOUT_URL?.trim() ?? '').replace(/\/+$/, '');
  const missing: string[] = [];
  const invalid: string[] = [];
  if (!merchantId) missing.push('PAYME_MERCHANT_ID');
  else if (!MERCHANT_ID.test(merchantId)) invalid.push('PAYME_MERCHANT_ID');
  if (!checkoutUrl) missing.push('PAYME_CHECKOUT_URL');
  else if (!ORIGIN.test(checkoutUrl)) invalid.push('PAYME_CHECKOUT_URL');
  if (missing.length || invalid.length) return { ok: false, missing, invalid };
  return {
    ok: true,
    config: {
      checkoutUrl,
      merchantId,
      isTest: new URL(checkoutUrl).hostname === PAYME_TEST_CHECKOUT_HOST,
    },
  };
}

export interface CheckoutParams {
  readonly orderCode: string;
  readonly amountTiyin: number;
  readonly lang: CheckoutLang;
  /** Where Payme sends the customer after paying or cancelling. */
  readonly returnUrl: string;
}

/** Bytes → base64 (UTF-8 safe; every value we send is ASCII anyway). */
function base64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function buildPaymeCheckoutUrl(config: CheckoutConfig, params: CheckoutParams): string {
  if (!Number.isSafeInteger(params.amountTiyin) || params.amountTiyin <= 0) {
    throw new Error('checkout: amount must be a positive integer of tiyin');
  }
  for (const value of [params.orderCode, params.returnUrl]) {
    if (/[;\s]/.test(value)) throw new Error('checkout: values must not contain ";" or spaces');
  }
  const fields = [
    `m=${config.merchantId}`,
    `ac.${PAYME_ACCOUNT_FIELD}=${params.orderCode}`,
    `a=${params.amountTiyin}`,
    `l=${params.lang}`,
    `c=${params.returnUrl}`,
  ];
  return `${config.checkoutUrl}/${base64(fields.join(';'))}`;
}

/** {SITE_URL}/<lang>/pay/<code> — the pay page, also Payme's return URL. */
export const payPageUrl = (siteUrl: string, lang: CheckoutLang, orderCode: string): string =>
  `${siteUrl.replace(/\/+$/, '')}/${lang}/pay/${orderCode}`;
