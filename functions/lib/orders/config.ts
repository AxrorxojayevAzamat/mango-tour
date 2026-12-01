import { uzsToTiyin } from '../../../src/app/core/payments/money';

/**
 * Invoice settings. Defaults are PROVISIONAL — the client still has to confirm them
 * (see docs/DEPLOY.md → "Mijoz tasdiqlashi kerak"). Each can be overridden with a Pages
 * environment variable (Text) without a code change.
 */
export const INVOICE_DEFAULTS = {
  /** INVOICE_TTL_DAYS — an unpaid invoice expires after this many days. */
  ttlDays: 3,
  /** INVOICE_MIN_UZS / INVOICE_MAX_UZS — allowed invoice amount, whole so'm. */
  minUzs: 1_000,
  maxUzs: 100_000_000,
} as const;

/** Customer name / description limits (characters, after trimming). */
export const ORDER_TEXT_LIMITS = { nameMax: 80, descriptionMax: 300 } as const;

export interface InvoiceEnv {
  INVOICE_TTL_DAYS?: string;
  INVOICE_MIN_UZS?: string;
  INVOICE_MAX_UZS?: string;
  /** Comma-separated Telegram user ids allowed to create invoices; empty = any group member. */
  INVOICE_ADMIN_IDS?: string;
}

export interface InvoiceConfig {
  readonly ttlMs: number;
  readonly minTiyin: number;
  readonly maxTiyin: number;
  /** null = every member of the managers' group may create invoices. */
  readonly adminIds: ReadonlySet<number> | null;
  /** Env values that were present but invalid (their defaults were used instead). */
  readonly warnings: readonly string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function readInvoiceConfig(env: InvoiceEnv): InvoiceConfig {
  const warnings: string[] = [];
  const positiveInt = (name: keyof InvoiceEnv, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value > 0) return value;
    warnings.push(`${name}="${raw}" is not a positive integer, using ${fallback}`);
    return fallback;
  };

  const ttlDays = positiveInt('INVOICE_TTL_DAYS', INVOICE_DEFAULTS.ttlDays);
  let minUzs = positiveInt('INVOICE_MIN_UZS', INVOICE_DEFAULTS.minUzs);
  let maxUzs = positiveInt('INVOICE_MAX_UZS', INVOICE_DEFAULTS.maxUzs);
  if (minUzs > maxUzs) {
    warnings.push(`INVOICE_MIN_UZS (${minUzs}) > INVOICE_MAX_UZS (${maxUzs}), using defaults`);
    minUzs = INVOICE_DEFAULTS.minUzs;
    maxUzs = INVOICE_DEFAULTS.maxUzs;
  }

  let adminIds: Set<number> | null = null;
  const rawIds = env.INVOICE_ADMIN_IDS?.trim();
  if (rawIds) {
    const ids = rawIds
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const valid = ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    if (valid.length !== ids.length)
      warnings.push('INVOICE_ADMIN_IDS has invalid entries, ignored');
    adminIds = valid.length ? new Set(valid) : null;
  }

  return {
    ttlMs: ttlDays * DAY_MS,
    minTiyin: uzsToTiyin(minUzs),
    maxTiyin: uzsToTiyin(maxUzs),
    adminIds,
    warnings,
  };
}
