-- Voucher feature — link-only vouchers.
-- Adds a visibility column so vouchers can be PUBLIC (listed to customers)
-- or LINK_ONLY (only redeemable via a direct link, never listed).
-- New migration; does not edit earlier voucher migrations.
-- Idempotent.

begin;

-- ── 1. Add visibility column ──
alter table public.voucher_vouchers
  add column if not exists visibility text
    not null default 'PUBLIC'
    check (visibility in ('PUBLIC','LINK_ONLY'));

-- ── 2. voucher_available — only PUBLIC vouchers are listed to customers ──
create or replace function public.voucher_available(p_cart jsonb)
returns jsonb as $$
declare
  v_cart_currency text := coalesce(nullif(trim(p_cart->>'currency'), ''), 'INR');
  v_shipping_fee bigint := coalesce((p_cart->>'shipping_fee')::bigint, 0);
  v_items jsonb := coalesce(p_cart->'items', '[]'::jsonb);
  v_user_id uuid := coalesce(nullif(p_cart->>'user_id', '')::uuid, null);
  v_is_first_order boolean := coalesce((p_cart->>'is_first_order')::boolean, false);
  v_now timestamptz := now();
  v_result jsonb := '[]'::jsonb;
  v_voucher record;
  v_elig jsonb;
  v_eligible_subtotal bigint := 0;
  v_total_used bigint := 0;
  v_user_used bigint := 0;
  v_prior_orders bigint := 0;
  v_first_order_only boolean := false;
  v_item record;
  v_product_id uuid;
  v_category_id text;
  v_category_ids text[];
  v_unit_price bigint;
  v_quantity bigint;
  v_line_total bigint;
  v_discount bigint := 0;
  v_free_shipping boolean := false;
  v_final_total bigint;
  v_hint text;
  v_item_eligible boolean;
begin
  for v_voucher in
    select id, code::text as code, name, description, type, value, max_discount_amount,
           min_order_amount, status, starts_at, expires_at, currency, eligibility,
           usage_limit_total, usage_limit_per_user
    from public.voucher_vouchers
    where deleted_at is null
      and visibility = 'PUBLIC'
      and status = 'ACTIVE'
      and (starts_at is null or starts_at <= v_now)
      and (expires_at is null or expires_at > v_now)
  loop
    -- Currency mismatch check.
    if v_cart_currency <> v_voucher.currency then
      continue;
    end if;

    -- Compute eligible subtotal using the eligibility helper.
    select eligibility into v_elig from public.voucher_vouchers where id = v_voucher.id;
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

      select public.voucher_item_eligible(
        v_voucher.id, v_product_id, v_category_id, v_category_ids
      ) into v_item_eligible;

      if v_item_eligible then
        v_eligible_subtotal := v_eligible_subtotal + v_line_total;
      end if;
    end loop;

    -- Min order amount.
    if v_eligible_subtotal < v_voucher.min_order_amount then
      v_hint := format('Spend %s more to qualify',
        to_char((v_voucher.min_order_amount - v_eligible_subtotal)::numeric / 100, 'FM999999990.00')
      );
      v_result := v_result || jsonb_build_array(
        jsonb_build_object(
          'code', v_voucher.code,
          'name', v_voucher.name,
          'description', coalesce(v_voucher.description, ''),
          'type', v_voucher.type,
          'value', v_voucher.value,
          'currency', v_voucher.currency,
          'discount_amount', 0,
          'free_shipping', false,
          'final_total', v_eligible_subtotal + v_shipping_fee,
          'hint', v_hint,
          'reason', 'MIN_ORDER_NOT_MET'
        )
      );
      continue;
    end if;

    -- Usage limits.
    select coalesce(count(*), 0) into v_total_used
    from public.voucher_redemptions
    where voucher_id = v_voucher.id and status in ('RESERVED', 'REDEEMED');

    if v_voucher.usage_limit_total is not null and v_total_used >= v_voucher.usage_limit_total then
      continue;
    end if;

    if v_user_id is not null and v_voucher.usage_limit_per_user is not null then
      select coalesce(count(*), 0) into v_user_used
      from public.voucher_redemptions
      where voucher_id = v_voucher.id and user_id = v_user_id and status in ('RESERVED', 'REDEEMED');
      if v_user_used >= v_voucher.usage_limit_per_user then
        continue;
      end if;
    end if;

    -- first_order_only.
    select coalesce(v_voucher.eligibility->>'first_order_only', 'false')::boolean into v_first_order_only;
    if v_first_order_only and v_user_id is not null then
      select coalesce(count(*), 0) into v_prior_orders
      from public.orders where user_id = v_user_id;
      if v_prior_orders > 0 then
        continue;
      end if;
    end if;

    -- Compute discount.
    if v_voucher.type = 'FREE_SHIPPING' then
      v_free_shipping := true;
      v_discount := v_shipping_fee;
    elsif v_voucher.type = 'PERCENTAGE' then
      v_discount := (v_eligible_subtotal * v_voucher.value) / 100;
      if v_voucher.max_discount_amount is not null and v_discount > v_voucher.max_discount_amount then
        v_discount := v_voucher.max_discount_amount;
      end if;
    elsif v_voucher.type = 'FIXED_AMOUNT' then
      v_discount := least(v_voucher.value, v_eligible_subtotal);
      if v_voucher.max_discount_amount is not null and v_discount > v_voucher.max_discount_amount then
        v_discount := v_voucher.max_discount_amount;
      end if;
    end if;

    if v_discount < 0 then v_discount := 0; end if;
    v_final_total := greatest((v_eligible_subtotal + v_shipping_fee) - v_discount, 0);

    v_result := v_result || jsonb_build_array(
      jsonb_build_object(
        'code', v_voucher.code,
        'name', v_voucher.name,
        'description', coalesce(v_voucher.description, ''),
        'type', v_voucher.type,
        'value', v_voucher.value,
        'max_discount_amount', v_voucher.max_discount_amount,
        'currency', v_voucher.currency,
        'discount_amount', v_discount,
        'free_shipping', v_free_shipping,
        'final_total', v_final_total,
        'hint', null,
        'reason', null
      )
    );
  end loop;

  return jsonb_build_object('ok', true, 'vouchers', v_result);
end;
$$ language plpgsql volatile;

grant execute on function public.voucher_available(jsonb) to authenticated;

-- ── 3. voucher_admin_create — read/write visibility, generate code for LINK_ONLY ──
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
  v_visibility text := coalesce(nullif(trim(p->>'visibility'), ''), 'PUBLIC');
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  v_code := upper(trim(coalesce(p->>'code', '')));
  if v_code = '' then
    if v_visibility <> 'LINK_ONLY' then
      return jsonb_build_object('ok', false, 'error', 'code is required');
    end if;
    -- Generate an unguessable 12-char uppercase hex code for link-only vouchers.
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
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
    eligibility, stackable, currency, campaign, visibility, created_by, created_at, updated_at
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
    v_visibility,
    coalesce(nullif(p->>'created_by', '')::uuid, auth.uid()),
    now(), now()
  )
  returning id into v_new_id;

  return jsonb_build_object('ok', true, 'id', v_new_id, 'code', v_code, 'visibility', v_visibility);
end;
$$;

-- ── 4. voucher_admin_update — read/write visibility ──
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
      visibility = coalesce(nullif(p->>'visibility', ''), visibility),
      updated_at = now()
  where id = p_id;

  return jsonb_build_object('ok', true, 'id', p_id);
end;
$$;

-- ── 5. voucher_admin_list — return visibility ──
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
  v_visibility text := p->>'visibility';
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
    and (v_visibility is null or visibility = v_visibility)
    and (v_campaign is null or campaign = v_campaign);

  return jsonb_build_object(
    'ok', true,
    'data', (
      select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
      from (
        select id, code, name, description, type, value, max_discount_amount,
               min_order_amount, starts_at, expires_at, status,
               usage_limit_total, usage_limit_per_user, eligibility, stackable,
               currency, campaign, visibility, created_by, created_at, updated_at, deleted_at
        from public.voucher_vouchers
        where deleted_at is null
          and (v_search is null or lower(code::text) like lower('%' || v_search || '%')
               or lower(name) like lower('%' || v_search || '%'))
          and (v_status is null or status = v_status)
          and (v_type is null or type = v_type)
          and (v_visibility is null or visibility = v_visibility)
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

-- ── 6. voucher_admin_details — return visibility ──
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
    'visibility', v_voucher.visibility,
    'createdBy', v_voucher.created_by,
    'createdAt', v_voucher.created_at,
    'updatedAt', v_voucher.updated_at,
    'deletedAt', v_voucher.deleted_at,
    'stats', v_stats
  );
end;
$$;

-- ── 7. voucher_bulk_generate — write visibility (defaults to PUBLIC) ──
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
      insert into public.voucher_vouchers (code, name, type, value, currency, campaign, created_by, status, visibility)
      values (v_code, coalesce(p_template->>'name', ''), coalesce(p_template->>'type', 'DRAFT')::text,
              coalesce((p_template->>'value')::bigint, 0), coalesce(p_template->>'currency', 'INR'), nullif(p_template->>'campaign', ''),
              coalesce(nullif(p_template->>'created_by', '')::uuid, auth.uid()), 'DRAFT', 'PUBLIC');
      v_created := v_created + 1;
    exception when unique_violation then
      v_dupes := v_dupes + 1;
    end;

    v_i := v_i + 1;
  end loop;

  return jsonb_build_object('ok', true, 'created', v_created, 'duplicates', v_dupes, 'requested', v_count);
end;
$$;

-- ── 8. Grants / revokes (unchanged from current) ────────────────────────
revoke execute on function public.voucher_available(jsonb) from public, anon;
revoke execute on function public.voucher_bulk_generate(jsonb, integer) from public, anon;
revoke execute on function public.voucher_admin_create(jsonb) from public, anon;
revoke execute on function public.voucher_admin_update(uuid, jsonb) from public, anon;
revoke execute on function public.voucher_admin_list(jsonb) from public, anon;
revoke execute on function public.voucher_admin_details(uuid) from public, anon;

grant execute on function public.voucher_available(jsonb) to authenticated;
grant execute on function public.voucher_available(jsonb) to service_role;

grant execute on function public.voucher_admin_create(jsonb) to authenticated;
grant execute on function public.voucher_admin_update(uuid, jsonb) to authenticated;
grant execute on function public.voucher_admin_list(jsonb) to authenticated;
grant execute on function public.voucher_admin_details(uuid) to authenticated;

grant execute on function public.voucher_admin_create(jsonb) to service_role;
grant execute on function public.voucher_admin_update(uuid, jsonb) to service_role;
grant execute on function public.voucher_admin_list(jsonb) to service_role;
grant execute on function public.voucher_admin_details(uuid) to service_role;

commit;
