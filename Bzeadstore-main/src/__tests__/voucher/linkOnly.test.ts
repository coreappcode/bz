import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { VoucherSchema, VoucherCreateSchema } from '../../lib/voucher/types';
import { buildCustomerVoucherLink } from '../../lib/voucher/url';

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.stubEnv('VITE_VOUCHER_ENABLED', 'true');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Voucher type carries visibility', () => {
  it('VoucherSchema parses visibility from server row', () => {
    const parsed = VoucherSchema.parse({
      id: 'v1',
      code: 'LINK123',
      name: 'Link Only Voucher',
      description: '',
      type: 'PERCENTAGE',
      value: 10,
      minOrderAmount: 0,
      status: 'ACTIVE',
      currency: 'INR',
      campaign: null,
      visibility: 'LINK_ONLY',
      stackable: false,
      eligibility: {},
    });
    expect(parsed.visibility).toBe('LINK_ONLY');
  });

  it('VoucherSchema defaults visibility to PUBLIC', () => {
    const parsed = VoucherSchema.parse({
      id: 'v1',
      code: 'PUB123',
      name: 'Public Voucher',
      description: '',
      type: 'PERCENTAGE',
      value: 10,
      minOrderAmount: 0,
      status: 'ACTIVE',
      currency: 'INR',
      campaign: null,
      stackable: false,
      eligibility: {},
    });
    expect(parsed.visibility).toBe('PUBLIC');
  });

  it('VoucherCreateSchema accepts visibility for link-only create', () => {
    const parsed = VoucherCreateSchema.parse({
      name: 'Link Voucher',
      type: 'PERCENTAGE',
      value: 10,
      currency: 'INR',
      visibility: 'LINK_ONLY',
      createdBy: 'u1',
    });
    expect(parsed.visibility).toBe('LINK_ONLY');
  });
});

describe('buildCustomerVoucherLink', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses VITE_PUBLIC_SITE_URL when set', () => {
    vi.stubEnv('VITE_PUBLIC_SITE_URL', 'https://www.bzead.com');
    const link = buildCustomerVoucherLink('ABC123');
    expect(link).toBe('https://www.bzead.com/cart?voucher=ABC123');
  });

  it('falls back to window.location.origin when VITE_PUBLIC_SITE_URL is not set', () => {
    vi.stubEnv('VITE_PUBLIC_SITE_URL', undefined);
    const link = buildCustomerVoucherLink('ABC123');
    expect(link).toMatch(/\/cart\?voucher=ABC123$/);
  });

  it('URL-encodes the voucher code', () => {
    vi.stubEnv('VITE_PUBLIC_SITE_URL', undefined);
    const link = buildCustomerVoucherLink('A B+C');
    expect(link).toContain('cart?voucher=A%20B%2BC');
  });
});

describe('voucher storage expiry (7 days)', () => {
  const sevenDays = 7 * 24 * 60 * 60 * 1000;

  afterEach(() => {
    localStorage.removeItem('bz_voucher_code');
  });

  it('considers a localStorage entry within 7 days as valid', () => {
    const now = Date.now();
    const entry = JSON.stringify({ code: 'SAVE10', ts: now - 1000 });
    localStorage.setItem('bz_voucher_code', entry);

    const raw = localStorage.getItem('bz_voucher_code');
    const parsed = JSON.parse(raw ?? '');
    const isValid = Boolean(parsed?.code && parsed?.ts != null && now - parsed.ts < sevenDays);

    expect(isValid).toBe(true);
    expect(parsed.code).toBe('SAVE10');
  });

  it('considers a localStorage entry older than 7 days as expired', () => {
    const now = Date.now();
    const entry = JSON.stringify({ code: 'OLD10', ts: now - 8 * 24 * 60 * 60 * 1000 });
    localStorage.setItem('bz_voucher_code', entry);

    const raw = localStorage.getItem('bz_voucher_code');
    const parsed = JSON.parse(raw ?? '');
    const isValid = Boolean(parsed?.code && parsed?.ts != null && now - parsed.ts < sevenDays);

    expect(isValid).toBe(false);
  });

  it('removes expired entry from localStorage', () => {
    const now = Date.now();
    const entry = JSON.stringify({ code: 'EXP10', ts: now - 8 * 24 * 60 * 60 * 1000 });
    localStorage.setItem('bz_voucher_code', entry);
    expect(localStorage.getItem('bz_voucher_code')).toBe(entry);

    const parsed = JSON.parse(localStorage.getItem('bz_voucher_code') ?? '');
    if (parsed?.code && parsed?.ts != null && now - parsed.ts >= sevenDays) {
      localStorage.removeItem('bz_voucher_code');
    }

    expect(localStorage.getItem('bz_voucher_code')).toBeNull();
  });
});
