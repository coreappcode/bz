/**
 * Stripe client-side service
 *
 * Development: calls Vite dev middleware at /api/create-payment-intent
 * Production: calls Supabase Edge Function via supabase.functions.invoke()
 */

import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { supabase } from './supabase';

// Singleton Stripe instance
let stripePromise: Promise<Stripe | null> | null = null;

export function getStripe(): Promise<Stripe | null> {
  if (!stripePromise) {
    const key = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
    if (!key) {
      console.error('VITE_STRIPE_PUBLISHABLE_KEY is not set');
      return Promise.resolve(null);
    }
    stripePromise = loadStripe(key);
  }
  return stripePromise;
}

interface CreatePaymentIntentParams {
  /** Amount in the smallest currency unit (e.g. cents for USD, paise for INR). Ignored when a voucher is applied. */
  amount: number;
  /** ISO 4217 currency code, lowercase (e.g. 'usd', 'inr') */
  currency: string;
  /** Optional metadata to attach to the PaymentIntent */
  metadata?: Record<string, string>;
  /** Optional voucher code to validate and apply server-side */
  voucherCode?: string;
  /** Cart items used for server-side voucher price lookup */
  cartItems?: Array<{ productId: string; quantity: number }>;
  /** Shipping fee in smallest currency unit */
  shippingFee?: number;
}

interface PaymentIntentResult {
  clientSecret: string;
  paymentIntentId: string;
  /** Amount in the smallest currency unit that Stripe will actually charge */
  amount: number;
  /** Discount amount in the smallest currency unit (0 if no voucher applied) */
  discountAmount: number;
  /** Whether free shipping was applied by the voucher */
  freeShipping: boolean;
  /** Whether a voucher was successfully applied */
  voucherApplied: boolean;
  /** Reason the voucher was not applied (only when voucherApplied is false) */
  voucherReason?: string;
}

interface FunctionErrorInfo {
  message: string;
  reason?: string;
}

const extractFunctionErrorMessage = async (error: any): Promise<FunctionErrorInfo> => {
  if (!error) return { message: 'Failed to create payment intent' };

  const context = error?.context;
  if (context instanceof Response) {
    try {
      const payload = await context.clone().json();
      if (typeof payload?.error === 'string' && payload.error.trim()) {
        return { message: payload.error, reason: typeof payload.reason === 'string' ? payload.reason : undefined };
      }
      if (typeof payload?.message === 'string' && payload.message.trim()) {
        return { message: payload.message };
      }
    } catch {
      try {
        const text = await context.clone().text();
        if (text.trim()) return { message: text };
      } catch {
        /* ignore */
      }
    }

    return { message: `Payment function failed with HTTP ${context.status}` };
  }

  if (typeof context === 'string' && context.trim()) return { message: context };
  if (typeof error.message === 'string' && error.message.trim()) return { message: error.message };
  return { message: 'Failed to create payment intent' };
};

/**
 * Create a Stripe PaymentIntent.
 *
 * - In development, hits the Vite dev middleware (/api/create-payment-intent)
 * - In production, calls the Supabase Edge Function
 */
export async function createPaymentIntent(
  params: CreatePaymentIntentParams
): Promise<PaymentIntentResult> {
  const requestBody = { ...params };

  if (import.meta.env.DEV) {
    // Development: use Vite dev middleware
    const res = await fetch('/api/create-payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Network error' }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }

    const result = await res.json();
    if (!result?.clientSecret || !result?.paymentIntentId) {
      throw new Error('Missing client secret or payment intent ID in dev response');
    }
    return result as PaymentIntentResult;
  } else {
    // Production: use Supabase Edge Function
    // Force-refresh the session so the JWT is always fresh (WebViews cache aggressively)
    const { data: { session }, error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError || !session?.access_token) {
      // Fallback: try getSession in case refreshSession fails but token is still valid
      const { data: { session: fallbackSession } } = await supabase.auth.getSession();
      if (!fallbackSession?.access_token) {
        throw new Error('Authentication expired. Please log in again.');
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${fallbackSession.access_token}`,
      };

      const { data, error } = await supabase.functions.invoke('create-payment-intent', {
        body: requestBody,
        headers,
      });

      if (error) {
        const { message, reason } = await extractFunctionErrorMessage(error);
        const detailedMessage =
          message === 'voucher_rejected' && reason
            ? `This voucher is no longer valid: ${reason}. Remove it and try again.`
            : message || 'Failed to create payment intent';
        throw new Error(detailedMessage);
      }

      if (!data?.clientSecret || !data?.paymentIntentId) {
        throw new Error(data?.error || 'Missing client secret or payment intent ID in response');
      }

      return data as PaymentIntentResult;
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.access_token}`,
    };

    const { data, error } = await supabase.functions.invoke('create-payment-intent', {
      body: requestBody,
      headers,
    });

    if (error) {
      const { message, reason } = await extractFunctionErrorMessage(error);
      const detailedMessage =
        message === 'voucher_rejected' && reason
          ? `This voucher is no longer valid: ${reason}. Remove it and try again.`
          : message || 'Failed to create payment intent';
      throw new Error(detailedMessage);
    }

    if (!data?.clientSecret || !data?.paymentIntentId) {
      throw new Error(data?.error || 'Missing client secret or payment intent ID in response');
    }

    return data as PaymentIntentResult;
  }
}

/**
 * Convert a display-level amount to Stripe's smallest currency unit.
 * e.g. $10.50 USD → 1050 cents, ¥1000 JPY → 1000 (JPY has no decimals)
 */
const ZERO_DECIMAL_CURRENCIES = new Set([
  'bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga',
  'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf',
]);

export function toStripeAmount(displayAmount: number, currency: string): number {
  const lc = currency.toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(lc)) {
    return Math.round(displayAmount);
  }
  return Math.round(displayAmount * 100);
}

/**
 * Convert Stripe's smallest-unit amount back to a display amount.
 */
export function fromStripeAmount(stripeAmount: number, currency: string): number {
  const lc = currency.toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(lc)) {
    return stripeAmount;
  }
  return stripeAmount / 100;
}
