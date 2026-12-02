// Minimal Telegram Bot API client (https://core.telegram.org/bots/api): POST JSON to
// <base>/bot<token>/<method>. Never throws and never puts the token in a returned message.
import { TELEGRAM_API_BASE } from '../telegram';
import type { Fetch } from '../env';

export interface TelegramClient {
  call<T = unknown>(method: string, params: Record<string, unknown>): Promise<TelegramResult<T>>;
}

export type TelegramResult<T> =
  { readonly ok: true; readonly result: T } | { readonly ok: false; readonly description: string };

export function telegramClient(options: {
  token: string;
  fetch: Fetch;
  apiBase?: string;
}): TelegramClient {
  const base = `${options.apiBase ?? TELEGRAM_API_BASE}/bot${options.token}`;
  const scrub = (text: string) => text.split(options.token).join('<token>');
  return {
    async call<T>(method: string, params: Record<string, unknown>): Promise<TelegramResult<T>> {
      try {
        const res = await options.fetch(`${base}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          result?: T;
          description?: string;
        } | null;
        if (data?.ok === true) return { ok: true, result: data.result as T };
        return { ok: false, description: scrub(data?.description ?? `HTTP ${res.status}`) };
      } catch (error) {
        return { ok: false, description: scrub(String((error as Error)?.message ?? error)) };
      }
    },
  };
}
