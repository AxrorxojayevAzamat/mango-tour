// Cloudflare Pages Function: POST /api/telegram — the managers' bot (Telegram webhook).
// Logic lives in ../lib/telegram-bot (unit-tested against a real D1 in Miniflare).
import { handleTelegram, type TelegramFunctionEnv } from '../lib/telegram-bot/handle-telegram';

export const onRequest: PagesFunction<TelegramFunctionEnv> = ({ request, env, waitUntil }) =>
  handleTelegram(request, env, {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    log: (line) => console.log(line),
    waitUntil: (promise) => waitUntil(promise),
  });
