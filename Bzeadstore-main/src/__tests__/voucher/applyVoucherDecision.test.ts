import { describe, it, expect, vi } from 'vitest';

// Mock heavy dependencies so CartContext can be imported for the pure helper.
vi.mock('../lib/supabase', () => ({ supabase: {} }));
vi.mock('../lib/tatService', () => ({ fetchMultiSellerTat: vi.fn() }));

import { evaluateVoucherResult } from '../../contexts/CartContext';

const valid = (overrides: Partial<Parameters<typeof evaluateVoucherResult>[0]> = {}) =>
  ({ itemsLength: 1, valid: true, discountAmount: 100, freeShipping: false, error: null, ...overrides });

describe('evaluateVoucherResult (applyVoucher logic)', () => {
  it('rejects empty items without calling validation', () => {
    const { apply, voucherError } = evaluateVoucherResult(valid({ itemsLength: 0 }));
    expect(apply).toBe(false);
    expect(voucherError).toBe('EMPTY_CART');
  });

  it('rejects a valid result with zero discount and no free shipping', () => {
    const { apply, voucherError } = evaluateVoucherResult(valid({ discountAmount: 0, freeShipping: false }));
    expect(apply).toBe(false);
    expect(voucherError).toBe('NOT_ELIGIBLE');
  });

  it('accepts a valid result with a positive discount', () => {
    const { apply, voucherError } = evaluateVoucherResult(valid({ discountAmount: 150 }));
    expect(apply).toBe(true);
    expect(voucherError).toBeNull();
  });

  it('accepts a valid zero-discount result when free shipping is granted', () => {
    const { apply, voucherError } = evaluateVoucherResult(valid({ discountAmount: 0, freeShipping: true }));
    expect(apply).toBe(true);
    expect(voucherError).toBeNull();
  });

  it('rejects an invalid server result and propagates the error', () => {
    const { apply, voucherError } = evaluateVoucherResult(valid({ valid: false, error: 'Voucher expired' }));
    expect(apply).toBe(false);
    expect(voucherError).toBe('Voucher expired');
  });
});
