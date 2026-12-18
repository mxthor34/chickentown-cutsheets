-- Seed master data for the Labels tab and the weigh station.
-- Run AFTER 20261222000000_create_erp_core.sql and
-- 20261223000000_add_erp_ui_fields.sql. Idempotent.
--
-- These are starting values only: confirm target weights, tolerances, case
-- packs and label text with plant staff before any live production use.

insert into public.customers (name, code)
values
  ('Maranatha Farms', '101'),
  ('Pamplin Poultry', '100')
on conflict (name) do nothing;

-- One approved starter template. Change the ZPL in the Labels tab; each edit
-- creates a new version that must be approved before a station will print it.
insert into public.label_templates (name, zpl, version, is_approved, approved_by, approved_at)
values (
  'Retail weight label',
  '^XA
^MMT
^PW812
^LL1216
^LS0
{{LOGO}}
^FO40,150^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,215^A0N,28,28^FH^FD{{CUSTOMER_NAME}}^FS
^FO40,265^A0N,60,60^FH^FDNET WT {{NET_WEIGHT_DISPLAY}}^FS
^FO40,355^A0N,28,28^FH^FDLOT {{LOT_CODE}}^FS
^FO40,490^BY3^BCN,110,Y,N,N^FH^FD{{PRINTED_BARCODE}}^FS
^FO40,650^A0N,25,25^FH^FDEST. {{ESTABLISHMENT_NO}}^FS
^XZ',
  1, true, 'seed', now()
)
on conflict (name, version) do nothing;

-- Placeholder 1x1 graphic. Replace it in the Labels tab with a converted logo
-- (the tab turns a PNG into a ^GF snippet) before printing real labels.
insert into public.label_assets (name, kind, zpl_snippet)
values ('DEFAULT', 'zpl_graphic', '^GFA,1,1,1,00^FS')
on conflict (name) do nothing;

insert into public.products (
  sku, customer_id, name, species, target_net_g, tolerance_g,
  default_tare_g, units_per_case, label_template_id, is_active
)
select v.sku, c.id, v.name, v.species, v.target_net_g, v.tolerance_g,
       v.tare_g, v.units_per_case, t.id, true
from (values
  ('WHOLE-BROILER',   'Maranatha Farms', 'Whole broiler',        'broiler', 3200.00, 100.00, 0.00, 1),
  ('HALF-BROILER',    'Maranatha Farms', 'Half broiler',         'broiler', 1600.00,  75.00, 0.00, 2),
  ('SPATCH-BROILER',  'Pamplin Poultry', 'Spatch-cocked broiler','broiler', 2800.00, 100.00, 0.00, 1),
  ('QUARTER-BROILER', 'Pamplin Poultry', 'Leg quarter pack',     'broiler', 1000.00,  50.00, 0.00, 4),
  ('FULL-BROILER',    'Maranatha Farms', 'Full cut broiler',     'broiler', 3200.00, 100.00, 0.00, 1),
  ('GROUND-1LB',      'Maranatha Farms', 'Ground chicken 1 lb',  'broiler',  454.00,  25.00, 0.00, 10),
  ('SAUSAGE-1LB',     'Pamplin Poultry', 'Breakfast sausage 1 lb','broiler', 454.00,  25.00, 0.00, 10),
  ('LIVERS-1LB',      'Maranatha Farms', 'Chicken livers 1 lb',  'broiler',  454.00,  25.00, 0.00, 10),
  ('FEET-1LB',        'Pamplin Poultry', 'Chicken feet 1 lb',    'broiler',  454.00,  25.00, 0.00, 10),
  ('WHOLE-TURKEY',    'Maranatha Farms', 'Whole turkey',         'turkey',  6000.00, 200.00, 0.00, 1),
  ('TURKEY-BREAST',   'Pamplin Poultry', 'Turkey breast pack',   'turkey',  1000.00,  50.00, 0.00, 4)
) as v(sku, customer_name, name, species, target_net_g, tolerance_g, tare_g, units_per_case)
join public.customers c on c.name = v.customer_name
cross join public.label_templates t
where t.name = 'Retail weight label' and t.version = 1
on conflict (sku) do nothing;

-- Create a Supabase Auth user for each physical station (Authentication ->
-- Users -> Add user), then set its UUID here. Until auth_user_id is set, the
-- station cannot authenticate and the weigh-event function will reject it.
--
-- update public.stations
--    set auth_user_id = '<auth-user-uuid>'
--  where code = 'SCALE-01';

insert into public.stations (code, label, scale_model, ntep_cert_no, printer_host, active)
values ('SCALE-01', 'Weigh station 1', 'TBD - NTEP indicator', 'TBD', '192.168.1.50', true)
on conflict (code) do nothing;
