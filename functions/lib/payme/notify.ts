// Messages to the managers' Telegram group about Payme payments (Uzbek, HTML, values escaped).
import { formatUzs } from '../../../src/app/core/payments/money';
import type { Order } from '../orders/repository';
import { escapeHtml } from '../telegram';

const amount = (order: Order) => `${formatUzs(order.amountTiyin)} so‘m`;

/** "✅ Hisob №ABCD2345 to‘landi — 4 500 000 so‘m, Aliyev, Payme orqali" */
export function formatPaidMessage(order: Order): string {
  return (
    `✅ Hisob №<b>${escapeHtml(order.code)}</b> to‘landi — ${amount(order)}, ` +
    `${escapeHtml(order.customerName)}, Payme orqali`
  );
}

/** Refund: the performed Payme payment was cancelled, the invoice is now cancelled. */
export function formatRefundMessage(order: Order, reason: number | null): string {
  return [
    `⚠️ Hisob №<b>${escapeHtml(order.code)}</b>: Payme to‘lovi bekor qilindi (pul qaytarildi) — ` +
      `${amount(order)}, ${escapeHtml(order.customerName)}.`,
    `Hisob holati: bekor qilingan.${reason === null ? '' : ` Payme sabab kodi: ${reason}.`}`,
  ].join('\n');
}
