import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.stubEnv('VITE_VOUCHER_ENABLED', 'true');

const mockRpc = vi.fn();
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: mockRpc },
}));

let voucherModule: typeof import('../../lib/voucher');

beforeEach(async () => {
  vi.restoreAllMocks();
  mockRpc.mockReset();
  voucherModule = await import('../../lib/voucher');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const cart = {
  currency: 'INR',
  shippingFee: 500,
  items: [{ productId: 'p1', categoryId: 'c1', categoryIds: ['c1', 'c2'], unitPrice: 100000, quantity: 2 }],
  isFirstOrder: false,
};

/** Real server shape for voucher_validate / voucher_redeem (integer minor units). */
function validateResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      valid: true,
      reason: null,
      discount_amount: 10000,
      final_total: 90000,
      free_shipping: false,
      ...overrides,
    },
    error: null,
  };
}

describe('repository response mapping — real snake_case server shapes', () => {
  it('validateVoucher maps snake_case to camelCase display rupees (₹10000 paise → ₹100)', async () => {
    mockRpc.mockResolvedValue(validateResponse());
    const res = await voucherModule.safeValidate('SAVE10', cart, 'u1');
    expect(res.ok).toBe(true);
    expect(res.data?.valid).toBe(true);
    expect(res.data?.reason).toBe(null);
    // 10000 paise INR → ₹100 ; 90000 paise → ₹900
    expect(res.data?.discountAmount).toBe(100);
    expect(res.data?.finalTotal).toBe(900);
    expect(res.data?.freeShipping).toBe(false);
  });

  it('validateVoucher maps a rejection reason', async () => {
    mockRpc.mockResolvedValue(validateResponse({
      valid: false,
      reason: 'PRODUCT_NOT_FOUND',
      discount_amount: 0,
      final_total: 0,
    }));
    const res = await voucherModule.safeValidate('SAVE10', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('PRODUCT_NOT_FOUND');
  });

  it('redeemVoucher maps snake_case to camelCase display rupees', async () => {
    mockRpc.mockResolvedValue({
      data: {
        ok: true,
        idempotent: false,
        redemption_id: 'r1',
        discount_amount: 10000,
        final_total: 90000,
        free_shipping: false,
        reason: null,
      },
      error: null,
    });
    const res = await voucherModule.safeRedeem('SAVE10', 'order1', 'u1', cart);
    expect(res.ok).toBe(true);
    expect(res.data?.ok).toBe(true);
    expect(res.data?.idempotent).toBe(false);
    expect(res.data?.redemptionId).toBe('r1');
    expect(res.data?.discountAmount).toBe(100);
    expect(res.data?.finalTotal).toBe(900);
    expect(res.data?.freeShipping).toBe(false);
    expect(res.data?.reason).toBe(null);
  });

  it('redeemVoucher maps a failed redemption', async () => {
    mockRpc.mockResolvedValue({
      data: {
        ok: false,
        reason: 'USAGE_LIMIT_REACHED',
        discount_amount: 0,
        final_total: 0,
        free_shipping: false,
        idempotent: false,
      },
      error: null,
    });
    const res = await voucherModule.safeRedeem('SAVE10', 'order1', 'u1', cart);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('USAGE_LIMIT_REACHED');
  });
});

describe('toRpcCart — frontend camelCase cart -> snake_case RPC payload', () => {
  it('validateVoucher sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue(validateResponse());
    await voucherModule.safeValidate('SAVE10', cart, 'u1');

    expect(mockRpc).toHaveBeenCalledTimes(1);
    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_validate');
    const pCart = call[1].p_cart;
    expect(pCart.currency).toBe('INR');
    expect(pCart.shipping_fee).toBe(50000);
    expect(pCart.is_first_order).toBe(false);
    expect(pCart.shippingFee).toBeUndefined();
    expect(pCart.isFirstOrder).toBeUndefined();

    const item = pCart.items[0];
    expect(item.product_id).toBe('p1');
    expect(item.quantity).toBe(2);
    expect(item.category_id).toBe('c1');
    expect(item.category_ids).toEqual(['c1', 'c2']);
    expect(item.unit_price).toBe(10000000);
    expect(item.productId).toBeUndefined();
    expect(item.categoryId).toBeUndefined();
    expect(item.unitPrice).toBeUndefined();
  });

  it('redeemVoucher sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, discount_amount: 10000, final_total: 90000, free_shipping: false, redemption_id: 'r1', idempotent: false },
      error: null,
    });
    await voucherModule.safeRedeem('SAVE10', 'order1', 'u1', cart);

    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_redeem');
    const pCart = call[1].p_cart;
    expect(pCart.shipping_fee).toBe(50000);
    expect(pCart.items[0].product_id).toBe('p1');
    expect(pCart.items[0].unit_price).toBe(10000000);
    expect(pCart.shippingFee).toBeUndefined();
    expect(pCart.items[0].productId).toBeUndefined();
  });

  it('getAvailableVouchers sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true, vouchers: [] }, error: null });
    await voucherModule.availableVouchers(cart);

    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_available');
    const pCart = call[1].p_cart;
    expect(pCart.shipping_fee).toBe(50000);
    expect(pCart.items[0].product_id).toBe('p1');
    expect(pCart.shippingFee).toBeUndefined();
  });
});
