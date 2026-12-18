-- Support fields for the staff Labels and Production/Traceability tabs.
-- Idempotent. Case packs let the traceability report convert units to cases.

alter table public.products
  add column if not exists units_per_case integer not null default 1
    check (units_per_case > 0);

comment on column public.products.units_per_case is
  'Units of this SKU in one shipping case; used by the traceability report.';

-- The label editor reads templates with is_approved so it can show the gate,
-- and needs approved_by/at for accountability. These already exist in the ERP
-- core migration; this file only adds the case-pack field above.
