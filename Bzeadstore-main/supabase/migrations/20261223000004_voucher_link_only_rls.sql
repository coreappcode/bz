-- Voucher feature — link-only RLS hardening + clean admin visibility errors.
-- New migration; does not edit earlier voucher migrations.
-- Idempotent.

begin;

-- ── 1. Restrict the customer read policy to PUBLIC vouchers only ──
-- Any signed-in customer could previously SELECT every ACTIVE voucher
-- (including LINK_ONLY ones and their secret codes) straight from the table.
-- The app reads vouchers through RPCs (voucher_available / voucher_validate),
-- never directly, so adding visibility = 'PUBLIC' changes nothing for the app
-- and closes the leak.
drop policy if exists "Authenticated users read active vouchers" on public.voucher_vouchers;
create policy "Authenticated users read active vouchers"
  on public.voucher_vouchers for select
  using (
    auth.uid() is not null
    and deleted_at is null
    and visibility = 'PUBLIC'
    and status = 'ACTIVE'
    and (starts_at is null or starts_at <= now())
    and (expires_at is null or expires_at > now())
  );

-- ── 2. voucher_admin_create — reject invalid visibility with a clean error ──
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

  if v_visibility not in ('PUBLIC','LINK_ONLY') then
    return jsonb_build_object('ok', false, 'error', 'invalid visibility');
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

-- ── 3. voucher_admin_update — reject invalid visibility with a clean error ──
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

  if p ? 'visibility' and nullif(trim(p->>'visibility'), '') is not null
     and nullif(trim(p->>'visibility'), '') not in ('PUBLIC','LINK_ONLY') then
    return jsonb_build_object('ok', false, 'error', 'invalid visibility');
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

commit;
