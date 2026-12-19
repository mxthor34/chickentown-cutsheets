-- Production-time customer selection: customers carry a producer code and a
-- logo; a station RPC registers the lot for the selected customer/date; the
-- trace view reports the lot's customer instead of the product's (retired).
-- Idempotent; run after the ERP core and label migrations.

alter table public.customers
  add column if not exists logo_asset_id uuid references public.label_assets(id);

comment on column public.customers.logo_asset_id is
  'ZPL ^GF logo asset printed on labels for this customer.';

-- Producer codes mirror the dashboard's lot-code suffix.
update public.customers set code = '101' where name = 'Maranatha Farms';
update public.customers set code = '100' where name = 'Pamplin Poultry';

insert into public.customers (name, code, active) values
  ('Chicory Hill Farm', '103', true),
  ('Snyder Family Farm', '104', true)
on conflict (name) do nothing;

-- ------------------------------------------------------------- lot RPC
-- The station selects a customer and a production date, then calls this once
-- to register YYDDD-<code> before printing. SECURITY DEFINER so the station
-- JWT can create the lot without a general INSERT grant.
create or replace function public.ensure_station_lot(
  p_lot_code text,
  p_customer_name text,
  p_production_date date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_lot      public.lots;
begin
  if not public.is_cps_station() then
    raise exception 'STATION_NOT_AUTHORIZED';
  end if;
  select * into v_customer from public.customers
   where name = p_customer_name and active;
  if not found then
    raise exception 'CUSTOMER_NOT_FOUND';
  end if;
  select * into v_lot from public.lots where lot_code = p_lot_code;
  if not found then
    insert into public.lots (lot_code, customer_id, production_date, status, notes)
    values (p_lot_code, v_customer.id, p_production_date, 'open', 'station-selected')
    returning * into v_lot;
  end if;
  return jsonb_build_object(
    'lot_code', v_lot.lot_code,
    'customer_name', v_customer.name,
    'customer_code', v_customer.code,
    'production_date', v_lot.production_date,
    'logo_asset_id', v_customer.logo_asset_id
  );
end;
$$;

revoke all on function public.ensure_station_lot(text, text, date)
  from public, anon, authenticated;
grant execute on function public.ensure_station_lot(text, text, date)
  to authenticated;

-- ------------------------------------------------------------ trace view
-- Everything printed under one lot is traced to the customer selected for
-- that lot, regardless of which SKU was weighed.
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
left join public.lots l on l.id = w.lot_id
left join public.customers c on c.id = l.customer_id
left join public.production_runs r on r.id = w.run_id
join public.stations s on s.id = w.station_id;

grant select on public.weigh_trace to authenticated;
