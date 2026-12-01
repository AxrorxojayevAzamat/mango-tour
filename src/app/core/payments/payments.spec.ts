import { formatUzs, parseUzsAmount, uzsToTiyin } from './money';
import {
  ORDER_CODE_ALPHABET,
  ORDER_CODE_PATTERN,
  normalizeOrderCode,
  orderCodeFromBytes,
} from './order-code';

describe('order code', () => {
  it('uses exactly the RFC 4648 base32 alphabet', () => {
    expect(ORDER_CODE_ALPHABET).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567');
    expect(new Set(ORDER_CODE_ALPHABET).size).toBe(32);
  });

  it('maps random bytes uniformly onto the alphabet', () => {
    expect(orderCodeFromBytes(new Uint8Array([0, 1, 25, 26, 31, 32, 63, 255]))).toBe('ABZ27A77');
    const code = orderCodeFromBytes(crypto.getRandomValues(new Uint8Array(8)));
    expect(code).toMatch(ORDER_CODE_PATTERN);
  });

  it('refuses too few random bytes', () => {
    expect(() => orderCodeFromBytes(new Uint8Array(7))).toThrow();
  });

  it.each([
    ['ABCD2345', 'ABCD2345'],
    ['  abcd2345 ', 'ABCD2345'],
    ['abcd2345\n', 'ABCD2345'],
  ])('normalizes %j → %j', (raw, expected) => {
    expect(normalizeOrderCode(raw)).toBe(expected);
  });

  it.each(['ABCD234', 'ABCD23456', 'ABCD2341', 'ABCD-345', 'ABCD 345', '', 12345678, null])(
    'rejects %j',
    (raw) => {
      expect(normalizeOrderCode(raw)).toBeNull();
    },
  );
});

describe('money', () => {
  it.each([
    ['4500000', 4_500_000],
    ['4 500 000', 4_500_000],
    ['4 500 000', 4_500_000],
    ['4.500.000', 4_500_000],
    ['4,500,000', 4_500_000],
    ['1000', 1000],
    [' 750 000 ', 750_000],
  ])('parses %j', (text, uzs) => {
    expect(parseUzsAmount(text)).toBe(uzs);
  });

  it.each(['', '0', '-5', '4 50 000', '4 500.000', '4500,50', 'abc', '45e5', '9'.repeat(20)])(
    'rejects %j',
    (text) => {
      expect(parseUzsAmount(text)).toBeNull();
    },
  );

  it('converts and formats', () => {
    expect(uzsToTiyin(4_500_000)).toBe(450_000_000);
    expect(formatUzs(450_000_000)).toBe('4 500 000');
    expect(formatUzs(100_000)).toBe('1 000');
    expect(formatUzs(50_000)).toBe('500');
    expect(formatUzs(450_000_000, ' ')).toBe('4 500 000');
  });
});
