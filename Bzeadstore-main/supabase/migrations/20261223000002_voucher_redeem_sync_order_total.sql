-- Voucher feature — sync redeemed discount to order total + release restore.
-- New migration; does not edit earlier voucher migrations.
-- Idempotent: redeem sets total_amount outright to final_total (never stacks);
-- release adds the discount back only for REDEEMED redemptions.
--
-- Redefines public.voucher_redeem with the same signature/body as migration
-- 20261223000001, plus order-total sync. Redefines public.voucher_release with
-- the same signature/body as migration 20261223000000, plus total restore.
-- Keeps security definer, search_path and grants exactly as they are now.

begin;

-- ── RPC: voucher_redeem ──────────────────────────────────────────────
-- Same signature as 20261223000001: (p_code text, p_order_id uuid, p_user_id uuid, p_cart jsonb).
-- SECURITY DEFINER, set search_path = public.
-- Idempotent per order_id. A retry on a RESERVED/REDEEMED redemption returns
-- success (never USAGE_LIMIT_REACHED). RELEASED rows are rewritten.
-- After the redemption row is inserted or rewritten successfully, syncs
-- public.orders.total_amount to the discounted final_total (paise → rupees),
-- only when final_total is valid. Setting total_amount outright (not adding)
-- means calling redeem twice gives the same total and never discounts twice.
-- public.orders.offer_discount is also stored when the column exists.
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
  -- final_total is read from orders.total_amount (now the discounted total),
  -- so this stays correct after the total is synced.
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

    -- Sync order total to the discounted final_total (only when final_total is valid).
    if (v_validation->>'final_total') is not null then
      update public.orders
      set total_amount = round(((v_validation->>'final_total')::bigint) / 100.0, 2),
          offer_discount = round(v_discount_amount / 100.0, 2)
      where id = p_order_id;
    end if;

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

  -- Sync order total to the discounted final_total (only when final_total is valid).
  if (v_validation->>'final_total') is not null then
    update public.orders
    set total_amount = round(((v_validation->>'final_total')::bigint) / 100.0, 2),
        offer_discount = round(v_discount_amount / 100.0, 2)
    where id = p_order_id;
  end if;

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

-- ── RPC: voucher_release ─────────────────────────────────────────────
-- Same signature as 20261223000000: (p_order_id uuid).
-- SECURITY DEFINER, set search_path = public.
-- Restores total_amount by adding the discount_amount back from
-- voucher_redemptions, but only when the redemption was REDEEMED.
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
  v_discount_amount bigint := 0;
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

  -- Only restore the discount when the redemption being released was REDEEMED.
  select coalesce(r.discount_amount, 0) into v_discount_amount
  from public.voucher_redemptions r
  where r.order_id = p_order_id
    and r.status = 'REDEEMED'
  limit 1;

  update public.voucher_redemptions
  set status = 'RELEASED',
      released_at = now(),
      updated_at = now()
  where order_id = p_order_id
    and status <> 'RELEASED'
  returning 1 into v_released;

  -- Restore the discount that was applied to the order total.
  if v_discount_amount > 0 then
    update public.orders
    set total_amount = round(coalesce(total_amount, 0) + (v_discount_amount / 100.0)::numeric, 2),
        offer_discount = 0
    where id = p_order_id;
  end if;

  return jsonb_build_object('ok', true, 'released', coalesce(v_released, 0) > 0);
end;
$$;

-- ── Grants / revokes (unchanged from current) ────────────────────────
revoke execute on function public.voucher_redeem(text, uuid, uuid, jsonb) from public, anon;
revoke execute on function public.voucher_release(uuid) from public, anon;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to authenticated;
grant execute on function public.voucher_redeem(text, uuid, uuid, jsonb) to service_role;
grant execute on function public.voucher_release(uuid) to authenticated;
grant execute on function public.voucher_release(uuid) to service_role;

commit;
