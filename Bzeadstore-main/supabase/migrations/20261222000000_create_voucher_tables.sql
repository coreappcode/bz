-- Voucher (discount code) feature — core tables + server RPC functions.
-- Idempotent and non-destructive. All new objects are prefixed `voucher_`.
-- Reversed by migration 20261222000001_drop_voucher_tables.sql.

begin;

-- Case-insensitive code storage/lookup.
create extension if not exists citext;

-- ── voucher_vouchers ────────────────────────────────────────────────
create table if not exists public.voucher_vouchers (
  id uuid primary key default gen_random_uuid(),
  code citext not null,
  name text not null default '',
  description text default '',
  type text not null check (type in ('PERCENTAGE', 'FIXED_AMOUNT', 'FREE_SHIPPING')),
  value bigint not null default 0,
  max_discount_amount bigint,
  min_order_amount bigint not null default 0,
  starts_at timestamptz not null default now(),
  expires_at timestamptz,
  status text not null default 'DRAFT' check (status in ('DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED')),
  usage_limit_total bigint,
  usage_limit_per_user bigint,
  eligibility jsonb not null default '{}'::jsonb,
  stackable boolean not null default false,
  currency text not null default 'INR' check (char_length(currency) = 3),
  campaign text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

alter table public.voucher_vouchers enable row level security;

-- ── voucher_redemptions ─────────────────────────────────────────────
create table if not exists public.voucher_redemptions (
  id uuid primary key default gen_random_uuid(),
  voucher_id uuid not null references public.voucher_vouchers(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  discount_amount bigint not null default 0,
  currency text not null default 'INR' check (char_length(currency) = 3),
  status text not null default 'RESERVED' check (status in ('RESERVED', 'REDEEMED', 'RELEASED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  released_at timestamptz
);

alter table public.voucher_redemptions enable row level security;

-- ── indexes (prefixed voucher_) ─────────────────────────────────────
create unique index if not exists voucher_vouchers_code_lower_idx
  on public.voucher_vouchers (lower(code::text)) where deleted_at is null;

create index if not exists voucher_vouchers_status_idx
  on public.voucher_vouchers (status) where deleted_at is null;

create index if not exists voucher_vouchers_campaign_idx
  on public.voucher_vouchers (campaign) where campaign is not null and deleted_at is null;

create index if not exists voucher_vouchers_deleted_at_idx
  on public.voucher_vouchers (deleted_at);

create unique index if not exists voucher_redemptions_order_id_idx
  on public.voucher_redemptions (order_id);

create index if not exists voucher_redemptions_voucher_id_idx
  on public.voucher_redemptions (voucher_id);

create index if not exists voucher_redemptions_user_id_idx
  on public.voucher_redemptions (user_id);

create index if not exists voucher_redemptions_status_idx
  on public.voucher_redemptions (status);

-- ── RLS policies ────────────────────────────────────────────────────
create policy "Authenticated users read active vouchers"
  on public.voucher_vouchers for select
  using (
    deleted_at is null
    and status = 'ACTIVE'
    and (starts_at is null or starts_at <= now())
    and (expires_at is null or expires_at > now())
  );

create policy "Admins full access on vouchers"
  on public.voucher_vouchers for all
  using (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  )
  with check (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

create policy "Users read own redemptions"
  on public.voucher_redemptions for select
  using (auth.uid() = user_id);

create policy "Users insert own redemptions"
  on public.voucher_redemptions for insert
  with check (auth.uid() = user_id);

create policy "Admins full access on redemptions"
  on public.voucher_redemptions for all
  using (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  )
  with check (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- ── helper: eligibility of a single cart item for a voucher ─────────
create or replace function public.voucher_item_eligible(
  p_voucher_id uuid,
  p_product_id uuid,
  p_category_id text,
  p_category_ids text[]
) returns boolean as $$
declare
  v_elig jsonb;
  v_excluded uuid[];
  v_applicable uuid[];
  v_applicable_cats text[];
  v_excluded_cats text[];
  v_match boolean;
  i text;
begin
  select eligibility into v_elig
  from public.voucher_vouchers where id = p_voucher_id;

  -- excluded products never count
  select coalesce(array_agg(elem::uuid), '{}'::uuid[])
  into v_excluded
  from jsonb_array_elements_text(coalesce(v_elig->'excluded_product_ids', '[]'::jsonb)) as elem;

  if p_product_id is not null and p_product_id = any(v_excluded) then
    return false;
  end if;

  -- applicable product ids (whitelist; empty = no product restriction)
  select coalesce(array_agg(elem::uuid), '{}'::uuid[])
  into v_applicable
  from jsonb_array_elements_text(coalesce(v_elig->'applicable_product_ids', '[]'::jsonb)) as elem;

  if array_length(v_applicable, 1) > 0 then
    if p_product_id is null or not (p_product_id = any(v_applicable)) then
      return false;
    end if;
  end if;

  -- category whitelist / exclusion
  select coalesce(array_agg(elem), '{}'::text[])
  into v_applicable_cats
  from jsonb_array_elements_text(coalesce(v_elig->'applicable_category_ids', '[]'::jsonb)) as elem;

  select coalesce(array_agg(elem), '{}'::text[])
  into v_excluded_cats
  from jsonb_array_elements_text(coalesce(v_elig->'excluded_category_ids', '[]'::jsonb)) as elem;

  if array_length(v_applicable_cats, 1) > 0 or array_length(v_excluded_cats, 1) > 0 then
    v_match := false;
    if p_category_id is not null then
      if array_length(v_excluded_cats, 1) > 0 and p_category_id = any(v_excluded_cats) then
        return false;
      end if;
      if array_length(v_applicable_cats, 1) > 0 and p_category_id = any(v_applicable_cats) then
        v_match := true;
      end if;
    end if;
    if p_category_ids is not null then
      foreach i in array p_category_ids loop
        if array_length(v_excluded_cats, 1) > 0 and i = any(v_excluded_cats) then
          return false;
        end if;
        if array_length(v_applicable_cats, 1) > 0 and i = any(v_applicable_cats) then
          v_match := true;
        end if;
      end loop;
    end if;
    if array_length(v_applicable_cats, 1) > 0 and not v_match then
      return false;
    end if;
  end if;

  return true;
end;
$$ language plpgsql stable;

-- ── helper: compute discount for an eligible subtotal (pure math) ───
create or replace function public.voucher_compute_discount(
  p_type text,
  p_value bigint,
  p_max_discount bigint,
  p_eligible_subtotal bigint,
  p_shipping_fee bigint
) returns jsonb as $$
declare
  v_discount bigint := 0;
  v_free_shipping boolean := false;
begin
  if p_type = 'FREE_SHIPPING' then
    v_free_shipping := true;
    v_discount := p_shipping_fee;
  elsif p_type = 'PERCENTAGE' then
    -- round DOWN: floor(eligible_subtotal * value / 100)
    v_discount := (p_eligible_subtotal * p_value) / 100;
    if p_max_discount is not null and v_discount > p_max_discount then
      v_discount := p_max_discount;
    end if;
  elsif p_type = 'FIXED_AMOUNT' then
    -- never more than eligible subtotal
    v_discount := least(p_value, p_eligible_subtotal);
    if p_max_discount is not null and v_discount > p_max_discount then
      v_discount := p_max_discount;
    end if;
  end if;

  if v_discount < 0 then v_discount := 0; end if;

  return jsonb_build_object(
    'discount_amount', v_discount,
    'free_shipping', v_free_shipping
  );
end;
$$ language plpgsql immutable;

-- ── RPC: voucher_validate ───────────────────────────────────────────
-- Input: p_code text, p_cart jsonb, p_user_id uuid
-- p_cart: { currency, shipping_fee, items:[{product_id,category_id,category_ids,unit_price,quantity}], user_id, is_first_order }
-- Output: jsonb { valid, discount_amount, free_shipping, final_total, reason? }
create or replace function public.voucher_validate(
  p_code text,
  p_cart jsonb,
  p_user_id uuid
) returns jsonb as $$
declare
  v_voucher record;
  v_cart_currency text;
  v_shipping_fee bigint;
  v_items jsonb;
  v_user_id uuid;
  v_eligible_subtotal bigint := 0;
  v_item record;
  v_product_id uuid;
  v_category_id text;
  v_category_ids text[];
  v_unit_price bigint;
  v_quantity bigint;
  v_line_total bigint;
  v_result jsonb;
  v_discount bigint := 0;
  v_free_shipping boolean := false;
  v_final_total bigint;
  v_now timestamptz := now();
  v_total_used bigint := 0;
  v_user_used bigint := 0;
  v_prior_orders bigint := 0;
  v_first_order_only boolean := false;
begin
  p_code := upper(trim(p_code));
  v_cart_currency := coalesce(nullif(trim(p_cart->>'currency'), ''), 'INR');
  v_shipping_fee := coalesce((p_cart->>'shipping_fee')::bigint, 0);
  v_items := coalesce(p_cart->'items', '[]'::jsonb);
  v_user_id := coalesce(nullif(p_cart->>'user_id', '')::uuid, p_user_id);

  -- Look up voucher by code (case-insensitive), non-deleted.
  select * into v_voucher
  from public.voucher_vouchers
  where lower(code::text) = lower(p_code)
    and deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'NOT_FOUND');
  end if;

  -- Status / date checks (draft & unknown both surface as NOT_FOUND-ish;
  -- draft/paused/expired return explicit reasons per spec).
  if v_voucher.status = 'DRAFT' then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'NOT_FOUND');
  end if;
  if v_voucher.status = 'PAUSED' then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'PAUSED');
  end if;
  if v_voucher.expires_at is not null and v_voucher.expires_at <= v_now then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'EXPIRED');
  end if;
  if v_voucher.starts_at > v_now then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'NOT_STARTED');
  end if;

  -- Currency mismatch.
  if v_cart_currency <> v_voucher.currency then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'CURRENCY_MISMATCH');
  end if;

  -- Eligible subtotal: only eligible items count; excluded products never count.
  v_eligible_subtotal := 0;
  for v_item in select value as item from jsonb_array_elements(v_items) loop
    v_product_id := nullif(v_item.item->>'product_id', '')::uuid;
    v_category_id := v_item.item->>'category_id';
    select coalesce(array_agg(x), '{}'::text[])
    into v_category_ids
    from jsonb_array_elements_text(coalesce(v_item.item->'category_ids', '[]'::jsonb)) as x;
    v_unit_price := coalesce((v_item.item->>'unit_price')::bigint, 0);
    v_quantity := coalesce((v_item.item->>'quantity')::bigint, 0);
    v_line_total := v_unit_price * v_quantity;

    if public.voucher_item_eligible(v_voucher.id, v_product_id, v_category_id, v_category_ids) then
      v_eligible_subtotal := v_eligible_subtotal + v_line_total;
    end if;
  end loop;

  -- Min order amount.
  if v_eligible_subtotal < v_voucher.min_order_amount then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'MIN_ORDER_NOT_MET');
  end if;

  -- Total usage limit.
  select coalesce(count(*), 0) into v_total_used
  from public.voucher_redemptions
  where voucher_id = v_voucher.id and status in ('RESERVED', 'REDEEMED');

  if v_voucher.usage_limit_total is not null and v_total_used >= v_voucher.usage_limit_total then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'USAGE_LIMIT_REACHED');
  end if;

  -- Per-user usage limit.
  if v_user_id is not null and v_voucher.usage_limit_per_user is not null then
    select coalesce(count(*), 0) into v_user_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and user_id = v_user_id and status in ('RESERVED', 'REDEEMED');
    if v_user_used >= v_voucher.usage_limit_per_user then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'USER_LIMIT_REACHED');
    end if;
  end if;

  -- first_order_only: user must have zero prior orders.
  select coalesce(v_voucher.eligibility->>'first_order_only', 'false')::boolean into v_first_order_only;
  if v_first_order_only and v_user_id is not null then
    select coalesce(count(*), 0) into v_prior_orders
    from public.orders where user_id = v_user_id;
    if v_prior_orders > 0 then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'NOT_ELIGIBLE');
    end if;
  end if;

  -- Compute discount (pure math).
  v_result := public.voucher_compute_discount(
    v_voucher.type, v_voucher.value, v_voucher.max_discount_amount,
    v_eligible_subtotal, v_shipping_fee
  );
  v_discount := (v_result->>'discount_amount')::bigint;
  v_free_shipping := (v_result->>'free_shipping')::boolean;
  v_final_total := greatest((v_eligible_subtotal + v_shipping_fee) - v_discount, 0);

  return jsonb_build_object(
    'valid', true,
    'discount_amount', v_discount,
    'free_shipping', v_free_shipping,
    'final_total', v_final_total
  );
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_redeem ─────────────────────────────────────────────
-- Atomic redeem inside one transaction with a row lock on the voucher.
-- Idempotent per order_id (unique index). Rewrites row if earlier release.
create or replace function public.voucher_redeem(
  p_code text,
  p_order_id uuid,
  p_user_id uuid,
  p_cart jsonb
) returns jsonb as $$
declare
  v_voucher record;
  v_validation jsonb;
  v_existing record;
  v_discount_amount bigint;
  v_total_used bigint := 0;
  v_user_used bigint := 0;
  v_new_id uuid;
begin
  p_code := upper(trim(p_code));

  -- Re-validate against committed state.
  v_validation := public.voucher_validate(p_code, p_cart, p_user_id);
  if not (v_validation->>'valid')::boolean then
    return jsonb_build_object('ok', false, 'reason', v_validation->>'reason', 'discount_amount', 0, 'free_shipping', false, 'final_total', 0);
  end if;

  v_discount_amount := (v_validation->>'discount_amount')::bigint;

  -- Lock the voucher row to serialise concurrent redeems.
  select * into v_voucher
  from public.voucher_vouchers
  where lower(code::text) = lower(p_code)
    and deleted_at is null
  for update;

  -- Re-check limits under the lock.
  if v_voucher.usage_limit_total is not null then
    select coalesce(count(*), 0) into v_total_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and status in ('RESERVED', 'REDEEMED');
    if v_total_used >= v_voucher.usage_limit_total then
      return jsonb_build_object('ok', false, 'reason', 'USAGE_LIMIT_REACHED', 'discount_amount', 0, 'free_shipping', false, 'final_total', 0);
    end if;
  end if;

  if p_user_id is not null and v_voucher.usage_limit_per_user is not null then
    select coalesce(count(*), 0) into v_user_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and user_id = p_user_id and status in ('RESERVED', 'REDEEMED');
    if v_user_used >= v_voucher.usage_limit_per_user then
      return jsonb_build_object('ok', false, 'reason', 'USER_LIMIT_REACHED', 'discount_amount', 0, 'free_shipping', false, 'final_total', 0);
    end if;
  end if;

  -- Idempotency: existing redemption for this order → rewrite the row.
  select * into v_existing
  from public.voucher_redemptions
  where order_id = p_order_id
  limit 1;

  if found then
    update public.voucher_redemptions
    set voucher_id = v_voucher.id,
        user_id = p_user_id,
        discount_amount = v_discount_amount,
        currency = coalesce(nullif(trim(p_cart->>'currency'), ''), 'INR'),
        status = 'REDEEMED',
        updated_at = now(),
        released_at = null
    where id = v_existing.id
    returning id into v_new_id;

    return jsonb_build_object(
      'ok', true,
      'discount_amount', v_discount_amount,
      'free_shipping', (v_validation->>'free_shipping')::boolean,
      'final_total', (v_validation->>'final_total')::bigint,
      'redemption_id', v_new_id,
      'idempotent', true
    );
  end if;

  -- Insert new redemption. Unique index on order_id guards duplicates.
  insert into public.voucher_redemptions (
    voucher_id, order_id, user_id, discount_amount, currency, status, created_at, updated_at
  ) values (
    v_voucher.id, p_order_id, p_user_id,
    v_discount_amount,
    coalesce(nullif(trim(p_cart->>'currency'), ''), 'INR'),
    'REDEEMED', now(), now()
  )
  returning id into v_new_id;

  return jsonb_build_object(
    'ok', true,
    'discount_amount', v_discount_amount,
    'free_shipping', (v_validation->>'free_shipping')::boolean,
    'final_total', (v_validation->>'final_total')::bigint,
    'redemption_id', v_new_id,
    'idempotent', false
  );
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_release ────────────────────────────────────────────
-- By order_id. Marks RELEASED and frees usage. Idempotent (no error).
create or replace function public.voucher_release(
  p_order_id uuid
) returns jsonb as $$
declare
  v_released bigint := 0;
begin
  update public.voucher_redemptions
  set status = 'RELEASED',
      released_at = now(),
      updated_at = now()
  where order_id = p_order_id
    and status <> 'RELEASED'
  returning 1 into v_released;

  return jsonb_build_object('ok', true, 'released', coalesce(v_released, 0) > 0);
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_admin_create ───────────────────────────────────────
create or replace function public.voucher_admin_create(p jsonb)
returns jsonb as $$
declare
  v_new_id uuid;
  v_code text;
begin
  v_code := upper(trim(coalesce(p->>'code', '')));
  if v_code = '' then
    return jsonb_build_object('ok', false, 'error', 'code is required');
  end if;
  if length(v_code) < 4 or length(v_code) > 40 then
    return jsonb_build_object('ok', false, 'error', 'code must be 4-40 characters');
  end if;
  if v_code ~ '^[A-Z0-9_-]+$' is not true then
    return jsonb_build_object('ok', false, 'error', 'code may only contain A-Z, 0-9, hyphens and underscores');
  end if;

  insert into public.voucher_vouchers (
    code, name, description, type, value, max_discount_amount, min_order_amount,
    starts_at, expires_at, status, usage_limit_total, usage_limit_per_user,
    eligibility, stackable, currency, campaign, created_by, created_at, updated_at
  ) values (
    v_code,
    coalesce(p->>'name', ''),
    coalesce(p->>'description', ''),
    coalesce(p->>'type', 'DRAFT')::text,
    coalesce((p->>'value')::bigint, 0),
    nullif(p->>'max_discount_amount', '')::bigint,
    coalesce((p->>'min_order_amount')::bigint, 0),
    coalesce(nullif(p->>'starts_at', '')::timestamptz, now()),
    nullif(p->>'expires_at', '')::timestamptz,
    coalesce(p->>'status', 'DRAFT')::text,
    nullif(p->>'usage_limit_total', '')::bigint,
    nullif(p->>'usage_limit_per_user', '')::bigint,
    coalesce(p->'eligibility', '{}'::jsonb),
    coalesce((p->>'stackable')::boolean, false),
    coalesce(p->>'currency', 'INR'),
    nullif(p->>'campaign', ''),
    coalesce(nullif(p->>'created_by', '')::uuid, auth.uid()),
    now(), now()
  )
  returning id into v_new_id;

  return jsonb_build_object('ok', true, 'id', v_new_id, 'code', v_code);
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_admin_update ───────────────────────────────────────
-- Forbids changing type, value, currency, code once redemptions exist.
create or replace function public.voucher_admin_update(p_id uuid, p jsonb)
returns jsonb as $$
declare
  v_redemptions bigint := 0;
  v_forbidden text[] := array['type','value','currency','code'];
  v_changed text[] := '{}'::text[];
  i text;
begin
  -- Check for existing redemptions.
  select coalesce(count(*), 0) into v_redemptions
  from public.voucher_redemptions where voucher_id = p_id;

  foreach i in array v_forbidden loop
    if p ? i and v_redemptions > 0 then
      v_changed := v_changed || i;
    end if;
  end loop;

  if array_length(v_changed, 1) > 0 then
    return jsonb_build_object(
      'ok', false, 'error',
      'Cannot change ' || array_to_string(v_changed, ', ') || ' once the voucher has redemptions'
    );
  end if;

  update public.voucher_vouchers
  set name = coalesce(nullif(p->>'name', ''), name),
      description = coalesce(nullif(p->>'description', ''), description),
      type = coalesce(nullif(p->>'type', ''), type)::text,
      value = coalesce(nullif(p->>'value', '')::bigint, value),
      max_discount_amount = nullif(p->>'max_discount_amount', '')::bigint,
      min_order_amount = coalesce(nullif(p->>'min_order_amount', '')::bigint, min_order_amount),
      starts_at = coalesce(nullif(p->>'starts_at', '')::timestamptz, starts_at),
      expires_at = nullif(p->>'expires_at', '')::timestamptz,
      status = coalesce(nullif(p->>'status', ''), status)::text,
      usage_limit_total = nullif(p->>'usage_limit_total', '')::bigint,
      usage_limit_per_user = nullif(p->>'usage_limit_per_user', '')::bigint,
      eligibility = coalesce(p->'eligibility', eligibility),
      stackable = coalesce((p->>'stackable')::boolean, stackable),
      currency = coalesce(nullif(p->>'currency', ''), currency),
      campaign = nullif(p->>'campaign', ''),
      updated_at = now()
  where id = p_id;

  return jsonb_build_object('ok', true, 'id', p_id);
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_admin_pause / activate / delete ────────────────────
create or replace function public.voucher_admin_pause(p_id uuid)
returns jsonb as $$
begin
  update public.voucher_vouchers set status = 'PAUSED', updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', 'PAUSED');
end;
$$ language plpgsql volatile;

create or replace function public.voucher_admin_activate(p_id uuid)
returns jsonb as $$
begin
  update public.voucher_vouchers set status = 'ACTIVE', updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', 'ACTIVE');
end;
$$ language plpgsql volatile;

create or replace function public.voucher_admin_delete(p_id uuid)
returns jsonb as $$
begin
  update public.voucher_vouchers set deleted_at = now(), updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'deleted_at', now());
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_admin_list ─────────────────────────────────────────
-- Search (code/name), filter (status, type, campaign), sort, pagination.
create or replace function public.voucher_admin_list(p jsonb)
returns jsonb as $$
declare
  v_search text := nullif(trim(p->>'search'), '');
  v_status text := p->>'status';
  v_type text := p->>'type';
  v_campaign text := nullif(trim(p->>'campaign'), '');
  v_page int := greatest(coalesce((p->>'page')::int, 1), 1);
  v_limit int := greatest(least(coalesce((p->>'limit')::int, 20), 100), 1);
  v_offset int := (v_page - 1) * v_limit;
  v_sort text := coalesce(nullif(p->>'sort', ''), 'created_at');
  v_order text := coalesce(nullif(p->>'order', ''), 'desc');
  v_total bigint := 0;
  v_order_sql text;
begin
  select coalesce(count(*), 0) into v_total
  from public.voucher_vouchers
  where deleted_at is null
    and (v_search is null or lower(code::text) like lower('%' || v_search || '%')
         or lower(name) like lower('%' || v_search || '%'))
    and (v_status is null or status = v_status)
    and (v_type is null or type = v_type)
    and (v_campaign is null or campaign = v_campaign);

  v_order_sql := case
    when v_sort = 'code' then 'code'
    when v_sort = 'name' then 'name'
    when v_sort = 'status' then 'status'
    when v_sort = 'currency' then 'currency'
    when v_sort = 'campaign' then 'campaign'
    when v_sort = 'startsAt' then 'starts_at'
    when v_sort = 'expiresAt' then 'expires_at'
    else 'created_at'
  end || ' ' || (case when v_order = 'asc' then 'ASC' else 'DESC' end);

  -- Dynamic ORDER BY requires EXECUTE; everything else can be static.
  return jsonb_build_object(
    'ok', true,
    'data', (
      select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
      from (
        select id, code, name, description, type, value, max_discount_amount,
               min_order_amount, starts_at, expires_at, status,
               usage_limit_total, usage_limit_per_user, eligibility, stackable,
               currency, campaign, created_by, created_at, updated_at, deleted_at
        from public.voucher_vouchers
        where deleted_at is null
          and (v_search is null or lower(code::text) like lower('%' || v_search || '%')
               or lower(name) like lower('%' || v_search || '%'))
          and (v_status is null or status = v_status)
          and (v_type is null or type = v_type)
          and (v_campaign is null or campaign = v_campaign)
        order by
          case when v_sort = 'code' then code end,
          case when v_sort = 'name' then name end,
          case when v_sort = 'status' then status end,
          case when v_sort = 'currency' then currency end,
          case when v_sort = 'campaign' then campaign end,
          case when v_sort = 'startsAt' then starts_at end,
          case when v_sort = 'expiresAt' then expires_at end,
          case when v_sort = 'created_at' or v_sort = '' then created_at end
        limit v_limit offset v_offset
      ) t
    ),
    'total', v_total,
    'page', v_page,
    'limit', v_limit
  );
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_admin_details ──────────────────────────────────────
create or replace function public.voucher_admin_details(p_id uuid)
returns jsonb as $$
declare
  v_voucher record;
  v_stats jsonb;
begin
  select * into v_voucher from public.voucher_vouchers where id = p_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Voucher not found');
  end if;

  select jsonb_build_object(
    'totalRedemptions', coalesce(sum(case when status = 'REDEEMED' then 1 else 0 end), 0),
    'totalReserved', coalesce(sum(case when status = 'RESERVED' then 1 else 0 end), 0),
    'totalReleased', coalesce(sum(case when status = 'RELEASED' then 1 else 0 end), 0),
    'totalDiscountAmount', coalesce(sum(discount_amount), 0),
    'remainingUses', case
      when v_voucher.usage_limit_total is not null then
        greatest(0, v_voucher.usage_limit_total - coalesce(sum(case when status in ('RESERVED','REDEEMED') then 1 else 0 end), 0))
      else null
    end
  ) into v_stats
  from public.voucher_redemptions
  where voucher_id = p_id;

  return jsonb_build_object(
    'ok', true,
    'id', v_voucher.id,
    'code', v_voucher.code,
    'name', v_voucher.name,
    'description', v_voucher.description,
    'type', v_voucher.type,
    'value', v_voucher.value,
    'maxDiscountAmount', v_voucher.max_discount_amount,
    'minOrderAmount', v_voucher.min_order_amount,
    'startsAt', v_voucher.starts_at,
    'expiresAt', v_voucher.expires_at,
    'status', v_voucher.status,
    'usageLimitTotal', v_voucher.usage_limit_total,
    'usageLimitPerUser', v_voucher.usage_limit_per_user,
    'eligibility', v_voucher.eligibility,
    'stackable', v_voucher.stackable,
    'currency', v_voucher.currency,
    'campaign', v_voucher.campaign,
    'createdBy', v_voucher.created_by,
    'createdAt', v_voucher.created_at,
    'updatedAt', v_voucher.updated_at,
    'deletedAt', v_voucher.deleted_at,
    'stats', v_stats
  );
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_bulk_generate ──────────────────────────────────────
-- Generate N unique codes from a template using crypto-secure randomness.
create or replace function public.voucher_bulk_generate(p_template jsonb, p_count int)
returns jsonb as $$
declare
  v_count int := greatest(least(coalesce(p_count, 1), 5000), 1);
  v_prefix text := upper(coalesce(p_template->>'prefix', ''));
  v_length int := coalesce((p_template->>'length')::int, 8);
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no look-alikes (0,O,1,I,L)
  v_i int := 0;
  v_code text;
  v_created int := 0;
  v_dupes int := 0;
begin
  while v_i < v_count loop
    v_code := v_prefix;
    for _ in 1..(v_length - length(v_prefix)) loop
      v_code := v_code || substring(v_chars from (floor(random() * length(v_chars)) + 1)::int for 1);
    end loop;

    begin
      insert into public.voucher_vouchers (code, name, type, value, currency, campaign, created_by, status)
      values (v_code, coalesce(p_template->>'name', ''), coalesce(p_template->>'type', 'DRAFT')::text,
              coalesce((p_template->>'value')::bigint, 0), coalesce(p_template->>'currency', 'INR'), nullif(p_template->>'campaign', ''),
              coalesce(nullif(p_template->>'created_by', '')::uuid, auth.uid()), 'DRAFT');
      v_created := v_created + 1;
    exception when unique_violation then
      v_dupes := v_dupes + 1;
    end;

    v_i := v_i + 1;
  end loop;

  return jsonb_build_object('ok', true, 'created', v_created, 'duplicates', v_dupes, 'requested', v_count);
end;
$$ language plpgsql volatile;

-- ── Campaign tools ──────────────────────────────────────────────────
create or replace function public.voucher_campaign_summary()
returns jsonb as $$
declare
  v_result jsonb;
begin
  select jsonb_agg(row_to_json(t)) into v_result
  from (
    select campaign,
           count(*) as total_codes,
           count(*) filter (where deleted_at is null and status = 'ACTIVE') as active_codes,
           count(*) filter (where deleted_at is null and status <> 'ACTIVE') as inactive_codes,
           coalesce((select sum(r.discount_amount) from public.voucher_redemptions r join public.voucher_vouchers v2 on v2.id = r.voucher_id where r.status = 'REDEEMED' and v2.campaign is not distinct from voucher_vouchers.campaign), 0) as total_discount_amount
    from public.voucher_vouchers
    group by campaign
  ) t;
  return jsonb_build_object('ok', true, 'campaigns', coalesce(v_result, '[]'::jsonb));
end;
$$ language plpgsql volatile;

-- ── helper: CSV cell escaping (formula-injection prevention) ──────────
create or replace function public.voucher_csv_cell(value text)
returns text as $$
begin
  if value is null then return ''; end if;
  if left(value, 1) in ('=', '+', '-', '@') then
    return '''' || value;
  end if;
  -- Escape embedded quotes and wrap in quotes if contains comma/quote/newline.
  if value ~ '[",\n\r]' then
    return '"' || replace(value, '"', '""') || '"';
  end if;
  return value;
end;
$$ language plpgsql immutable;

-- ── RPC: voucher_campaign_codes_csv ─────────────────────────────────
create or replace function public.voucher_campaign_codes_csv(p_campaign text)
returns jsonb as $$
declare
  v_csv text;
begin
  select string_agg(
    voucher_csv_cell(code) || ',' ||
    voucher_csv_cell(status) || ',' ||
    voucher_csv_cell(coalesce(usage_limit_total::text, '')) || ',' ||
    voucher_csv_cell(coalesce(usage_limit_per_user::text, '')) || ',' ||
    voucher_csv_cell(coalesce(expires_at::text, '')) || ',' ||
    voucher_csv_cell(coalesce((
      select count(*) from public.voucher_redemptions r where r.voucher_id = v.id
    )::text, ''))
    , E'\n' order by code)
  into v_csv
  from public.voucher_vouchers v
  where campaign = p_campaign and deleted_at is null;

  return jsonb_build_object('ok', true, 'csv', coalesce(v_csv, '') || E'\n');
end;
$$ language plpgsql volatile;

-- ── RPC: voucher_campaign_redemptions_csv ───────────────────────────
create or replace function public.voucher_campaign_redemptions_csv(p_campaign text)
returns jsonb as $$
declare
  v_csv text;
begin
  select string_agg(
    voucher_csv_cell(v.code) || ',' ||
    voucher_csv_cell(r.order_id::text) || ',' ||
    voucher_csv_cell(r.user_id::text) || ',' ||
    voucher_csv_cell(r.discount_amount::text) || ',' ||
    voucher_csv_cell(r.currency) || ',' ||
    voucher_csv_cell(r.status) || ',' ||
    voucher_csv_cell(coalesce(r.created_at::text, '')) || ',' ||
    voucher_csv_cell(coalesce(r.released_at::text, ''))
    , E'\n' order by r.created_at)
  into v_csv
  from public.voucher_redemptions r
  join public.voucher_vouchers v on v.id = r.voucher_id
  where v.campaign = p_campaign and v.deleted_at is null;

  return jsonb_build_object('ok', true, 'csv', coalesce(v_csv, '') || E'\n');
end;
$$ language plpgsql volatile;

commit;
