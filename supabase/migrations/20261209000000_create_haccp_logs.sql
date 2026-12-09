-- HACCP daily sanitation logs for CPS staff.
-- Source: PRPs.odt (Pre-Operations, Post-Operations and Operational Sanitation
-- SOP Logs). Records are append-only: submitting a correction supersedes the
-- previous log and writes an audit entry. Anon clients have no access at all.

-- Deployed after the cut-sheet migration; define these helpers here too so
-- this migration can be applied on its own.
create or replace function public.is_cps_manager()
returns boolean language sql stable set search_path = public as $$
  select coalesce(auth.email(), '') = 'mxthor@chickentownva.com';
$$;
create or replace function public.jsonb_object_length(v jsonb)
returns integer language sql immutable set search_path = public as $$
  select count(*)::integer from jsonb_each(coalesce(v, '{}'::jsonb));
$$;

create table if not exists public.haccp_logs (
  id                  uuid primary key default gen_random_uuid(),
  log_date            date not null,
  log_type            text not null check (log_type in ('pre_op', 'operational', 'post_op',
    'corrective_action', 'calibration', 'gf_sanitation', 'ccp1b')),
  answers             jsonb not null default '{}'::jsonb,
  initials            text not null default '',
  corrective_action   text not null default '',
  product_disposition text not null default '',
  preshipment_result  text check (preshipment_result in ('pass', 'fail')),
  preshipment_initials text not null default '',
  notes               text not null default '',
  completed_by        text not null,
  completed_at        timestamptz not null default now(),
  status              text not null default 'submitted' check (status in ('submitted', 'superseded')),
  supersedes          uuid references public.haccp_logs(id),
  constraint haccp_log_date_type check (
    log_date >= date '2020-01-01' and log_date <= current_date + 1
  ),
  constraint haccp_log_text_lengths check (
    length(initials) between 1 and 20 and
    length(corrective_action) <= 2000 and
    length(product_disposition) <= 200 and
    length(preshipment_initials) <= 20 and
    length(notes) <= 1000 and
    length(answers::text) <= 20000
  )
);

create unique index if not exists haccp_log_active_day_type
  on public.haccp_logs (log_date, log_type) where status = 'submitted';

create index if not exists haccp_log_date_idx on public.haccp_logs (log_date desc);

create table if not exists public.haccp_log_audit (
  event_id  uuid primary key default gen_random_uuid(),
  event_at  timestamptz not null default now(),
  log_id    uuid not null,
  action    text not null check (action in ('submitted', 'superseded')),
  actor     text,
  detail    jsonb not null default '{}'::jsonb
);

create index if not exists haccp_log_audit_log_idx on public.haccp_log_audit (log_id);

-- Append-only audit trail. SECURITY DEFINER keeps it unwritable by clients.
create or replace function public.log_haccp_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.haccp_log_audit (log_id, action, actor, detail)
  values (
    new.id,
    case when tg_op = 'INSERT' then 'submitted' else 'superseded' end,
    coalesce(auth.email(), new.completed_by),
    jsonb_build_object(
      'log_date', new.log_date, 'log_type', new.log_type,
      'status', new.status, 'supersedes', new.supersedes
    )
  );
  return new;
end;
$$;

drop trigger if exists haccp_log_audit_trigger on public.haccp_logs;
create trigger haccp_log_audit_trigger
after insert or update of status on public.haccp_logs
for each row execute function public.log_haccp_change();

-- The only client entry point. Validates the checklist, marks the previous
-- submitted log superseded, and inserts the replacement atomically.
create or replace function public.submit_haccp_log(
  p_log_date date,
  p_log_type text,
  p_answers jsonb,
  p_initials text,
  p_corrective_action text default '',
  p_product_disposition text default '',
  p_notes text default '',
  p_preshipment_result text default '',
  p_preshipment_initials text default ''
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  allowed text[];
  k text;
  v jsonb;
  row_data jsonb;
  i integer;
  previous_id uuid;
  new_id uuid;
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  if p_log_type not in ('pre_op', 'operational', 'post_op',
     'corrective_action', 'calibration', 'gf_sanitation', 'ccp1b') then
    raise exception 'Invalid HACCP log type';
  end if;
  if p_log_date is null or p_log_date < date '2020-01-01'
     or p_log_date > current_date + 1 then
    raise exception 'HACCP log date is out of range';
  end if;

  allowed := case p_log_type
    when 'pre_op' then array[
      'preop_organoleptic','preop_residue_wash','preop_thermometer_calibration',
      'preop_sanitizer_concentration','preop_equipment_disassembly',
      'preop_bleach_contact','preop_equipment_reset','preop_final_inspection',
      'preop_lockout_tagout'
    ]
    when 'post_op' then array[
      'postop_debris_removed','postop_pressure_wash','postop_detergent_wash',
      'postop_thorough_rinse','postop_bleach_contact','postop_cold_rinse',
      'postop_equipment_reset','postop_aprons','postop_final_inspection'
    ]
    when 'operational' then array[
      'op_sanitation','op_cross_contamination','op_pre_break','op_waste',
      'op_allergen_control','op_cooler','op_packaging','op_chemicals',
      'op_employee_health','op_slaughter_dressing','op_paw_batches',
      'op_multispecies','op_temperature_monitoring','op_product_identification',
      'op_post_processing_temp','op_broth_separated','op_broth_sealed_transport',
      'op_broth_separated_storage','op_pet_treat_separated','op_pet_treat_sanitary'
    ]
    when 'corrective_action' then array[
      'ca_product','ca_lot','ca_deviation','ca_rca','ca_rca_solution','ca_action'
    ]
    when 'calibration' then array[
      'cal_kind','cal_id','cal_reference','cal_test','cal_adjusted'
    ]
    when 'gf_sanitation' then array[
      'gf_walls_floor_ceiling','gf_cleanliness','gf_vermin','gf_lighting',
      'gf_ventilation','gf_plumbing','gf_locker_toilet','gf_cooler_freezer','gf_compost'
    ]
    when 'ccp1b' then array['ccp_rows']
    else array[]::text[]
  end;

  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Checklist answers must be an object';
  end if;
  if length(p_answers::text) > 20000 or jsonb_object_length(p_answers) > 100 then
    raise exception 'Checklist answers exceed maximum size';
  end if;
  for k, v in select key, value from jsonb_each(p_answers) loop
    if not (k = any(allowed)) then raise exception 'Unknown checklist item %', k; end if;
    if k = 'ccp_rows' then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) < 1 or jsonb_array_length(v) > 100 then
        raise exception 'CCP1B rows must be an array of 1-100 entries';
      end if;
      for i in 0..jsonb_array_length(v) - 1 loop
        row_data := v -> i;
        if jsonb_typeof(row_data) <> 'object' then
          raise exception 'CCP1B row % must be an object', i + 1;
        end if;
        if exists (select 1 from jsonb_each(row_data)
                   where key not in ('time', 'visual', 'spray', 'rack', 'feet_bin')) then
          raise exception 'Invalid field in CCP1B row %', i + 1;
        end if;
        if jsonb_typeof(row_data -> 'time') <> 'string'
           or length(coalesce(row_data ->> 'time', '')) > 50
           or jsonb_typeof(row_data -> 'rack') <> 'string'
           or length(coalesce(row_data ->> 'rack', '')) > 50 then
          raise exception 'Invalid time or rack in CCP1B row %', i + 1;
        end if;
        if jsonb_typeof(row_data -> 'visual') <> 'boolean'
           or jsonb_typeof(row_data -> 'spray') <> 'boolean'
           or jsonb_typeof(row_data -> 'feet_bin') <> 'boolean' then
          raise exception 'Invalid checkbox value in CCP1B row %', i + 1;
        end if;
      end loop;
      continue;
    end if;
    if p_log_type in ('pre_op', 'operational', 'post_op') then
      if jsonb_typeof(v) <> 'boolean' then
        raise exception 'Checklist item % must be a checkbox value', k;
      end if;
    elsif jsonb_typeof(v) not in ('boolean', 'string')
          or (jsonb_typeof(v) = 'string' and length(v #>> '{}') > 500) then
      raise exception 'Invalid value for %', k;
    end if;
  end loop;
  if btrim(coalesce(p_initials, '')) = '' or length(p_initials) > 20 then
    raise exception 'Initials are required (1-20 characters)';
  end if;
  if p_preshipment_result not in ('pass', 'fail') then
    raise exception 'Pre-shipment review result must be pass or fail';
  end if;
  if btrim(coalesce(p_preshipment_initials, '')) = '' or length(p_preshipment_initials) > 20 then
    raise exception 'Pre-shipment review initials are required';
  end if;
  if length(coalesce(p_corrective_action, '')) > 2000
     or length(coalesce(p_product_disposition, '')) > 200
     or length(coalesce(p_notes, '')) > 1000 then
    raise exception 'HACCP log text exceeds maximum length';
  end if;

  select id into previous_id from public.haccp_logs
    where log_date = p_log_date and log_type = p_log_type and status = 'submitted'
    for update;
  if previous_id is not null then
    update public.haccp_logs set status = 'superseded' where id = previous_id;
  end if;

  insert into public.haccp_logs (
    log_date, log_type, answers, initials, corrective_action,
    product_disposition, preshipment_result, preshipment_initials,
    notes, completed_by, supersedes
  ) values (
    p_log_date, p_log_type, p_answers, btrim(p_initials),
    coalesce(p_corrective_action, ''), coalesce(p_product_disposition, ''),
    p_preshipment_result, btrim(p_preshipment_initials),
    coalesce(p_notes, ''), coalesce(auth.email(), 'manager'), previous_id
  ) returning id into new_id;

  return new_id;
end;
$$;

-- Access: only the manager may read logs and their audit trail; anon has none.
alter table public.haccp_logs     enable row level security;
alter table public.haccp_log_audit enable row level security;

revoke all on public.haccp_logs, public.haccp_log_audit from anon, authenticated;
grant select on public.haccp_logs, public.haccp_log_audit to authenticated;
drop function if exists public.submit_haccp_log(date, text, jsonb, text, text, text, text);
revoke all on function public.submit_haccp_log(date, text, jsonb, text, text, text, text, text, text) from public;
revoke all on function public.is_cps_manager() from public, anon;
revoke all on function public.can_read_haccp() from public, anon;
grant execute on function public.is_cps_manager() to authenticated;
grant execute on function public.can_read_haccp() to authenticated;
grant execute on function public.submit_haccp_log(date, text, jsonb, text, text, text, text, text, text)
  to authenticated;

-- Managers and the dedicated backup account may read; only the manager can
-- submit through the RPC (which enforces is_cps_manager itself).
create or replace function public.can_read_haccp()
returns boolean language sql stable set search_path = public as $$
  select public.is_cps_manager() or coalesce(auth.email(), '') = 'rbf.backup@chickentownva.com';
$$;
drop policy if exists "haccp manager read logs" on public.haccp_logs;
drop policy if exists "haccp staff read logs" on public.haccp_logs;
create policy "haccp staff read logs" on public.haccp_logs
  for select to authenticated using (public.can_read_haccp());
drop policy if exists "haccp manager read audit" on public.haccp_log_audit;
drop policy if exists "haccp staff read audit" on public.haccp_log_audit;
create policy "haccp staff read audit" on public.haccp_log_audit
  for select to authenticated using (public.can_read_haccp());
