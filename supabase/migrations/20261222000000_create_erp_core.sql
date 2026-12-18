-- Chickentown lightweight ERP core.
-- Products/CLIs, versioned ZPL label templates, lots, production runs,
-- append-only weigh events and an inventory ledger, plus the single
-- controlled write RPC used by the local weigh-station Edge Function.
--
-- Idempotent. Continue the 2026-12-22 sequence after the temperature work.
-- Mirrors the conventions in 20261203000000_create_cutsheet.sql and
-- 20261209000000_create_haccp_logs.sql: SECURITY DEFINER helpers with
-- search_path = '', revoke EXECUTE from PUBLIC, RLS for all reads/writes.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- helpers
-- Redefined here so this migration can be applied on its own.
create or replace function public.is_cps_manager()
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() = 'f25a6e08-7de8-4697-939f-9afdb3283973'::uuid;
$$;

create or replace function public.can_read_cps()
returns boolean language sql stable set search_path = '' as $$
  select public.is_cps_manager() or auth.uid() = '0cd8ba6b-a3c0-4725-a7ec-a00b6b72ef5e'::uuid;
$$;

-- ------------------------------------------------------------- master data
create table if not exists public.customers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  code       text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.label_templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  zpl         text not null,
  version     integer not null default 1 check (version > 0),
  is_approved boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint label_template_zpl_size check (length(zpl) between 20 and 20000)
);

create unique index if not exists label_template_name_version
  on public.label_templates (name, version);

-- Logos are stored as pre-rendered ZPL graphic snippets (^GF ... ^FS). The
-- station renderer inserts them at {{LOGO}}; see station/zpl.py for a small
-- PNG -> ^GF converter so logos remain editable without a designer licence.
create table if not exists public.label_assets (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  kind        text not null check (kind in ('zpl_graphic', 'base64_png')),
  zpl_snippet text not null default '',
  data_base64 text,
  created_at  timestamptz not null default now(),
  constraint label_asset_size check (
    length(coalesce(zpl_snippet, '')) <= 50000 and
    length(coalesce(data_base64, '')) <= 500000
  )
);

create table if not exists public.products (
  id                uuid primary key default gen_random_uuid(),
  sku               text not null unique check (length(sku) between 1 and 64),
  customer_id       uuid references public.customers(id),
  name              text not null,
  species           text check (species in ('broiler', 'turkey')),
  description       text not null default '',
  ingredients       text not null default '',
  target_net_g      numeric(10,2) not null check (target_net_g > 0),
  tolerance_g       numeric(10,2) not null default 50
                      check (tolerance_g >= 0 and tolerance_g <= target_net_g),
  default_tare_g    numeric(10,2) not null default 0 check (default_tare_g >= 0),
  label_template_id uuid references public.label_templates(id),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists products_customer_idx on public.products (customer_id);

create table if not exists public.lots (
  id              uuid primary key default gen_random_uuid(),
  lot_code        text not null unique,
  product_id      uuid references public.products(id),
  customer_id     uuid references public.customers(id),
  cut_sheet_id    uuid references public.cutsheet_submissions(id),
  production_date date not null default current_date,
  supplier        text not null default '',
  status          text not null default 'open'
                    check (status in ('open', 'closed', 'shipped')),
  notes           text not null default '',
  created_at      timestamptz not null default now()
);

create table if not exists public.production_runs (
  id           uuid primary key default gen_random_uuid(),
  run_code     text not null unique,
  product_id   uuid references public.products(id),
  customer_id  uuid references public.customers(id),
  cut_sheet_id uuid references public.cutsheet_submissions(id),
  lot_id       uuid references public.lots(id),
  run_date     date not null default current_date,
  status       text not null default 'open' check (status in ('open', 'closed')),
  created_at   timestamptz not null default now()
);

-- One row per physical weigh station. auth_user_id links the station's
-- dedicated Supabase Auth account so the station can only read its own config.
create table if not exists public.stations (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique,
  label           text not null default '',
  scale_model     text not null default '',
  ntep_cert_no    text not null default '',
  last_verified_on date,
  printer_host    text not null default '',
  active          boolean not null default true,
  auth_user_id    uuid unique,
  created_at      timestamptz not null default now()
);

create or replace function public.is_cps_station()
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.stations
    where active and auth_user_id = auth.uid()
  );
$$;

-- ------------------------------------------------------------ transactions
create table if not exists public.weigh_events (
  id                     uuid primary key,
  station_id             uuid not null references public.stations(id),
  product_id             uuid not null references public.products(id),
  run_id                 uuid references public.production_runs(id),
  lot_id                 uuid references public.lots(id),
  operator_initials      text not null default '',
  gross_g                numeric(10,2) not null,
  tare_g                 numeric(10,2) not null,
  net_g                  numeric(10,2) not null,
  target_net_g           numeric(10,2) not null,
  deviation_g            numeric(10,2) not null,
  label_template_id      uuid references public.label_templates(id),
  label_template_version integer,
  printed_barcode        text not null default '',
  print_status           text not null default 'printed'
                           check (print_status in ('printed', 'failed', 'pending')),
  quality_flags          text[] not null default '{}',
  weighed_at             timestamptz not null,
  recorded_at            timestamptz not null default now()
);

create index if not exists weigh_events_weighed_idx on public.weigh_events (weighed_at desc);
create index if not exists weigh_events_product_idx on public.weigh_events (product_id);
create index if not exists weigh_events_lot_idx     on public.weigh_events (lot_id);
create index if not exists weigh_events_run_idx     on public.weigh_events (run_id);
create index if not exists weigh_events_barcode_idx on public.weigh_events (printed_barcode);

create table if not exists public.stock_ledger (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  lot_id     uuid references public.lots(id),
  txn_type   text not null check (txn_type in ('receive', 'production', 'ship', 'adjust')),
  qty_g      numeric(12,2) not null,
  ref_type   text not null default '',
  ref_id     uuid,
  created_at timestamptz not null default now()
);

create index if not exists stock_ledger_product_idx on public.stock_ledger (product_id, created_at desc);
create index if not exists stock_ledger_lot_idx     on public.stock_ledger (lot_id);

create table if not exists public.erp_audit (
  event_id uuid primary key default gen_random_uuid(),
  event_at timestamptz not null default now(),
  entity   text not null,
  entity_id uuid,
  action   text not null,
  actor    text,
  detail   jsonb not null default '{}'::jsonb
);

create index if not exists erp_audit_event_at_idx on public.erp_audit (event_at);

-- -------------------------------------------------------------- append-only
create or replace function public.block_erp_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Table % is append-only; corrections must be reversing entries', tg_table_name;
end;
$$;

drop trigger if exists weigh_events_no_mutation on public.weigh_events;
create trigger weigh_events_no_mutation
  before update or delete on public.weigh_events
  for each row execute function public.block_erp_mutation();

drop trigger if exists stock_ledger_no_mutation on public.stock_ledger;
create trigger stock_ledger_no_mutation
  before update or delete on public.stock_ledger
  for each row execute function public.block_erp_mutation();

drop trigger if exists erp_audit_no_mutation on public.erp_audit;
create trigger erp_audit_no_mutation
  before update or delete on public.erp_audit
  for each row execute function public.block_erp_mutation();

create or replace function public.log_weigh_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.erp_audit (entity, entity_id, action, actor, detail)
  values (
    'weigh_event', new.id, 'recorded',
    coalesce(auth.email(), 'weigh-station'),
    jsonb_build_object(
      'net_g', new.net_g, 'sku_id', new.product_id,
      'barcode', new.printed_barcode, 'print_status', new.print_status
    )
  );
  return new;
end;
$$;

drop trigger if exists weigh_events_audit on public.weigh_events;
create trigger weigh_events_audit
  after insert on public.weigh_events
  for each row execute function public.log_weigh_event();

-- ------------------------------------------------------- controlled write RPC
-- The ONLY way to create a weigh event. Called by the weigh-event Edge
-- Function with the service-role key, after it has verified the station's
-- Supabase JWT. Every validation rule lives here, never in the agent.
create or replace function public.record_weigh_event(
  p_event_id uuid,
  p_station_user_id uuid,
  p_station_code text,
  p_product_sku text,
  p_run_code text,
  p_lot_code text,
  p_operator_initials text,
  p_gross_g numeric,
  p_tare_g numeric,
  p_net_g numeric,
  p_stable boolean,
  p_label_template_version integer,
  p_printed_barcode text,
  p_print_status text,
  p_weighed_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_station  public.stations;
  v_product  public.products;
  v_run      public.production_runs;
  v_lot      public.lots;
  v_template public.label_templates;
  v_net      numeric;
  v_dev      numeric;
  v_existing public.weigh_events;
  v_event_id uuid;
begin
  select * into v_station from public.stations
   where code = p_station_code and active and auth_user_id = p_station_user_id;
  if not found then raise exception 'STATION_NOT_AUTHORIZED'; end if;

  select * into v_product from public.products
   where sku = p_product_sku and is_active;
  if not found then raise exception 'PRODUCT_NOT_FOUND_OR_INACTIVE'; end if;

  if p_run_code is not null and btrim(p_run_code) <> '' then
    select * into v_run from public.production_runs where run_code = p_run_code;
    if not found then raise exception 'RUN_NOT_FOUND'; end if;
  end if;

  if p_lot_code is not null and btrim(p_lot_code) <> '' then
    select * into v_lot from public.lots where lot_code = p_lot_code;
    if not found then raise exception 'LOT_NOT_FOUND'; end if;
  end if;

  select * into v_template from public.label_templates
   where id = v_product.label_template_id;
  if not found or not v_template.is_approved then
    raise exception 'LABEL_TEMPLATE_NOT_APPROVED';
  end if;
  if p_label_template_version is distinct from v_template.version then
    raise exception 'LABEL_TEMPLATE_VERSION_MISMATCH';
  end if;

  if p_stable is not true then raise exception 'WEIGHT_NOT_STABLE'; end if;

  v_net := round(p_gross_g - p_tare_g, 2);
  if abs(v_net - p_net_g) > 1 then raise exception 'NET_WEIGHT_MISMATCH'; end if;

  v_dev := round(p_net_g - v_product.target_net_g, 2);
  if abs(v_dev) > v_product.tolerance_g then
    -- Return (do not RAISE) so the audit row survives: an exception would roll
    -- the whole transaction back and destroy the evidence of the deviation.
    insert into public.erp_audit (entity, action, actor, detail)
    values (
      'weigh_event', 'rejected_out_of_tolerance', p_station_code,
      jsonb_build_object(
        'event_id', p_event_id, 'sku', p_product_sku, 'net_g', p_net_g,
        'target_g', v_product.target_net_g, 'tolerance_g', v_product.tolerance_g
      )
    );
    return jsonb_build_object(
      'ok', false, 'code', 'WEIGHT_OUT_OF_TOLERANCE',
      'net_g', p_net_g, 'target_g', v_product.target_net_g,
      'tolerance_g', v_product.tolerance_g
    );
  end if;

  if p_print_status not in ('printed', 'failed', 'pending') then
    raise exception 'INVALID_PRINT_STATUS';
  end if;
  if length(coalesce(p_operator_initials, '')) > 20 then
    raise exception 'INITIALS_TOO_LONG';
  end if;
  if p_weighed_at is null or p_weighed_at > now() + interval '5 minutes'
     or p_weighed_at < now() - interval '30 days' then
    raise exception 'WEIGH_TIME_OUT_OF_RANGE';
  end if;

  -- Idempotency: a retried event returns the original result instead of
  -- inserting a second row or printing a second label.
  select * into v_existing from public.weigh_events where id = p_event_id;
  if found then
    return jsonb_build_object(
      'id', v_existing.id, 'net_g', v_existing.net_g,
      'barcode', v_existing.printed_barcode, 'duplicate', true
    );
  end if;

  insert into public.weigh_events (
    id, station_id, product_id, run_id, lot_id, operator_initials,
    gross_g, tare_g, net_g, target_net_g, deviation_g,
    label_template_id, label_template_version, printed_barcode,
    print_status, weighed_at
  ) values (
    p_event_id, v_station.id, v_product.id, v_run.id, v_lot.id,
    coalesce(p_operator_initials, ''),
    p_gross_g, p_tare_g, p_net_g, v_product.target_net_g, v_dev,
    v_template.id, p_label_template_version, coalesce(p_printed_barcode, ''),
    p_print_status, p_weighed_at
  ) returning id into v_event_id;

  insert into public.stock_ledger (product_id, lot_id, txn_type, qty_g, ref_type, ref_id)
  values (v_product.id, v_lot.id, 'production', p_net_g, 'weigh_event', v_event_id);

  return jsonb_build_object(
    'id', v_event_id, 'net_g', p_net_g, 'deviation_g', v_dev,
    'barcode', p_printed_barcode, 'duplicate', false
  );
end;
$$;

-- Least privilege: the RPC is for the Edge Function's service role only.
revoke all on function public.record_weigh_event(
  uuid, uuid, text, text, text, text, text,
  numeric, numeric, numeric, boolean, integer, text, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.record_weigh_event(
  uuid, uuid, text, text, text, text, text,
  numeric, numeric, numeric, boolean, integer, text, text, timestamptz
) to service_role;

revoke all on function public.is_cps_manager() from public, anon;
revoke all on function public.can_read_cps() from public, anon;
revoke all on function public.is_cps_station() from public, anon;
revoke all on function public.block_erp_mutation() from public, anon;
revoke all on function public.log_weigh_event() from public, anon;
grant execute on function public.is_cps_manager() to authenticated;
grant execute on function public.can_read_cps() to authenticated;
grant execute on function public.is_cps_station() to authenticated;

-- --------------------------------------------------------------- trace view
-- security_invoker keeps the caller's RLS in force; no private data leaks.
create or replace view public.weigh_trace with (security_invoker = true) as
select
  w.id, w.weighed_at, w.net_g, w.tare_g, w.deviation_g,
  w.printed_barcode, w.print_status,
  p.sku, p.name as product_name,
  c.name as customer_name,
  l.lot_code, r.run_code, s.code as station_code,
  w.operator_initials
from public.weigh_events w
join public.products p on p.id = w.product_id
left join public.customers c on c.id = p.customer_id
left join public.lots l on l.id = w.lot_id
left join public.production_runs r on r.id = w.run_id
join public.stations s on s.id = w.station_id;

grant select on public.weigh_trace to authenticated;

-- --------------------------------------------------------------------- RLS
alter table public.customers       enable row level security;
alter table public.products        enable row level security;
alter table public.label_templates enable row level security;
alter table public.label_assets    enable row level security;
alter table public.lots            enable row level security;
alter table public.production_runs enable row level security;
alter table public.stations        enable row level security;
alter table public.weigh_events    enable row level security;
alter table public.stock_ledger    enable row level security;
alter table public.erp_audit       enable row level security;

-- Master data: station accounts and CPS staff/backup accounts may read;
-- only the CPS manager may edit through the dashboard.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on
  public.customers, public.products, public.label_templates,
  public.label_assets, public.lots, public.production_runs, public.stations
  to authenticated;

drop policy if exists "erp read master" on public.customers;
drop policy if exists "erp write master" on public.customers;
create policy "erp read master" on public.customers
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.customers
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

drop policy if exists "erp read master" on public.products;
drop policy if exists "erp write master" on public.products;
create policy "erp read master" on public.products
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.products
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

drop policy if exists "erp read master" on public.label_templates;
drop policy if exists "erp write master" on public.label_templates;
create policy "erp read master" on public.label_templates
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.label_templates
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

drop policy if exists "erp read master" on public.label_assets;
drop policy if exists "erp write master" on public.label_assets;
create policy "erp read master" on public.label_assets
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.label_assets
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

drop policy if exists "erp read master" on public.lots;
drop policy if exists "erp write master" on public.lots;
create policy "erp read master" on public.lots
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.lots
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

drop policy if exists "erp read master" on public.production_runs;
drop policy if exists "erp write master" on public.production_runs;
create policy "erp read master" on public.production_runs
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());
create policy "erp write master" on public.production_runs
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

-- A station sees its own row only; CPS staff see all stations.
drop policy if exists "erp read station own" on public.stations;
drop policy if exists "erp write master" on public.stations;
create policy "erp read station own" on public.stations
  for select to authenticated
  using (public.can_read_cps() or auth_user_id = auth.uid());
create policy "erp write master" on public.stations
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());

-- Event/ledger/audit tables are readable by CPS staff and writeable only by
-- the service-role RPC. The browser has no INSERT/UPDATE/DELETE grant.
revoke all on public.weigh_events, public.stock_ledger, public.erp_audit from anon, authenticated;
grant select on public.weigh_events, public.stock_ledger, public.erp_audit to authenticated;

drop policy if exists "erp read weigh events" on public.weigh_events;
create policy "erp read weigh events" on public.weigh_events
  for select to authenticated using (public.can_read_cps());

drop policy if exists "erp read stock ledger" on public.stock_ledger;
create policy "erp read stock ledger" on public.stock_ledger
  for select to authenticated using (public.can_read_cps());

drop policy if exists "erp read audit" on public.erp_audit;
create policy "erp read audit" on public.erp_audit
  for select to authenticated using (public.can_read_cps());
