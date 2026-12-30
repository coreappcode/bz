/**
 * Feature flag: VOUCHER_ENABLED.
 *
 * Defaults to `false`. When false, no voucher routes/middleware/frontend
 * elements are active and behaviour is identical to today.
 *
 * Read via Vite env (only `VITE_*` vars are exposed to the client):
 *   VITE_VOUCHER_ENABLED=true
 */
const raw = typeof import.meta !== 'undefined' && import.meta.env
  ? String(import.meta.env.VITE_VOUCHER_ENABLED || '')
  : '';

export const VOUCHER_ENABLED =
  raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';

export function isVoucherEnabled(): boolean {
  return VOUCHER_ENABLED;
}
