import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toStripeAmount, fromStripeAmount, createPaymentIntent } from '../lib/stripeService';

vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', 'pk_test_123');

const mocks = vi.hoisted(() => ({
  refreshSession: vi.fn(),
  getSession: vi.fn(),
  invoke: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      refreshSession: mocks.refreshSession,
      getSession: mocks.getSession,
    },
    functions: {
      invoke: mocks.invoke,
    },
  },
}));

// Replace global fetch so the dev path in createPaymentIntent returns a mocked Response
const originalFetch = globalThis.fetch;

describe('toStripeAmount', () => {
  it('converts USD dollars to cents', () => {
    expect(toStripeAmount(10.50, 'USD')).toBe(1050);
  });

  it('converts INR to paise', () => {
    expect(toStripeAmount(499.99, 'INR')).toBe(49999);
  });

  it('handles zero-decimal currency (JPY)', () => {
    expect(toStripeAmount(1000, 'JPY')).toBe(1000);
  });

  it('handles zero-decimal currency (KRW)', () => {
    expect(toStripeAmount(5000, 'KRW')).toBe(5000);
  });

  it('rounds to nearest integer', () => {
    expect(toStripeAmount(10.555, 'USD')).toBe(1056);
  });

  it('handles zero amount', () => {
    expect(toStripeAmount(0, 'USD')).toBe(0);
  });

  it('is case-insensitive for currency', () => {
    expect(toStripeAmount(10, 'usd')).toBe(1000);
    expect(toStripeAmount(10, 'Usd')).toBe(1000);
  });
});

describe('fromStripeAmount', () => {
  it('converts cents back to USD', () => {
    expect(fromStripeAmount(1050, 'USD')).toBe(10.50);
  });

  it('converts paise back to INR', () => {
    expect(fromStripeAmount(49999, 'INR')).toBe(499.99);
  });

  it('handles zero-decimal currency (JPY)', () => {
    expect(fromStripeAmount(1000, 'JPY')).toBe(1000);
  });

  it('round-trips correctly', () => {
    const original = 99.99;
    const stripe = toStripeAmount(original, 'EUR');
    const back = fromStripeAmount(stripe, 'EUR');
    expect(back).toBe(original);
  });
});

describe('createPaymentIntent', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.refreshSession.mockReset();
    mocks.getSession.mockReset();
    mocks.invoke.mockReset();
    mocks.fetch.mockReset();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
    // Intercept fetch so the dev path returns a mocked Response
    (globalThis as any).fetch = mocks.fetch;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    (globalThis as any).fetch = originalFetch;
  });

  it('passes voucherCode, cartItems, and shippingFee to the backend', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      clientSecret: 'mock-client-secret-value',
      paymentIntentId: 'pi_123',
      amount: 9000,
      discountAmount: 1000,
      freeShipping: false,
      voucherApplied: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await createPaymentIntent({
      amount: 10000,
      currency: 'INR',
      voucherCode: 'SAVE10',
      cartItems: [{ productId: 'p1', quantity: 2 }],
      shippingFee: 500,
      metadata: { customer_id: 'u1' },
    });

    expect(mocks.fetch).toHaveBeenCalledWith(
      '/api/create-payment-intent',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 10000,
          currency: 'INR',
          voucherCode: 'SAVE10',
          cartItems: [{ productId: 'p1', quantity: 2 }],
          shippingFee: 500,
          metadata: { customer_id: 'u1' },
        }),
      }),
    );
  });

  it('returns server-authoritative amount, discount, and voucherApplied flag', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      clientSecret: 'mock-client-secret-value',
      paymentIntentId: 'pi_123',
      amount: 9000,
      discountAmount: 1000,
      freeShipping: false,
      voucherApplied: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const result = await createPaymentIntent({
      amount: 10000,
      currency: 'INR',
      voucherCode: 'SAVE10',
      cartItems: [{ productId: 'p1', quantity: 2 }],
      shippingFee: 500,
    });

    expect(result.amount).toBe(9000);
    expect(result.discountAmount).toBe(1000);
    expect(result.freeShipping).toBe(false);
    expect(result.voucherApplied).toBe(true);
    expect(result.clientSecret).toBe('mock-client-secret-value');
    expect(result.paymentIntentId).toBe('pi_123');
  });

  it('returns voucherApplied false when voucher is not applied', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      clientSecret: 'mock-client-secret-value',
      paymentIntentId: 'pi_123',
      amount: 10000,
      discountAmount: 0,
      freeShipping: false,
      voucherApplied: false,
      voucherReason: 'Voucher not valid',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const result = await createPaymentIntent({
      amount: 10000,
      currency: 'INR',
      voucherCode: 'INVALID',
      cartItems: [{ productId: 'p1', quantity: 2 }],
    });

    expect(result.voucherApplied).toBe(false);
    expect(result.voucherReason).toBe('Voucher not valid');
    expect(result.amount).toBe(10000);
    expect(result.discountAmount).toBe(0);
  });

  it('works without voucherCode (no voucher applied)', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      clientSecret: 'mock-client-secret-value',
      paymentIntentId: 'pi_123',
      amount: 10000,
      discountAmount: 0,
      freeShipping: false,
      voucherApplied: false,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const result = await createPaymentIntent({
      amount: 10000,
      currency: 'INR',
      cartItems: [{ productId: 'p1', quantity: 2 }],
    });

    expect(result.voucherApplied).toBe(false);
    expect(result.amount).toBe(10000);
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body as string);
    expect(body.voucherCode).toBeUndefined();
  });

  it('throws a clear voucher-rejected message when the edge returns 409 (fail closed)', async () => {
    // Force the production path so supabase.functions.invoke (not dev fetch) is used.
    const originalDev = import.meta.env.DEV;
    import.meta.env.DEV = false;
    try {
      mocks.refreshSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null });
      mocks.invoke.mockResolvedValue({
        error: {
          context: new Response(JSON.stringify({
            error: 'voucher_rejected',
            reason: 'Voucher expired',
            voucherApplied: false,
          }), { status: 409 }),
        },
      });

      await expect(createPaymentIntent({
        amount: 10000,
        currency: 'INR',
        voucherCode: 'EXPIRED',
        cartItems: [{ productId: 'p1', quantity: 2 }],
      })).rejects.toThrow('This voucher is no longer valid: Voucher expired. Remove it and try again.');
    } finally {
      import.meta.env.DEV = originalDev;
    }
  });

  it('sends the full order total (same as main) when no voucher fields are present', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      clientSecret: 'mock-client-secret-value',
      paymentIntentId: 'pi_123',
      amount: 10000,
      discountAmount: 0,
      freeShipping: false,
      voucherApplied: false,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const totalAmount = 100; // INR rupees
    const expectedStripeAmount = toStripeAmount(totalAmount, 'INR'); // 10000 paise

    await createPaymentIntent({
      amount: expectedStripeAmount,
      currency: 'INR',
      metadata: { customer_id: 'u1' },
    });

    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body as string);
    // With VOUCHER_ENABLED off, the amount must be the full total (main behavior),
    // and no voucher/cart/shipping fields should be sent.
    expect(body.amount).toBe(expectedStripeAmount);
    expect(body.amount).toBe(toStripeAmount(totalAmount, 'INR'));
    expect(body.voucherCode).toBeUndefined();
    expect(body.cartItems).toBeUndefined();
    expect(body.shippingFee).toBeUndefined();
  });
});
