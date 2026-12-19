-- Case labels: one shared, approved case template plus an append-only log.
-- Retail labels stay on products.label_template_id and are printed per unit.
-- The station prints the case label every units_per_case units, or early on a
-- manual partial-case print. Idempotent; run after the ERP core migrations.
--
-- RLS: stations insert their own case labels, CPS staff read them, nobody may
-- update or delete them.

alter table public.label_templates
  add column if not exists kind text not null default 'retail'
    check (kind in ('retail', 'case'));

comment on column public.label_templates.kind is
  'retail = one label per weighed unit; case = one label per finished case.';

-- One shared case template. Stations pick the newest approved 'case' version.
insert into public.label_templates (name, zpl, version, is_approved, approved_by, approved_at, kind)
values (
  'Case label',
  '^XA
^MMT
^PW812
^LL1216
^LS0
{{LOGO}}
^FO40,120^A0N,40,40^FH^FDCASE LABEL^FS
^FO40,180^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,245^A0N,28,28^FH^FD{{CUSTOMER_NAME}}^FS
^FO40,300^A0N,35,35^FH^FD{{UNIT_COUNT}} UNITS PER CASE^FS
^FO40,355^A0N,55,55^FH^FDTOTAL {{TOTAL_NET_WEIGHT_DISPLAY}}^FS
^FO40,435^A0N,28,28^FH^FDLOT {{LOT_CODE}}^FS
^FO40,475^A0N,28,28^FH^FDRUN {{RUN_CODE}}^FS
^FO40,515^A0N,25,25^FH^FD{{PRODUCTION_DATE}}^FS
^FO40,580^BY3^BCN,110,Y,N,N^FH^FD{{PRINTED_BARCODE}}^FS
^FO40,750^A0N,25,25^FH^FDEST. {{ESTABLISHMENT_NO}}^FS
^XZ',
  1, true, 'seed', now(), 'case'
)
on conflict (name, version) do nothing;

-- ------------------------------------------------------ case label records
create table if not exists public.case_labels (
  id                     uuid primary key default gen_random_uuid(),
  station_id             uuid not null references public.stations(id),
  product_id             uuid not null references public.products(id),
  lot_code               text not null default '',
  run_code               text not null default '',
  operator_initials      text not null default '',
  unit_count             integer not null check (unit_count > 0),
  total_net_g            numeric(12,2) not null check (total_net_g > 0),
  label_template_id      uuid references public.label_templates(id),
  label_template_version integer,
  printed_barcode        text not null default '',
  print_status           text not null default 'printed'
                           check (print_status in ('printed', 'failed', 'pending')),
  printed_at             timestamptz not null default now(),
  created_at             timestamptz not null default now()
);

create index if not exists case_labels_printed_idx on public.case_labels (printed_at desc);
create index if not exists case_labels_lot_idx     on public.case_labels (lot_code);
create index if not exists case_labels_product_idx on public.case_labels (product_id);

drop trigger if exists case_labels_no_mutation on public.case_labels;
create trigger case_labels_no_mutation
  before update or delete on public.case_labels
  for each row execute function public.block_erp_mutation();

-- --------------------------------------------------------------------- RLS
alter table public.case_labels enable row level security;

grant usage on schema public to anon, authenticated;
revoke all on public.case_labels from anon, authenticated;
grant select, insert on public.case_labels to authenticated;

drop policy if exists "erp read case labels" on public.case_labels;
create policy "erp read case labels" on public.case_labels
  for select to authenticated using (public.can_read_cps());

drop policy if exists "erp write case labels" on public.case_labels;
create policy "erp write case labels" on public.case_labels
  for insert to authenticated with check (
    public.is_cps_station() and exists (
      select 1 from public.stations s
      where s.id = station_id and s.active and s.auth_user_id = auth.uid()
    )
  );
