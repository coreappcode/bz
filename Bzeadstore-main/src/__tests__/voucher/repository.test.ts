import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VoucherCreate } from '../../lib/voucher/types';

vi.stubEnv('VITE_VOUCHER_ENABLED', 'true');

const mockRpc = vi.fn();
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: mockRpc },
}));

let voucherModule: typeof import('../../lib/voucher/repository');
let toRpcAdminPayload: typeof voucherModule.toRpcAdminPayload;
let createVoucher: typeof voucherModule.createVoucher;
let updateVoucher: typeof voucherModule.updateVoucher;

beforeEach(async () => {
  vi.restoreAllMocks();
  mockRpc.mockReset();
  voucherModule = await import('../../lib/voucher/repository');
  toRpcAdminPayload = voucherModule.toRpcAdminPayload;
  createVoucher = voucherModule.createVoucher;
  updateVoucher = voucherModule.updateVoucher;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toRpcAdminPayload — camelCase admin keys -> snake_case RPC keys', () => {
  it('maps the camelCase keys to snake_case and leaves single-word keys untouched', () => {
    const out = toRpcAdminPayload({
      code: 'SUMMER20',
      name: 'Summer Sale',
      description: 'desc',
      type: 'PERCENTAGE',
      value: 20,
      currency: 'INR',
      campaign: 'E2E',
      visibility: 'PUBLIC',
      status: 'ACTIVE',
      eligibility: { applicableProductIds: [], firstOrderOnly: false },
      stackable: false,
      usageLimitTotal: 10,
      usageLimitPerUser: 2,
      expiresAt: '2027-06-01T00:00:00Z',
      startsAt: '2026-12-01T00:00:00Z',
      minOrderAmount: 500,
      maxDiscountAmount: 100,
      createdBy: 'admin',
    });

    expect(out).toEqual({
      code: 'SUMMER20',
      name: 'Summer Sale',
      description: 'desc',
      type: 'PERCENTAGE',
      value: 20,
      currency: 'INR',
      campaign: 'E2E',
      visibility: 'PUBLIC',
      status: 'ACTIVE',
      eligibility: { applicableProductIds: [], firstOrderOnly: false },
      stackable: false,
      usage_limit_total: 10,
      usage_limit_per_user: 2,
      expires_at: '2027-06-01T00:00:00Z',
      starts_at: '2026-12-01T00:00:00Z',
      min_order_amount: 500,
      max_discount_amount: 100,
      created_by: 'admin',
    });
    // no camelCase spelling of the mapped keys is sent
    expect(out.usageLimitTotal).toBeUndefined();
    expect(out.usageLimitPerUser).toBeUndefined();
    expect(out.expiresAt).toBeUndefined();
    expect(out.startsAt).toBeUndefined();
    expect(out.minOrderAmount).toBeUndefined();
    expect(out.maxDiscountAmount).toBeUndefined();
    expect(out.createdBy).toBeUndefined();
  });

  it('drops undefined values and empty-string dates', () => {
    const out = toRpcAdminPayload({
      code: 'X',
      name: 'N',
      type: 'PERCENTAGE',
      value: 10,
      currency: 'INR',
      createdBy: undefined,
      usageLimitTotal: undefined,
      maxDiscountAmount: undefined,
      expiresAt: '',
      startsAt: '',
      status: 'DRAFT',
      visibility: 'PUBLIC',
    });
    expect(out).toEqual({
      code: 'X',
      name: 'N',
      type: 'PERCENTAGE',
      value: 10,
      currency: 'INR',
      status: 'DRAFT',
      visibility: 'PUBLIC',
    });
    expect(out.createdBy).toBeUndefined();
    expect(out.usage_limit_total).toBeUndefined();
    expect(out.expires_at).toBeUndefined();
    expect(out.starts_at).toBeUndefined();
  });
});

const baseInput: VoucherCreate = {
  name: 'Test Voucher',
  code: 'TEST20',
  description: '',
  type: 'PERCENTAGE',
  value: 20,
  minOrderAmount: 0,
  status: 'DRAFT',
  eligibility: {
    applicableProductIds: [],
    applicableCategoryIds: [],
    excludedProductIds: [],
    excludedCategoryIds: [],
    firstOrderOnly: false,
    allowedUserIds: [],
  },
  stackable: false,
  currency: 'INR',
  campaign: undefined,
  visibility: 'PUBLIC',
  createdBy: 'admin',
};

describe('createVoucher / updateVoucher surface ok:false RPC errors', () => {
  it('createVoucher returns { data: null, error } when the RPC returns ok:false', async () => {
    mockRpc.mockResolvedValue({ data: { ok: false, error: 'code is required' }, error: null });

    const res = await createVoucher(baseInput);

    expect(res).toEqual({ data: null, error: 'code is required' });
    // the payload sent to the RPC uses snake_case keys
    const p = mockRpc.mock.calls[0][1].p;
    expect(p.created_by).toBe('admin');
    expect(p.createdBy).toBeUndefined();
    expect(p.usage_limit_total).toBeUndefined();
  });

  it('createVoucher returns the data when the RPC returns ok:true', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true, id: 'v1', code: 'TEST20' }, error: null });

    const res = await createVoucher(baseInput);

    expect(res).toEqual({ data: { ok: true, id: 'v1', code: 'TEST20' }, error: null });
  });

  it('updateVoucher returns { data: null, error } when the RPC returns ok:false', async () => {
    mockRpc.mockResolvedValue({ data: { ok: false, error: 'Cannot change value once the voucher has redemptions' }, error: null });

    const res = await updateVoucher('v1', { name: 'Test Voucher' });

    expect(res).toEqual({
      data: null,
      error: 'Cannot change value once the voucher has redemptions',
    });
  });

  it('updateVoucher returns the data when the RPC returns ok:true', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true, id: 'v1' }, error: null });

    const res = await updateVoucher('v1', { name: 'Test Voucher' });

    expect(res).toEqual({ data: { ok: true, id: 'v1' }, error: null });
  });
});
