-- Voucher feature — available vouchers RPC (customer-facing).
-- Adds a single RPC that lists vouchers the current user can use against a cart.
-- Reversed by dropping the function in a future down migration if needed.

begin;

-- ── RPC: voucher_available ───────────────────────────────────────────
-- Input: p_cart jsonb { currency, shipping_fee, items:[...], user_id, is_first_order }
-- Output: jsonb { ok: boolean, vouchers: [{ code, name, description, type, value,
--   max_discount_amount, currency, discount_amount, free_shipping, final_total,
--   hint, reason? }], error? }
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

commit;
