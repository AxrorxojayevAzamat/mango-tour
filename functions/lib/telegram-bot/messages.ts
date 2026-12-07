// Texts the bot sends to the managers' group (Uzbek, Telegram HTML). EVERY value that came from
// a user — customer name, comment, manager name, a typed code — goes through escapeHtml.
import { formatUzs } from '../../../src/app/core/payments/money';
import type { CancelOrderResult, NewOrderError, Order } from '../orders/repository';
import type { InvoiceConfig } from '../orders/config';
import { escapeHtml, formatTashkentTime } from '../telegram';
import type { InvoiceParseError } from './commands';

const DAY_MS = 24 * 60 * 60 * 1000;
const so = (tiyin: number) => `${formatUzs(tiyin)} so‘m`;
const until = (ms: number) => `${formatTashkentTime(new Date(ms))} gacha`;
const ttlText = (config: InvoiceConfig) => {
  const days = config.ttlMs / DAY_MS;
  return Number.isInteger(days) ? `${days} kun` : `${Math.round(config.ttlMs / 3_600_000)} soat`;
};

export const USAGE =
  'Format: <code>/invoice &lt;summa so‘mda&gt; &lt;mijoz ismi&gt; [izoh]</code>\n' +
  'Misol: <code>/invoice 4 500 000 Aliyev Samarqand-Buxoro, 2 kishi</code>\n' +
  'Ism bir necha so‘zdan iborat bo‘lsa, qo‘shtirnoqqa oling: ' +
  '<code>/invoice 4500000 "Aliyev Vali" Buxoro</code>';

export function helpMessage(config: InvoiceConfig, botUsername?: string): string {
  const at = botUsername ? `@${escapeHtml(botUsername)}` : '';
  return [
    '🥭 <b>Hisob-faktura bot — buyruqlar</b>',
    '',
    `<b>/invoice${at}</b> — yangi hisob. Bot ko‘rinishni ko‘rsatadi; hisob faqat siz «✅ Yaratish» ni bosganingizdan keyin yaratiladi.`,
    USAGE,
    '',
    `<b>/invoices${at}</b> — oxirgi to‘lanmagan hisoblar.`,
    `<b>/cancel${at} &lt;kod&gt;</b> — to‘lanmagan hisobni bekor qilish.`,
    `<b>/help${at}</b> — shu yordam.`,
    '',
    `Summa: ${so(config.minTiyin)} – ${so(config.maxTiyin)}. Hisob ${ttlText(config)} amal qiladi.`,
    config.adminIds
      ? 'Hisob yaratish va bekor qilish: faqat ruxsat berilgan menejerlar (INVOICE_ADMIN_IDS).'
      : 'Hisob yaratish va bekor qilish: guruhning istalgan a’zosi.',
    ...(botUsername
      ? [
          '',
          `Bot javob bermasa, buyruqni <code>/invoice@${escapeHtml(botUsername)}</code> ko‘rinishida yozing.`,
        ]
      : []),
  ].join('\n');
}

export function parseErrorMessage(error: InvoiceParseError): string {
  const head = {
    usage: '❗ Summa va mijoz ismi yozilmagan.',
    amount: '❗ Summa noto‘g‘ri: butun so‘mda yozing (masalan 4500000 yoki 4 500 000).',
    name: '❗ Mijoz ismi yozilmagan.',
  }[error];
  return `${head}\n${USAGE}`;
}

export function orderErrorMessage(error: NewOrderError, config: InvoiceConfig): string {
  switch (error) {
    case 'amount_invalid':
      return '❗ Summa noto‘g‘ri.';
    case 'amount_too_small':
      return `❗ Summa juda kichik: kamida ${so(config.minTiyin)}.`;
    case 'amount_too_large':
      return `❗ Summa juda katta: ko‘pi bilan ${so(config.maxTiyin)}.`;
    case 'name_required':
      return '❗ Mijoz ismi yozilmagan.';
    case 'name_too_long':
      return '❗ Mijoz ismi juda uzun.';
    case 'description_too_long':
      return '❗ Izoh juda uzun.';
    case 'creator_invalid':
      return '❗ Menejerni aniqlab bo‘lmadi.';
  }
}

export const NOT_ALLOWED =
  '⛔ Sizda hisob yaratish yoki bekor qilish huquqi yo‘q (INVOICE_ADMIN_IDS).';

export interface PreviewData {
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description: string;
  readonly initiatorName: string;
}

function summary(data: { amountTiyin: number; customerName: string; description: string }) {
  return [
    `💰 Summa: <b>${so(data.amountTiyin)}</b>`,
    `👤 Mijoz: ${escapeHtml(data.customerName)}`,
    ...(data.description ? [`💬 Izoh: ${escapeHtml(data.description)}`] : []),
  ];
}

export function previewMessage(data: PreviewData, config: InvoiceConfig): string {
  return [
    '🧾 <b>Yangi hisob — tekshiring</b>',
    '',
    ...summary(data),
    `⏳ Amal qilish muddati: ${ttlText(config)}`,
    '',
    `Tasdiqlaydi: <b>${escapeHtml(data.initiatorName)}</b> (tugmalar bir marta ishlaydi).`,
  ].join('\n');
}

export function previewKeyboard(draftId: string) {
  return {
    inline_keyboard: [
      [
        { text: '✅ Yaratish', callback_data: `inv:y:${draftId}` },
        { text: '❌ Bekor qilish', callback_data: `inv:n:${draftId}` },
      ],
    ],
  };
}

export function createdMessage(order: Order, payUrl: string, initiatorName: string): string {
  return [
    `✅ <b>Hisob №${escapeHtml(order.code)} yaratildi</b>`,
    '',
    ...summary(order),
    `⏳ ${until(order.expiresAt)} (Toshkent)`,
    '',
    `🔗 To‘lov havolasi: ${escapeHtml(payUrl)}`,
    '',
    `Yaratdi: ${escapeHtml(initiatorName)}`,
  ].join('\n');
}

export function rejectedMessage(data: PreviewData): string {
  return [
    '❌ <b>Bekor qilindi — hisob yaratilmadi</b>',
    '',
    ...summary(data),
    '',
    `Bekor qildi: ${escapeHtml(data.initiatorName)}`,
  ].join('\n');
}

export function failedMessage(data: PreviewData, reason: string): string {
  return [
    '⚠️ <b>Hisob yaratilmadi</b>',
    '',
    ...summary(data),
    '',
    reason,
    'Qaytadan /invoice yuboring.',
  ].join('\n');
}

export const CALLBACK_ANSWERS = {
  created: 'Hisob yaratildi',
  rejected: 'Bekor qilindi',
  failed: 'Hisob yaratilmadi',
  notInitiator: 'Bu tugmalar faqat hisobni boshlagan menejer uchun.',
  alreadyDecided: 'Bu hisob bo‘yicha qaror allaqachon qabul qilingan.',
  stale: 'Ko‘rinish eskirgan. Qaytadan /invoice yuboring.',
  notFound: 'Ko‘rinish topilmadi. Qaytadan /invoice yuboring.',
  notAllowed: 'Sizda hisob yaratish huquqi yo‘q.',
} as const;

export function invoicesMessage(
  orders: readonly Order[],
  payUrl: (code: string) => string,
): string {
  if (!orders.length) return '📋 To‘lanmagan hisob yo‘q.';
  const lines = ['📋 <b>To‘lanmagan hisoblar</b> (yangilari yuqorida):', ''];
  for (const order of orders) {
    const busy = order.paymentLock ? ' · ⏳ to‘lov jarayonda' : '';
    lines.push(
      `• <b>${escapeHtml(order.code)}</b> — ${so(order.amountTiyin)}, ${escapeHtml(order.customerName)}` +
        ` · ${until(order.expiresAt)}${busy}`,
      `  ${escapeHtml(payUrl(order.code))}`,
    );
  }
  return lines.join('\n');
}

export const CANCEL_USAGE =
  '❗ Kodni yozing: <code>/cancel &lt;kod&gt;</code>, masalan <code>/cancel ABCD2345</code>.';

export function cancelMessage(result: CancelOrderResult, typedCode: string): string {
  if (result.ok) {
    const { order } = result;
    return (
      `🚫 <b>Hisob №${escapeHtml(order.code)} bekor qilindi</b> — ` +
      `${so(order.amountTiyin)}, ${escapeHtml(order.customerName)}.`
    );
  }
  const code = `<b>${escapeHtml(typedCode)}</b>`;
  switch (result.reason) {
    case 'not_found':
      return `❗ Hisob topilmadi: ${code}.`;
    case 'paid':
      return `❗ Hisob ${code} allaqachon to‘langan — bekor qilib bo‘lmaydi. Pulni qaytarish Payme yoki Click kabineti orqali.`;
    case 'cancelled':
      return `ℹ️ Hisob ${code} allaqachon bekor qilingan.`;
    case 'expired':
      return `ℹ️ Hisob ${code} muddati o‘tgan — u baribir to‘lanmaydi.`;
    case 'payment_in_progress':
      return `⏳ Hisob ${code} bo‘yicha hozir to‘lov jarayonda — bir ozdan keyin qayta urinib ko‘ring.`;
  }
}

export const INTERNAL_ERROR = '⚠️ Ichki xatolik. Bir ozdan keyin qayta urinib ko‘ring.';
