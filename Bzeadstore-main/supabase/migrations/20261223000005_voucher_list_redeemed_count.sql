-- Voucher feature — redeemed count in admin voucher list.
-- Redefines public.voucher_admin_list so each row also returns
-- redeemed_count = count of public.voucher_redemptions rows for that voucher
-- with status = 'REDEEMED'.
-- Keeps signature, security definer, search_path, admin check, filters,
-- sorting, pagination, visibility, grants and revokes exactly as they are.
-- Idempotent.

begin;

-- ── voucher_admin_list — add redeemed_count column ──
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
               currency, campaign, visibility, created_by, created_at, updated_at, deleted_at,
               (select count(*)
                from public.voucher_redemptions r
                where r.voucher_id = vv.id and r.status = 'REDEEMED') as redeemed_count
        from public.voucher_vouchers vv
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

-- ── Grants / revokes (unchanged from current) ────────────────────────
revoke execute on function public.voucher_admin_list(jsonb) from public, anon;

grant execute on function public.voucher_admin_list(jsonb) to authenticated;
grant execute on function public.voucher_admin_list(jsonb) to service_role;

commit;
