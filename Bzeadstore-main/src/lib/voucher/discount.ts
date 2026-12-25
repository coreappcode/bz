/**
 * Pure voucher discount & eligibility logic.
 *
 * No database access, no side effects, deterministic. All money is an integer
 * in the smallest currency unit (pence / paise / cents). Never a float.
 *
 * The server (PL/pgSQL RPC) re-implements the same rules inside a transaction;
 * this TypeScript copy is used for client-side preview and is heavily unit
 * tested so both implementations stay in sync.
 */
import {
  type DiscountReason,
  type DiscountResult,
  type Voucher,
  type VoucherCartInput,
  type VoucherCartItem,
  VoucherCartInputSchema,
  DiscountResultSchema,
} from './types';

/** Sum of unitPrice * quantity for eligible items only. */
function sumEligible(
  voucher: Voucher,
  items: VoucherCartItem[],
): { eligibleSubtotal: number; totalSubtotal: number } {
  let eligibleSubtotal = 0;
  let totalSubtotal = 0;

  for (const item of items) {
    const unitPrice = Math.max(0, Math.trunc(item.unitPrice));
    const quantity = Math.max(0, Math.trunc(item.quantity));
    const lineTotal = unitPrice * quantity;
    totalSubtotal += lineTotal;

    if (isItemEligible(voucher, item)) {
      eligibleSubtotal += lineTotal;
    }
  }

  return { eligibleSubtotal, totalSubtotal };
}

/** Whether a single cart item counts toward the voucher's eligible subtotal. */
export function isItemEligible(voucher: Voucher, item: VoucherCartItem): boolean {
  const e = voucher.eligibility ?? {};

  // Excluded products never count.
  const excludedProducts: string[] = Array.isArray(e.excludedProductIds)
    ? e.excludedProductIds
    : [];
  if (excludedProducts.includes(item.productId)) return false;

  // Excluded categories never count.
  const excludedCats: string[] = Array.isArray(e.excludedCategoryIds)
    ? e.excludedCategoryIds
    : [];
  const itemCats = [item.categoryId, ...(item.categoryIds ?? [])].filter(Boolean) as string[];
  if (excludedCats.length > 0) {
    if (itemCats.some((c) => excludedCats.includes(c))) return false;
  }

  // Applicable product whitelist (empty = no restriction).
  const applicableProducts: string[] = Array.isArray(e.applicableProductIds)
    ? e.applicableProductIds
    : [];
  if (applicableProducts.length > 0 && !applicableProducts.includes(item.productId)) {
    return false;
  }

  // Applicable category whitelist (empty = no restriction).
  const applicableCats: string[] = Array.isArray(e.applicableCategoryIds)
    ? e.applicableCategoryIds
    : [];
  if (applicableCats.length > 0 && itemCats.length > 0) {
    if (!itemCats.some((c) => applicableCats.includes(c))) return false;
  }

  return true;
}

/**
 * Compute the discount for a voucher against a cart. Pure.
 *
 * Returns { valid, discountAmount, freeShipping, finalTotal, reason? }.
 * Reasons: CURRENCY_MISMATCH, NOT_ELIGIBLE, MIN_ORDER_NOT_MET.
 */
export function computeDiscount(
  voucher: Voucher,
  rawInput: unknown,
): DiscountResult {
  const input = VoucherCartInputSchema.parse(rawInput) as VoucherCartInput;

  // Currency must match.
  if (input.currency.toUpperCase() !== voucher.currency.toUpperCase()) {
    return {
      valid: false,
      discountAmount: 0,
      freeShipping: false,
      finalTotal: 0,
      reason: 'CURRENCY_MISMATCH' as DiscountReason,
    };
  }

  const { eligibleSubtotal, totalSubtotal } = sumEligible(voucher, input.items);
  const shippingFee = Math.max(0, Math.trunc(input.shippingFee));

  // First-order-only: pure check on the flag (the cart input says whether
  // this is the user's first order; the server re-verifies against the DB).
  if ((voucher.eligibility?.firstOrderOnly ?? false) && !input.isFirstOrder) {
    return {
      valid: false,
      discountAmount: 0,
      freeShipping: false,
      finalTotal: totalSubtotal + shippingFee,
      reason: 'NOT_ELIGIBLE' as DiscountReason,
    };
  }

  // Min order amount (against eligible subtotal).
  if (eligibleSubtotal < (voucher.minOrderAmount ?? 0)) {
    return {
      valid: false,
      discountAmount: 0,
      freeShipping: false,
      finalTotal: totalSubtotal + shippingFee,
      reason: 'MIN_ORDER_NOT_MET' as DiscountReason,
    };
  }

  // ── Discount computation ─────────────────────────────────────────
  let discountAmount = 0;
  let freeShipping = false;

  if (voucher.type === 'FREE_SHIPPING') {
    freeShipping = true;
    discountAmount = shippingFee;
  } else if (voucher.type === 'PERCENTAGE') {
    // Round DOWN: floor(eligibleSubtotal * value / 100).
    discountAmount = Math.floor((eligibleSubtotal * voucher.value) / 100);
    if (voucher.maxDiscountAmount != null && discountAmount > voucher.maxDiscountAmount) {
      discountAmount = voucher.maxDiscountAmount;
    }
  } else if (voucher.type === 'FIXED_AMOUNT') {
    // Never more than the eligible subtotal.
    discountAmount = Math.min(voucher.value, eligibleSubtotal);
    if (voucher.maxDiscountAmount != null && discountAmount > voucher.maxDiscountAmount) {
      discountAmount = voucher.maxDiscountAmount;
    }
  }

  if (discountAmount < 0) discountAmount = 0;

  const finalTotal = Math.max(0, totalSubtotal + shippingFee - discountAmount);

  const result: DiscountResult = {
    valid: true,
    discountAmount,
    freeShipping,
    finalTotal,
  };

  DiscountResultSchema.parse(result);
  return result;
}

export { sumEligible };
