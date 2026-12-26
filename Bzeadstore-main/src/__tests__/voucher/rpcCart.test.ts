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

describe('toRpcCart — frontend camelCase cart -> snake_case RPC payload', () => {
  it('validateVoucher sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: true, discountAmount: 20000, freeShipping: false, finalTotal: 180000 },
      error: null,
    });
    await voucherModule.safeValidate('SAVE20', cart, 'u1');

    expect(mockRpc).toHaveBeenCalledTimes(1);
    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_validate');
    const pCart = call[1].p_cart;
    // snake_case top-level keys
    expect(pCart.currency).toBe('INR');
    expect(pCart.shipping_fee).toBe(toStripeAmountExpected(500));
    expect(pCart.is_first_order).toBe(false);
    // no camelCase top-level keys
    expect(pCart.shippingFee).toBeUndefined();
    expect(pCart.isFirstOrder).toBeUndefined();

    const item = pCart.items[0];
    expect(item.product_id).toBe('p1');
    expect(item.quantity).toBe(2);
    expect(item.category_id).toBe('c1');
    expect(item.category_ids).toEqual(['c1', 'c2']);
    expect(item.unit_price).toBe(toStripeAmountExpected(100000));
    // no camelCase item keys
    expect(item.productId).toBeUndefined();
    expect(item.categoryId).toBeUndefined();
    expect(item.categoryIds).toBeUndefined();
    expect(item.unitPrice).toBeUndefined();
  });

  it('redeemVoucher sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, discountAmount: 20000, freeShipping: false, finalTotal: 180000, redemption_id: 'r1', idempotent: false },
      error: null,
    });
    await voucherModule.safeRedeem('SAVE20', 'order1', 'u1', cart);

    expect(mockRpc).toHaveBeenCalledTimes(1);
    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_redeem');
    const pCart = call[1].p_cart;
    expect(pCart.shipping_fee).toBe(toStripeAmountExpected(500));
    expect(pCart.items[0].product_id).toBe('p1');
    expect(pCart.items[0].unit_price).toBe(toStripeAmountExpected(100000));
    expect(pCart.shippingFee).toBeUndefined();
    expect(pCart.items[0].productId).toBeUndefined();
    expect(pCart.items[0].unitPrice).toBeUndefined();
  });

  it('getAvailableVouchers sends snake_case cart payload', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, vouchers: [] },
      error: null,
    });
    await voucherModule.availableVouchers(cart);

    expect(mockRpc).toHaveBeenCalledTimes(1);
    const call = mockRpc.mock.calls[0];
    expect(call[0]).toBe('voucher_available');
    const pCart = call[1].p_cart;
    expect(pCart.shipping_fee).toBe(toStripeAmountExpected(500));
    expect(pCart.items[0].product_id).toBe('p1');
    expect(pCart.items[0].unit_price).toBe(toStripeAmountExpected(100000));
    expect(pCart.shippingFee).toBeUndefined();
    expect(pCart.items[0].productId).toBeUndefined();
    expect(pCart.items[0].unitPrice).toBeUndefined();
  });
});

function toStripeAmountExpected(amount: number): number {
  // INR has 2 decimal places: 500 -> 50000 paise, 100000 -> 10000000 paise
  return Math.round(amount * 100);
}
