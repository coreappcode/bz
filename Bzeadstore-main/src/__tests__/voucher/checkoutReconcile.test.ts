import { describe, it, expect } from 'vitest';
import { voucherFinalTotalMatchesCharged } from '../../pages/user/Checkout';
import { toStripeAmount } from '../../lib/stripeService';

describe('voucherFinalTotalMatchesCharged', () => {
  it('matches when server final_total equals Stripe charged amount (voucher applied)', () => {
    // ₹1000 item + ₹50 shipping, TEST10 ₹100 off → final ₹950 → 95000 paise INR
    expect(voucherFinalTotalMatchesCharged(950, 95000, 'INR')).toBe(true);
    expect(toStripeAmount(950, 'INR')).toBe(95000);
  });

  it('mismatches when charged amount ignores the voucher discount', () => {
    // Server computed ₹950 but Stripe charged ₹1050 (no discount applied)
    expect(voucherFinalTotalMatchesCharged(950, 105000, 'INR')).toBe(false);
  });

  it('returns true when there is no charged amount to compare against', () => {
    expect(voucherFinalTotalMatchesCharged(950, null, 'INR')).toBe(true);
    expect(voucherFinalTotalMatchesCharged(null, 95000, 'INR')).toBe(true);
    expect(voucherFinalTotalMatchesCharged(null, null, 'INR')).toBe(true);
  });

  it('matches for zero-decimal currencies too', () => {
    expect(voucherFinalTotalMatchesCharged(950, 950, 'JPY')).toBe(true);
    expect(voucherFinalTotalMatchesCharged(950, 1050, 'JPY')).toBe(false);
  });
});
