/**
 * Voucher service layer.
 *
 * Coordinates the feature flag, input validation, the repository (Supabase RPC),
 * and the safe wrappers used by checkout paths. Checkout wrappers (safeValidate,
 * safeRedeem, safeRelease) never throw, time out at ~3s, and return { ok, error }
 * so a voucher failure can never break order placement or payment.
 */
import {
  type DiscountResult,
  type Voucher,
  type VoucherCartInput,
  type VoucherListFilters,
  type VoucherCreate,
  type VoucherUpdate,
  type AvailableVoucher,
  type VoucherRedemptionList,
  type SafeResult,
} from './types';
import { VOUCHER_ENABLED } from './flag';
import * as voucherRepository from './repository';

/** Require the feature flag. Returns a standard disabled error when off. */
function requireFlag<T>(): SafeResult<T> {
  if (!VOUCHER_ENABLED) {
    return { ok: false, error: 'Vouchers are disabled' };
  }
  return null as unknown as SafeResult<T>;
}

/** Per-request timeout (~3s) for voucher calls in checkout paths. */
const VOUCHER_TIMEOUT_MS = 3000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const p = Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Voucher request timed out')), ms);
    }),
  ]);
  return p.finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// ──────────────────────────── customer-facing (checkout) ───────────────

export async function validateVoucher(
  code: string,
  cart: VoucherCartInput,
  userId: string | null,
): Promise<SafeResult<DiscountResult>> {
  const flag = requireFlag<DiscountResult>();
  if (flag) return flag;
  try {
    const result = await withTimeout(
      voucherRepository.validateVoucher(code, cart, userId),
      VOUCHER_TIMEOUT_MS,
    );
    if (result.error) return { ok: false, error: result.error };
    if (!result.data?.valid) {
      return { ok: false, error: result.data?.reason ?? 'Voucher not valid' };
    }
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Voucher validation failed' };
  }
}

export async function redeemVoucher(
  code: string,
  orderId: string,
  userId: string,
  cart: VoucherCartInput,
): Promise<SafeResult<{
  ok: boolean;
  discountAmount: number;
  freeShipping: boolean;
  finalTotal: number;
  redemptionId: string | null;
  idempotent: boolean;
  reason?: string;
}>> {
  const flag = requireFlag();
  if (flag) return flag as SafeResult<{
    ok: boolean; discountAmount: number; freeShipping: boolean;
    finalTotal: number; redemptionId: string | null; idempotent: boolean; reason?: string;
  }>;
  try {
    const result = await withTimeout(
      voucherRepository.redeemVoucher(code, orderId, userId, cart),
      VOUCHER_TIMEOUT_MS,
    );
    if (result.error) return { ok: false, error: result.error };
    if (!result.data?.ok) {
      return { ok: false, error: result.data?.reason ?? 'Voucher redemption rejected' };
    }
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Voucher redemption failed' };
  }
}

export async function releaseVoucher(orderId: string): Promise<SafeResult<{ ok: boolean; released: boolean }>> {
  const flag = requireFlag<{ ok: boolean; released: boolean }>();
  if (flag) return flag;
  try {
    const result = await withTimeout(
      voucherRepository.releaseVoucher(orderId),
      VOUCHER_TIMEOUT_MS,
    );
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Voucher release failed' };
  }
}

// ──────────────────────────── safe wrappers (never throw) ──────────────

/** safeValidate: wraps validateVoucher; never throws; logs a warning. */
export async function safeValidate(
  code: string,
  cart: VoucherCartInput,
  userId: string | null,
): Promise<SafeResult<DiscountResult>> {
  try {
    return await validateVoucher(code, cart, userId);
  } catch (err) {
    console.warn('[voucher] safeValidate failed:', err instanceof Error ? err.message : err);
    return { ok: false, error: 'Voucher validation unavailable' };
  }
}

/** safeRedeem: wraps redeemVoucher; never throws; logs a warning. */
export async function safeRedeem(
  code: string,
  orderId: string,
  userId: string,
  cart: VoucherCartInput,
): Promise<SafeResult<{
  ok: boolean; discountAmount: number; freeShipping: boolean;
  finalTotal: number; redemptionId: string | null; idempotent: boolean; reason?: string;
}>> {
  try {
    return await redeemVoucher(code, orderId, userId, cart);
  } catch (err) {
    console.warn('[voucher] safeRedeem failed:', err instanceof Error ? err.message : err);
    return { ok: false, error: 'Voucher redemption unavailable' };
  }
}

/** safeRelease: wraps releaseVoucher; never throws; logs a warning. */
export async function safeRelease(
  orderId: string,
): Promise<SafeResult<{ ok: boolean; released: boolean }>> {
  try {
    return await releaseVoucher(orderId);
  } catch (err) {
    console.warn('[voucher] safeRelease failed:', err instanceof Error ? err.message : err);
    return { ok: false, error: 'Voucher release unavailable' };
  }
}

/** availableVouchers: lists vouchers usable for the current cart (flag-guarded). */
export async function availableVouchers(
  cart: VoucherCartInput,
): Promise<SafeResult<AvailableVoucher[]>> {
  const flag = requireFlag<AvailableVoucher[]>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.getAvailableVouchers(cart);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data?.vouchers ?? [] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Available vouchers unavailable' };
  }
}

// ──────────────────────────── admin operations ─────────────────────────

export async function adminCreateVoucher(input: VoucherCreate): Promise<SafeResult<{ ok: boolean; id: string; code: string }>> {
  const flag = requireFlag();
  if (flag) return flag as SafeResult<{ ok: boolean; id: string; code: string }>;
  try {
    const result = await voucherRepository.createVoucher(input);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Create voucher failed' };
  }
}

export async function adminUpdateVoucher(id: string, input: VoucherUpdate): Promise<SafeResult<{ ok: boolean; id: string }>> {
  const flag = requireFlag<{ ok: boolean; id: string }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.updateVoucher(id, input);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Update voucher failed' };
  }
}

export async function adminPauseVoucher(id: string): Promise<SafeResult<{ ok: boolean; id: string; status: string }>> {
  const flag = requireFlag<{ ok: boolean; id: string; status: string }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.pauseVoucher(id);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Pause voucher failed' };
  }
}

export async function adminActivateVoucher(id: string): Promise<SafeResult<{ ok: boolean; id: string; status: string }>> {
  const flag = requireFlag<{ ok: boolean; id: string; status: string }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.activateVoucher(id);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Activate voucher failed' };
  }
}

export async function adminDeleteVoucher(id: string): Promise<SafeResult<{ ok: boolean; id: string }>> {
  const flag = requireFlag<{ ok: boolean; id: string }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.deleteVoucher(id);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delete voucher failed' };
  }
}

export async function adminListVouchers(filters: VoucherListFilters): Promise<SafeResult<{ ok: boolean; data: Voucher[]; total: number; page: number; limit: number }>> {
  const flag = requireFlag<{ ok: boolean; data: Voucher[]; total: number; page: number; limit: number }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.listVouchers(filters);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'List vouchers failed' };
  }
}

export async function adminGetVoucherDetails(id: string): Promise<SafeResult<{ ok: boolean; [key: string]: unknown }>> {
  const flag = requireFlag<{ ok: boolean; [key: string]: unknown }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.getVoucherDetails(id);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Get voucher details failed' };
  }
}

export async function adminGetVoucherRedemptions(
  voucherId: string,
  page: number,
  limit: number,
): Promise<SafeResult<VoucherRedemptionList>> {
  const flag = requireFlag<VoucherRedemptionList>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.getVoucherRedemptions(voucherId, page, limit);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Get voucher redemptions failed' };
  }
}

export async function adminBulkGenerateVouchers(
  template: Record<string, unknown>,
  count: number,
): Promise<SafeResult<{ ok: boolean; created: number; duplicates: number; requested: number }>> {
  const flag = requireFlag<{ ok: boolean; created: number; duplicates: number; requested: number }>();
  if (flag) return flag;
  try {
    const result = await voucherRepository.bulkGenerateVouchers(template, count);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Bulk generate failed' };
  }
}

export async function adminListCampaigns(): Promise<SafeResult<{ ok: boolean; campaigns: unknown[] }>> {
  const flag = requireFlag<{ ok: boolean; campaigns: unknown[] }>();
  if (flag) return flag;
  try {
    const result = await withTimeout(voucherRepository.listCampaigns(), VOUCHER_TIMEOUT_MS);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'List campaigns failed' };
  }
}

export async function adminGetCampaignCodesCsv(campaign: string): Promise<SafeResult<{ ok: boolean; csv: string }>> {
  const flag = requireFlag<{ ok: boolean; csv: string }>();
  if (flag) return flag;
  try {
    const result = await withTimeout(voucherRepository.getCampaignCodesCsv(campaign), VOUCHER_TIMEOUT_MS);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Get campaign codes CSV failed' };
  }
}

export async function adminGetCampaignRedemptionsCsv(campaign: string): Promise<SafeResult<{ ok: boolean; csv: string }>> {
  const flag = requireFlag<{ ok: boolean; csv: string }>();
  if (flag) return flag;
  try {
    const result = await withTimeout(voucherRepository.getCampaignRedemptionsCsv(campaign), VOUCHER_TIMEOUT_MS);
    if (result.error) return { ok: false, error: result.error };
    return { ok: true, data: result.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Get campaign redemptions CSV failed' };
  }
}

export { computeDiscount, isItemEligible } from './discount';
export { VOUCHER_ENABLED, isVoucherEnabled } from './flag';
export type { Voucher, VoucherCartInput, DiscountResult };
