// Order lifecycle shared by the server (D1) and the pay page. Provider-agnostic.
//
//   pending ──(payment performed)──▶ paid ──(refund: CancelTransaction after perform)──▶ cancelled
//      │                                     (paid_at / paid_via are kept for the record)
//      ├──(/cancel by a manager, no payment in flight)──▶ cancelled
//      └──(expires_at passed, no payment in flight)────▶ expired

export const ORDER_STATUSES = ['pending', 'paid', 'cancelled', 'expired'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_PROVIDERS = ['payme', 'click'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** What GET /api/orders/<code> exposes publicly: code, description, amount, status — nothing else. */
export interface OrderPublicView {
  readonly code: string;
  readonly description: string;
  readonly amountTiyin: number;
  readonly status: OrderStatus;
}
