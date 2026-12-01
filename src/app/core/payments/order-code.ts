// Public invoice number ("Hisob raqami" / "Номер счёта" / "Invoice number").
// Shared by the Angular pay page and the Pages Functions — keep framework-free.
//
// Agreed with Payme and written into the cash desk settings — DO NOT CHANGE:
//   exactly 8 characters of the RFC 4648 base32 alphabet, upper case only: ^[A-Z2-7]{8}$

export const ORDER_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const ORDER_CODE_LENGTH = 8;
export const ORDER_CODE_PATTERN = /^[A-Z2-7]{8}$/;

/** Trim + upper-case, then validate. Anything that does not match is `null` ("not found"). */
export function normalizeOrderCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return ORDER_CODE_PATTERN.test(code) ? code : null;
}

/**
 * Builds a code from cryptographically random bytes (pass `crypto.getRandomValues(new
 * Uint8Array(8))`). 256 is a multiple of 32, so `byte & 31` is perfectly uniform: 40 bits of
 * entropy, ~1.1 × 10¹² possible codes, no ordering information.
 */
export function orderCodeFromBytes(bytes: Uint8Array): string {
  if (bytes.length < ORDER_CODE_LENGTH) {
    throw new Error(`orderCodeFromBytes: need ${ORDER_CODE_LENGTH} random bytes`);
  }
  let code = '';
  for (let i = 0; i < ORDER_CODE_LENGTH; i++) code += ORDER_CODE_ALPHABET[bytes[i] & 31];
  return code;
}
