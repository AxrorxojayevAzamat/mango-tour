// Payme Business Merchant API — protocol constants and wire types.
// Source: https://developer.help.paycom.uz (Протокол Merchant API, Методы Merchant API,
// Типы данных, Ошибки). JSON-RPC 2.0 over HTTPS POST, answers are always HTTP 200.

/** The one `account` sub-field of our cash desk (agreed with Payme): {"order_id": "<code>"}. */
export const PAYME_ACCOUNT_FIELD = 'order_id';

/** A created (state 1) transaction is cancelled by timeout 12 h after Payme created it. */
export const PAYME_TIMEOUT_MS = 43_200_000;

/** Login Payme sends in Basic Auth (Payme technical support confirms it; overridable). */
export const PAYME_DEFAULT_LOGIN = 'Paycom';

/** Transaction states (Типы данных → Состояния транзакции). */
export const TX_STATE = {
  created: 1,
  performed: 2,
  cancelled: -1,
  cancelledAfterPerform: -2,
} as const;
export type TxState = (typeof TX_STATE)[keyof typeof TX_STATE];

/** Cancel reasons (Типы данных → Причина отмены транзакции). */
export const CANCEL_REASONS = [1, 2, 3, 4, 5, 10] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
export const REASON_TIMEOUT: CancelReason = 4;

export const PAYME_METHODS = [
  'CheckPerformTransaction',
  'CreateTransaction',
  'PerformTransaction',
  'CancelTransaction',
  'CheckTransaction',
  'GetStatement',
] as const;
export type PaymeMethod = (typeof PAYME_METHODS)[number];

export type Localized = { readonly uz: string; readonly ru: string; readonly en: string };

export interface RpcError {
  readonly code: number;
  readonly message: Localized;
  readonly data?: string;
}

export type RpcId = number | string | null;

export type RpcResponse =
  | { readonly result: Record<string, unknown>; readonly id: RpcId }
  | { readonly error: RpcError; readonly id: RpcId };
