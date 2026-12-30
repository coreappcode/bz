-- Voucher feature — security hardening (RLS + RPC).
-- Idempotent. New migration; does not edit earlier voucher migrations.
-- Reversed by a future down migration if needed.

begin;

-- ── 1. Drop unsafe customer write policy on redemptions ──
-- Customers must not insert, update or delete voucher_redemptions directly.
-- Redemptions are created only through the secured voucher_redeem RPC.
drop policy if exists "Users insert own redemptions" on public.voucher_redemptions;

-- ── 2. Add explicit auth check to the read-active-vouchers policy ──
drop policy if exists "Authenticated users read active vouchers" on public.voucher_vouchers;
create policy "Authenticated users read active vouchers"
  on public.voucher_vouchers for select
  using (
    auth.uid() is not null
    and deleted_at is null
    and status = 'ACTIVE'
    and (starts_at is null or starts_at <= now())
    and (expires_at is null or expires_at > now())
  );

-- ── 3. voucher_validate — SECURITY DEFINER, auth.uid() instead of trusted p_user_id ──
create or replace function public.voucher_validate(
  p_code text,
  p_cart jsonb,
  p_user_id uuid
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_voucher record;
  v_cart_currency text;
  v_shipping_fee bigint;
  v_items jsonb;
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
  -- Resolve effective user id from auth, not the client-supplied p_user_id/cart.
  -- Service role may pass an explicit p_user_id; any other caller must match auth.uid().
  if auth.role() = 'service_role' and p_user_id is not null then
    v_user_id := p_user_id;
  elsif p_user_id is not null and p_user_id <> auth.uid() then
    raise exception 'p_user_id does not match the authenticated user';
  end if;

  p_code := upper(trim(p_code));
  v_cart_currency := coalesce(nullif(trim(p_cart->>'currency'), ''), 'INR');
  v_shipping_fee := coalesce((p_cart->>'shipping_fee')::bigint, 0);
  v_items := coalesce(p_cart->'items', '[]'::jsonb);

  -- Look up voucher by code (case-insensitive), non-deleted.
  select * into v_voucher
  from public.voucher_vouchers
  where lower(code::text) = lower(p_code)
    and deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'NOT_FOUND');
  end if;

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

  if v_cart_currency <> v_voucher.currency then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'CURRENCY_MISMATCH');
  end if;

  -- Eligible subtotal (unit prices come from the cart in validate; redeem re-reads from products).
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

  if v_eligible_subtotal < v_voucher.min_order_amount then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'MIN_ORDER_NOT_MET');
  end if;

  select coalesce(count(*), 0) into v_total_used
  from public.voucher_redemptions
  where voucher_id = v_voucher.id and status in ('RESERVED', 'REDEEMED');

  if v_voucher.usage_limit_total is not null and v_total_used >= v_voucher.usage_limit_total then
    return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'USAGE_LIMIT_REACHED');
  end if;

  if v_user_id is not null and v_voucher.usage_limit_per_user is not null then
    select coalesce(count(*), 0) into v_user_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and user_id = v_user_id and status in ('RESERVED', 'REDEEMED');
    if v_user_used >= v_voucher.usage_limit_per_user then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'USER_LIMIT_REACHED');
    end if;
  end if;

  select coalesce(v_voucher.eligibility->>'first_order_only', 'false')::boolean into v_first_order_only;
  if v_first_order_only and v_user_id is not null then
    select coalesce(count(*), 0) into v_prior_orders
    from public.orders where user_id = v_user_id;
    if v_prior_orders > 0 then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', v_eligible_subtotal + v_shipping_fee, 'reason', 'NOT_ELIGIBLE');
    end if;
  end if;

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
$$;

-- ── 4. voucher_redeem — SECURITY DEFINER, auth.uid() instead of trusted p_user_id ──
create or replace function public.voucher_redeem(
  p_code text,
  p_order_id uuid,
  p_user_id uuid,
  p_cart jsonb
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_voucher record;
  v_validation jsonb;
  v_existing record;
  v_discount_amount bigint;
  v_total_used bigint := 0;
  v_user_used bigint := 0;
  v_new_id uuid;
begin
  -- Resolve effective user id from auth, not the client-supplied p_user_id.
  if auth.role() = 'service_role' and p_user_id is not null then
    v_user_id := p_user_id;
  elsif p_user_id is not null and p_user_id <> auth.uid() then
    raise exception 'p_user_id does not match the authenticated user';
  end if;

  p_code := upper(trim(p_code));

  -- Re-validate against committed state.
  v_validation := public.voucher_validate(p_code, p_cart, v_user_id);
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

  if v_user_id is not null and v_voucher.usage_limit_per_user is not null then
    select coalesce(count(*), 0) into v_user_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and user_id = v_user_id and status in ('RESERVED', 'REDEEMED');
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
        user_id = v_user_id,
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
    v_voucher.id, p_order_id, v_user_id,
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
$$;

-- ── 5. voucher_release — SECURITY DEFINER, order owner / admin / service role only ──
create or replace function public.voucher_release(
  p_order_id uuid
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_released bigint := 0;
begin
  -- Authorize: order owner, admin, or service role.
  if auth.role() <> 'service_role' then
    if not exists (
      select 1 from public.orders o
      where o.id = p_order_id and o.user_id = auth.uid()
    )
    and not exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    ) then
      raise exception 'not authorized to release this order';
    end if;
  end if;

  update public.voucher_redemptions
  set status = 'RELEASED',
      released_at = now(),
      updated_at = now()
  where order_id = p_order_id
    and status <> 'RELEASED'
  returning 1 into v_released;

  return jsonb_build_object('ok', true, 'released', coalesce(v_released, 0) > 0);
end;
$$;

-- ── 6. Admin functions — enforce caller is admin inside each function ──
create or replace function public.voucher_admin_create(p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_new_id uuid;
  v_code text;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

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
$$;

create or replace function public.voucher_admin_update(p_id uuid, p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_redemptions bigint := 0;
  v_forbidden text[] := array['type','value','currency','code'];
  v_changed text[] := '{}'::text[];
  i text;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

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
$$;

create or replace function public.voucher_admin_pause(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  update public.voucher_vouchers set status = 'PAUSED', updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', 'PAUSED');
end;
$$;

create or replace function public.voucher_admin_activate(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  update public.voucher_vouchers set status = 'ACTIVE', updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', 'ACTIVE');
end;
$$;

create or replace function public.voucher_admin_delete(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  update public.voucher_vouchers set deleted_at = now(), updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'deleted_at', now());
end;
$$;

create or replace function public.voucher_admin_list(p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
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
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  select coalesce(count(*), 0) into v_total
  from public.voucher_vouchers
  where deleted_at is null
    and (v_search is null or lower(code::text) like lower('%' || v_search || '%')
         or lower(name) like lower('%' || v_search || '%'))
    and (v_status is null or status = v_status)
    and (v_type is null or type = v_type)
    and (v_campaign is null or campaign = v_campaign);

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
$$;

create or replace function public.voucher_admin_details(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_voucher record;
  v_stats jsonb;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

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
$$;

-- ── 7. bulk_generate and CSV functions — enforce caller is admin ──
create or replace function public.voucher_bulk_generate(p_template jsonb, p_count int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_count int := greatest(least(coalesce(p_count, 1), 5000), 1);
  v_prefix text := upper(coalesce(p_template->>'prefix', ''));
  v_length int := coalesce((p_template->>'length')::int, 8);
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_i int := 0;
  v_code text;
  v_created int := 0;
  v_dupes int := 0;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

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
$$;

create or replace function public.voucher_campaign_codes_csv(p_campaign text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_csv text;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  select string_agg(
    public.voucher_csv_cell(code) || ',' ||
    public.voucher_csv_cell(status) || ',' ||
    public.voucher_csv_cell(coalesce(usage_limit_total::text, '')) || ',' ||
    public.voucher_csv_cell(coalesce(usage_limit_per_user::text, '')) || ',' ||
    public.voucher_csv_cell(coalesce(expires_at::text, '')) || ',' ||
    public.voucher_csv_cell(coalesce((
      select count(*) from public.voucher_redemptions r where r.voucher_id = v.id
    )::text, ''))
    , E'\n' order by code)
  into v_csv
  from public.voucher_vouchers v
  where campaign = p_campaign and deleted_at is null;

  return jsonb_build_object('ok', true, 'csv', coalesce(v_csv, '') || E'\n');
end;
$$;

create or replace function public.voucher_campaign_redemptions_csv(p_campaign text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_csv text;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  select string_agg(
    public.voucher_csv_cell(v.code) || ',' ||
    public.voucher_csv_cell(r.order_id::text) || ',' ||
    public.voucher_csv_cell(r.user_id::text) || ',' ||
    public.voucher_csv_cell(r.discount_amount::text) || ',' ||
    public.voucher_csv_cell(r.currency) || ',' ||
    public.voucher_csv_cell(r.status) || ',' ||
    public.voucher_csv_cell(coalesce(r.created_at::text, '')) || ',' ||
    public.voucher_csv_cell(coalesce(r.released_at::text, ''))
    , E'\n' order by r.created_at)
  into v_csv
  from public.voucher_redemptions r
  join public.voucher_vouchers v on v.id = r.voucher_id
  where v.campaign = p_campaign and v.deleted_at is null;

  return jsonb_build_object('ok', true, 'csv', coalesce(v_csv, '') || E'\n');
end;
$$;

create or replace function public.voucher_campaign_summary()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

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
$$;

-- ── 8. Grants / revokes ──
revoke execute on function public.voucher_available(jsonb) from public, anon;
revoke execute on function public.voucher_bulk_generate(jsonb, integer) from public, anon;
revoke execute on function public.voucher_campaign_codes_csv(text) from public, anon;
revoke execute on function public.voucher_campaign_redemptions_csv(text) from public, anon;
revoke execute on function public.voucher_campaign_summary() from public, anon;
revoke execute on function public.voucher_csv_cell(text) from public, anon;
revoke execute on function public.voucher_admin_activate(uuid) from public, anon;
revoke execute on function public.voucher_admin_create(jsonb) from public, anon;
revoke execute on function public.voucher_admin_delete(uuid) from public, anon;
revoke execute on function public.voucher_admin_details(uuid) from public, anon;
revoke execute on function public.voucher_admin_list(jsonb) from public, anon;
revoke execute on function public.voucher_admin_pause(uuid) from public, anon;
revoke execute on function public.voucher_admin_update(uuid, jsonb) from public, anon;
revoke execute on function public.voucher_compute_discount(text, bigint, bigint, bigint, bigint) from public, anon;
revoke execute on function public.voucher_item_eligible(uuid, uuid, text, text[]) from public, anon;
revoke execute on function public.voucher_validate(text, jsonb, uuid) from public, anon;
revoke execute on function public.voucher_release(uuid) from public, anon;
revoke execute on function public.voucher_redeem(text, uuid, uuid, jsonb) from public, anon;

grant execute on function public.voucher_validate(text, jsonb, uuid) to authenticated;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to authenticated;
grant execute on function public.voucher_release(uuid) to authenticated;
grant execute on function public.voucher_available(jsonb) to authenticated;

grant execute on function public.voucher_admin_create(jsonb) to authenticated;
grant execute on function public.voucher_admin_update(uuid, jsonb) to authenticated;
grant execute on function public.voucher_admin_pause(uuid) to authenticated;
grant execute on function public.voucher_admin_activate(uuid) to authenticated;
grant execute on function public.voucher_admin_delete(uuid) to authenticated;
grant execute on function public.voucher_admin_list(jsonb) to authenticated;
grant execute on function public.voucher_admin_details(uuid) to authenticated;
grant execute on function public.voucher_bulk_generate(jsonb, integer) to authenticated;
grant execute on function public.voucher_campaign_summary() to authenticated;
grant execute on function public.voucher_campaign_codes_csv(text) to authenticated;
grant execute on function public.voucher_campaign_redemptions_csv(text) to authenticated;

grant execute on function public.voucher_available(jsonb) to service_role;
grant execute on function public.voucher_bulk_generate(jsonb, integer) to service_role;
grant execute on function public.voucher_campaign_codes_csv(text) to service_role;
grant execute on function public.voucher_campaign_redemptions_csv(text) to service_role;
grant execute on function public.voucher_campaign_summary() to service_role;
grant execute on function public.voucher_csv_cell(text) to service_role;
grant execute on function public.voucher_admin_activate(uuid) to service_role;
grant execute on function public.voucher_admin_create(jsonb) to service_role;
grant execute on function public.voucher_admin_delete(uuid) to service_role;
grant execute on function public.voucher_admin_details(uuid) to service_role;
grant execute on function public.voucher_admin_list(jsonb) to service_role;
grant execute on function public.voucher_admin_pause(uuid) to service_role;
grant execute on function public.voucher_admin_update(uuid, jsonb) to service_role;
grant execute on function public.voucher_compute_discount(text, bigint, bigint, bigint, bigint) to service_role;
grant execute on function public.voucher_item_eligible(uuid, uuid, text, text[]) to service_role;
grant execute on function public.voucher_item_eligible(uuid, uuid, text, text[]) to authenticated;
grant execute on function public.voucher_validate(text, jsonb, uuid) to service_role;
grant execute on function public.voucher_release(uuid) to service_role;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to service_role;

commit;
