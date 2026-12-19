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

-- Products are no longer seeded here. The legacy SKU list in this file was
-- removed because those products were never assigned to a product group. All
-- current SKUs are managed through group assignments in the Labels tab; see
-- CONTRACT.md for the field contract and target-weight/tolerance guidance.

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
