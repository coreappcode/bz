/**
 * Parses a voucher code from a deep-link URL.
 *
 * Returns the trimmed "voucher" query param when it is non-empty, at most 64
 * characters, and contains only letters, digits, "-" or "_". Otherwise null.
 * Malformed URLs return null.
 */
export function parseVoucherFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const code = parsed.searchParams.get('voucher')?.trim();
  if (!code) return null;
  if (code.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(code)) return null;
  return code;
}
