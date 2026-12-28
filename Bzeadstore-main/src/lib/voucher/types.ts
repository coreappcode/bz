/**
 * Voucher types + zod validation.
 *
 * Money from the server (RPC responses) is an integer in the smallest
 * currency unit (pence/paise/cents). The voucher repository converts
 * server paise to display rupees at the boundary via fromStripeAmount, so
 * everything the UI receives from src/lib/voucher is in rupees/display units.
 * IDs are strings; numeric IDs are converted at the boundary with String(id).
 */
import { z } from 'zod';

export const VoucherType = z.enum(['PERCENTAGE', 'FIXED_AMOUNT', 'FREE_SHIPPING']);
export type VoucherType = z.infer<typeof VoucherType>;

export const VoucherVisibility = z.enum(['PUBLIC', 'LINK_ONLY']);
export type VoucherVisibility = z.infer<typeof VoucherVisibility>;

export const VoucherStatus = z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED']);
export type VoucherStatus = z.infer<typeof VoucherStatus>;

export const RedemptionStatus = z.enum(['RESERVED', 'REDEEMED', 'RELEASED']);
export type RedemptionStatus = z.infer<typeof RedemptionStatus>;

export const DiscountReason = z.enum([
  'NOT_FOUND',
  'NOT_STARTED',
  'EXPIRED',
  'PAUSED',
  'MIN_ORDER_NOT_MET',
  'USAGE_LIMIT_REACHED',
  'USER_LIMIT_REACHED',
  'NOT_ELIGIBLE',
  'NOT_STACKABLE',
  'CURRENCY_MISMATCH',
]);
export type DiscountReason = z.infer<typeof DiscountReason>;

// ── Voucher (server shape) ──────────────────────────────────────────

export const VoucherEligibilitySchema = z.object({
  applicableProductIds: z.array(z.string()).default([]),
  applicableCategoryIds: z.array(z.string()).default([]),
  excludedProductIds: z.array(z.string()).default([]),
  excludedCategoryIds: z.array(z.string()).default([]),
  firstOrderOnly: z.boolean().default(false),
  allowedUserIds: z.array(z.string()).default([]),
});
export type VoucherEligibility = z.infer<typeof VoucherEligibilitySchema>;

const defaultEligibility = {
  applicableProductIds: [] as string[],
  applicableCategoryIds: [] as string[],
  excludedProductIds: [] as string[],
  excludedCategoryIds: [] as string[],
  firstOrderOnly: false,
  allowedUserIds: [] as string[],
};

export const VoucherSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().optional(),
  type: VoucherType,
  value: z.number().int(),
  maxDiscountAmount: z.number().int().nonnegative().optional(),
  minOrderAmount: z.number().int().nonnegative().default(0),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
  status: VoucherStatus,
  usageLimitTotal: z.number().int().nonnegative().optional(),
  usageLimitPerUser: z.number().int().nonnegative().optional(),
  eligibility: VoucherEligibilitySchema.default(defaultEligibility),
  stackable: z.boolean().default(false),
  currency: z.string().length(3),
  campaign: z.string()
    .min(1)
    .max(40)
    .regex(/^[A-Z0-9_-]+$/, 'Campaign must match ^[A-Z0-9_-]{1,40}$')
    .optional()
    .nullable(),
  visibility: VoucherVisibility.default('PUBLIC'),
  redeemedCount: z.number().int().nonnegative().optional(),
  createdBy: z.string().optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  deletedAt: z.string().datetime().optional(),
});
export type Voucher = z.infer<typeof VoucherSchema>;

// ── Cart input (server builds this; frontend never sends trusted totals) ─

export const VoucherCartItemSchema = z.object({
  productId: z.string(),
  categoryId: z.string().optional(),
  categoryIds: z.array(z.string()).optional(),
  unitPrice: z.number().int().nonnegative(),
  quantity: z.number().int().positive(),
});
export type VoucherCartItem = z.infer<typeof VoucherCartItemSchema>;

export const VoucherCartInputSchema = z.object({
  currency: z.string().length(3),
  shippingFee: z.number().int().nonnegative().default(0),
  items: z.array(VoucherCartItemSchema),
  userId: z.string().optional(),
  isFirstOrder: z.boolean().default(false),
});
export type VoucherCartInput = z.infer<typeof VoucherCartInputSchema>;

// ── Discount result ─────────────────────────────────────────────────

export const DiscountResultSchema = z.object({
  valid: z.boolean(),
  discountAmount: z.number().int().nonnegative(),
  freeShipping: z.boolean(),
  finalTotal: z.number().int().nonnegative(),
  reason: DiscountReason.optional(),
});
export type DiscountResult = z.infer<typeof DiscountResultSchema>;

// ── Redemption ──────────────────────────────────────────────────────

export const RedemptionSchema = z.object({
  id: z.string(),
  voucherId: z.string(),
  orderId: z.string(),
  userId: z.string(),
  discountAmount: z.number().int().nonnegative(),
  currency: z.string().length(3),
  status: RedemptionStatus,
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  releasedAt: z.string().datetime().optional(),
});
export type Redemption = z.infer<typeof RedemptionSchema>;

// ── Admin input schemas ─────────────────────────────────────────────

export const VoucherCreateSchema = z.object({
  code: z.string()
    .min(4, 'Code must be at least 4 characters')
    .max(40, 'Code must not exceed 40 characters')
    .regex(/^[A-Z0-9_-]+$/, 'Code may only contain A-Z, 0-9, hyphens and underscores')
    .trim()
    .optional(),
  name: z.string().min(1, 'Name is required').max(200, 'Name must not exceed 200 characters').trim(),
  description: z.string().max(1000).optional().default(''),
  type: VoucherType,
  value: z.number().int(),
  maxDiscountAmount: z.number().int().nonnegative().optional(),
  minOrderAmount: z.number().int().nonnegative().default(0),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
  status: VoucherStatus.default('DRAFT'),
  usageLimitTotal: z.number().int().nonnegative().optional(),
  usageLimitPerUser: z.number().int().nonnegative().optional(),
  eligibility: VoucherEligibilitySchema.default(defaultEligibility),
  stackable: z.boolean().default(false),
  currency: z.string().length(3, 'Currency must be a 3-letter ISO code').default('INR'),
  campaign: z.string()
    .regex(/^[A-Z0-9_-]{1,40}$/, 'Campaign must match ^[A-Z0-9_-]{1,40}$')
    .optional()
    .nullable(),
  visibility: VoucherVisibility.optional().default('PUBLIC'),
  createdBy: z.string(),
})
.refine(
  (data) => data.visibility === 'LINK_ONLY' || !!data.code,
  {
    path: ['code'],
    message: 'Code is required unless visibility is LINK_ONLY',
  }
);
export type VoucherCreate = z.infer<typeof VoucherCreateSchema>;

// value validation is type-dependent (handled in service):
//   PERCENTAGE: 1..100
//   FIXED_AMOUNT: >= 0
//   FREE_SHIPPING: ignored

export const VoucherUpdateSchema = z.object({
  name: z.string().min(1).max(200).trim().optional(),
  description: z.string().max(1000).optional(),
  value: z.number().int().optional(),
  maxDiscountAmount: z.number().int().nonnegative().optional().nullable(),
  minOrderAmount: z.number().int().nonnegative().optional(),
  startsAt: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  status: VoucherStatus.optional(),
  usageLimitTotal: z.number().int().nonnegative().optional().nullable(),
  usageLimitPerUser: z.number().int().nonnegative().optional().nullable(),
  eligibility: VoucherEligibilitySchema.optional(),
  stackable: z.boolean().optional(),
  campaign: z.string().regex(/^[A-Z0-9_-]{1,40}$/).optional().nullable(),
  visibility: VoucherVisibility.optional(),
});
export type VoucherUpdate = z.infer<typeof VoucherUpdateSchema>;

// Fields forbidden to change once a voucher has redemptions.
export const IMMUTABLE_AFTER_REDEMPTION = [
  'type',
  'value',
  'currency',
  'code',
] as const;

export const VoucherListFiltersSchema = z.object({
  search: z.string().optional(),
  status: z.array(VoucherStatus).optional(),
  type: z.array(VoucherType).optional(),
  campaign: z.string().optional(),
  page: z.number().min(1).default(1),
  limit: z.number().min(1).max(100).default(20),
  sort: z.string().default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type VoucherListFilters = z.infer<typeof VoucherListFiltersSchema>;

export type AvailableVoucher = {
  code: string;
  name: string;
  description: string;
  type: string;
  value: number;
  max_discount_amount?: number;
  currency: string;
  discount_amount: number;
  free_shipping: boolean;
  final_total: number;
  hint?: string | null;
  reason?: string | null;
};

// ── Admin: voucher redemptions list (paginated) ─────────────────────────

export const VoucherRedemptionListItemSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  order_number: z.string(),
  user_id: z.string(),
  customer_name: z.string().nullable(),
  customer_email: z.string().nullable(),
  discount_amount: z.number().int().nonnegative(),
  currency: z.string().length(3),
  status: RedemptionStatus,
  created_at: z.string().datetime(),
  released_at: z.string().datetime().nullable(),
});
export type VoucherRedemptionListItem = z.infer<typeof VoucherRedemptionListItemSchema>;

export const VoucherRedemptionListSchema = z.object({
  ok: z.boolean(),
  data: z.array(VoucherRedemptionListItemSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
});
export type VoucherRedemptionList = z.infer<typeof VoucherRedemptionListSchema>;

// ── Safe wrapper result ─────────────────────────────────────────────

export interface SafeResult<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T | null;
}
