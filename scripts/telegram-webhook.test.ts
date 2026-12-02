import { describe, expect, it } from 'vitest';
import { runTelegramWebhook } from './telegram-webhook.mts';

const TOKEN = '123456:secret-bot-token';
const SECRET = 'hook_Secret-0123456789';
const ENV = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET };

function fakeTelegram(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const results: Record<string, unknown> = {
    getMe: { username: 'MangoTourBot', can_read_all_group_messages: false },
    setWebhook: true,
    deleteWebhook: true,
    getWebhookInfo: { url: 'https://mango-tour.pages.dev/api/telegram', pending_update_count: 0 },
    ...overrides,
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    expect(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)).toBe(true);
    const method = url.split('/').pop()!;
    calls.push({ method, body: JSON.parse(String(init?.body)) });
    const result = results[method];
    return result instanceof Error
      ? Response.json({ ok: false, description: result.message }, { status: 401 })
      : Response.json({ ok: true, result });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('npm run telegram:webhook', () => {
  it('sets the webhook to {SITE_URL}/api/telegram with the secret and our update types', async () => {
    const tg = fakeTelegram();
    const { code, lines } = await runTelegramWebhook([], ENV, tg.fetchImpl);
    expect(code).toBe(0);
    expect(tg.calls.map((c) => c.method)).toEqual(['getMe', 'setWebhook', 'getWebhookInfo']);
    expect(tg.calls[1].body).toEqual({
      url: 'https://mango-tour.pages.dev/api/telegram',
      secret_token: SECRET,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    });
    const text = lines.join('\n');
    expect(text).toContain('Webhook o‘rnatildi: https://mango-tour.pages.dev/api/telegram');
    expect(text).toContain('TELEGRAM_BOT_USERNAME = MangoTourBot');
    expect(text).toContain('/invoice@MangoTourBot');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(SECRET);
  });

  it('uses SITE_URL and --drop-pending', async () => {
    const tg = fakeTelegram();
    await runTelegramWebhook(
      ['--drop-pending'],
      { ...ENV, SITE_URL: 'https://mango-tour.uz' },
      tg.fetchImpl,
    );
    expect(tg.calls[1].body).toMatchObject({
      url: 'https://mango-tour.uz/api/telegram',
      drop_pending_updates: true,
    });
  });

  it('--info only reads, --delete removes the webhook', async () => {
    const info = fakeTelegram({
      getWebhookInfo: {
        url: 'https://mango-tour.pages.dev/api/telegram',
        pending_update_count: 3,
        last_error_date: 1_764_000_000,
        last_error_message: 'Wrong response from the webhook: 401 Unauthorized',
      },
    });
    const { lines } = await runTelegramWebhook(
      ['--info'],
      { TELEGRAM_BOT_TOKEN: TOKEN },
      info.fetchImpl,
    );
    expect(info.calls.map((c) => c.method)).toEqual(['getMe', 'getWebhookInfo']);
    expect(lines.join('\n')).toContain('Kutilayotgan yangilanishlar: 3');
    expect(lines.join('\n')).toContain('401 Unauthorized');

    const del = fakeTelegram();
    await runTelegramWebhook(['--delete'], { TELEGRAM_BOT_TOKEN: TOKEN }, del.fetchImpl);
    expect(del.calls.map((c) => c.method)).toEqual(['getMe', 'deleteWebhook', 'getWebhookInfo']);
  });

  it('refuses to run without the token / secret or with a malformed secret', async () => {
    const tg = fakeTelegram();
    expect((await runTelegramWebhook([], {}, tg.fetchImpl)).lines[0]).toContain(
      'TELEGRAM_BOT_TOKEN va TELEGRAM_WEBHOOK_SECRET berilmagan',
    );
    const bad = await runTelegramWebhook(
      [],
      { ...ENV, TELEGRAM_WEBHOOK_SECRET: 'has space' },
      tg.fetchImpl,
    );
    expect(bad.code).toBe(2);
    expect(tg.calls).toEqual([]);
  });

  it('reports a bad token without printing it', async () => {
    const tg = fakeTelegram({ getMe: new Error('Unauthorized') });
    const { code, lines } = await runTelegramWebhook([], ENV, tg.fetchImpl);
    expect(code).toBe(1);
    expect(lines.join('\n')).toBe('getMe xatosi: Unauthorized (token to‘g‘rimi?)');
  });
});
