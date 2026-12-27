import { describe, it, expect } from 'vitest';
import { parseVoucherFromUrl } from '../../lib/voucher/url';

describe('parseVoucherFromUrl', () => {
  it('parses a valid voucher code', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=TEST10')).toBe('TEST10');
  });

  it('accepts lowercase codes', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=test10')).toBe('test10');
  });

  it('trims surrounding whitespace', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=  TEST10  ')).toBe('TEST10');
  });

  it('accepts letters, digits, "-" and "_"', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=A-B_c9')).toBe('A-B_c9');
  });

  it('accepts a code exactly 64 characters long', () => {
    const code = 'A'.repeat(64);
    expect(parseVoucherFromUrl(`https://bzead.com/cart?voucher=${code}`)).toBe(code);
  });

  it('ignores an empty voucher value', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=')).toBeNull();
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=   ')).toBeNull();
  });

  it('ignores a code longer than 64 characters', () => {
    expect(parseVoucherFromUrl(`https://bzead.com/cart?voucher=${'A'.repeat(65)}`)).toBeNull();
  });

  it('ignores codes with characters other than letters, digits, "-" and "_"', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=TEST@10')).toBeNull();
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=TEST 10')).toBeNull();
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=TEST/10')).toBeNull();
    expect(parseVoucherFromUrl('https://bzead.com/cart?voucher=TEST.10')).toBeNull();
  });

  it('returns null when there is no voucher param', () => {
    expect(parseVoucherFromUrl('https://bzead.com/cart')).toBeNull();
    expect(parseVoucherFromUrl('https://bzead.com/cart?utm_source=x')).toBeNull();
  });

  it('returns null for a malformed URL', () => {
    expect(parseVoucherFromUrl('not-a-url')).toBeNull();
    expect(parseVoucherFromUrl('')).toBeNull();
  });

  it('reads voucher among other query params', () => {
    expect(
      parseVoucherFromUrl('https://bzead.com/cart?utm_source=x&voucher=ABC123&foo=bar')
    ).toBe('ABC123');
    expect(
      parseVoucherFromUrl('https://bzead.com/cart?voucher=XYZ99&utm_source=x')
    ).toBe('XYZ99');
  });
});
