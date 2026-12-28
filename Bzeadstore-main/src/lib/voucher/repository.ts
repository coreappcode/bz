/**
 * Voucher repository — thin wrappers over Supabase RPC calls.
 *
 * All server-side voucher logic lives in PostgreSQL RPC functions
 * (see supabase/migrations/20261222000000_create_voucher_tables.sql) so that
 * redeem/release run inside a single transaction with a row lock on the voucher.
 *
 * Error style matches the rest of the repo: { data, error }.
 */
import { supabase } from '../supabase';
import { fromStripeAmount, toStripeAmount } from '../stripeService';
import { VoucherCartInputSchema } from './types';
import type {
  Voucher,
  VoucherCartInput,
  DiscountResult,
  DiscountReason,
  VoucherListFilters,
  VoucherCreate,
  VoucherUpdate,
  AvailableVoucher,
  VoucherRedemptionList,
} from './types';

type RpcResult<T = unknown> = { data: T | null; error: string | null };

function rpcError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error ?? 'Unknown error');
}

/** Read a field from an RPC response, preferring the snake_case server key
 *  and falling back to the camelCase key if present. */
function rpcField<T>(raw: Record<string, unknown> | null | undefined, snake: string, camel: string): T | undefined {
  if (!raw) return undefined;
  const v = raw[snake];
  if (v !== undefined) return v as T;
  return raw[camel] as T | undefined;
}

/** Convert frontend camelCase VoucherCartInput to the snake_case cart the voucher RPCs expect. */
export function toRpcCart(cart: VoucherCartInput) {
  return {
    currency: cart.currency,
    shipping_fee: toStripeAmount(cart.shippingFee ?? 0, cart.currency),
    is_first_order: cart.isFirstOrder ?? false,
    items: cart.items.map((i) => ({
      product_id: i.productId,
      quantity: i.quantity,
      category_id: i.categoryId ?? null,
      category_ids: i.categoryIds ?? [],
      unit_price: toStripeAmount(i.unitPrice, cart.currency),
    })),
  };
}

/** Validate a voucher code against a server-built cart. Changes nothing. */
export async function validateVoucher(
  code: string,
  cart: VoucherCartInput,
  userId: string | null,
): Promise<RpcResult<DiscountResult>> {
  VoucherCartInputSchema.parse(cart); // throw early on malformed input
  const { data, error } = await supabase.rpc('voucher_validate', {
    p_code: code,
    p_cart: toRpcCart(cart),
    p_user_id: userId ?? null,
  });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as DiscountResult) || null;
  // Server returns snake_case (discount_amount, final_total, free_shipping,
  // valid, reason); fall back to camelCase keys if present.
  const discountAmount = rpcField<number>(raw, 'discount_amount', 'discountAmount') ?? 0;
  const finalTotal = rpcField<number>(raw, 'final_total', 'finalTotal') ?? 0;
  const freeShipping = Boolean(rpcField<boolean>(raw, 'free_shipping', 'freeShipping'));
  const valid = Boolean(rpcField<boolean>(raw, 'valid', 'valid'));
  const reason = rpcField<DiscountReason>(raw, 'reason', 'reason');
  // Convert server paise/minor units to display rupees at the boundary.
  return {
    data: raw
      ? {
          valid,
          reason,
          discountAmount: fromStripeAmount(discountAmount, cart.currency),
          finalTotal: fromStripeAmount(finalTotal, cart.currency),
          freeShipping,
        }
      : null,
    error: null,
  };
}

/**
 * Redeem a voucher for an order. Atomic (row lock), idempotent per orderId.
 * Only called from checkout paths (server-side).
 */
export async function redeemVoucher(
  code: string,
  orderId: string,
  userId: string,
  cart: VoucherCartInput,
): Promise<RpcResult<{ ok: boolean; discountAmount: number; freeShipping: boolean; finalTotal: number; redemptionId: string | null; idempotent: boolean; reason?: string }>> {
  VoucherCartInputSchema.parse(cart);
  const { data, error } = await supabase.rpc('voucher_redeem', {
    p_code: code,
    p_order_id: orderId,
    p_user_id: userId,
    p_cart: toRpcCart(cart),
  });
  if (error) return { data: null, error: rpcError(error) };
  const raw = data as {
    ok: boolean;
    discountAmount: number;
    freeShipping: boolean;
    finalTotal: number;
    redemption_id: string | null;
    idempotent: boolean;
    reason?: string;
  } | null;
  // Server returns snake_case (discount_amount, final_total, free_shipping,
  // redemption_id); fall back to camelCase keys if present.
  const ok = Boolean(rpcField<boolean>(raw, 'ok', 'ok'));
  const idempotent = Boolean(rpcField<boolean>(raw, 'idempotent', 'idempotent'));
  const redemptionId = rpcField<string>(raw, 'redemption_id', 'redemptionId') ?? null;
  const discountAmount = rpcField<number>(raw, 'discount_amount', 'discountAmount') ?? 0;
  const finalTotal = rpcField<number>(raw, 'final_total', 'finalTotal') ?? 0;
  const freeShipping = Boolean(rpcField<boolean>(raw, 'free_shipping', 'freeShipping'));
  const reason = rpcField<DiscountReason>(raw, 'reason', 'reason');
  return {
    data: raw
      ? {
          ok,
          idempotent,
          redemptionId,
          discountAmount: fromStripeAmount(discountAmount, cart.currency),
          freeShipping,
          finalTotal: fromStripeAmount(finalTotal, cart.currency),
          reason,
        }
      : null,
    error: null,
  };
}

/** Release a voucher redemption by orderId (cancelled/failed/refunded orders). Idempotent. */
export async function releaseVoucher(orderId: string): Promise<RpcResult<{ ok: boolean; released: boolean }>> {
  const { data, error } = await supabase.rpc('voucher_release', { p_order_id: orderId });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; released: boolean }) || null, error: null };
}

/** Customer: list vouchers available for the current cart. */
export async function getAvailableVouchers(cart: VoucherCartInput): Promise<RpcResult<{ ok: boolean; vouchers: AvailableVoucher[] }>> {
  VoucherCartInputSchema.parse(cart);
  const { data, error } = await supabase.rpc('voucher_available', { p_cart: toRpcCart(cart) });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as { ok: boolean; vouchers: AvailableVoucher[] }) || null;
  // Convert server paise/minor units to display rupees at the boundary.
  // Never throw when the server returns null or a response without the list.
  return {
    data: {
      ok: raw?.ok ?? false,
      vouchers: (raw?.vouchers ?? []).map((v) => ({
        ...v,
        discount_amount: fromStripeAmount(v.discount_amount, v.currency),
        final_total: fromStripeAmount(v.final_total, v.currency),
      })),
    },
    error: null,
  };
}

/** Admin: create a voucher. */
export async function createVoucher(input: VoucherCreate): Promise<RpcResult<{ ok: boolean; id: string; code: string }>> {
  const { data, error } = await supabase.rpc('voucher_admin_create', {
    p: input,
  });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; id: string; code: string }) || null, error: null };
}

/** Admin: update a voucher (immutable fields guarded server-side). */
export async function updateVoucher(id: string, input: VoucherUpdate): Promise<RpcResult<{ ok: boolean; id: string }>> {
  const { data, error } = await supabase.rpc('voucher_admin_update', {
    p_id: id,
    p: input,
  });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; id: string }) || null, error: null };
}

/** Admin: pause a voucher. */
export async function pauseVoucher(id: string): Promise<RpcResult<{ ok: boolean; id: string; status: string }>> {
  const { data, error } = await supabase.rpc('voucher_admin_pause', { p_id: id });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; id: string; status: string }) || null, error: null };
}

/** Admin: activate a voucher. */
export async function activateVoucher(id: string): Promise<RpcResult<{ ok: boolean; id: string; status: string }>> {
  const { data, error } = await supabase.rpc('voucher_admin_activate', { p_id: id });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; id: string; status: string }) || null, error: null };
}

/** Admin: soft-delete a voucher. */
export async function deleteVoucher(id: string): Promise<RpcResult<{ ok: boolean; id: string }>> {
  const { data, error } = await supabase.rpc('voucher_admin_delete', { p_id: id });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; id: string }) || null, error: null };
}

/** Admin: list vouchers with search, filters, sort, pagination. */
export async function listVouchers(filters: VoucherListFilters): Promise<RpcResult<{ ok: boolean; data: Voucher[]; total: number; page: number; limit: number }>> {
  const { data, error } = await supabase.rpc('voucher_admin_list', { p: filters });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as { ok: boolean; data: unknown[]; total: number; page: number; limit: number }) || null;
  return {
    data: {
      ok: raw?.ok ?? false,
      data: (raw?.data ?? []).map((row: any) => ({
        ...row,
        redeemedCount: row.redeemed_count != null ? Number(row.redeemed_count) : 0,
      })) as Voucher[],
      total: raw?.total ?? 0,
      page: raw?.page ?? 0,
      limit: raw?.limit ?? 0,
    },
    error: null,
  };
}

/** Admin: voucher details with usage stats. */
export async function getVoucherDetails(id: string): Promise<RpcResult<{ ok: boolean; [key: string]: unknown }>> {
  const { data, error } = await supabase.rpc('voucher_admin_details', { p_id: id });
  if (error) return { data: null, error: rpcError(error) };
  return { data: (data as { ok: boolean; [key: string]: unknown }) || null, error: null };
}

/** Admin: list redemptions for a voucher with pagination. */
export async function getVoucherRedemptions(
  voucherId: string,
  page: number,
  limit: number,
): Promise<RpcResult<VoucherRedemptionList>> {
  const { data, error } = await supabase.rpc('voucher_admin_redemptions', {
    p_voucher_id: voucherId,
    p_page: page,
    p_limit: limit,
  });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as VoucherRedemptionList) || null;
  // Convert server paise/minor units to display rupees at the boundary.
  // Never throw when the server returns null or a response without the list.
  return {
    data: {
      ok: raw?.ok ?? false,
      data: (raw?.data ?? []).map((r) => ({
        ...r,
        discount_amount: fromStripeAmount(r.discount_amount, r.currency),
      })),
      total: raw?.total ?? 0,
      page: raw?.page ?? 0,
      limit: raw?.limit ?? 0,
    },
    error: null,
  };
}

/** Admin: bulk-generate N unique codes from a template. */
export async function bulkGenerateVouchers(
  template: Record<string, unknown>,
  count: number,
): Promise<RpcResult<{ ok: boolean; created: number; duplicates: number; requested: number }>> {
  const { data, error } = await supabase.rpc('voucher_bulk_generate', {
    p_template: template,
    p_count: count,
  });
  if (error) return { data: null, error: rpcError(error) };
  return {
    data: (data as { ok: boolean; created: number; duplicates: number; requested: number }) || null,
    error: null,
  };
}

/** Admin: campaign summary. */
export async function listCampaigns(): Promise<RpcResult<{ ok: boolean; campaigns: unknown[] }>> {
  const { data, error } = await supabase.rpc('voucher_campaign_summary', {});
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as { ok: boolean; campaigns: unknown[] }) || null;
  // Convert money columns to rupees at the boundary; never throw on null/missing list.
  const campaigns = (raw?.campaigns ?? []).map((c: any) => ({
    ...c,
    total_discount_amount: c.total_discount_amount != null
      ? fromStripeAmount(c.total_discount_amount, 'INR')
      : 0,
  }));
  return {
    data: {
      ok: raw?.ok ?? false,
      campaigns,
    },
    error: null,
  };
}

/** Admin: campaign codes as CSV. */
export async function getCampaignCodesCsv(campaign: string): Promise<RpcResult<{ ok: boolean; csv: string }>> {
  const { data, error } = await supabase.rpc('voucher_campaign_codes_csv', { p_campaign: campaign });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as { ok: boolean; csv: string }) || null;
  return { data: { ok: raw?.ok ?? false, csv: raw?.csv ?? '' }, error: null };
}

/** Admin: campaign redemptions as CSV. */
export async function getCampaignRedemptionsCsv(campaign: string): Promise<RpcResult<{ ok: boolean; csv: string }>> {
  const { data, error } = await supabase.rpc('voucher_campaign_redemptions_csv', { p_campaign: campaign });
  if (error) return { data: null, error: rpcError(error) };
  const raw = (data as { ok: boolean; csv: string }) || null;
  return { data: { ok: raw?.ok ?? false, csv: raw?.csv ?? '' }, error: null };
}
