-- Voucher redeem idempotency + price-lookup tests.
-- THROWAWAY / local Supabase only. Do NOT run on production or shared Supabase.
-- Requires the voucher schema (migrations through 20261223000001) applied.
-- Fakes auth via request.jwt.claims so auth.uid() resolves to a known user.

begin;

set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

-- ── Test data (fixed UUIDs, idempotent) ──────────────────────────────
insert into public.profiles (id, role) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'user'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'user')
on conflict (id) do nothing;

insert into public.products (id, price, is_active, currency) values
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 1000.00, true, 'INR')
on conflict (id) do nothing;

insert into public.orders (id, user_id, total_amount, currency) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1000.00, 'INR'),
  ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1000.00, 'INR'),
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1000.00, 'INR')
on conflict (id) do nothing;

insert into public.voucher_vouchers (id, code, status, usage_limit_total, currency, type, value, min_order_amount) values
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'LIMIT1', 'ACTIVE', 1, 'INR', 'PERCENTAGE', 10, 0),
  ('22222222-2222-2222-2222-222222222222', 'LIMIT2', 'ACTIVE', 100, 'INR', 'PERCENTAGE', 10, 0)
on conflict (code) do update set status='ACTIVE', usage_limit_total=excluded.usage_limit_total, deleted_at=null;

delete from public.voucher_redemptions where order_id in (
  'dddddddd-dddd-dddd-dddd-dddddddddddd',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  '11111111-1111-1111-1111-111111111111'
);

-- cart helper (1 qty of product cccc, price 1000 → 10% = 100 discount)
-- ── Scenario 1: same order redeemed twice with limit 1 → both succeed ──
do $$
declare
  r1 jsonb; r2 jsonb;
  cart jsonb := jsonb_build_object(
    'currency','INR','shipping_fee',0,
    'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',1000)),
    'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  );
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';
  r1 := public.voucher_redeem('LIMIT1', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r1->>'ok')::boolean then raise exception 'S1 first redeem failed: %', r1; end if;
  r2 := public.voucher_redeem('LIMIT1', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r2->>'ok')::boolean then raise exception 'S1 retry failed (unexpected USAGE_LIMIT_REACHED?): %', r2; end if;
  if (r1->>'discount_amount')::bigint <> (r2->>'discount_amount')::bigint then raise exception 'S1 discount mismatch % vs %', r1, r2; end if;
  raise notice 'Scenario 1 PASS: same order redeemed twice with limit 1 -> % / %', r1->>'discount_amount', r2->>'discount_amount';
end $$;

-- ── Scenario 2: different order with limit 1 → USAGE_LIMIT_REACHED ──
do $$
declare
  r jsonb;
  cart jsonb := jsonb_build_object(
    'currency','INR','shipping_fee',0,
    'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',1000)),
    'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  );
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';
  r := public.voucher_redeem('LIMIT1', 'ffffffff-ffff-ffff-ffff-ffffffffffff', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if (r->>'ok')::boolean then raise exception 'S2 should have failed but got ok: %', r; end if;
  if r->>'reason' <> 'USAGE_LIMIT_REACHED' then raise exception 'S2 expected USAGE_LIMIT_REACHED, got %: %', r->>'reason', r; end if;
  raise notice 'Scenario 2 PASS: different order with limit 1 -> %', r->>'reason';
end $$;

-- ── Scenario 3: fake unit_price in cart does not change the discount ──
do $$
declare
  r jsonb;
  cart jsonb := jsonb_build_object(
    'currency','INR','shipping_fee',0,
    'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',999999)),
    'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  );
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';
  r := public.voucher_redeem('LIMIT2', '11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r->>'ok')::boolean then raise exception 'S3 redeem failed: %', r; end if;
  if (r->>'discount_amount')::bigint <> 100 then raise exception 'S3 expected discount 100 (server price), got %: %', r->>'discount_amount', r; end if;
  raise notice 'Scenario 3 PASS: fake unit_price ignored -> discount %', r->>'discount_amount';
end $$;

rollback;
