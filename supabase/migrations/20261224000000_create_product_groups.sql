-- Product groups for the staff Labels tab, mirroring the "Product Master ->
-- Groups" list in VistaTrac (CUTS, GROUND, MISC, ORGANS, PET TREATS,
-- STOCK PARTS, TURKEY, WHOLE). Idempotent; run after the ERP core migrations.
--
-- Deleting a group unassigns its products rather than deleting them.

create table if not exists public.product_groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(btrim(name)) between 1 and 64),
  created_at timestamptz not null default now()
);

alter table public.products
  add column if not exists group_id uuid
    references public.product_groups(id) on delete set null;

create index if not exists products_group_idx on public.products (group_id);

comment on column public.products.group_id is
  'Product group used to classify the SKU (VistaTrac-style group).';

-- The standard CPS groups, seeded once. Staff may add, rename or delete them
-- from the Labels tab; only the manager account has write access.
insert into public.product_groups (name) values
  ('CUTS'),
  ('GROUND'),
  ('MISC'),
  ('ORGANS'),
  ('PET TREATS'),
  ('STOCK PARTS'),
  ('TURKEY'),
  ('WHOLE')
on conflict (name) do nothing;

-- --------------------------------------------------------------------- RLS
-- Same master-data boundary as customers/products: staff and stations may
-- read, only the CPS manager may edit. Anon has no access at all.
alter table public.product_groups enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.product_groups to authenticated;

drop policy if exists "erp read master" on public.product_groups;
create policy "erp read master" on public.product_groups
  for select to authenticated using (public.can_read_cps() or public.is_cps_station());

drop policy if exists "erp write master" on public.product_groups;
create policy "erp write master" on public.product_groups
  for all to authenticated using (public.is_cps_manager()) with check (public.is_cps_manager());
