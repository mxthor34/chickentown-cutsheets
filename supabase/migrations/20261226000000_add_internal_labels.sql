-- Internal-use labels: a flag on products plus a shared template that omits
-- customer name and logo. Idempotent; run after the ERP core migrations.

alter table public.products
  add column if not exists is_internal boolean not null default false;

comment on column public.products.is_internal is
  'True when the SKU uses the shared internal label instead of a customer-facing label.';

-- Widen the template kind check to include internal templates.
alter table public.label_templates drop constraint if exists label_templates_kind_check;
alter table public.label_templates
  add constraint label_templates_kind_check
  check (kind in ('retail', 'case', 'internal'));

-- Shared internal label. No customer name and no logo: it is not for customers.
insert into public.label_templates (name, zpl, version, is_approved, approved_by, approved_at, kind)
values (
  'Internal label',
  '^XA
^MMT
^PW812
^LL1216
^LS0
^FO40,120^A0N,45,45^FH^FDINTERNAL - NOT FOR CUSTOMER^FS
^FO40,190^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,265^A0N,60,60^FH^FDNET WT {{NET_WEIGHT_DISPLAY}}^FS
^FO40,350^A0N,28,28^FH^FDLOT {{LOT_CODE}}^FS
^FO40,395^A0N,28,28^FH^FDRUN {{RUN_CODE}}^FS
^FO40,435^A0N,25,25^FH^FD{{PRODUCTION_DATE}}^FS
^FO40,490^BY3^BCN,110,Y,N,N^FH^FD{{PRINTED_BARCODE}}^FS
^FO40,650^A0N,25,25^FH^FDEST. {{ESTABLISHMENT_NO}}^FS
^XZ',
  1, true, 'seed', now(), 'internal'
)
on conflict (name, version) do nothing;

-- Products already marked internal should use the shared internal template.
update public.products p
   set label_template_id = t.id
  from public.label_templates t
 where t.name = 'Internal label' and t.kind = 'internal'
   and p.is_internal and p.label_template_id is distinct from t.id;
