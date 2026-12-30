-- Admin voucher list: honour sort direction, and by default show ACTIVE vouchers
-- first (then PAUSED, DRAFT, EXPIRED), newest first inside each group.
-- Idempotent: CREATE OR REPLACE. Same signature, grants and return shape as
-- 20261223000005_voucher_list_redeemed_count.sql.
begin;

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
  v_asc boolean := lower(coalesce(p->>'order', 'desc')) = 'asc';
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
      select coalesce(jsonb_agg(row_to_json(t) order by t.rn), '[]'::jsonb)
      from (
        select row_number() over (
                 order by
                   -- default view: ACTIVE first, then PAUSED, DRAFT, EXPIRED
                   case when v_sort = 'created_at' then
                     case vv.status when 'ACTIVE' then 0 when 'PAUSED' then 1 when 'DRAFT' then 2 else 3 end
                   end asc,
                   case when v_sort = 'code' and v_asc then vv.code end asc,
                   case when v_sort = 'code' and not v_asc then vv.code end desc,
                   case when v_sort = 'name' and v_asc then vv.name end asc,
                   case when v_sort = 'name' and not v_asc then vv.name end desc,
                   case when v_sort = 'status' and v_asc then vv.status end asc,
                   case when v_sort = 'status' and not v_asc then vv.status end desc,
                   case when v_sort = 'currency' and v_asc then vv.currency end asc,
                   case when v_sort = 'currency' and not v_asc then vv.currency end desc,
                   case when v_sort = 'campaign' and v_asc then vv.campaign end asc nulls last,
                   case when v_sort = 'campaign' and not v_asc then vv.campaign end desc nulls last,
                   case when v_sort = 'startsAt' and v_asc then vv.starts_at end asc nulls last,
                   case when v_sort = 'startsAt' and not v_asc then vv.starts_at end desc nulls last,
                   case when v_sort = 'expiresAt' and v_asc then vv.expires_at end asc nulls last,
                   case when v_sort = 'expiresAt' and not v_asc then vv.expires_at end desc nulls last,
                   case when v_sort = 'created_at' and v_asc then vv.created_at end asc,
                   case when v_sort = 'created_at' and not v_asc then vv.created_at end desc,
                   vv.created_at desc, vv.id
               ) as rn,
               vv.id, vv.code, vv.name, vv.description, vv.type, vv.value, vv.max_discount_amount,
               vv.min_order_amount, vv.starts_at, vv.expires_at, vv.status,
               vv.usage_limit_total, vv.usage_limit_per_user, vv.eligibility, vv.stackable,
               vv.currency, vv.campaign, vv.visibility, vv.created_by, vv.created_at, vv.updated_at, vv.deleted_at,
               (select count(*)
                from public.voucher_redemptions r
                where r.voucher_id = vv.id and r.status = 'REDEEMED') as redeemed_count
        from public.voucher_vouchers vv
        where vv.deleted_at is null
          and (v_search is null or lower(vv.code::text) like lower('%' || v_search || '%')
               or lower(vv.name) like lower('%' || v_search || '%'))
          and (v_status is null or vv.status = v_status)
          and (v_type is null or vv.type = v_type)
          and (v_visibility is null or vv.visibility = v_visibility)
          and (v_campaign is null or vv.campaign = v_campaign)
        order by rn
        limit v_limit offset v_offset
      ) t
    ),
    'total', v_total,
    'page', v_page,
    'limit', v_limit
  );
end;
$$;

revoke execute on function public.voucher_admin_list(jsonb) from public, anon;
grant execute on function public.voucher_admin_list(jsonb) to authenticated;
grant execute on function public.voucher_admin_list(jsonb) to service_role;

commit;
