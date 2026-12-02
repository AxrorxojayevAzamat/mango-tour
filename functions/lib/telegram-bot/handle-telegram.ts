// POST /api/telegram — the managers' bot (Telegram webhook).
//
// 1. Transport: POST only; X-Telegram-Bot-Api-Secret-Token must equal TELEGRAM_WEBHOOK_SECRET
//    (timing-safe). Wrong secret → 401, and the caller's IP is counted in KV (repeat offenders
//    are refused without even comparing). Telegram never fails this check, so it is never limited.
// 2. A genuine update is answered 200 at once; the work runs in waitUntil, so a slow D1 or
//    Telegram call never makes Telegram retry. Internal errors are logged, never returned.
// 3. Only messages / buttons from TELEGRAM_CHAT_ID count. Commands: /invoice (preview with
//    ✅/❌, only the initiator, only once), /invoices, /cancel <code>, /help — also as
//    /command@botname (privacy mode).
import { readInvoiceConfig, type InvoiceConfig, type InvoiceEnv } from '../orders/config';
import {
  cancelPendingOrder,
  createOrder,
  cryptoRandomBytes,
  listPendingOrders,
  prepareNewOrder,
  type RandomBytes,
} from '../orders/repository';
import { uzsToTiyin } from '../../../src/app/core/payments/money';
import { payPageUrl } from '../payme/checkout';
import { isRateLimited, recordRateLimitHit, type RateLimitRule } from '../rate-limit';
import { siteUrlFrom, type SiteEnv } from '../site-url';
import { timingSafeEqualStrings } from '../timing-safe';
import type { Fetch, TelegramEnv } from '../env';
import { telegramClient, type TelegramClient } from './api';
import { parseCommand, parseInvoiceArgs } from './commands';
import { claimDraft, DRAFT_ID, insertDraft, newDraftId, settleDraft } from './drafts';
import {
  CALLBACK_ANSWERS,
  CANCEL_USAGE,
  INTERNAL_ERROR,
  NOT_ALLOWED,
  cancelMessage,
  createdMessage,
  failedMessage,
  helpMessage,
  invoicesMessage,
  orderErrorMessage,
  parseErrorMessage,
  previewKeyboard,
  previewMessage,
  rejectedMessage,
} from './messages';

export type TelegramFunctionEnv = TelegramEnv &
  InvoiceEnv &
  SiteEnv & {
    /** Secret set with setWebhook (secret_token); 1–256 of A–Z a–z 0–9 _ - */
    TELEGRAM_WEBHOOK_SECRET?: string;
    /** The bot's @username without "@"; then /help@OtherBot is ignored. Optional. */
    TELEGRAM_BOT_USERNAME?: string;
    DB?: D1Database;
    LEAD_RATE_LIMIT?: KVNamespace;
  };

export interface TelegramDeps {
  fetch: Fetch;
  now: () => number;
  log: (line: string) => void;
  waitUntil: (promise: Promise<unknown>) => void;
  randomBytes?: RandomBytes;
}

export const TELEGRAM_SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';
export const MAX_UPDATE_BYTES = 256 * 1024;
/** Wrong secrets: 20 per IP per 10 minutes, then that IP is refused for the rest of the window. */
export const TELEGRAM_AUTH_RATE_LIMIT: RateLimitRule = {
  prefix: 'tg-auth',
  max: 20,
  windowSeconds: 600,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export async function handleTelegram(
  request: Request,
  env: TelegramFunctionEnv,
  deps: TelegramDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ ok: false }, 405);
  }

  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret) {
    deps.log('telegram not_configured: TELEGRAM_WEBHOOK_SECRET is missing, update ignored');
    return json({ ok: true });
  }

  const ip = request.headers.get('cf-connecting-ip');
  const kv = env.LEAD_RATE_LIMIT;
  const softKv = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await work();
    } catch {
      return fallback; // KV trouble never blocks Telegram
    }
  };
  if (kv && ip && (await softKv(() => isRateLimited(kv, ip, TELEGRAM_AUTH_RATE_LIMIT), false))) {
    deps.log('telegram auth_rate_limited');
    return json({ ok: false }, 401);
  }
  const given = request.headers.get(TELEGRAM_SECRET_HEADER) ?? '';
  if (!(await timingSafeEqualStrings(given, secret))) {
    if (kv && ip)
      await softKv(() => recordRateLimitHit(kv, ip, TELEGRAM_AUTH_RATE_LIMIT), undefined);
    deps.log('telegram bad_secret');
    return json({ ok: false }, 401);
  }

  const declared = Number(request.headers.get('content-length') ?? 0);
  const raw = declared > MAX_UPDATE_BYTES ? null : await request.text().catch(() => null);
  let update: TgUpdate | null = null;
  if (raw !== null && raw.length <= MAX_UPDATE_BYTES) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') update = parsed as TgUpdate;
    } catch {
      /* logged below */
    }
  }
  if (!update) {
    deps.log('telegram bad_update');
    return json({ ok: true });
  }

  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId || !env.DB) {
    const missing = [
      !token && 'TELEGRAM_BOT_TOKEN',
      !chatId && 'TELEGRAM_CHAT_ID',
      !env.DB && 'DB binding',
    ].filter(Boolean);
    deps.log(`telegram not_configured: ${missing.join(', ')} missing, update ignored`);
    return json({ ok: true });
  }

  const bot: BotContext = {
    db: env.DB,
    tg: telegramClient({ token, fetch: deps.fetch, apiBase: env.TELEGRAM_API_BASE }),
    chatId,
    botUsername: env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '') || undefined,
    config: readInvoiceConfig(env),
    siteUrl: siteUrlFrom(env),
    now: deps.now,
    log: deps.log,
    randomBytes: deps.randomBytes ?? cryptoRandomBytes,
  };
  deps.waitUntil(
    processUpdate(update, bot).catch((error: unknown) =>
      deps.log(`telegram internal_error: ${String((error as Error)?.message ?? error)}`),
    ),
  );
  return json({ ok: true });
}

// ------------------------------------------------------------------ updates

/** The parts of a Telegram Update we read (https://core.telegram.org/bots/api#update). */
export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}
export interface TgMessage {
  message_id: number;
  chat: { id: number; type?: string };
  from?: TgUser;
  text?: string;
}
export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}
export interface TgUpdate {
  update_id?: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export interface BotContext {
  db: D1Database;
  tg: TelegramClient;
  chatId: string;
  botUsername?: string;
  config: InvoiceConfig;
  siteUrl: string;
  now: () => number;
  log: (line: string) => void;
  randomBytes: RandomBytes;
}

const displayName = (user: TgUser): string =>
  [user.first_name, user.last_name].filter(Boolean).join(' ').trim() ||
  (user.username ? `@${user.username}` : `id ${user.id}`);

const mayManage = (config: InvoiceConfig, userId: number) =>
  config.adminIds === null || config.adminIds.has(userId);

export async function processUpdate(update: TgUpdate, bot: BotContext): Promise<void> {
  if (update.callback_query) return handleCallback(update.callback_query, bot);
  const message = update.message;
  if (!message?.text || !message.from || message.from.is_bot) return;
  if (String(message.chat.id) !== bot.chatId) return; // other chats: silently ignored

  const parsed = parseCommand(message.text, bot.botUsername);
  if (!parsed) return;
  const from = message.from;
  const log = (outcome: string) =>
    bot.log(`telegram /${parsed.command} user=${from.id} -> ${outcome}`);

  const reply = async (text: string, extra: Record<string, unknown> = {}) => {
    const sent = await bot.tg.call<TgMessage>('sendMessage', {
      chat_id: message.chat.id,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      ...extra,
    });
    if (!sent.ok) bot.log(`telegram api_error sendMessage: ${sent.description}`);
    return sent.ok;
  };

  switch (parsed.command) {
    case 'help':
      await reply(helpMessage(bot.config, bot.botUsername));
      return log('help');

    case 'invoices': {
      const orders = await listPendingOrders(bot.db, bot.now());
      await reply(invoicesMessage(orders, (code) => payPageUrl(bot.siteUrl, 'uz', code)));
      return log(`listed ${orders.length}`);
    }

    case 'cancel': {
      if (!mayManage(bot.config, from.id)) {
        await reply(NOT_ALLOWED);
        return log('not_allowed');
      }
      const typed = parsed.args.split(/\s+/, 1)[0] ?? '';
      if (!typed) {
        await reply(CANCEL_USAGE);
        return log('usage');
      }
      const result = await cancelPendingOrder(bot.db, typed, bot.now());
      await reply(cancelMessage(result, typed.slice(0, 32)));
      return log(result.ok ? `cancelled ${result.order.code}` : result.reason);
    }

    case 'invoice': {
      if (!mayManage(bot.config, from.id)) {
        await reply(NOT_ALLOWED);
        return log('not_allowed');
      }
      const request = parseInvoiceArgs(parsed.args);
      if (!request.ok) {
        await reply(parseErrorMessage(request.error));
        return log(`parse_error ${request.error}`);
      }
      const now = bot.now();
      const initiatorName = displayName(from);
      // Same validation as the final createOrder, so the preview never promises the impossible.
      const checked = prepareNewOrder(
        {
          amountTiyin: uzsToTiyin(request.value.amountUzs),
          customerName: request.value.customerName,
          description: request.value.description,
          createdById: from.id,
          createdByName: initiatorName,
        },
        { config: bot.config, now, randomBytes: bot.randomBytes },
      );
      if (!checked.ok) {
        await reply(orderErrorMessage(checked.error, bot.config));
        return log(`invalid ${checked.error}`);
      }
      const draft = {
        id: newDraftId(bot.randomBytes),
        chatId: bot.chatId,
        initiatorId: from.id,
        initiatorName: checked.record.createdByName,
        amountTiyin: checked.record.amountTiyin,
        customerName: checked.record.customerName,
        description: checked.record.description,
      };
      await insertDraft(bot.db, draft, now);
      await reply(previewMessage(draft, bot.config), { reply_markup: previewKeyboard(draft.id) });
      return log('preview');
    }
  }
}

const CALLBACK = /^inv:([yn]):(.+)$/;

async function handleCallback(query: TgCallbackQuery, bot: BotContext): Promise<void> {
  const answer = async (text: string, alert = false) => {
    const res = await bot.tg.call('answerCallbackQuery', {
      callback_query_id: query.id,
      text,
      show_alert: alert,
    });
    if (!res.ok) bot.log(`telegram api_error answerCallbackQuery: ${res.description}`);
  };
  const message = query.message;
  const match = CALLBACK.exec(query.data ?? '');
  if (!match || !message || String(message.chat.id) !== bot.chatId || !DRAFT_ID.test(match[2])) {
    return answer(CALLBACK_ANSWERS.notFound);
  }
  const [, choice, draftId] = match;
  const log = (outcome: string) =>
    bot.log(
      `telegram button ${choice === 'y' ? 'create' : 'reject'} user=${query.from.id} -> ${outcome}`,
    );

  const edit = async (text: string) => {
    const res = await bot.tg.call('editMessageText', {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [] },
    });
    if (!res.ok) bot.log(`telegram api_error editMessageText: ${res.description}`);
  };

  if (choice === 'y' && !mayManage(bot.config, query.from.id)) {
    await answer(CALLBACK_ANSWERS.notAllowed, true);
    return log('not_allowed');
  }

  const now = bot.now();
  const claim = await claimDraft(
    bot.db,
    draftId,
    query.from.id,
    choice === 'y' ? 'confirmed' : 'rejected',
    now,
  );
  if (!claim.ok) {
    const text = {
      not_found: CALLBACK_ANSWERS.notFound,
      not_initiator: CALLBACK_ANSWERS.notInitiator,
      already_decided: CALLBACK_ANSWERS.alreadyDecided,
      stale: CALLBACK_ANSWERS.stale,
    }[claim.reason];
    await answer(text, claim.reason === 'not_initiator');
    return log(claim.reason);
  }

  const { draft } = claim;
  if (choice === 'n') {
    await edit(rejectedMessage(draft));
    await answer(CALLBACK_ANSWERS.rejected);
    return log('rejected');
  }

  try {
    // The same function `npm run invoice:create` uses: limits, code, parameterised INSERT.
    const result = await createOrder(
      bot.db,
      {
        amountTiyin: draft.amountTiyin,
        customerName: draft.customerName,
        description: draft.description,
        createdById: draft.initiatorId,
        createdByName: draft.initiatorName,
      },
      { config: bot.config, now, randomBytes: bot.randomBytes },
    );
    if (!result.ok) {
      await settleDraft(bot.db, draft.id, 'failed');
      await edit(failedMessage(draft, orderErrorMessage(result.error, bot.config)));
      await answer(CALLBACK_ANSWERS.failed);
      return log(`invalid ${result.error}`);
    }
    await settleDraft(bot.db, draft.id, { orderId: result.order.id });
    const payUrl = payPageUrl(bot.siteUrl, 'uz', result.order.code);
    await edit(createdMessage(result.order, payUrl, draft.initiatorName));
    await answer(CALLBACK_ANSWERS.created);
    return log(`created ${result.order.code}`);
  } catch (error) {
    bot.log(`telegram internal_error: ${String((error as Error)?.message ?? error)}`);
    await settleDraft(bot.db, draft.id, 'failed').catch(() => undefined);
    await edit(failedMessage(draft, INTERNAL_ERROR));
    await answer(CALLBACK_ANSWERS.failed);
  }
}
