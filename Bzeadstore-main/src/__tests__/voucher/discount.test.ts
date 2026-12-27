import { describe, it, expect } from 'vitest';
import { computeDiscount, isItemEligible } from '../../lib/voucher/discount';
import type { Voucher, VoucherCartInput } from '../../lib/voucher/types';

function baseVoucher(overrides: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v_1',
    code: 'TEST10',
    name: 'Test Voucher',
    type: 'PERCENTAGE',
    value: 10,
    minOrderAmount: 0,
    currency: 'GBP',
    status: 'ACTIVE',
    stackable: false,
    eligibility: {
      applicableProductIds: [],
      applicableCategoryIds: [],
      excludedProductIds: [],
      excludedCategoryIds: [],
      firstOrderOnly: false,
      allowedUserIds: [],
    },
    createdAt: '2026-01-01T00:00:00Z',
    visibility: 'PUBLIC',
    ...overrides,
  };
}

function baseCart(overrides: Partial<VoucherCartInput> = {}): VoucherCartInput {
  return {
    currency: 'GBP',
    shippingFee: 0,
    items: [],
    isFirstOrder: false,
    ...overrides,
  };
}

describe('computeDiscount — pure function', () => {
  describe('PERCENTAGE', () => {
    it('applies percentage to eligible subtotal', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 10 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 2 }], // £20.00 = 2000p
      });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(true);
      expect(result.discountAmount).toBe(200); // 10% of 2000
      expect(result.finalTotal).toBe(1800);
      expect(result.freeShipping).toBe(false);
    });

    it('rounds DOWN to the smallest unit', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 33 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 100, quantity: 3 }], // 300p; 33% = 99p exactly
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(99);
    });

    it('rounds DOWN when fraction results', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 30 }); // value 30
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 100, quantity: 7 }], // 700p; 30% = 210p exactly
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(210);
    });

    it('applies maxDiscountAmount cap', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        maxDiscountAmount: 5000, // £50.00 cap
      });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 20000, quantity: 1 }], // £200 = 20000p; 50% = 10000p → capped at 5000
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(5000);
      expect(result.finalTotal).toBe(15000);
    });

    it('GBP in pence — percent with cap', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 10,
        maxDiscountAmount: 5000,
        currency: 'GBP',
      });
      const cart = baseCart({
        currency: 'GBP',
        items: [{ productId: 'p1', unitPrice: 60000, quantity: 1 }], // £600 = 60000p; 10% = 6000p → capped at 5000
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(5000);
      expect(result.finalTotal).toBe(55000);
    });
  });

  describe('FIXED_AMOUNT', () => {
    it('applies fixed amount discount', () => {
      const voucher = baseVoucher({ type: 'FIXED_AMOUNT', value: 500 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 2 }], // 2000p
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(500);
      expect(result.finalTotal).toBe(1500);
    });

    it('never exceeds the eligible subtotal (fixed above subtotal)', () => {
      const voucher = baseVoucher({ type: 'FIXED_AMOUNT', value: 5000 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }], // 1000p only
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(1000); // capped at eligible subtotal
      expect(result.finalTotal).toBe(0);
    });

    it('applies maxDiscountAmount cap to fixed', () => {
      const voucher = baseVoucher({
        type: 'FIXED_AMOUNT',
        value: 5000,
        maxDiscountAmount: 1000,
      });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 10000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(1000);
      expect(result.finalTotal).toBe(9000);
    });
  });

  describe('FREE_SHIPPING', () => {
    it('zeros the shipping fee; item prices unchanged', () => {
      const voucher = baseVoucher({ type: 'FREE_SHIPPING', value: 0 });
      const cart = baseCart({
        shippingFee: 1500,
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 2 }], // 2000p
      });
      const result = computeDiscount(voucher, cart);
      expect(result.freeShipping).toBe(true);
      expect(result.discountAmount).toBe(1500); // shipping becomes free
      expect(result.finalTotal).toBe(2000); // items only
    });
  });

  describe('eligibility', () => {
    it('counts only eligible items when product rules exist', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: ['p1'], excludedProductIds: [], applicableCategoryIds: [], excludedCategoryIds: [], firstOrderOnly: false, allowedUserIds: [] },
      });
      const cart = baseCart({
        items: [
          { productId: 'p1', unitPrice: 1000, quantity: 1 }, // eligible
          { productId: 'p2', unitPrice: 1000, quantity: 1 }, // not eligible
        ],
      });
      const result = computeDiscount(voucher, cart);
      // eligible subtotal = 1000; 50% = 500; totalSubtotal = 2000
      expect(result.discountAmount).toBe(500);
      expect(result.finalTotal).toBe(1500); // 2000 - 500
    });

    it('excluded products never count', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: ['p2'], applicableCategoryIds: [], excludedCategoryIds: [], firstOrderOnly: false, allowedUserIds: [] },
      });
      const cart = baseCart({
        items: [
          { productId: 'p1', unitPrice: 1000, quantity: 1 },
          { productId: 'p2', unitPrice: 1000, quantity: 1 },
        ],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(500); // only p1 counts: 1000 * 50%
    });

    it('excluded categories never count', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: [], applicableCategoryIds: [], excludedCategoryIds: ['cat-b'], firstOrderOnly: false, allowedUserIds: [] },
      });
      const cart = baseCart({
        items: [
          { productId: 'p1', categoryId: 'cat-a', unitPrice: 1000, quantity: 1 },
          { productId: 'p2', categoryId: 'cat-b', unitPrice: 1000, quantity: 1 },
        ],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(500); // only cat-a item counts
    });

    it('applicable category whitelist', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: [], applicableCategoryIds: ['cat-a'], excludedCategoryIds: [], firstOrderOnly: false, allowedUserIds: [] },
      });
      const cart = baseCart({
        items: [
          { productId: 'p1', categoryId: 'cat-a', unitPrice: 1000, quantity: 1 },
          { productId: 'p2', categoryId: 'cat-b', unitPrice: 1000, quantity: 1 },
        ],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(500); // only cat-a counts
    });

    it('categoryIds array supported', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: [], applicableCategoryIds: ['cat-a'], excludedCategoryIds: [], firstOrderOnly: false, allowedUserIds: [] },
      });
      const cart = baseCart({
        items: [{ productId: 'p1', categoryIds: ['cat-b', 'cat-a'], unitPrice: 1000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(500);
    });

    it('firstOrderOnly rejects non-first orders', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: [], applicableCategoryIds: [], excludedCategoryIds: [], firstOrderOnly: true, allowedUserIds: [] },
      });
      const cart = baseCart({
        isFirstOrder: false,
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe('NOT_ELIGIBLE');
    });

    it('firstOrderOnly accepts first orders', () => {
      const voucher = baseVoucher({
        type: 'PERCENTAGE',
        value: 50,
        eligibility: { applicableProductIds: [], excludedProductIds: [], applicableCategoryIds: [], excludedCategoryIds: [], firstOrderOnly: true, allowedUserIds: [] },
      });
      const cart = baseCart({
        isFirstOrder: true,
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(true);
      expect(result.discountAmount).toBe(500);
    });
  });

  describe('failure reasons', () => {
    it('currency mismatch → CURRENCY_MISMATCH', () => {
      const voucher = baseVoucher({ currency: 'GBP' });
      const cart = baseCart({ currency: 'INR', items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }] });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe('CURRENCY_MISMATCH');
    });

    it('min order not met → MIN_ORDER_NOT_MET', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 10, minOrderAmount: 5000 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }], // 1000p < 5000p
      });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe('MIN_ORDER_NOT_MET');
    });

    it('min order met exactly is valid', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 10, minOrderAmount: 1000 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.valid).toBe(true);
    });
  });

  describe('zero / negative / edge cases', () => {
    it('empty cart → zero discount, zero total', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 10 });
      const result = computeDiscount(voucher, baseCart({ items: [] }));
      expect(result.valid).toBe(true);
      expect(result.discountAmount).toBe(0);
      expect(result.finalTotal).toBe(0);
    });

    it('zero unit price item', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 10 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 0, quantity: 5 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.discountAmount).toBe(0);
      expect(result.finalTotal).toBe(0);
    });

    it('total never below zero', () => {
      const voucher = baseVoucher({ type: 'FIXED_AMOUNT', value: 100000 });
      const cart = baseCart({
        items: [{ productId: 'p1', unitPrice: 100, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.finalTotal).toBe(0);
    });

    it('final total includes shipping', () => {
      const voucher = baseVoucher({ type: 'PERCENTAGE', value: 0 });
      const cart = baseCart({
        shippingFee: 500,
        items: [{ productId: 'p1', unitPrice: 1000, quantity: 1 }],
      });
      const result = computeDiscount(voucher, cart);
      expect(result.finalTotal).toBe(1500);
    });
  });
});

describe('isItemEligible', () => {
  const voucher = baseVoucher({
    eligibility: {
      applicableProductIds: ['p1'],
      applicableCategoryIds: ['cat-a'],
      excludedProductIds: ['p-bad'],
      excludedCategoryIds: ['cat-bad'],
      firstOrderOnly: false,
      allowedUserIds: [],
    },
  });

  it('allows whitelisted product', () => {
    expect(isItemEligible(voucher, { productId: 'p1', unitPrice: 100, quantity: 1 })).toBe(true);
  });

  it('rejects non-whitelisted product when whitelist present', () => {
    expect(isItemEligible(voucher, { productId: 'p2', unitPrice: 100, quantity: 1 })).toBe(false);
  });

  it('rejects excluded product', () => {
    expect(isItemEligible(voucher, { productId: 'p-bad', unitPrice: 100, quantity: 1 })).toBe(false);
  });

  it('rejects excluded category', () => {
    expect(isItemEligible(voucher, { productId: 'p1', categoryId: 'cat-bad', unitPrice: 100, quantity: 1 })).toBe(false);
  });

  it('allows whitelisted category', () => {
    expect(isItemEligible(voucher, { productId: 'p1', categoryId: 'cat-a', unitPrice: 100, quantity: 1 })).toBe(true);
  });
});
