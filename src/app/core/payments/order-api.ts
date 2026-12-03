// HTTP contract between the pay page and the Pages Functions under /api/orders.
// Framework-free: imported by the Angular pay page AND by functions/lib/orders/handle-orders.ts.
//
//   GET  /api/orders/<code>                  → OrderApiResponse
//   POST /api/orders/<code>/checkout/payme   → CheckoutApiResponse   (body: CheckoutRequest)
//
// The amount NEVER travels from the browser: the checkout link is built on the server from the
// amount stored in D1.
import type { OrderPublicView, PaymentProvider } from './order-status';

export const ORDERS_ENDPOINT = '/api/orders';

export const orderUrl = (code: string): string => `${ORDERS_ENDPOINT}/${encodeURIComponent(code)}`;

export const checkoutUrl = (code: string, provider: PaymentProvider): string =>
  `${orderUrl(code)}/checkout/${provider}`;

export type OrderApiError =
  'method_not_allowed' | 'not_found' | 'rate_limited' | 'not_configured' | 'server_error';

export type OrderApiResponse =
  | { readonly ok: true; readonly order: OrderPublicView }
  | { readonly ok: false; readonly error: OrderApiError };

/** Page language → Payme checkout language (`l=`) and the return URL's language. */
export interface CheckoutRequest {
  readonly lang: 'uz' | 'en' | 'ru';
}

export type CheckoutApiError =
  | OrderApiError
  | 'forbidden_origin'
  | 'bad_request'
  /** Paid, cancelled or expired — `status` tells which (the page re-renders that state). */
  | 'not_payable'
  /** A payment for this invoice is already in flight at the provider. */
  | 'payment_in_progress';

export type CheckoutApiResponse =
  | { readonly ok: true; readonly url: string }
  | {
      readonly ok: false;
      readonly error: CheckoutApiError;
      readonly status?: OrderPublicView['status'];
    };
