/**
 * Server-only configuration for the lead endpoint. Set in Cloudflare Pages →
 * Settings → Variables and Secrets / Bindings (or `.dev.vars` for `wrangler pages dev`).
 * NEVER import this from `src/` — the browser bundle must not know any of these.
 */
export interface LeadEnv {
  /** Telegram bot token from @BotFather (secret). */
  TELEGRAM_BOT_TOKEN?: string;
  /** Chat/group/channel id that receives leads, e.g. `-1001234567890`. */
  TELEGRAM_CHAT_ID?: string;
  /** Cloudflare Turnstile secret key (secret). */
  TURNSTILE_SECRET_KEY?: string;
  /** KV namespace binding used for the per-IP rate limit. */
  LEAD_RATE_LIMIT?: KVNamespace;

  /** Local testing only: point Telegram / Turnstile calls at a mock server. */
  TELEGRAM_API_BASE?: string;
  TURNSTILE_VERIFY_URL?: string;
}

export type Fetch = typeof fetch;

/** Telegram delivery (leads, payment notifications). */
export interface TelegramEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_API_BASE?: string;
}

/** Payme cash desk. Values live ONLY in Cloudflare Pages → Variables and Secrets. */
export interface PaymeEnv {
  /** Cash desk (web kassa) id — used to build checkout links. */
  PAYME_MERCHANT_ID?: string;
  /** Cash desk key (secret). In the sandbox: TEST_KEY; in production: the live key. */
  PAYME_KEY?: string;
  /** Basic Auth login; default "Paycom". */
  PAYME_LOGIN?: string;
  /** Comma-separated IPs allowed to call /api/payme; empty = no IP check. */
  PAYME_ALLOWED_IPS?: string;
  /** Checkout origin: https://test.paycom.uz (sandbox) or https://checkout.paycom.uz. */
  PAYME_CHECKOUT_URL?: string;
}
