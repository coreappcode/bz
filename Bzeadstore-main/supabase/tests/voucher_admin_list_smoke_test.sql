-- Voucher admin list redeemed_count smoke test.
-- THROWAWAY / local Supabase only. Do NOT run on production or shared Supabase.
-- Requires migrations through 20261223000005_voucher_list_redeemed_count.sql applied.
-- Fakes auth via request.jwt.claims so auth.uid() resolves to a known admin user.

begin;

set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

-- ── Test data ─────────────────────────────────────────────────────────
insert into public.profiles (id, role) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin')
on conflict (id) do nothing;

insert into public.products (id, price, is_active, currency) values
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 1000.00, true, 'INR')
on conflict (id) do nothing;

insert into public.orders (id, user_id, total_amount, currency) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1000.00, 'INR')
on conflict (id) do nothing;

-- voucher SMOKETEST: PERCENTAGE 10, no usage limit
insert into public.voucher_vouchers (id, code, status, currency, type, value, min_order_amount, visibility) values
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'SMOKETEST', 'ACTIVE', 'INR', 'PERCENTAGE', 10, 0, 'PUBLIC')
on conflict (code) do update set status='ACTIVE', visibility='PUBLIC', deleted_at=null;

delete from public.voucher_redemptions where voucher_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

-- cart helper
\set cart jsonb_build_object(
  'currency','INR','shipping_fee',0,
  'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',1000)),
  'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
);

-- ── Scenario 1: redeemed_count is 0 before any redemption ──
do $$
declare
  list jsonb;
  rc int;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  list := public.voucher_admin_list(jsonb_build_object('page',1,'limit',20));
  if not (list->>'ok')::boolean then raise exception 'S1 voucher_admin_list failed: %', list; end if;

  select (t->>'redeemed_count')::int into rc
  from jsonb_array_elements(list->'data') as t
  where t->>'code' = 'SMOKETEST';

  if rc is null then raise exception 'S1 SMOKETEST row missing redeemed_count, got %', list; end if;
  if rc <> 0 then raise exception 'S1 expected redeemed_count 0 before redeem, got %', rc; end if;
  raise notice 'Scenario 1 PASS: redeemed_count = 0 before any redemption';
end $$;

-- ── Scenario 2: redeem → redeemed_count becomes 1 ──
do $$
declare
  r jsonb;
  list jsonb;
  rc int;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  r := public.voucher_redeem('SMOKETEST', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cart);
  if not (r->>'ok')::boolean then raise exception 'S2 redeem failed: %', r; end if;

  list := public.voucher_admin_list(jsonb_build_object('page',1,'limit',20));
  if not (list->>'ok')::boolean then raise exception 'S2 voucher_admin_list failed: %', list; end if;

  select (t->>'redeemed_count')::int into rc
  from jsonb_array_elements(list->'data') as t
  where t->>'code' = 'SMOKETEST';

  if rc <> 1 then raise exception 'S2 expected redeemed_count 1 after redeem, got %', rc; end if;
  raise notice 'Scenario 2 PASS: redeemed_count = 1 after redeem';
end $$;

-- ── Scenario 3: release → redeemed_count back to 0 ──
do $$
declare
  rel jsonb;
  list jsonb;
  rc int;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  rel := public.voucher_release('dddddddd-dddd-dddd-dddd-dddddddddddd');
  if not (rel->>'ok')::boolean then raise exception 'S3 release failed: %', rel; end if;

  list := public.voucher_admin_list(jsonb_build_object('page',1,'limit',20));
  if not (list->>'ok')::boolean then raise exception 'S3 voucher_admin_list failed: %', list; end if;

  select (t->>'redeemed_count')::int into rc
  from jsonb_array_elements(list->'data') as t
  where t->>'code' = 'SMOKETEST';

  if rc <> 0 then raise exception 'S3 expected redeemed_count 0 after release, got %', rc; end if;
  raise notice 'Scenario 3 PASS: redeemed_count = 0 after release';
end $$;

rollback;
