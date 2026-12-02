// npm run telegram:webhook [-- --info | --delete] [--drop-pending]
//
// Points the bot's webhook at {SITE_URL}/api/telegram with secret_token = TELEGRAM_WEBHOOK_SECRET
// (https://core.telegram.org/bots/api#setwebhook), then shows what Telegram reports.
// Reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and SITE_URL from the shell or .env — the
// same values you put into Cloudflare Pages. The token and the secret are never printed.
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { siteUrlFrom } from '../functions/lib/site-url';
import { telegramClient } from '../functions/lib/telegram-bot/api';

export const ALLOWED_UPDATES = ['message', 'callback_query'] as const;
/** setWebhook secret_token: 1–256 characters, only A–Z, a–z, 0–9, _ and -. */
export const SECRET_TOKEN = /^[A-Za-z0-9_-]{1,256}$/;

export interface WebhookEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  SITE_URL?: string;
  TELEGRAM_API_BASE?: string;
}

interface BotInfo {
  username?: string;
  can_read_all_group_messages?: boolean;
}
interface WebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
}

export async function runTelegramWebhook(
  argv: readonly string[],
  env: WebhookEnv,
  fetchImpl: typeof fetch,
): Promise<{ code: number; lines: string[] }> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        info: { type: 'boolean', default: false },
        delete: { type: 'boolean', default: false },
        'drop-pending': { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (error) {
    return { code: 2, lines: [(error as Error).message] };
  }

  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const missing = [
    !token && 'TELEGRAM_BOT_TOKEN',
    !values.info && !values.delete && !secret && 'TELEGRAM_WEBHOOK_SECRET',
  ].filter(Boolean);
  if (missing.length) {
    return {
      code: 2,
      lines: [
        `${missing.join(' va ')} berilmagan (shell yoki .env).`,
        "Bu qiymatlar Cloudflare Pages'dagilar bilan bir xil bo‘lishi kerak.",
      ],
    };
  }
  if (secret && !SECRET_TOKEN.test(secret)) {
    return {
      code: 2,
      lines: [
        'TELEGRAM_WEBHOOK_SECRET faqat A–Z, a–z, 0–9, _ va - dan iborat, 1–256 belgi bo‘lishi kerak.',
      ],
    };
  }

  const tg = telegramClient({ token: token!, fetch: fetchImpl, apiBase: env.TELEGRAM_API_BASE });
  const lines: string[] = [];

  const me = await tg.call<BotInfo>('getMe', {});
  if (!me.ok) return { code: 1, lines: [`getMe xatosi: ${me.description} (token to‘g‘rimi?)`] };
  const username = me.result.username ?? '';
  lines.push(`Bot: @${username}`);

  if (values.delete) {
    const res = await tg.call('deleteWebhook', { drop_pending_updates: values['drop-pending'] });
    if (!res.ok) return { code: 1, lines: [...lines, `deleteWebhook xatosi: ${res.description}`] };
    lines.push('Webhook o‘chirildi.');
  } else if (!values.info) {
    const url = `${siteUrlFrom(env)}/api/telegram`;
    const res = await tg.call('setWebhook', {
      url,
      secret_token: secret,
      allowed_updates: ALLOWED_UPDATES,
      drop_pending_updates: values['drop-pending'],
    });
    if (!res.ok) return { code: 1, lines: [...lines, `setWebhook xatosi: ${res.description}`] };
    lines.push(`Webhook o‘rnatildi: ${url}`);
  }

  const info = await tg.call<WebhookInfo>('getWebhookInfo', {});
  if (info.ok) {
    const w = info.result;
    lines.push(`Telegram ko‘rgan URL: ${w.url || '(yo‘q)'}`);
    lines.push(`Kutilayotgan yangilanishlar: ${w.pending_update_count}`);
    if (w.last_error_message) {
      const when = w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : '?';
      lines.push(`Oxirgi xato (${when}): ${w.last_error_message}`);
    }
  } else {
    lines.push(`getWebhookInfo xatosi: ${info.description}`);
  }

  lines.push(
    '',
    `Pages → Variables: TELEGRAM_BOT_USERNAME = ${username} (boshqa botlarga yozilgan /help@… e’tiborsiz qoladi).`,
    me.result.can_read_all_group_messages
      ? 'Privacy mode: o‘chirilgan (bot guruhdagi hamma xabarni ko‘radi).'
      : `Privacy mode: yoqilgan. Bot oddiy /invoice ni har doim ko‘rmasligi mumkin — /invoice@${username} yozing yoki botni guruh admini qiling.`,
  );
  return { code: 0, lines };
}

async function main(): Promise<number> {
  const { code, lines } = await runTelegramWebhook(
    process.argv.slice(2),
    process.env as WebhookEnv,
    fetch,
  );
  (code === 0 ? console.log : console.error)(lines.join('\n'));
  return code;
}

// Run only as a script (`node --import tsx scripts/telegram-webhook.mts`), not from tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main().then((code) => (process.exitCode = code));
}
