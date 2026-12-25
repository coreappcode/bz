-- Voucher feature — admin redemptions list RPC.
-- New migration; does not edit earlier voucher migrations.
-- Idempotent.

begin;

-- ── RPC: voucher_admin_redemptions ─────────────────────────────────────
-- Lists redemptions for a single voucher with pagination.
-- Returns { ok, data: [{id, order_id, order_number, user_id, customer_name, customer_email, discount_amount, currency, status, created_at, released_at}], total, page, limit }.
-- SECURITY DEFINER — admin access enforced inside the function.
create or replace function public.voucher_admin_redemptions(
  p_voucher_id uuid,
  p_page int,
  p_limit int
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_limit int := greatest(least(coalesce(p_limit, 20), 100), 1);
  v_offset int := (v_page - 1) * v_limit;
  v_total bigint := 0;
begin
  -- Admin access check (same pattern as other voucher_admin_* functions).
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  select coalesce(count(*), 0) into v_total
  from public.voucher_redemptions
  where voucher_id = p_voucher_id;

  return jsonb_build_object(
    'ok', true,
    'data', (
      select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
      from (
        select
          r.id,
          r.order_id,
          o.id as order_number,
          r.user_id,
          p.full_name as customer_name,
          p.email as customer_email,
          r.discount_amount,
          r.currency,
          r.status,
          r.created_at,
          r.released_at
        from public.voucher_redemptions r
        left join public.orders o on o.id = r.order_id
        left join public.profiles p on p.id = r.user_id
        where r.voucher_id = p_voucher_id
        order by r.created_at desc
        limit v_limit offset v_offset
      ) t
    ),
    'total', v_total,
    'page', v_page,
    'limit', v_limit
  );
end;
$$;

-- ── Grants / revokes with full signatures ──────────────────────────────
revoke execute on function public.voucher_admin_redemptions(uuid, integer, integer) from public, anon;
grant execute on function public.voucher_admin_redemptions(uuid, integer, integer) to authenticated;
grant execute on function public.voucher_admin_redemptions(uuid, integer, integer) to service_role;

commit;
