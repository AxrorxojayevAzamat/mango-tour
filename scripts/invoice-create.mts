// npm run invoice:create -- --amount 1000 --name "Test" --description "Sandbox" [--local] [--lang ru]
//
// Creates an invoice (order) in D1 and prints its code, amount and links. It goes through
// `createOrder` — the SAME repository function the Telegram /invoice command uses — so the
// validation, limits, code generation and parameterised SQL exist exactly once.
//
// Database: production D1 by default (wrangler remote binding: CLOUDFLARE_API_TOKEN with
// D1 Edit + CLOUDFLARE_ACCOUNT_ID, or `wrangler login`), or the local dev:functions database
// with --local. Links: SITE_URL, PAYME_MERCHANT_ID and PAYME_CHECKOUT_URL from the shell or
// .env (only those names are read; nothing secret is needed or printed).
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { formatUzs, parseUzsAmount, uzsToTiyin } from '../src/app/core/payments/money';
import { readInvoiceConfig, type InvoiceEnv } from '../functions/lib/orders/config';
import {
  createOrder,
  cryptoRandomBytes,
  type NewOrderError,
  type RandomBytes,
} from '../functions/lib/orders/repository';
import {
  buildPaymeCheckoutUrl,
  payPageUrl,
  readCheckoutConfig,
  type CheckoutEnv,
  type CheckoutLang,
} from '../functions/lib/payme/checkout';
import { formatTashkentTime } from '../functions/lib/telegram';
import { resolvePublicEnv } from './env.mjs';
import { openD1 } from './d1.mjs';

export const USAGE = `Foydalanish:
  npm run invoice:create -- --amount <so‘m> --name "<mijoz>" [--description "<izoh>"] [--local] [--lang uz|ru|en]

  --amount       summa butun so‘mda: 1000, "4 500 000", 4.500.000
  --name         mijoz ismi (majburiy)
  --description  izoh (ixtiyoriy)
  --local        production o‘rniga lokal D1 (npm run dev:functions bazasi)
  --lang         to‘lov sahifasi va Payme tili (standart: uz)

Production D1 uchun: CLOUDFLARE_API_TOKEN (D1 Edit) va CLOUDFLARE_ACCOUNT_ID (yoki wrangler login).`;

export interface InvoiceArgs {
  readonly amountUzs: number;
  readonly name: string;
  readonly description: string;
  readonly local: boolean;
  readonly lang: CheckoutLang;
}

export type ParsedArgs =
  | { readonly kind: 'ok'; readonly args: InvoiceArgs }
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string };

const LANGS: readonly CheckoutLang[] = ['uz', 'ru', 'en'];

export function parseInvoiceArgs(argv: readonly string[]): ParsedArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        amount: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        local: { type: 'boolean', default: false },
        lang: { type: 'string', default: 'uz' },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { kind: 'error', message: (error as Error).message };
  }
  if (values.help) return { kind: 'help' };
  if (values.amount === undefined) return { kind: 'error', message: '--amount kiritilmagan' };
  const amountUzs = parseUzsAmount(values.amount);
  if (amountUzs === null) {
    return { kind: 'error', message: `--amount noto‘g‘ri: "${values.amount}" (butun so‘m kerak)` };
  }
  if (!values.name?.trim()) return { kind: 'error', message: '--name kiritilmagan' };
  const lang = values.lang as CheckoutLang;
  if (!LANGS.includes(lang)) return { kind: 'error', message: '--lang faqat uz, ru yoki en' };
  return {
    kind: 'ok',
    args: {
      amountUzs,
      name: values.name,
      description: values.description ?? '',
      local: values.local ?? false,
      lang,
    },
  };
}

export type CliEnv = InvoiceEnv & CheckoutEnv & { SITE_URL?: string };

export interface CreateInvoiceDeps {
  readonly now: number;
  readonly randomBytes: RandomBytes;
}

export type CreateInvoiceResult =
  | { readonly ok: true; readonly code: string; readonly lines: readonly string[] }
  | { readonly ok: false; readonly message: string };

const so = (tiyin: number) => `${formatUzs(tiyin)} so‘m`;

function errorMessage(error: NewOrderError, min: number, max: number): string {
  switch (error) {
    case 'amount_invalid':
      return 'Summa noto‘g‘ri.';
    case 'amount_too_small':
      return `Summa juda kichik: kamida ${so(min)} (INVOICE_MIN_UZS).`;
    case 'amount_too_large':
      return `Summa juda katta: ko‘pi bilan ${so(max)} (INVOICE_MAX_UZS).`;
    case 'name_required':
      return 'Mijoz ismi bo‘sh.';
    case 'name_too_long':
      return 'Mijoz ismi juda uzun.';
    case 'description_too_long':
      return 'Izoh juda uzun.';
    case 'creator_invalid':
      return 'Yaratuvchi noto‘g‘ri.';
  }
}

/** Creates the invoice through `createOrder` and describes it for the terminal. */
export async function createInvoice(
  db: D1Database,
  args: InvoiceArgs,
  env: CliEnv,
  deps: CreateInvoiceDeps,
): Promise<CreateInvoiceResult> {
  const config = readInvoiceConfig(env);
  const result = await createOrder(
    db,
    {
      amountTiyin: uzsToTiyin(args.amountUzs),
      customerName: args.name,
      description: args.description,
      createdById: 0,
      createdByName: 'CLI',
    },
    { config, now: deps.now, randomBytes: deps.randomBytes },
  );
  if (!result.ok) {
    return { ok: false, message: errorMessage(result.error, config.minTiyin, config.maxTiyin) };
  }

  const { order } = result;
  const { siteUrl } = resolvePublicEnv({ SITE_URL: env.SITE_URL });
  const pageUrl = payPageUrl(siteUrl, args.lang, order.code);
  const lines = [
    `Hisob yaratildi (${args.local ? 'LOKAL D1' : 'PRODUCTION D1'})`,
    `  Kod:           ${order.code}`,
    `  Summa:         ${so(order.amountTiyin)} (${order.amountTiyin} tiyin)`,
    `  Mijoz:         ${order.customerName}`,
    ...(order.description ? [`  Izoh:          ${order.description}`] : []),
    `  Amal qiladi:   ${formatTashkentTime(new Date(order.expiresAt))} gacha (Toshkent)`,
    `  To‘lov sahifasi: ${pageUrl}`,
  ];

  const checkout = readCheckoutConfig(env);
  if (checkout.ok) {
    const url = buildPaymeCheckoutUrl(checkout.config, {
      orderCode: order.code,
      amountTiyin: order.amountTiyin,
      lang: args.lang,
      returnUrl: pageUrl,
    });
    lines.push(`  Payme checkout${checkout.config.isTest ? ' (TEST, sandbox)' : ''}: ${url}`);
  } else {
    const names = [...checkout.missing, ...checkout.invalid.map((n) => `${n} (noto‘g‘ri)`)];
    lines.push(`  Payme checkout: havola yo‘q — ${names.join(', ')} shell yoki .env da berilmagan`);
  }
  for (const warning of config.warnings) lines.push(`  Ogohlantirish: ${warning}`);
  return { ok: true, code: order.code, lines };
}

/** Turns wrangler / D1 failures into a hint the manager can act on. */
export function explainFailure(error: unknown, local: boolean): string {
  const message = String((error as Error)?.message ?? error);
  if (/no such table: orders/i.test(message)) {
    return `Jadval yo‘q: avval ${local ? 'npm run db:migrate:local' : 'npm run db:migrate'} ni bajaring.`;
  }
  if (!local && /auth|token|account|login|10000|403|401/i.test(message)) {
    return (
      `Cloudflare'ga ulanib bo‘lmadi: ${message}\n` +
      'CLOUDFLARE_API_TOKEN (D1 Edit) va CLOUDFLARE_ACCOUNT_ID ni tekshiring yoki `npx wrangler login`.'
    );
  }
  return message;
}

async function main(): Promise<number> {
  const parsed = parseInvoiceArgs(process.argv.slice(2));
  if (parsed.kind === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (parsed.kind === 'error') {
    console.error(`${parsed.message}\n\n${USAGE}`);
    return 2;
  }
  const { args } = parsed;
  let dispose: (() => Promise<void>) | undefined;
  try {
    const connection = await openD1({ remote: !args.local });
    dispose = connection.dispose;
    const result = await createInvoice(connection.db as D1Database, args, process.env as CliEnv, {
      now: Date.now(),
      randomBytes: cryptoRandomBytes,
    });
    if (!result.ok) {
      console.error(result.message);
      return 1;
    }
    console.log(result.lines.join('\n'));
    return 0;
  } catch (error) {
    console.error(explainFailure(error, args.local));
    return 1;
  } finally {
    await dispose?.();
  }
}

// Run only as a script (`node --import tsx scripts/invoice-create.mts`), not when tests import it.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main().then((code) => (process.exitCode = code));
}
