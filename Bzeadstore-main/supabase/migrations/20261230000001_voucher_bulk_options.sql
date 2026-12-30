-- Bulk generate: persist status, visibility and extra template fields.
-- Idempotent: CREATE OR REPLACE. Runs inside a transaction (begin/commit).
begin;

-- ── voucher_bulk_generate — write status/visibility/limits/dates from template ──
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
  v_status text := 'DRAFT';
  v_visibility text := 'PUBLIC';
  v_description text := '';
  v_max_discount_amount bigint;
  v_min_order_amount bigint := 0;
  v_starts_at timestamptz := now();
  v_expires_at timestamptz;
  v_usage_limit_total bigint;
  v_usage_limit_per_user bigint;
begin
  if auth.role() <> 'service_role' and not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'admin access required';
  end if;

  -- status: only DRAFT, ACTIVE or PAUSED, default DRAFT
  v_status := coalesce(nullif(trim(p_template->>'status'), ''), 'DRAFT');
  if v_status not in ('DRAFT', 'ACTIVE', 'PAUSED') then
    v_status := 'DRAFT';
  end if;

  -- visibility: only PUBLIC or LINK_ONLY, default PUBLIC
  v_visibility := coalesce(nullif(trim(p_template->>'visibility'), ''), 'PUBLIC');
  if v_visibility not in ('PUBLIC', 'LINK_ONLY') then
    v_visibility := 'PUBLIC';
  end if;

  v_description := coalesce(nullif(p_template->>'description', ''), '');
  v_max_discount_amount := nullif(p_template->>'max_discount_amount', '')::bigint;
  v_min_order_amount := coalesce(nullif(p_template->>'min_order_amount', '')::bigint, 0);
  v_starts_at := coalesce(nullif(p_template->>'starts_at', '')::timestamptz, now());
  v_expires_at := nullif(p_template->>'expires_at', '')::timestamptz;
  v_usage_limit_total := nullif(p_template->>'usage_limit_total', '')::bigint;
  v_usage_limit_per_user := nullif(p_template->>'usage_limit_per_user', '')::bigint;

  while v_i < v_count loop
    v_code := v_prefix;
    for _ in 1..(v_length - length(v_prefix)) loop
      v_code := v_code || substring(v_chars from (floor(random() * length(v_chars)) + 1)::int for 1);
    end loop;

    begin
      insert into public.voucher_vouchers (
        code, name, description, type, value, currency, campaign, created_by,
        status, visibility, max_discount_amount, min_order_amount,
        starts_at, expires_at, usage_limit_total, usage_limit_per_user
      ) values (
        v_code,
        coalesce(p_template->>'name', ''),
        v_description,
        coalesce(p_template->>'type', 'DRAFT')::text,
        coalesce((p_template->>'value')::bigint, 0),
        coalesce(p_template->>'currency', 'INR'),
        nullif(p_template->>'campaign', ''),
        coalesce(nullif(p_template->>'created_by', '')::uuid, auth.uid()),
        v_status,
        v_visibility,
        v_max_discount_amount,
        v_min_order_amount,
        v_starts_at,
        v_expires_at,
        v_usage_limit_total,
        v_usage_limit_per_user
      );
      v_created := v_created + 1;
    exception when unique_violation then
      v_dupes := v_dupes + 1;
    end;

    v_i := v_i + 1;
  end loop;

  return jsonb_build_object('ok', true, 'created', v_created, 'duplicates', v_dupes, 'requested', v_count);
end;
$$;

-- Grants / revokes (identical to the current migrations).
revoke execute on function public.voucher_bulk_generate(jsonb, integer) from public, anon;
grant execute on function public.voucher_bulk_generate(jsonb, integer) to authenticated;
grant execute on function public.voucher_bulk_generate(jsonb, integer) to service_role;

commit;
