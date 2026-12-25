-- Voucher feature — redeem price lookup + idempotent retry.
-- New migration; does not edit earlier voucher migrations.
-- Replaces voucher_validate and voucher_redeem with the same signatures.
-- Idempotent.

begin;

-- ── helper-inlined product price lookup ──────────────────────────────
-- Both voucher_validate and voucher_redeem now ignore the client-supplied
-- unit_price and read the current price from public.products. A missing or
-- inactive product yields a clear error reason.

-- ── RPC: voucher_validate ────────────────────────────────────────────
-- Same signature as before: (p_code text, p_cart jsonb, p_user_id uuid).
-- SECURITY DEFINER, set search_path = public.
-- p_user_id is ignored unless the caller is the service role; the effective
-- user is always auth.uid().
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
  v_price numeric;
  v_is_active boolean;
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
  -- Resolve effective user id from auth, not the client-supplied p_user_id.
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

  -- Eligible subtotal from server-read product prices (client unit_price ignored).
  v_eligible_subtotal := 0;
  for v_item in select value as item from jsonb_array_elements(v_items) loop
    v_product_id := nullif(v_item.item->>'product_id', '')::uuid;
    v_category_id := v_item.item->>'category_id';
    select coalesce(array_agg(x), '{}'::text[])
    into v_category_ids
    from jsonb_array_elements_text(coalesce(v_item.item->'category_ids', '[]'::jsonb)) as x;
    v_quantity := coalesce((v_item.item->>'quantity')::bigint, 0);

    select p.price, p.is_active into v_price, v_is_active
    from public.products p
    where p.id = v_product_id;

    if not found then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'PRODUCT_NOT_FOUND');
    end if;
    if not v_is_active then
      return jsonb_build_object('valid', false, 'discount_amount', 0, 'free_shipping', false, 'final_total', 0, 'reason', 'PRODUCT_INACTIVE');
    end if;

    v_line_total := round(v_price * 100)::bigint * v_quantity;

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

-- ── RPC: voucher_redeem ──────────────────────────────────────────────
-- Same signature as before: (p_code text, p_order_id uuid, p_user_id uuid, p_cart jsonb).
-- SECURITY DEFINER, set search_path = public.
-- Idempotent per order_id. A retry on a RESERVED/REDEEMED redemption returns
-- success (never USAGE_LIMIT_REACHED). RELEASED rows are rewritten.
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
  v_product_id uuid;
  v_category_id text;
  v_category_ids text[];
  v_price numeric;
  v_is_active boolean;
  v_quantity bigint;
  v_line_total bigint;
  v_eligible_subtotal bigint := 0;
  v_item record;
begin
  -- Resolve effective user id from auth, not the client-supplied p_user_id.
  if auth.role() = 'service_role' and p_user_id is not null then
    v_user_id := p_user_id;
  elsif p_user_id is not null and p_user_id <> auth.uid() then
    raise exception 'p_user_id does not match the authenticated user';
  end if;

  p_code := upper(trim(p_code));

  -- Look up voucher (needed for the idempotency fast-path below).
  select * into v_voucher
  from public.voucher_vouchers
  where lower(code::text) = lower(p_code)
    and deleted_at is null
  limit 1;

  -- Idempotency fast-path: existing RESERVED/REDEEMED redemption for this
  -- order AND this voucher → return success, never USAGE_LIMIT_REACHED.
  if found then
    select * into v_existing
    from public.voucher_redemptions
    where order_id = p_order_id and voucher_id = v_voucher.id
    limit 1;

    if found and v_existing.status in ('RESERVED', 'REDEEMED') then
      if auth.role() <> 'service_role' and v_existing.user_id <> v_user_id then
        raise exception 'redemption for this order belongs to a different user';
      end if;
      return jsonb_build_object(
        'ok', true,
        'discount_amount', v_existing.discount_amount,
        'free_shipping', false,
        'final_total', round(coalesce((select total_amount from public.orders where id = p_order_id), 0) * 100)::bigint,
        'redemption_id', v_existing.id,
        'idempotent', true
      );
    end if;
  end if;

  -- Re-validate against committed state (reads server product prices).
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

  -- Idempotency: existing RELEASED redemption for this order → rewrite the row.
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

-- ── Re-apply grants with full signatures ─────────────────────────────
revoke execute on function public.voucher_validate(text, jsonb, uuid) from public, anon;
revoke execute on function public.voucher_redeem(text, uuid, uuid, jsonb) from public, anon;

grant execute on function public.voucher_validate(text, jsonb, uuid) to authenticated;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to authenticated;
grant execute on function public.voucher_validate(text, jsonb, uuid) to service_role;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to service_role;

commit;
