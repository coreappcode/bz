# Voucher Feature — Phase 0 Findings

**Repo:** coreappcode/bz (workspace: `Bzeadstore-main`)
**Branch:** `feature/voucher` (from `main` @ `68c29ab`)
**Date:** Tue Dec 22 2026

## 1. Backend — there is NO traditional Node/TypeScript backend server

This is a **React 19 + Vite frontend** talking directly to **Supabase**. The "backend" is:

- **Database:** PostgreSQL 17 (Supabase hosted). Schema lives in `supabase/migrations/*.sql` (numbered, idempotent `CREATE TABLE IF NOT EXISTS`, RLS policies). Local dev DB via Supabase CLI (`supabase/config.toml`, db port 54322).
- **Server logic:** Supabase Edge Functions (Deno 2, TypeScript) in `supabase/functions/*/index.ts`, invoked via `supabase.functions.invoke()` or `fetch(...)`. Some business logic is in PostgreSQL RPC functions (`create_order_secure`, `confirm_order_payment`, `cancel_order_by_user`, etc.) called via `supabase.rpc()`.
- **Module system:** ESM (`"type": "module"`), TypeScript `~5.9.3`.
- **Root package.json** delegates `dev/build/test/lint` to `Bzeadstore-main`. Root dependency `pg` is unused by the app.

There is **no Express/Node HTTP server**, no `/api/v1/` prefix, no route-mounting code in a backend. "Routes" are React Router paths in `src/App.tsx`.

### How migrations are written and run
- Files: `supabase/migrations/<timestamp>_<name>.sql`.
- Style: `begin; ... create table if not exists public.<table> (...) ; alter table ... enable row level security; create policy ...; commit;`. Idempotent (`IF NOT EXISTS`), non-destructive.
- Run via Supabase CLI (`supabase db push` / `supabase migration up`) against a local or remote Supabase project. Tests do NOT use a real database (see §6).

### How tests get a database
They don't. Vitest (`src/__tests__/setup.ts`) stubs `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` and mocks `../lib/supabase` so every DB call returns an error immediately. No real network/DB in tests.

## 2. Authentication, users, admin, guest checkout

- **Auth:** Supabase Auth (email/password + OTP). `src/lib/supabase.ts` creates the client; `src/contexts/AuthContext.tsx` manages session.
- **User ID:** UUID (string), `profiles.id references auth.users(id)`. Convert numeric IDs at boundary with `String(id)`.
- **Roles:** `profiles.role` ∈ {`user`, `seller`, `admin`}. Resolved in `AuthContext.resolveRoleFromSupabaseUser` / profile fetch.
- **Admin check:** frontend `RouteGuard` (`authRole === 'admin'`) and RLS policy `exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')` (e.g. on `orders`, `payment_intents`).
- **Guest checkout:** NO. `CartPage` redirects to `/login` when no user. `orders.user_id` is `not null` and RLS insert requires `auth.uid() = user_id`. Every order belongs to an authenticated user.

## 3. Where the cart total is calculated / order created / payment created

### Cart total (frontend, client-side)
- `src/contexts/CartContext.tsx`: `totalPrice = sum(variantPrice ?? product.price * qty)`. Client cart only; DB table `cart_items` is source of truth, synced via realtime.
- `src/pages/user/OrderSummary.tsx` (`/checkout/review`): calls `calculateDestinationCheckoutPricing()` (`src/lib/checkoutPricingService.ts`) which queries `products`, `offer_rules`, shipping rate cards, etc. Produces `pricing.total` (target currency). This is the **server-built pricing** the frontend displays but does not itself trust for the final charge.
- `src/pages/user/Cart.tsx`: displays `pricing` from `calculateCheckoutPricing` (`src/lib/pricingService.ts`).

### Order creation
- `src/lib/orderService.ts:226` `createOrder()` → `supabase.rpc('create_order_secure', {...})`. All financials computed server-side by the RPC; frontend sends `product_id`/`quantity` but NOT prices.
- Called from `CartContext.createOrderFromCart()` and `Checkout.tsx` (`handleSubmit` for Stripe, `handleCodOrder` for COD).
- Order row: `orders` table — `id uuid`, `user_id`, `total_amount numeric(12,2)`, `currency`, `payment_intent_id`, `payment_status`, `status`, `shipping_address jsonb`, etc.

### Payment creation & amount to provider
- Stripe: `src/lib/stripeService.ts` `createPaymentIntent()` → dev: Vite middleware `/api/create-payment-intent`; prod: edge function `supabase/functions/create-payment-intent/index.ts`. Body `{ amount, currency, metadata }`. **Amount in smallest currency unit** (e.g. paise for INR, cents for GBP/USD). `toStripeAmount()` multiplies display amount by 100 (except zero-decimal currencies).
- Razorpay: edge function `supabase/functions/create-razorpay-order/index.ts`.
- The frontend passes `totalAmount` (from OrderSummary) as the amount to the provider.

### Payment success / failure / expiry / cancellation / refund
- Edge function `supabase/functions/stripe-webhook/index.ts`:
  - `payment_intent.succeeded` → find/recover order, set `payment_status='completed'`, record `payment_intents`, send `order_placed` email (buyer/seller/admin).
  - `payment_intent.payment_failed` → `markPaymentFailed()`: order `payment_status='failed'`, `status='cancelled'`.
  - `refund.*` / `charge.refunded` → `syncRefundStatus()` writes `payment_refunds`.
- **No background job** and **no voucher release** exists yet (vouchers don't exist). Refunds only sync status; they do not reverse any discount (nothing to reverse currently).
- Client-side: `Checkout.tsx` polls/waits for recovered order (`waitForRecoveredOrder`); `OrderConfirmation.tsx` recovers by `payment_intent_id`.

## 4. Routers, errors, logs

- **Router:** React Router 7 in `src/App.tsx`, wrapped in `RouteGuard` (role-based: admin → `/admin/*`, seller → `/seller/*`, user → public+user, guest → public+auth). Routes: `/cart`, `/checkout/shipping`, `/checkout/review`, `/checkout/payment`, `/checkout/confirmation`, `/orders`, `/orders/:orderId`, `/admin/*`.
- **Admin pages:** `src/pages/admin/modules/*` (React components calling `supabase` directly with RLS). `AdminLayout` wraps them.
- **Errors:** try/catch, `console.error`, result objects `{ data, error }`. `src/components/ErrorBoundary`. No global HTTP error handler (no backend server).
- **Logs:** `src/utils/logger.ts` — console-only, development-only (`console.log/debug/warn/error`). No external logging service.

## 5. Money & currency

- Money is **integer in smallest unit** at the Stripe boundary (`toStripeAmount`/`fromStripeAmount` in `src/lib/stripeService.ts`).
- Stored as `numeric(12,2)` in existing tables (`orders.total_amount`, `products.price`, `order_items.price`, `payment_intents.amount`).
- Default currency `INR`; supported currencies: INR, USD, EUR, GBP, JPY, AUD, CAD, AED, SGD, SAR (`src/utils/currency.ts` `SUPPORTED_CURRENCIES`).
- Formatting: `formatCurrency(amount, currencyCode)` via `Intl.NumberFormat` (display time only).
- New voucher tables (per spec) will use `bigint`/`integer` for money in smallest unit.

## 6. Frontend

**Yes, there is a frontend.** (`Bzeadstore-main`)

- Framework: React 19, React Router 7, Vite 7, TypeScript 5.9.
- Styling: Tailwind CSS. UI kit: lucide-react + react-icons. No component library (custom components).
- State: React context (`AuthContext`, `CartContext`, `CurrencyContext`, `WishlistContext`).
- Data fetching: Supabase JS client (`@supabase/supabase-js`) direct + Supabase Edge Functions.
- Validation: zod (`src/utils/validation.ts`).
- i18n: **None** (no i18n library; English only).
- Tests: Vitest 4 + jsdom + `@testing-library/react`/`user-event`/`jest-dom`. `src/**/*.test.{ts,tsx}`. `setup.ts` stubs env & mocks supabase.
- Key pages:
  - Cart: `src/pages/user/Cart.tsx` (`/cart`)
  - Checkout payment: `src/pages/user/Checkout.tsx` (`/checkout/payment`)
  - Review/summary: `src/pages/user/OrderSummary.tsx` (`/checkout/review`)
  - Confirmation: `src/pages/user/OrderConfirmation.tsx` (`/checkout/confirmation`)
  - Order history: `src/pages/user/MyOrders.tsx` (`/orders`), `OrderDetails.tsx` (`/orders/:orderId`)
  - Admin: `src/pages/admin/AdminLayout.tsx` + `src/pages/admin/modules/*` (`/admin/*`)

## 7. Rate limiting

No application-level rate limiter found in `src/` or edge functions (only Supabase `auth.rate_limit` in `config.toml`). So the code-check (validate) endpoint, if exposed as an edge function, needs a small in-memory limiter. If implemented as PostgreSQL RPCs, rate limiting must be handled at the edge-function/API layer or accepted as a limitation — to be decided in Phase 1.

## 8. Architectural adaptation needed for this feature

The spec assumes a traditional backend with HTTP routes (`POST apply-voucher`, `DELETE voucher`, `/api/v1/admin/vouchers`, etc.). This repo has **no such backend server**. Native adaptation:

- **Tables:** New SQL migration creating `voucher_vouchers` and `voucher_redemptions` (prefix `voucher_`), with RLS and `voucher_`-prefixed indexes/constraints. Reversible down migration.
- **Pure discount function:** TypeScript module `src/lib/voucher/discount.ts` (no DB), unit-tested with vitest — the spec's "pure function with no database access."
- **Server validate/redeem/release:** PostgreSQL RPC functions (`voucher_validate`, `voucher_redeem`, `voucher_release`) called via `supabase.rpc()`, atomic with row locks (`FOR UPDATE`), OR edge functions. Frontend calls these from checkout paths, wrapped in safe wrappers with ~3s timeout.
- **Admin:** Admin UI under `/admin/vouchers` (React route, guarded by existing `authRole === 'admin'`), backed by RPCs or edge functions. Fixed paths (`/campaigns`, `/bulk-generate`) registered before `/:id` per React Router specificity.
- **Customer routes:** React routes `/cart` voucher box, `/checkout/*` integration — hidden when `VOUCHER_ENABLED` is false.

## 9. Open questions to resolve before Phase 2 (order total & voucher persistence)

- `create_order_secure` computes `total_amount` server-side and accepts **no discount/voucher parameters**. There is **no voucher column on `orders`**, and rule 5 forbids adding columns to existing tables ("if the code and discount should be stored on the order, tell me where and ask").
- Therefore: how should the redeemed discount reduce the amount charged at order creation? Options: (a) pass discount into a modified order flow, (b) store discount only in `voucher_redemptions` linked by `orderId` and reconcile at settlement/refund time, (c) add a `voucher_orders` join table. **I need the product owner to decide** before Phase 2 checkout integration. Redeem/release themselves (reserve/free usage) can proceed regardless.

## 10. Baseline test results (saved to docs/voucher-baseline.txt)

- Tests: 77 passed, 3 failed (3 pre-existing in `checkoutPricingService.simulation.test.ts` — `codEligible` false, Malta ETD undefined). These must stay identical.
- Lint: 45 errors, 28 warnings — all pre-existing; my code must add none.
- Build: `tsc -b` ✓, `vite build` ✓, `build:share-pages` ✗ (network unavailable — pre-existing environmental).

## 11. Environment variables (names only, placeholders in .env.example)

Existing: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_STRIPE_PUBLISHABLE_KEY`, `VITE_ONESIGNAL_APP_ID`, `VITE_DOMAIN`, `VITE_PUBLIC_APP_URL`, `VITE_ENVIRONMENT`, `VITE_ADSENSE_*`.

New (this feature, all optional, default off / empty):
- `VOUCHER_ENABLED` (feature flag, default `false`)
- `AWIN_TRACKING_ENABLED`, `AWIN_ADVERTISER_ID`, `AWIN_API_KEY` (Phase 6 only)

## 12. Assumptions (to confirm)

1. Backend logic implemented as Supabase PostgreSQL (migration + RPCs/edge functions), not a new Node server.
2. Voucher IDs are strings (UUIDs generated with `gen_random_uuid()` / `crypto.randomUUID()`).
3. New voucher-table money columns are `bigint` (smallest unit); existing tables keep `numeric(12,2)`.
4. No guest checkout — voucher operations require an authenticated user.
5. Admin = `profiles.role === 'admin'`.
6. `VOUCHER_ENABLED` defaults `false`; when false nothing mounts/renders/runs.
7. Where to persist voucher code/discount on the order is undecided (see §9) — must be clarified before Phase 2.

STOP — end of Phase 0. Awaiting "continue".
