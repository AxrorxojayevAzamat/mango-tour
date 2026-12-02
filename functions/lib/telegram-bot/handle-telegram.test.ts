// POST /api/telegram end to end against a real D1 (Miniflare) and a fake Telegram Bot API:
// webhook secret, rate limit, chat filter, every command, the one-time confirmation buttons.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type TestD1 } from '../../test/d1';
import { fakeKv } from '../../test/payme';
import { findOrderByCode, listPendingOrders, lockOrderForPayment } from '../orders/repository';
import { DRAFT_TTL_MS, findDraft } from './drafts';
import {
  TELEGRAM_AUTH_RATE_LIMIT,
  handleTelegram,
  type TelegramFunctionEnv,
  type TgUpdate,
  type TgUser,
} from './handle-telegram';

const SECRET = 'webhook-Secret_0123456789';
const TOKEN = '123456:bot-token-value';
const CHAT = -1001234567890;
const MANAGER: TgUser = { id: 111, first_name: 'Dilnoza', last_name: 'Karimova' };
const OTHER: TgUser = { id: 222, first_name: 'Bekzod' };
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const IP = '149.154.167.200';

let d1: TestD1;
beforeAll(async () => (d1 = await createTestD1()));
afterAll(() => d1.dispose());

interface Call {
  method: string;
  body: Record<string, unknown>;
}

let env: TelegramFunctionEnv;
let calls: Call[];
let logs: string[];
let pending: Promise<unknown>[];
let now: number;
let telegramOk: boolean;
let nextMessageId: number;

beforeEach(async () => {
  await d1.reset();
  env = {
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_CHAT_ID: String(CHAT),
    TELEGRAM_BOT_USERNAME: 'MangoTourBot',
    DB: d1.db,
    LEAD_RATE_LIMIT: fakeKv(),
  };
  calls = [];
  logs = [];
  pending = [];
  now = T0;
  telegramOk = true;
  nextMessageId = 500;
});

const deps = () => ({
  now: () => now,
  log: (line: string) => void logs.push(line),
  waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
  randomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
  fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = String(input).split('/').pop()!;
    expect(String(input)).toBe(`https://api.telegram.org/bot${TOKEN}/${method}`);
    calls.push({ method, body: JSON.parse(String(init?.body)) });
    if (!telegramOk)
      return Response.json(
        { ok: false, description: 'Bad Request: chat not found' },
        { status: 400 },
      );
    return Response.json({ ok: true, result: { message_id: nextMessageId++, chat: { id: CHAT } } });
  }) as typeof fetch,
});

async function post(
  update: unknown,
  headers: Record<string, string> = { 'X-Telegram-Bot-Api-Secret-Token': SECRET },
  method = 'POST',
): Promise<Response> {
  const response = await handleTelegram(
    new Request('https://mango-tour.pages.dev/api/telegram', {
      method,
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': IP, ...headers },
      body: method === 'POST' ? JSON.stringify(update) : undefined,
    }),
    env,
    deps(),
  );
  await Promise.all(pending);
  pending = [];
  return response;
}

let messageId = 10;
const message = (text: string, from = MANAGER, chatId = CHAT): TgUpdate => ({
  update_id: messageId,
  message: { message_id: messageId++, chat: { id: chatId, type: 'supergroup' }, from, text },
});
const say = (text: string, from = MANAGER, chatId = CHAT) => post(message(text, from, chatId));

const press = (data: string, from = MANAGER, chatId = CHAT, onMessage = 900) =>
  post({
    callback_query: {
      id: `cb-${messageId++}`,
      from,
      data,
      message: { message_id: onMessage, chat: { id: chatId } },
    },
  });

const sent = (method = 'sendMessage') => calls.filter((c) => c.method === method);
const lastText = (method = 'sendMessage') => String(sent(method).at(-1)?.body['text'] ?? '');
const answers = () => sent('answerCallbackQuery').map((c) => c.body);

/** Sends /invoice and returns the preview's button data. */
async function preview(text = '/invoice 4 500 000 Aliyev Samarqand-Buxoro, 2 kishi') {
  await say(text);
  const markup = sent().at(-1)?.body['reply_markup'] as {
    inline_keyboard: { text: string; callback_data: string }[][];
  };
  const [ok, no] = markup.inline_keyboard[0];
  return { ok: ok.callback_data, no: no.callback_data, draftId: ok.callback_data.slice(6) };
}

// ====================================================================== transport

describe('transport', () => {
  it('405 for anything but POST', async () => {
    expect((await post(null, {}, 'GET')).status).toBe(405);
  });

  it('ignores updates (200) and logs when TELEGRAM_WEBHOOK_SECRET is not set', async () => {
    env.TELEGRAM_WEBHOOK_SECRET = '';
    const res = await say('/help');
    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
    expect(logs).toContain(
      'telegram not_configured: TELEGRAM_WEBHOOK_SECRET is missing, update ignored',
    );
  });

  it('401 for a missing or wrong secret, nothing processed, the secret never logged', async () => {
    for (const headers of [{}, { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }] as Record<
      string,
      string
    >[]) {
      expect((await post(message('/help'), headers)).status).toBe(401);
    }
    expect(calls).toEqual([]);
    expect(logs.filter((l) => l === 'telegram bad_secret')).toHaveLength(2);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('refuses an IP after repeated wrong secrets (KV), even with the right one', async () => {
    for (let i = 0; i < TELEGRAM_AUTH_RATE_LIMIT.max; i++) {
      await post(message('/help'), { 'X-Telegram-Bot-Api-Secret-Token': `wrong-${i}` });
    }
    expect((await say('/help')).status).toBe(401);
    expect(logs).toContain('telegram auth_rate_limited');
    expect(calls).toEqual([]);
  });

  it('a broken KV never blocks Telegram', async () => {
    env.LEAD_RATE_LIMIT = {
      get: async () => {
        throw new Error('kv down');
      },
      put: async () => {
        throw new Error('kv down');
      },
    } as unknown as KVNamespace;
    expect((await say('/help')).status).toBe(200);
    expect(sent()).toHaveLength(1);
  });

  it('answers 200 at once and does the work in waitUntil', async () => {
    const response = await handleTelegram(
      new Request('https://x/api/telegram', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': SECRET },
        body: JSON.stringify(message('/help')),
      }),
      env,
      deps(),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(sent()).toHaveLength(1);
  });

  it('200 and a log line for malformed JSON, missing settings or a missing DB', async () => {
    const res = await handleTelegram(
      new Request('https://x/api/telegram', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': SECRET },
        body: '{not json',
      }),
      env,
      deps(),
    );
    expect(res.status).toBe(200);
    expect(logs).toContain('telegram bad_update');

    env = { ...env, TELEGRAM_BOT_TOKEN: '', DB: undefined };
    expect((await say('/help')).status).toBe(200);
    expect(logs).toContain(
      'telegram not_configured: TELEGRAM_BOT_TOKEN, DB binding missing, update ignored',
    );
    expect(calls).toEqual([]);
  });

  it('a Telegram API failure is logged (without the token) and never throws', async () => {
    telegramOk = false;
    expect((await say('/help')).status).toBe(200);
    expect(logs).toContain('telegram api_error sendMessage: Bad Request: chat not found');
    expect(logs.join('\n')).not.toContain(TOKEN);
  });
});

// ====================================================================== chat filter & /help

describe('chat filter and /help', () => {
  it('ignores other chats, bots and plain text', async () => {
    await say('/help', MANAGER, -100999);
    await say('/help', { ...MANAGER, is_bot: true });
    await say('salom, /help');
    expect(calls).toEqual([]);
  });

  it('answers /help and /help@OurBot as a reply, ignores /help@OtherBot', async () => {
    await say('/help@OtherBot');
    expect(calls).toEqual([]);
    await say('/help@mangotourbot');
    await say('/help');
    expect(sent()).toHaveLength(2);
    const body = sent()[0].body;
    expect(body).toMatchObject({
      chat_id: CHAT,
      parse_mode: 'HTML',
      reply_parameters: { allow_sending_without_reply: true },
    });
    expect(body['text']).toContain('/invoice@MangoTourBot');
    expect(body['text']).toContain('1 000 so‘m – 100 000 000 so‘m');
    expect(body['text']).toContain('3 kun');
  });
});

// ====================================================================== /invoice + buttons

describe('/invoice', () => {
  it('shows an escaped preview with ✅/❌ and creates nothing yet', async () => {
    await say('/invoice 4 500 000 <b>Ali</b> Samarqand & Buxoro <i>2</i>');
    const body = sent()[0].body;
    const text = String(body['text']);
    expect(text).toContain('4 500 000 so‘m');
    expect(text).toContain('Mijoz: &lt;b&gt;Ali&lt;/b&gt;');
    expect(text).toContain('Izoh: Samarqand &amp; Buxoro &lt;i&gt;2&lt;/i&gt;');
    expect(text).toContain('Tasdiqlaydi: <b>Dilnoza Karimova</b>');
    expect(text).not.toContain('<b>Ali</b>');
    const keyboard = (
      body['reply_markup'] as { inline_keyboard: { text: string; callback_data: string }[][] }
    ).inline_keyboard;
    expect(keyboard[0].map((b) => b.text)).toEqual(['✅ Yaratish', '❌ Bekor qilish']);
    for (const button of keyboard[0]) {
      expect(new TextEncoder().encode(button.callback_data).length).toBeLessThanOrEqual(64);
    }
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
  });

  it('explains parse and limit errors without saving a draft', async () => {
    await say('/invoice');
    expect(lastText()).toContain('Summa va mijoz ismi yozilmagan');
    await say('/invoice Aliyev 1000');
    expect(lastText()).toContain('Summa noto‘g‘ri');
    await say('/invoice 4500000');
    expect(lastText()).toContain('Mijoz ismi yozilmagan');
    await say('/invoice 500 Aliyev');
    expect(lastText()).toContain('Summa juda kichik: kamida 1 000 so‘m');
    await say('/invoice 200 000 000 Aliyev');
    expect(lastText()).toContain('Summa juda katta');
    const drafts = await d1.db
      .prepare('SELECT COUNT(*) AS n FROM invoice_drafts')
      .first<{ n: number }>();
    expect(drafts?.n).toBe(0);
  });

  it('✅ by the initiator creates the order through createOrder and replies with the pay link', async () => {
    const buttons = await preview();
    now += 60_000;
    await press(buttons.ok);

    const [order] = await listPendingOrders(d1.db, now);
    expect(order).toMatchObject({
      amountTiyin: 450_000_000,
      customerName: 'Aliyev',
      description: 'Samarqand-Buxoro, 2 kishi',
      createdById: MANAGER.id,
      createdByName: 'Dilnoza Karimova',
      createdAt: now,
      expiresAt: now + 3 * 24 * 60 * 60 * 1000,
    });
    expect(order.code).toMatch(/^[A-Z2-7]{8}$/);

    const edit = sent('editMessageText')[0].body;
    expect(edit).toMatchObject({
      chat_id: CHAT,
      message_id: 900,
      reply_markup: { inline_keyboard: [] },
    });
    expect(edit['text']).toContain(`Hisob №${order.code} yaratildi`);
    expect(edit['text']).toContain(`https://mango-tour.pages.dev/uz/pay/${order.code}`);
    expect(answers()).toEqual([
      expect.objectContaining({ text: 'Hisob yaratildi', show_alert: false }),
    ]);
    expect(await findDraft(d1.db, buttons.draftId)).toMatchObject({
      status: 'confirmed',
      orderId: order.id,
    });
    expect(logs).toContain(`telegram button create user=${MANAGER.id} -> created ${order.code}`);
  });

  it('uses SITE_URL for the link', async () => {
    env.SITE_URL = 'https://mango-tour.uz';
    const buttons = await preview();
    await press(buttons.ok);
    expect(lastText('editMessageText')).toContain('https://mango-tour.uz/uz/pay/');
  });

  it('only the initiator can press, and only once', async () => {
    const buttons = await preview();
    await press(buttons.ok, OTHER);
    expect(answers().at(-1)).toMatchObject({
      text: 'Bu tugmalar faqat hisobni boshlagan menejer uchun.',
      show_alert: true,
    });
    await press(buttons.no, OTHER);
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
    expect((await findDraft(d1.db, buttons.draftId))?.status).toBe('pending');

    await press(buttons.ok);
    await press(buttons.ok);
    await press(buttons.no);
    expect(await listPendingOrders(d1.db, now)).toHaveLength(1);
    expect(
      answers()
        .slice(-2)
        .map((a) => a['text']),
    ).toEqual([
      'Bu hisob bo‘yicha qaror allaqachon qabul qilingan.',
      'Bu hisob bo‘yicha qaror allaqachon qabul qilingan.',
    ]);
    expect(sent('editMessageText')).toHaveLength(1);
  });

  it('two simultaneous ✅ taps create exactly one order', async () => {
    const buttons = await preview();
    await Promise.all([press(buttons.ok), press(buttons.ok), press(buttons.ok)]);
    expect(await listPendingOrders(d1.db, now)).toHaveLength(1);
    expect(answers().filter((a) => a['text'] === 'Hisob yaratildi')).toHaveLength(1);
  });

  it('❌ cancels the draft; the buttons are gone for good', async () => {
    const buttons = await preview();
    await press(buttons.no);
    expect(lastText('editMessageText')).toContain('Bekor qilindi — hisob yaratilmadi');
    expect(answers().at(-1)?.['text']).toBe('Bekor qilindi');
    await press(buttons.ok);
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
    expect((await findDraft(d1.db, buttons.draftId))?.status).toBe('rejected');
  });

  it('a preview older than 24 h no longer works', async () => {
    const buttons = await preview();
    now += DRAFT_TTL_MS;
    await press(buttons.ok);
    expect(answers().at(-1)?.['text']).toBe('Ko‘rinish eskirgan. Qaytadan /invoice yuboring.');
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
  });

  it('re-checks the limits at ✅ (they may have changed since the preview)', async () => {
    const buttons = await preview();
    env.INVOICE_MAX_UZS = '1000000';
    await press(buttons.ok);
    expect(lastText('editMessageText')).toContain('Hisob yaratilmadi');
    expect(lastText('editMessageText')).toContain('Summa juda katta: ko‘pi bilan 1 000 000 so‘m');
    expect((await findDraft(d1.db, buttons.draftId))?.status).toBe('failed');
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
  });

  it('ignores buttons from another chat and malformed button data', async () => {
    const buttons = await preview();
    await press(buttons.ok, MANAGER, -100999);
    await press('inv:y:short');
    await press('something-else');
    expect(answers().map((a) => a['text'])).toEqual([
      'Ko‘rinish topilmadi. Qaytadan /invoice yuboring.',
      'Ko‘rinish topilmadi. Qaytadan /invoice yuboring.',
      'Ko‘rinish topilmadi. Qaytadan /invoice yuboring.',
    ]);
    expect(await listPendingOrders(d1.db, now)).toEqual([]);
  });

  it('INVOICE_ADMIN_IDS limits who may create and cancel', async () => {
    env.INVOICE_ADMIN_IDS = String(MANAGER.id);
    await say('/invoice 1000 Ali', OTHER);
    expect(lastText()).toContain('huquqi yo‘q');
    await say('/cancel ABCD2345', OTHER);
    expect(lastText()).toContain('huquqi yo‘q');
    await say('/invoices', OTHER);
    expect(lastText()).toContain('To‘lanmagan hisob yo‘q');

    const buttons = await preview('/invoice 1000 Ali');
    await press(buttons.ok);
    expect(await listPendingOrders(d1.db, now)).toHaveLength(1);
  });
});

// ====================================================================== /invoices and /cancel

async function createViaBot(text: string) {
  const buttons = await preview(text);
  await press(buttons.ok);
  const created = lastText('editMessageText');
  return created.match(/Hisob №([A-Z2-7]{8})/)![1];
}

describe('/invoices', () => {
  it('lists pending invoices, newest first, with links, escaped, marking payments in flight', async () => {
    const first = await createViaBot('/invoice 1000 <Ali>');
    now += 1000;
    const second = await createViaBot('/invoice 2 000 Vali');
    const order = await findOrderByCode(d1.db, first, now);
    await lockOrderForPayment(d1.db, order!.id, 'payme', 'tx-1', now);

    await say('/invoices');
    const text = lastText();
    expect(text.indexOf(second)).toBeLessThan(text.indexOf(first));
    expect(text).toContain('&lt;Ali&gt;');
    expect(text).toContain(`https://mango-tour.pages.dev/uz/pay/${first}`);
    expect(text).toContain('2 000 so‘m, Vali');
    expect(text.split('\n').find((l) => l.includes(first))).toContain('to‘lov jarayonda');
    expect(text.split('\n').find((l) => l.includes(second))).not.toContain('to‘lov jarayonda');
  });

  it('says so when there is nothing to pay', async () => {
    await say('/invoices');
    expect(lastText()).toBe('📋 To‘lanmagan hisob yo‘q.');
  });
});

describe('/cancel', () => {
  it('cancels a pending invoice (any case), then explains every refusal', async () => {
    const code = await createViaBot('/invoice 1000 Ali');
    await say('/cancel');
    expect(lastText()).toContain('Kodni yozing');

    await say(`/cancel ${code.toLowerCase()}`);
    expect(lastText()).toContain(`Hisob №${code} bekor qilindi</b> — 1 000 so‘m, Ali.`);
    expect((await findOrderByCode(d1.db, code, now))?.status).toBe('cancelled');

    await say(`/cancel ${code}`);
    expect(lastText()).toContain('allaqachon bekor qilingan');
    await say('/cancel <ZZZ>');
    expect(lastText()).toBe('❗ Hisob topilmadi: <b>&lt;ZZZ&gt;</b>.');

    const busy = await createViaBot('/invoice 1000 Vali');
    const order = await findOrderByCode(d1.db, busy, now);
    await lockOrderForPayment(d1.db, order!.id, 'payme', 'tx-2', now);
    await say(`/cancel ${busy}`);
    expect(lastText()).toContain('hozir to‘lov jarayonda');
    expect((await findOrderByCode(d1.db, busy, now))?.status).toBe('pending');
  });
});
