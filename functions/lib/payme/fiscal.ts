// Fiscal receipt data ("detail" in CheckPerformTransaction, Payme docs → CheckPerformTransaction
// → «Добавление объекта detail»). OFF until the client confirms the values with their
// accountant: IKPU (code), package_code, vat_percent and, optionally, units / title.
// When PAYME_FISCAL_IKPU, PAYME_FISCAL_PACKAGE_CODE and PAYME_FISCAL_VAT_PERCENT are all set,
// every CheckPerformTransaction answer carries one item = the whole invoice.
import type { Order } from '../orders/repository';

export interface FiscalEnv {
  PAYME_FISCAL_IKPU?: string;
  PAYME_FISCAL_PACKAGE_CODE?: string;
  PAYME_FISCAL_VAT_PERCENT?: string;
  PAYME_FISCAL_UNITS?: string;
  /** Item title on the receipt; default = the invoice description. */
  PAYME_FISCAL_TITLE?: string;
}

export interface FiscalConfig {
  readonly code: string;
  readonly packageCode: string;
  readonly vatPercent: number;
  readonly units: number | null;
  readonly title: string | null;
}

export interface PaymeDetail {
  readonly receipt_type: 0;
  readonly items: readonly {
    readonly title: string;
    readonly price: number;
    readonly count: number;
    readonly code: string;
    readonly package_code: string;
    readonly vat_percent: number;
    readonly units?: number;
  }[];
}

/** null = fiscal data not configured (detail is omitted). */
export function readFiscalConfig(env: FiscalEnv): FiscalConfig | null {
  const code = env.PAYME_FISCAL_IKPU?.trim();
  const packageCode = env.PAYME_FISCAL_PACKAGE_CODE?.trim();
  const vatRaw = env.PAYME_FISCAL_VAT_PERCENT?.trim();
  if (!code || !packageCode || !vatRaw) return null;
  const vatPercent = Number(vatRaw);
  if (!Number.isFinite(vatPercent) || vatPercent < 0) return null;
  const units = Number(env.PAYME_FISCAL_UNITS?.trim() || NaN);
  return {
    code,
    packageCode,
    vatPercent,
    units: Number.isSafeInteger(units) ? units : null,
    title: env.PAYME_FISCAL_TITLE?.trim() || null,
  };
}

export function fiscalDetail(order: Order, config: FiscalConfig | null): PaymeDetail | null {
  if (!config) return null;
  const title = config.title ?? (order.description || `Hisob №${order.code}`);
  return {
    receipt_type: 0,
    items: [
      {
        title,
        price: order.amountTiyin,
        count: 1,
        code: config.code,
        package_code: config.packageCode,
        vat_percent: config.vatPercent,
        ...(config.units === null ? {} : { units: config.units }),
      },
    ],
  };
}
