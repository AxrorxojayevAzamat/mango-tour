import { describe, expect, it } from 'vitest';
import { INVOICE_DEFAULTS, readInvoiceConfig } from './config';

const DAY = 24 * 60 * 60 * 1000;

describe('readInvoiceConfig', () => {
  it('uses the provisional defaults when nothing is set', () => {
    expect(readInvoiceConfig({})).toEqual({
      ttlMs: INVOICE_DEFAULTS.ttlDays * DAY,
      minTiyin: INVOICE_DEFAULTS.minUzs * 100,
      maxTiyin: INVOICE_DEFAULTS.maxUzs * 100,
      adminIds: null,
      warnings: [],
    });
  });

  it('reads overrides and admin ids', () => {
    const config = readInvoiceConfig({
      INVOICE_TTL_DAYS: '7',
      INVOICE_MIN_UZS: '50000',
      INVOICE_MAX_UZS: '20000000',
      INVOICE_ADMIN_IDS: ' 123, 456 ',
    });
    expect(config.ttlMs).toBe(7 * DAY);
    expect(config.minTiyin).toBe(5_000_000);
    expect(config.maxTiyin).toBe(2_000_000_000);
    expect([...(config.adminIds ?? [])]).toEqual([123, 456]);
    expect(config.warnings).toEqual([]);
  });

  it('falls back to defaults (with a warning) for invalid values', () => {
    const config = readInvoiceConfig({
      INVOICE_TTL_DAYS: 'three',
      INVOICE_MIN_UZS: '900',
      INVOICE_MAX_UZS: '100',
      INVOICE_ADMIN_IDS: 'abc',
    });
    expect(config.ttlMs).toBe(INVOICE_DEFAULTS.ttlDays * DAY);
    expect(config.minTiyin).toBe(INVOICE_DEFAULTS.minUzs * 100);
    expect(config.maxTiyin).toBe(INVOICE_DEFAULTS.maxUzs * 100);
    expect(config.adminIds).toBeNull();
    expect(config.warnings).toHaveLength(3);
  });
});
