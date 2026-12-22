import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VoucherCartInput } from '../../lib/voucher/types';

// Stub the flag ON before any voucher module is evaluated.
vi.stubEnv('VITE_VOUCHER_ENABLED', 'true');

const mockRpc = vi.fn();
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: mockRpc },
}));

let voucherService: typeof import('../../lib/voucher/service');

beforeEach(async () => {
  vi.restoreAllMocks();
  mockRpc.mockReset();
  await import('../../lib/supabase');
  voucherService = await import('../../lib/voucher/service');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const cart: VoucherCartInput = {
  currency: 'GBP',
  shippingFee: 500,
  items: [{ productId: 'p1', unitPrice: 1000, quantity: 2 }],
  isFirstOrder: false,
};

describe('service — safe wrappers (flag ON)', () => {
  it('safeValidate returns the discount result', async () => {
    mockRpc.mockResolvedValue({
      data: { valid: true, discountAmount: 200, freeShipping: false, finalTotal: 2300 },
      error: null,
    });
    const res = await voucherService.safeValidate('TEST10', cart, 'u1');
    expect(res.ok).toBe(true);
    expect(res.data?.valid).toBe(true);
    expect(res.data?.discountAmount).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('voucher_validate', expect.objectContaining({ p_code: 'TEST10' }));
  });

  it('safeValidate returns error on RPC failure', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'DB down' } });
    const res = await voucherService.safeValidate('TEST10', cart, 'u1');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('DB down');
  });

  it('safeRedeem returns redemption result', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, discountAmount: 200, freeShipping: false, finalTotal: 2300, redemption_id: 'r1', idempotent: false },
      error: null,
    });
    const res = await voucherService.safeRedeem('TEST10', 'order1', 'u1', cart);
    expect(res.ok).toBe(true);
    expect(res.data?.ok).toBe(true);
    expect(res.data?.redemptionId).toBe('r1');
    expect(mockRpc).toHaveBeenCalledWith('voucher_redeem', expect.objectContaining({ p_order_id: 'order1' }));
  });

  it('safeRedeem surfaces the reason without throwing', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: false, reason: 'USAGE_LIMIT_REACHED', discountAmount: 0, freeShipping: false, finalTotal: 2800 },
      error: null,
    });
    const res = await voucherService.safeRedeem('TEST10', 'order1', 'u1', cart);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('USAGE_LIMIT_REACHED');
  });

  it('safeRelease is idempotent and never throws on unknown order', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true, released: false }, error: null });
    const res = await voucherService.safeRelease('order999');
    expect(res.ok).toBe(true);
    expect(res.data?.released).toBe(false);
    expect(mockRpc).toHaveBeenCalledWith('voucher_release', { p_order_id: 'order999' });
  });

  it('safe wrappers never throw when RPC rejects', async () => {
    mockRpc.mockRejectedValue(new Error('network down'));
    const v = await voucherService.safeValidate('TEST10', cart, 'u1');
    const r = await voucherService.safeRedeem('TEST10', 'order1', 'u1', cart);
    const rel = await voucherService.safeRelease('order1');
    expect(v.ok).toBe(false);
    expect(r.ok).toBe(false);
    expect(rel.ok).toBe(false);
  });
});
