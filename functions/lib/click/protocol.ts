// Click SHOP API (https://docs.click.uz/en/?p=15 «Click-API – Request»): Click calls two URLs
// that are registered in the Click merchant cabinet:
//
//   Prepare  (action = 0)  POST /api/click/prepare
//   Complete (action = 1)  POST /api/click/complete
//
// Requests are form-encoded POSTs; the answer is JSON (HTTP 200 even for errors).
// sign_string = md5(click_trans_id + service_id + SECRET_KEY + merchant_trans_id
//                   [+ merchant_prepare_id  — Complete only] + amount + action + sign_time)
// `merchant_trans_id` is our public invoice code (the `transaction_param` of the checkout link).

import { timingSafeEqualStrings } from '../timing-safe';
import { md5Hex } from './md5';

export const CLICK_ACTION = { prepare: 0, complete: 1 } as const;
export type ClickAction = (typeof CLICK_ACTION)[keyof typeof CLICK_ACTION];

/**
 * Error codes of the SHOP API. ⚠️ TAXMIN: the docs page above only names -4 and -9; the full
 * table is the one used by Click's own sample integrations (click-integration-php etc.).
 * Check it with Click's test program (docs.click.uz → Testing) before going live.
 */
export const CLICK_ERROR = {
  success: 0,
  signFailed: -1,
  badAmount: -2,
  actionNotFound: -3,
  alreadyPaid: -4,
  orderNotFound: -5,
  transactionNotFound: -6,
  updateFailed: -7,
  badRequest: -8,
  transactionCancelled: -9,
} as const;
export type ClickErrorCode = (typeof CLICK_ERROR)[keyof typeof CLICK_ERROR];

export const CLICK_ERROR_NOTE: Record<ClickErrorCode, string> = {
  [CLICK_ERROR.success]: 'Success',
  [CLICK_ERROR.signFailed]: 'SIGN CHECK FAILED!',
  [CLICK_ERROR.badAmount]: 'Incorrect parameter amount',
  [CLICK_ERROR.actionNotFound]: 'Action not found',
  [CLICK_ERROR.alreadyPaid]: 'Already paid',
  [CLICK_ERROR.orderNotFound]: 'User does not exist',
  [CLICK_ERROR.transactionNotFound]: 'Transaction does not exist',
  [CLICK_ERROR.updateFailed]: 'Failed to update user',
  [CLICK_ERROR.badRequest]: 'Error in request from click',
  [CLICK_ERROR.transactionCancelled]: 'Transaction cancelled',
};

/** A parsed, shape-checked SHOP API request (values kept as the exact strings Click sent). */
export interface ClickRequest {
  readonly clickTransId: string;
  readonly serviceId: string;
  readonly clickPaydocId: string;
  readonly merchantTransId: string;
  /** Present on Complete only. */
  readonly merchantPrepareId: string | null;
  /** Exactly as sent (it is part of the signature), e.g. "1000" or "1000.00". */
  readonly amount: string;
  readonly action: number;
  /** Click's status of the payment: 0 = ok, < 0 = the payment failed at Click. */
  readonly error: number;
  readonly errorNote: string;
  readonly signTime: string;
  readonly signString: string;
}

const DIGITS = /^\d{1,20}$/;
const INTEGER = /^-?\d{1,10}$/;

/**
 * Reads the form (or, defensively, JSON) body. Returns null when a required field is missing
 * or malformed — the caller answers -8.
 */
export function parseClickRequest(raw: string, contentType: string | null): ClickRequest | null {
  let fields: Record<string, string>;
  if ((contentType ?? '').toLowerCase().includes('application/json')) {
    try {
      const body: unknown = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      fields = {};
      for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
        if (typeof value === 'string' || typeof value === 'number') fields[key] = String(value);
      }
    } catch {
      return null;
    }
  } else {
    fields = Object.fromEntries(new URLSearchParams(raw));
  }

  const get = (name: string) => (fields[name] ?? '').trim();
  const clickTransId = get('click_trans_id');
  const serviceId = get('service_id');
  const clickPaydocId = get('click_paydoc_id');
  const merchantTransId = get('merchant_trans_id');
  const merchantPrepareId = get('merchant_prepare_id');
  const amount = get('amount');
  const action = get('action');
  const error = get('error');
  const signTime = get('sign_time');
  const signString = get('sign_string').toLowerCase();

  if (!DIGITS.test(clickTransId) || !DIGITS.test(serviceId) || !DIGITS.test(clickPaydocId)) {
    return null;
  }
  if (!merchantTransId || merchantTransId.length > 64) return null;
  if (merchantPrepareId && !DIGITS.test(merchantPrepareId)) return null;
  if (!/^\d{1,15}(\.\d{1,2})?$/.test(amount)) return null;
  if (!INTEGER.test(action) || !INTEGER.test(error || '0')) return null;
  if (!signTime || signTime.length > 32 || !/^[0-9a-f]{32}$/.test(signString)) return null;

  return {
    clickTransId,
    serviceId,
    clickPaydocId,
    merchantTransId,
    merchantPrepareId: merchantPrepareId || null,
    amount,
    action: Number(action),
    error: Number(error || '0'),
    errorNote: get('error_note').slice(0, 200),
    signTime,
    signString,
  };
}

/** The md5 Click must have sent for this request. */
export function expectedSignature(req: ClickRequest, secretKey: string): string {
  const parts = [req.clickTransId, req.serviceId, secretKey, req.merchantTransId];
  if (req.action === CLICK_ACTION.complete) parts.push(req.merchantPrepareId ?? '');
  parts.push(req.amount, String(req.action), req.signTime);
  return md5Hex(parts.join(''));
}

export const isValidSignature = (req: ClickRequest, secretKey: string): Promise<boolean> =>
  timingSafeEqualStrings(expectedSignature(req, secretKey), req.signString);

/** "1000", "1000.5", "1000.50" → 100050 tiyin; anything else → null. */
export function clickAmountToTiyin(amount: string): number | null {
  const match = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) return null;
  const tiyin = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(tiyin) ? tiyin : null;
}

/** 100050 tiyin → "1000.50" (the checkout link's `amount`, two decimals). */
export function tiyinToClickAmount(tiyin: number): string {
  if (!Number.isSafeInteger(tiyin) || tiyin <= 0) {
    throw new Error('click: amount must be a positive integer of tiyin');
  }
  return `${Math.floor(tiyin / 100)}.${String(tiyin % 100).padStart(2, '0')}`;
}

/** Click's ids are bigints: echo them as numbers while that is exact, else as the string. */
export const echoId = (id: string): number | string => {
  const n = Number(id);
  return Number.isSafeInteger(n) ? n : id;
};

export interface PrepareResponse {
  click_trans_id: number | string;
  merchant_trans_id: string;
  merchant_prepare_id: number | null;
  error: ClickErrorCode;
  error_note: string;
}

export interface CompleteResponse {
  click_trans_id: number | string;
  merchant_trans_id: string;
  merchant_confirm_id: number | null;
  error: ClickErrorCode;
  error_note: string;
}
