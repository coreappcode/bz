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

-- ── Scenario 4: order total synced to discounted total; redeem twice idempotent; release restores ──
-- 1000 item + 50 shipping = 1050; TEST10 (FIXED_AMOUNT 10000p = ₹100) → final 950.00.
do $$
declare
  r1 jsonb; r2 jsonb; rel jsonb;
  cart jsonb := jsonb_build_object(
    'currency','INR','shipping_fee',5000,
    'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',100000)),
    'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  );
  v_total numeric;
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  -- voucher TEST10: FIXED_AMOUNT 10000p (₹100), no min order
  insert into public.voucher_vouchers (id, code, status, usage_limit_total, currency, type, value, min_order_amount) values
    ('33333333-3333-3333-3333-333333333333', 'TEST10', 'ACTIVE', 100, 'INR', 'FIXED_AMOUNT', 10000, 0)
  on conflict (id) do update set code='TEST10', status='ACTIVE', usage_limit_total=100, type='FIXED_AMOUNT', value=10000, min_order_amount=0, currency='INR', deleted_at=null;

  -- order with total 1050.00 (1000 item + 50 shipping)
  insert into public.orders (id, user_id, total_amount, currency) values
    ('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1050.00, 'INR')
  on conflict (id) do update set total_amount=1050.00, currency='INR';

  delete from public.voucher_redemptions where order_id = '22222222-2222-2222-2222-222222222222';

  -- first redeem → total should become 950.00
  r1 := public.voucher_redeem('TEST10', '22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r1->>'ok')::boolean then raise exception 'S4 first redeem failed: %', r1; end if;
  if (r1->>'discount_amount')::bigint <> 10000 then raise exception 'S4 expected discount 10000p, got %', r1->>'discount_amount'; end if;
  if (r1->>'final_total')::bigint <> 95000 then raise exception 'S4 expected final_total 95000p, got %', r1->>'final_total'; end if;
  select total_amount into v_total from public.orders where id = '22222222-2222-2222-2222-222222222222';
  if round(v_total::numeric, 2) <> 950.00 then raise exception 'S4 orders.total_amount expected 950.00, got %', v_total; end if;

  -- redeem twice → stays 950.00 (no double discount)
  r2 := public.voucher_redeem('TEST10', '22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r2->>'ok')::boolean then raise exception 'S4 second redeem failed: %', r2; end if;
  select total_amount into v_total from public.orders where id = '22222222-2222-2222-2222-222222222222';
  if round(v_total::numeric, 2) <> 950.00 then raise exception 'S4 after second redeem total expected 950.00, got %', v_total; end if;

  -- release → back to 1050.00
  rel := public.voucher_release('22222222-2222-2222-2222-222222222222');
  if not (rel->>'ok')::boolean then raise exception 'S4 release failed: %', rel; end if;
  select total_amount into v_total from public.orders where id = '22222222-2222-2222-2222-222222222222';
  if round(v_total::numeric, 2) <> 1050.00 then raise exception 'S4 after release total expected 1050.00, got %', v_total; end if;

  raise notice 'Scenario 4 PASS: total 950.00 after redeem, stays 950.00 after retry, 1050.00 after release';
end $$;

rollback;
