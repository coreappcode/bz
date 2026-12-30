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
  currency: 'GBP',
  shippingFee: 500,
  items: [{ productId: 'p1', unitPrice: 1000, quantity: 2 }],
  isFirstOrder: false,
};

describe('Service layer — safe wrappers', () => {
  it('safeValidate returns discount result', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: true, discount_amount: 200, free_shipping: false, final_total: 2300 },
      error: null,
    });
    const res = await voucherModule.safeValidate('SAVE50', cart, 'u1');
    expect(res.ok).toBe(true);
    expect(res.data?.valid).toBe(true);
    // Server returns paise (200p GBP); service boundary converts to rupees (2).
    expect(res.data?.discountAmount).toBe(2);
  });

  it('safeValidate returns error for NOT_FOUND', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'NOT_FOUND' },
      error: null,
    });
    const res = await voucherModule.safeValidate('INVALID', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('NOT_FOUND');
  });

  it('safeValidate returns error for EXPIRED', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'EXPIRED' },
      error: null,
    });
    const res = await voucherModule.safeValidate('OLD20', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('EXPIRED');
  });

  it('safeValidate returns error for PAUSED', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'PAUSED' },
      error: null,
    });
    const res = await voucherModule.safeValidate('PAUSED20', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('PAUSED');
  });

  it('safeValidate returns error for MIN_ORDER_NOT_MET', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 5000, reason: 'MIN_ORDER_NOT_MET' },
      error: null,
    });
    const res = await voucherModule.safeValidate('MIN50', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('MIN_ORDER_NOT_MET');
  });

  it('safeValidate returns error for USAGE_LIMIT_REACHED', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'USAGE_LIMIT_REACHED' },
      error: null,
    });
    const res = await voucherModule.safeValidate('LIMIT50', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('USAGE_LIMIT_REACHED');
  });

  it('safeValidate returns error for USER_LIMIT_REACHED', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'USER_LIMIT_REACHED' },
      error: null,
    });
    const res = await voucherModule.safeValidate('USER20', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('USER_LIMIT_REACHED');
  });

  it('safeValidate returns error for CURRENCY_MISMATCH', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'CURRENCY_MISMATCH' },
      error: null,
    });
    const res = await voucherModule.safeValidate('USD20', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('CURRENCY_MISMATCH');
  });

  it('safeValidate returns error for NOT_ELIGIBLE', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'NOT_ELIGIBLE' },
      error: null,
    });
    const res = await voucherModule.safeValidate('FIRST50', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('NOT_ELIGIBLE');
  });

  it('safeValidate returns error for NOT_STACKABLE', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: false, discount_amount: 0, free_shipping: false, final_total: 0, reason: 'NOT_STACKABLE' },
      error: null,
    });
    const res = await voucherModule.safeValidate('STACK20', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('NOT_STACKABLE');
  });

  it('safeRedeem returns redemption result', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, discount_amount: 500, free_shipping: false, final_total: 4500, redemption_id: 'r1', idempotent: false },
      error: null,
    });
    const res = await voucherModule.safeRedeem('SAVE50', 'order1', 'u1', cart);
    expect(res.ok).toBe(true);
    expect(res.data?.ok).toBe(true);
    expect(res.data?.redemptionId).toBe('r1');
    // Server returns paise (500p GBP, 4500p GBP); service boundary converts to rupees (5, 45).
    expect(res.data?.discountAmount).toBe(5);
    expect(res.data?.finalTotal).toBe(45);
  });

  it('safeRedeem surfaces rejection reason without throwing', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: false, reason: 'USAGE_LIMIT_REACHED', discount_amount: 0, free_shipping: false, final_total: 5500 },
      error: null,
    });
    const res = await voucherModule.safeRedeem('SAVE50', 'order1', 'u1', cart);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('USAGE_LIMIT_REACHED');
  });

  it('safeRelease is idempotent and never throws', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true, released: false }, error: null });
    const res = await voucherModule.safeRelease('order999');
    expect(res.ok).toBe(true);
    expect(res.data?.released).toBe(false);
  });

  it('safe wrappers never throw when RPC rejects', async () => {
    mockRpc.mockRejectedValue(new Error('network down'));
    const v = await voucherModule.safeValidate('SAVE50', cart, 'u1');
    const r = await voucherModule.safeRedeem('SAVE50', 'order1', 'u1', cart);
    const rel = await voucherModule.safeRelease('order1');
    expect(v.ok).toBe(false);
    expect(r.ok).toBe(false);
    expect(rel.ok).toBe(false);
  });

  it('availableVouchers returns list', async () => {
    mockRpc.mockResolvedValue({
      data: {
        ok: true,
        vouchers: [
          {
            code: 'SAVE10',
            name: '10% Off',
            description: 'Save 10%',
            type: 'PERCENTAGE',
            value: 10,
            currency: 'GBP',
            discount_amount: 500,
            free_shipping: false,
            final_total: 4500,
            hint: null,
            reason: null,
          },
        ],
      },
      error: null,
    });
    const res = await voucherModule.availableVouchers(cart);
    expect(res.ok).toBe(true);
    expect(res.data?.length).toBe(1);
    expect(res.data?.[0].code).toBe('SAVE10');
    // Server returns paise (500p GBP, 4500p GBP); service boundary converts to rupees (5, 45).
    expect(res.data?.[0].discount_amount).toBe(5);
    expect(res.data?.[0].final_total).toBe(45);
  });
});

describe('Feature flag', () => {
  it('VOUCHER_ENABLED defaults to true when env set', () => {
    expect(voucherModule.VOUCHER_ENABLED).toBe(true);
    expect(voucherModule.isVoucherEnabled()).toBe(true);
  });
});

describe('Boundary unit conversion (paise → rupees)', () => {
  const inrCart = {
    currency: 'INR',
    shippingFee: 0,
    items: [{ productId: 'p1', unitPrice: 100000, quantity: 1 }],
    isFirstOrder: false,
  };

  it('validateVoucher converts server paise to display rupees (₹1000 cart, 10% voucher)', async () => {
    // Server response in paise: ₹1000 = 100000p, 10% discount = 10000p, final = 90000p
    mockRpc.mockResolvedValue({
      data: { valid: true, discount_amount: 10000, free_shipping: false, final_total: 90000 },
      error: null,
    });
    const res = await voucherModule.safeValidate('SAVE10', inrCart, 'u1');
    expect(res.ok).toBe(true);
    // Service boundary returns rupees: 10000p → ₹100, 90000p → ₹900
    expect(res.data?.discountAmount).toBe(100);
    expect(res.data?.finalTotal).toBe(900);
  });

  it('redeemVoucher converts server paise to display rupees', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, discount_amount: 10000, free_shipping: false, final_total: 90000, redemption_id: 'r1', idempotent: false },
      error: null,
    });
    const res = await voucherModule.safeRedeem('SAVE10', 'order1', 'u1', inrCart);
    expect(res.ok).toBe(true);
    expect(res.data?.discountAmount).toBe(100);
    expect(res.data?.finalTotal).toBe(900);
  });
});
