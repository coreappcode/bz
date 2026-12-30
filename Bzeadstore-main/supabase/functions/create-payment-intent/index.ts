// supabase/functions/create-payment-intent/index.ts
// Supabase Edge Function — creates a Stripe PaymentIntent
//
// Deploy: supabase functions deploy create-payment-intent --no-verify-jwt
// Set secret: supabase secrets set STRIPE_SECRET_KEY=your_stripe_secret_key
//
// Request body:
//   { amount: number, currency: string, metadata?: Record<string,string>,
//     voucherCode?: string, cartItems?: Array<{productId: string, quantity: number}>,
//     shippingFee?: number }
// Response:
//   { clientSecret: string, paymentIntentId: string, amount: number,
//     discountAmount: number, voucherApplied: boolean, voucherReason?: string }
//
// Notes:
//   - `amount` (when no voucher is applied) and `shippingFee` are client-controlled;
//     the server cannot safely recompute shipping (requires checkoutPricingService with
//     external Shiprocket/Shippo API calls) or the full order total without replicating
//     that logic. Only `voucherCode` triggers a server-authoritative recompute.
//   - `cartItems[].unitPrice` is intentionally NOT sent: since migration
//     20261223000001_voucher_redeem_price_lookup, voucher_validate reads prices from
//     the products table and ignores client-supplied unit_price.

import Stripe from "https://esm.sh/stripe@14.14.0?target=deno";

const ALLOWED_ORIGINS = [
  'https://bzead.asia',
  'https://www.bzead.asia',
  'https://main.dodpm249jwwgd.amplifyapp.com',
  'https://www.bzead.com',
  'https://www.bzead.in',
  'https://bzead.com',
  'https://bzead.in',
  'https://www.bzead.in',
  'https://bzead.uk',
  'https://www.bzead.uk',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  // Capacitor / Ionic mobile WebView origins (Android uses https://localhost when androidScheme is 'https')
  'https://localhost',
  'capacitor://localhost',
  'ionic://localhost',
  'https://bzead.eu',
  'https://www.bzead.eu',
];

function getCorsHeaders(req: Request) {
  const origin = req.headers.get('origin') || '';
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

// Maximum allowed payment amount in smallest currency unit (e.g. 500000 INR = ₹5,00,000)
const MAX_AMOUNT = 50_000_00;

Deno.serve(async (req: Request) => {
  const corsHeaders = getCorsHeaders(req);

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // 1. Validate Stripe secret key
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) {
      return new Response(
        JSON.stringify({ error: "Stripe secret key not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 2. Enforce max request size (64 KB — payment requests are small)
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > 65_536) {
      return new Response(
        JSON.stringify({ error: "Request too large" }),
        { status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 3. Parse request body
    const { amount, currency, metadata, client, voucherCode, cartItems, shippingFee } = await req.json();

    // 4. Require authenticated user — verify JWT cryptographically via Supabase
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(
        JSON.stringify({ error: "Authentication required" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      console.error("[create-payment-intent] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
      return new Response(
        JSON.stringify({ error: "Server configuration error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const jwt = authHeader.replace("Bearer ", "");
    const authRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${jwt}`,
      },
    });

    if (!authRes.ok) {
      console.error("[create-payment-intent] Auth failed:", authRes.status, await authRes.text().catch(() => ""));
      return new Response(
        JSON.stringify({ error: "Invalid authentication token" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const authUser = await authRes.json() as { id?: string };
    if (!authUser?.id) {
      console.error("[create-payment-intent] No user ID in auth response");
      return new Response(
        JSON.stringify({ error: "Invalid authentication token" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    const userId = authUser.id;

    // 5. Determine the amount to charge.
    //    When a voucherCode is present, call voucher_validate server-side to get
    //    the discounted total (prices read from the database). The client's
    //    amount is ignored whenever a voucher is applied.
    let finalAmount: number;
    let discountAmount = 0;
    let freeShipping = false;
    let voucherApplied = false;
    let voucherReason: string | undefined;

    const normalizedCurrency = (currency || 'INR').toLowerCase().trim();

    if (voucherCode && typeof voucherCode === 'string' && voucherCode.trim() !== '') {
      const cart = {
        currency: normalizedCurrency.toUpperCase(),
        shipping_fee: shippingFee && typeof shippingFee === 'number' ? Math.max(0, Math.trunc(shippingFee)) : 0,
        items: Array.isArray(cartItems) ? cartItems.map((item: any) => ({
          product_id: item.productId || item.product_id,
          quantity: item.quantity,
        })) : [],
        user_id: userId,
      };

      let validateRes: Response;
      let validateData: {
        valid?: boolean;
        discount_amount?: number;
        final_total?: number;
        free_shipping?: boolean;
        reason?: string;
        error?: string;
      };
      try {
        validateRes = await fetch(`${supabaseUrl}/rest/v1/rpc/voucher_validate`, {
          method: 'POST',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            p_code: voucherCode.trim(),
            p_cart: cart,
            p_user_id: userId,
          }),
        });

        validateData = await validateRes.json() as {
          valid?: boolean;
          discount_amount?: number;
          final_total?: number;
          free_shipping?: boolean;
          reason?: string;
          error?: string;
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Voucher validation failed';
        return new Response(
          JSON.stringify({ error: "voucher_rejected", reason, voucherApplied: false }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      if (validateRes.ok && validateData.valid) {
        voucherApplied = true;
        finalAmount = typeof validateData.final_total === 'number' ? validateData.final_total : 0;
        discountAmount = typeof validateData.discount_amount === 'number' ? validateData.discount_amount : 0;
        freeShipping = typeof validateData.free_shipping === 'boolean' ? validateData.free_shipping : false;
        console.log(`[create-payment-intent] Voucher applied: ${voucherCode}, discounted total: ${finalAmount}, discount: ${discountAmount}`);
      } else {
        const reason = validateData?.reason || validateData?.error || 'Voucher not valid';
        console.warn(`[create-payment-intent] Voucher rejected: ${voucherCode}, reason: ${reason}`);
        return new Response(
          JSON.stringify({ error: "voucher_rejected", reason, voucherApplied: false }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // If no voucher or voucher was rejected, charge the client's amount (full server-computed total).
    if (!voucherApplied) {
      finalAmount = amount;
    }

    if (!finalAmount || typeof finalAmount !== 'number' || finalAmount <= 0) {
      return new Response(
        JSON.stringify({ error: "Invalid amount — must be a positive number" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (finalAmount > MAX_AMOUNT) {
      return new Response(
        JSON.stringify({ error: `Amount exceeds maximum allowed (${MAX_AMOUNT})` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!/^[a-z]{3}$/.test(normalizedCurrency)) {
      return new Response(
        JSON.stringify({ error: `Invalid currency code '${currency}' — must be a 3-letter ISO 4217 code (e.g. 'usd', 'inr')` }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 6. Create Stripe PaymentIntent
    const stripe = new Stripe(stripeKey, {
      apiVersion: "2023-10-16",
      httpClient: Stripe.createFetchHttpClient(),
    });

    const paymentIntentPayload: Stripe.PaymentIntentCreateParams = {
      amount: Math.round(finalAmount), // already in smallest unit
      currency: normalizedCurrency,
      metadata: {
        ...metadata,
        user_id: userId,
        source: "bzeadstore",
        ...(voucherApplied && voucherCode ? { voucher_code: voucherCode.trim() } : {}),
      },
    };

    if (client === 'native') {
      paymentIntentPayload.automatic_payment_methods = { enabled: true, allow_redirects: 'never' };
    } else {
      paymentIntentPayload.payment_method_types = ['card'];
    }

    const paymentIntent = await stripe.paymentIntents.create(paymentIntentPayload);

    // 7. Return client secret and amount actually charged
    return new Response(
      JSON.stringify({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        amount: Math.round(finalAmount),
        discountAmount,
        freeShipping,
        voucherApplied,
        ...(voucherReason ? { voucherReason } : {}),
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: message }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
