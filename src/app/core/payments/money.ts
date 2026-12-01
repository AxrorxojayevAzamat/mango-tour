// UZS amounts. Internally (database, Payme, Click) money is ALWAYS an integer number of tiyin
// (1 so'm = 100 tiyin). Shared by the Angular pay page and the Pages Functions.

export const TIYIN_PER_UZS = 100;

export const uzsToTiyin = (uzs: number): number => Math.round(uzs * TIYIN_PER_UZS);

/**
 * Parses a whole-so'm amount typed by a manager: "4500000", "4 500 000", "4 500 000"
 * (no-break / thin spaces), "4.500.000" or "4,500,000". Thousands separators must group by 3.
 * Fractions are not accepted — invoices are in whole so'm. Returns so'm, or null.
 */
export function parseUzsAmount(text: string): number | null {
  const value = text.trim();
  const plain = /^\d+$/;
  const grouped = /^\d{1,3}(?:([   .,])\d{3})(?:\1\d{3})*$/;
  if (!plain.test(value) && !grouped.test(value)) return null;
  const uzs = Number(value.replace(/\D/g, ''));
  return Number.isSafeInteger(uzs) && uzs > 0 ? uzs : null;
}

/** "4 500 000" — whole so'm, grouped by 3 with the given separator (default: regular space). */
export function formatUzs(tiyin: number, separator = ' '): string {
  const uzs = Math.trunc(tiyin / TIYIN_PER_UZS);
  return String(uzs).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}
