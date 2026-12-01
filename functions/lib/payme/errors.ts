// Error codes from the Payme docs (Общие ошибки + Ошибки в ответах сервера мерчанта).
// `message` is shown to the payer by Payme, so it is localized (uz / ru / en).
// Account errors (-31050 … -31099) must carry `data` = the account sub-field name.
import { PAYME_ACCOUNT_FIELD, type Localized, type RpcError } from './protocol';

export const PAYME_ERROR = {
  // ---- general (JSON-RPC level)
  notPost: -32300,
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  insufficientPrivilege: -32504,
  system: -32400,
  // ---- merchant
  invalidAmount: -31001,
  transactionNotFound: -31003,
  cannotPerform: -31008,
  // ---- account ("order_id"): our own sub-range of -31050 … -31099
  orderNotFound: -31050,
  orderPaid: -31051,
  orderCancelled: -31052,
  orderExpired: -31053,
  orderPaymentInProgress: -31054,
} as const;
export type PaymeErrorCode = (typeof PAYME_ERROR)[keyof typeof PAYME_ERROR];

const MESSAGES: Record<PaymeErrorCode, Localized> = {
  [PAYME_ERROR.notPost]: {
    uz: 'Faqat POST so‘rov qabul qilinadi',
    ru: 'Допускается только метод POST',
    en: 'Only POST requests are accepted',
  },
  [PAYME_ERROR.parse]: {
    uz: 'JSON so‘rovni o‘qib bo‘lmadi',
    ru: 'Ошибка разбора JSON',
    en: 'JSON parse error',
  },
  [PAYME_ERROR.invalidRequest]: {
    uz: 'So‘rov maydonlari noto‘g‘ri',
    ru: 'Неверные поля запроса',
    en: 'Invalid request fields',
  },
  [PAYME_ERROR.methodNotFound]: {
    uz: 'Metod topilmadi',
    ru: 'Метод не найден',
    en: 'Method not found',
  },
  [PAYME_ERROR.insufficientPrivilege]: {
    uz: 'Metodni bajarish uchun huquq yetarli emas',
    ru: 'Недостаточно привилегий для выполнения метода',
    en: 'Insufficient privileges to perform the method',
  },
  [PAYME_ERROR.system]: {
    uz: 'Tizim xatosi',
    ru: 'Системная ошибка',
    en: 'System error',
  },
  [PAYME_ERROR.invalidAmount]: {
    uz: 'Noto‘g‘ri summa',
    ru: 'Неверная сумма',
    en: 'Invalid amount',
  },
  [PAYME_ERROR.transactionNotFound]: {
    uz: 'Tranzaksiya topilmadi',
    ru: 'Транзакция не найдена',
    en: 'Transaction not found',
  },
  [PAYME_ERROR.cannotPerform]: {
    uz: 'Amalni bajarib bo‘lmaydi',
    ru: 'Невозможно выполнить операцию',
    en: 'Unable to perform the operation',
  },
  [PAYME_ERROR.orderNotFound]: {
    uz: 'Hisob raqami topilmadi',
    ru: 'Номер счёта не найден',
    en: 'Invoice number not found',
  },
  [PAYME_ERROR.orderPaid]: {
    uz: 'Bu hisob allaqachon to‘langan',
    ru: 'Этот счёт уже оплачен',
    en: 'This invoice has already been paid',
  },
  [PAYME_ERROR.orderCancelled]: {
    uz: 'Bu hisob bekor qilingan',
    ru: 'Этот счёт отменён',
    en: 'This invoice has been cancelled',
  },
  [PAYME_ERROR.orderExpired]: {
    uz: 'Bu hisobning amal qilish muddati tugagan',
    ru: 'Срок действия этого счёта истёк',
    en: 'This invoice has expired',
  },
  [PAYME_ERROR.orderPaymentInProgress]: {
    uz: 'Bu hisob bo‘yicha boshqa to‘lov amalga oshirilmoqda',
    ru: 'По этому счёту уже проводится другой платёж',
    en: 'Another payment for this invoice is in progress',
  },
};

const ACCOUNT_ERRORS: ReadonlySet<number> = new Set([
  PAYME_ERROR.orderNotFound,
  PAYME_ERROR.orderPaid,
  PAYME_ERROR.orderCancelled,
  PAYME_ERROR.orderExpired,
  PAYME_ERROR.orderPaymentInProgress,
]);

/** Thrown inside method handlers; turned into an RPC error response by the dispatcher. */
export class PaymeError extends Error {
  constructor(
    readonly code: PaymeErrorCode,
    readonly data?: string,
  ) {
    super(`payme error ${code}`);
  }
}

export function rpcError(code: PaymeErrorCode, data?: string): RpcError {
  const withData = data ?? (ACCOUNT_ERRORS.has(code) ? PAYME_ACCOUNT_FIELD : undefined);
  return withData === undefined
    ? { code, message: MESSAGES[code] }
    : { code, message: MESSAGES[code], data: withData };
}
