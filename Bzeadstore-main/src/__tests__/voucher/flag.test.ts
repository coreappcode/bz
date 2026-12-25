import { describe, it, expect } from 'vitest';

// No env stub here → VITE_VOUCHER_ENABLED is undefined → flag defaults to false.
describe('voucher feature flag', () => {
  it('defaults to false when VITE_VOUCHER_ENABLED is not set', async () => {
    const { VOUCHER_ENABLED, isVoucherEnabled } = await import('../../lib/voucher/flag');
    expect(VOUCHER_ENABLED).toBe(false);
    expect(isVoucherEnabled()).toBe(false);
  });
});
