-- Voucher feature — down migration.
-- Drops only `voucher_` objects created by 20261222000000_create_voucher_tables.sql.
-- Safe to run after the up migration; idempotent.

begin;

-- Drop RLS-dependent objects first (functions reference tables).
drop function if exists public.voucher_campaign_codes_csv(text);
drop function if exists public.voucher_campaign_redemptions_csv(text);
drop function if exists public.voucher_campaign_summary();
drop function if exists public.voucher_bulk_generate(text, integer, jsonb);
drop function if exists public.voucher_admin_details(uuid);
drop function if exists public.voucher_admin_list(jsonb);
drop function if exists public.voucher_admin_delete(uuid);
drop function if exists public.voucher_admin_activate(uuid);
drop function if exists public.voucher_admin_pause(uuid);
drop function if exists public.voucher_admin_update(uuid, jsonb);
drop function if exists public.voucher_admin_create(jsonb);
drop function if exists public.voucher_release(uuid);
drop function if exists public.voucher_redeem(text, uuid, uuid, jsonb);
drop function if exists public.voucher_validate(text, jsonb, uuid);

-- Drop tables (cascades indexes, constraints, triggers).
drop table if exists public.voucher_redemptions cascade;
drop table if exists public.voucher_vouchers cascade;

-- Drop citext extension only if nothing else in the schema uses it.
drop extension if exists citext;

commit;
