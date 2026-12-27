-- Voucher link-only smoke tests.
-- THROWAWAY / local Supabase only. Do NOT run on production or shared Supabase.
-- Requires migrations through 20261223000003_voucher_link_only.sql applied.
-- Fakes auth via request.jwt.claims so auth.uid() resolves to a known user.

begin;

set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

-- ── Test data ─────────────────────────────────────────────────────────
insert into public.profiles (id, role) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'user')
on conflict (id) do nothing;

insert into public.products (id, price, is_active, currency) values
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 1000.00, true, 'INR')
on conflict (id) do nothing;

insert into public.orders (id, user_id, total_amount, currency) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1000.00, 'INR')
on conflict (id) do nothing;

delete from public.voucher_vouchers where code in ('PUBLINK', 'LNKONLY');
delete from public.voucher_redemptions where order_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

-- cart helper
\set cart jsonb_build_object(
  'currency','INR','shipping_fee',0,
  'items', jsonb_build_array(jsonb_build_object('product_id','cccccccc-cccc-cccc-cccc-cccccccccccc','quantity',1,'unit_price',1000)),
  'user_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
);

-- ── Scenario 1: PUBLIC voucher is listed by voucher_available ──
do $$
declare
  avail jsonb;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  insert into public.voucher_vouchers (id, code, status, visibility, currency, type, value, min_order_amount) values
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaab1', 'PUBLINK', 'ACTIVE', 'PUBLIC', 'INR', 'PERCENTAGE', 10, 0)
  on conflict (code) do update set status='ACTIVE', visibility='PUBLIC', deleted_at=null;

  avail := public.voucher_available(cart);
  if not (avail->>'ok')::boolean then raise exception 'S1 voucher_available failed: %', avail; end if;
  if not (avail->'vouchers')::jsonb ? 'PUBLINK' then
    -- vouchers is an array; check code presence
    if not (select bool_or((v->>'code') = 'PUBLINK') from jsonb_array_elements((avail->'vouchers')::jsonb) as v) then
      raise exception 'S1 expected PUBLIC voucher PUBLINK in voucher_available, got %', avail;
    end if;
  end if;
  raise notice 'Scenario 1 PASS: PUBLIC voucher listed in voucher_available';
end $$;

-- ── Scenario 2: LINK_ONLY voucher is absent from voucher_available ──
do $$
declare
  avail jsonb;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  insert into public.voucher_vouchers (id, code, status, visibility, currency, type, value, min_order_amount) values
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaab2', 'LNKONLY', 'ACTIVE', 'LINK_ONLY', 'INR', 'PERCENTAGE', 10, 0)
  on conflict (code) do update set status='ACTIVE', visibility='LINK_ONLY', deleted_at=null;

  avail := public.voucher_available(cart);
  if not (avail->>'ok')::boolean then raise exception 'S2 voucher_available failed: %', avail; end if;
  if (select bool_or((v->>'code') = 'LNKONLY') from jsonb_array_elements((avail->'vouchers')::jsonb) as v) then
    raise exception 'S2 expected LINK_ONLY voucher LNKONLY absent from voucher_available, got %', avail;
  end if;
  raise notice 'Scenario 2 PASS: LINK_ONLY voucher absent from voucher_available';
end $$;

-- ── Scenario 3: LINK_ONLY voucher is valid in voucher_validate when code supplied ──
do $$
declare
  vld jsonb;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  vld := public.voucher_validate('LNKONLY', cart, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  if not (vld->>'valid')::boolean then raise exception 'S3 LINK_ONLY not valid in voucher_validate: %', vld; end if;
  raise notice 'Scenario 3 PASS: LINK_ONLY voucher valid in voucher_validate';
end $$;

-- ── Scenario 4: PUBLIC voucher is valid in voucher_validate ──
do $$
declare
  vld jsonb;
  cart jsonb := :'cart';
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  vld := public.voucher_validate('PUBLINK', cart, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  if not (vld->>'valid')::boolean then raise exception 'S4 PUBLIC not valid in voucher_validate: %', vld; end if;
  raise notice 'Scenario 4 PASS: PUBLIC voucher valid in voucher_validate';
end $$;

-- ── Scenario 5: Generated link-only code is 12 uppercase hex characters ──
do $$
declare
  gen jsonb;
  gen_code text;
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  gen := public.voucher_admin_create(jsonb_build_object(
    'name', 'Auto Link Voucher',
    'type', 'PERCENTAGE',
    'value', 10,
    'currency', 'INR',
    'visibility', 'LINK_ONLY'
  ));
  if not (gen->>'ok')::boolean then raise exception 'S5 voucher_admin_create failed: %', gen; end if;
  gen_code := gen->>'code';
  if length(gen_code) <> 12 then raise exception 'S5 expected 12-char code, got % (% chars)', gen_code, length(gen_code); end if;
  if gen_code ~ '^[0-9A-F]{12}$' is not true then raise exception 'S5 code not 12 uppercase hex: %', gen_code; end if;

  -- Clean up the auto-generated voucher
  delete from public.voucher_vouchers where code = gen_code;

  raise notice 'Scenario 5 PASS: generated link-only code is 12 uppercase hex chars: %', gen_code;
end $$;

-- ── Scenario 6: Authenticated customer sees only PUBLIC vouchers directly ──
-- The RLS policy must filter out LINK_ONLY vouchers from direct table reads.
do $$
declare
  codes text[];
begin
  set request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

  insert into public.voucher_vouchers (id, code, status, visibility, currency, type, value, min_order_amount) values
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaac1', 'PUBLINK', 'ACTIVE', 'PUBLIC', 'INR', 'PERCENTAGE', 10, 0),
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaac2', 'LNKONLY', 'ACTIVE', 'LINK_ONLY', 'INR', 'PERCENTAGE', 10, 0)
  on conflict (code) do update set status='ACTIVE', visibility=excluded.visibility, deleted_at=null;

  select array_agg(code order by code) into codes
  from public.voucher_vouchers
  where code in ('PUBLINK','LNKONLY');

  if array_position(codes, 'LNKONLY') is not null then
    raise exception 'S6 customer should not see LINK_ONLY voucher directly, got %', codes;
  end if;
  if array_position(codes, 'PUBLINK') is null then
    raise exception 'S6 customer should see PUBLIC voucher PUBLINK directly, got %', codes;
  end if;
  raise notice 'Scenario 6 PASS: authenticated customer sees only PUBLIC vouchers directly (%s)', codes;
end $$;

-- ── Scenario 7: Admin (service_role bypasses RLS) sees all vouchers directly ──
do $$
declare
  codes text[];
begin
  set request.jwt.claims = '{"role": "service_role"}';

  select array_agg(code order by code) into codes
  from public.voucher_vouchers
  where code in ('PUBLINK','LNKONLY');

  if array_position(codes, 'PUBLINK') is null then
    raise exception 'S7 admin should see PUBLIC voucher PUBLINK directly, got %', codes;
  end if;
  if array_position(codes, 'LNKONLY') is null then
    raise exception 'S7 admin should see LINK_ONLY voucher LNKONLY directly, got %', codes;
  end if;
  raise notice 'Scenario 7 PASS: admin sees all vouchers directly (%s)', codes;
end $$;

rollback;
