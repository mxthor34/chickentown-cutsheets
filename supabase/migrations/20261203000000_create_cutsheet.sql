-- Chickentown cut-sheet pipeline. Run in the Supabase SQL editor.
create extension if not exists pgcrypto;

create table if not exists public.cutsheet_submissions (
  id                uuid primary key default gen_random_uuid(),
  farm_name         text not null,
  contact_phone     text not null,
  slaughter_date    date not null,
  species           text not null check (species in ('broiler', 'turkey')),
  approx_birds      integer not null check (approx_birds >= 0),
  custom_labels     boolean not null default false,
  custom_label_notes text not null default '',
  notes             text not null default '',
  answers           jsonb not null default '{}'::jsonb,
  status            text not null default 'submitted'
                      check (status in ('submitted', 'edit_pending', 'approved',
                                        'pending_review', 'rejected')),
  submitted_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint cutsheet_one_per_farm_date_species unique (farm_name, slaughter_date, species)
);

create index if not exists cutsheet_submissions_date_idx
  on public.cutsheet_submissions (slaughter_date desc);
create index if not exists cutsheet_submissions_updated_idx
  on public.cutsheet_submissions (updated_at);

create table if not exists public.cutsheet_edit_requests (
  id                uuid primary key default gen_random_uuid(),
  submission_id     uuid not null references public.cutsheet_submissions(id) on delete cascade,
  proposed_answers  jsonb not null,
  notes             text not null default '',
  status            text not null default 'pending'
                      check (status in ('pending', 'approved', 'rejected')),
  requested_at      timestamptz not null default now(),
  decided_at        timestamptz,
  decided_by        text,
  decision_notes    text
);

create index if not exists cutsheet_edit_requests_status_idx
  on public.cutsheet_edit_requests (status);

create table if not exists public.cutsheet_audit (
  event_id   uuid primary key default gen_random_uuid(),
  event_at   timestamptz not null default now(),
  entity     text not null,
  entity_id  uuid not null,
  action     text not null,
  actor      text,
  old_values jsonb,
  new_values jsonb
);

create index if not exists cutsheet_audit_event_at_idx
  on public.cutsheet_audit (event_at);

-- Append-only audit written server-side for every submission and decision.
create or replace function public.log_cutsheet_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_entity_id uuid;
begin
  if tg_table_name = 'cutsheet_submissions' then
    v_entity_id := new.id;
  else
    v_entity_id := new.submission_id;
  end if;
  insert into public.cutsheet_audit (entity, entity_id, action, actor, old_values, new_values)
  values (
    tg_table_name,
    v_entity_id,
    case tg_op when 'INSERT' then 'insert' else 'update' end,
    coalesce(auth.email(), 'client'),
    case when tg_op = 'INSERT' then null else to_jsonb(old) end,
    to_jsonb(new)
  );
  return new;
end;
$$;

drop trigger if exists cutsheet_submissions_audit on public.cutsheet_submissions;
create trigger cutsheet_submissions_audit
after insert or update on public.cutsheet_submissions
for each row execute function public.log_cutsheet_change();

drop trigger if exists cutsheet_edit_requests_audit on public.cutsheet_edit_requests;
create trigger cutsheet_edit_requests_audit
after insert or update on public.cutsheet_edit_requests
for each row execute function public.log_cutsheet_change();

-- Server-side validation. The public form can be bypassed, so the database
-- enforces bounds and allowed option values on every insert/update.
-- Some hosted Postgres versions do not ship jsonb_object_length; provide a
-- compatible helper so validation works everywhere.
create or replace function public.jsonb_object_length(v jsonb)
returns integer language sql immutable set search_path = '' as $$
  select count(*)::integer from jsonb_each(coalesce(v, '{}'::jsonb));
$$;

create or replace function public.validate_cutsheet_submission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; n numeric; s text; bird_sum numeric := 0;
begin
  if new.farm_name is null or length(btrim(new.farm_name)) not between 1 and 100 then
    raise exception 'Farm name must be 1-100 characters';
  end if;
  if new.contact_phone is null or length(btrim(new.contact_phone)) not between 5 and 30 then
    raise exception 'Contact phone must be 5-30 characters';
  end if;
  if new.species not in ('broiler', 'turkey') then
    raise exception 'Species must be broiler or turkey';
  end if;
  if new.answers->>'species' is distinct from new.species then
    raise exception 'Species mismatch between form and answers';
  end if;
  if new.approx_birds is null or new.approx_birds < 1 or new.approx_birds > 100000 then
    raise exception 'Approx birds must be between 1 and 100000';
  end if;
  if new.slaughter_date is null or new.slaughter_date < date '2020-01-01'
     or new.slaughter_date > current_date + 365 then
    raise exception 'Slaughter date is out of range';
  end if;
  if coalesce(length(new.custom_label_notes), 0) > 500 or coalesce(length(new.notes), 0) > 1000
     or length(new.answers::text) > 20000 or public.jsonb_object_length(new.answers) > 100 then
    raise exception 'Submission content exceeds maximum size';
  end if;
  for k, v in select key, value from jsonb_each(coalesce(new.answers, '{}'::jsonb)) loop
    if right(k, 4) = '_pct' and jsonb_typeof(v) <> 'number' then
      raise exception 'Percentage must be a number for %', k;
    end if;
    if jsonb_typeof(v) = 'number' then
      n := v::text::numeric;
      if n < 0 or n > 100000 then raise exception 'Invalid numeric value for %', k; end if;
      if right(k, 4) = '_pct' and n > 100 then raise exception 'Percentage must be 0-100 for %', k; end if;
    elsif jsonb_typeof(v) = 'string' then
      s := v #>> '{}';
      if length(s) > 500 then raise exception 'Text too long for %', k; end if;
      if right(k, 10) = '_packaging' and s not in ('bulk', 'retail', 'pet_treat') then
        raise exception 'Invalid packaging option for %', k;
      end if;
      if k = 'b_wing_style' and s not in ('split', 'whole') then raise exception 'Invalid broiler wing style'; end if;
      if k = 't_bone' and s not in ('bone_in', 'boneless') then raise exception 'Invalid turkey bone option'; end if;
      if k = 't_skin' and s not in ('skin_on', 'skinless') then raise exception 'Invalid turkey skin option'; end if;
      if k = 't_breast_pack' and s not in ('1', '2') then raise exception 'Invalid breast pack count'; end if;
      if k in ('t_wings_pack', 't_thighs_pack', 't_legs_pack') and s not in ('2', '4') then
        raise exception 'Invalid pack size for %', k;
      end if;
      if k in ('b_feet','b_neck','b_stock_bag','t_feet','t_neck','t_giblets')
         and s not in ('ALL','BULK') and s !~ '^[0-9]+$' then
        raise exception 'Invalid bone part value for %', k;
      end if;
    end if;
  end loop;
  foreach k in array array[
    'b_cut_whole','b_cut_half','b_cut_spatch','b_cut_quarter','b_cut_full',
    't_whole_turkeys','t_full_cut'
  ] loop
    bird_sum := bird_sum + coalesce((new.answers ->> k)::numeric, 0);
  end loop;
  if bird_sum <= 0 then raise exception 'At least one bird count is required'; end if;
  return new;
end;
$$;

drop trigger if exists cutsheet_validate on public.cutsheet_submissions;
create trigger cutsheet_validate
before insert or update on public.cutsheet_submissions
for each row execute function public.validate_cutsheet_submission();

-- The first cut sheet from a new farm/phone waits for manager review.
create or replace function public.review_new_cutsheet_client()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.cutsheet_submissions
    where farm_name = new.farm_name and contact_phone = new.contact_phone
  ) then
    new.status := 'pending_review';
  end if;
  return new;
end;
$$;

drop trigger if exists cutsheet_review_new_client on public.cutsheet_submissions;
create trigger cutsheet_review_new_client
before insert on public.cutsheet_submissions
for each row execute function public.review_new_cutsheet_client();

-- Client-proposed edits are untrusted until a manager approves them, but must
-- still be bounded on insert to prevent oversized/invalid stored payloads.
create or replace function public.validate_cutsheet_edit_request()
returns trigger language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; n numeric;
begin
  if length(new.proposed_answers::text) > 20000 or public.jsonb_object_length(new.proposed_answers) > 100 then
    raise exception 'Proposed answers exceed maximum size';
  end if;
  if length(coalesce(new.notes, '')) > 1000 then raise exception 'Notes exceed maximum length'; end if;
  for k, v in select key, value from jsonb_each(new.proposed_answers) loop
    if right(k, 4) = '_pct' then
      if jsonb_typeof(v) <> 'number' then raise exception 'Percentage must be a number for %', k; end if;
      n := v::text::numeric;
      if n < 0 or n > 100 then raise exception 'Percentage must be 0-100 for %', k; end if;
    end if;
  end loop;
  return new;
end;
$$;
drop trigger if exists cutsheet_edit_request_validation on public.cutsheet_edit_requests;
create trigger cutsheet_edit_request_validation
before insert on public.cutsheet_edit_requests
for each row execute function public.validate_cutsheet_edit_request();

-- Only the manager account may decide on submissions; the dedicated backup
-- account may read but never approve or reject.
create or replace function public.is_cps_manager()
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() = 'f25a6e08-7de8-4697-939f-9afdb3283973'::uuid;
$$;
create or replace function public.can_read_cps()
returns boolean language sql stable set search_path = '' as $$
  select public.is_cps_manager() or auth.uid() = '0cd8ba6b-a3c0-4725-a7ec-a00b6b72ef5e'::uuid;
$$;

-- Manager actions for first-time-farm review.
create or replace function public.approve_cutsheet_submission(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  update public.cutsheet_submissions
    set status = 'submitted', updated_at = now()
    where id = p_id and status = 'pending_review';
  if not found then raise exception 'Cut sheet % is not pending review', p_id; end if;
end;
$$;

create or replace function public.reject_cutsheet_submission(p_id uuid, p_reason text default '')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  update public.cutsheet_submissions
    set status = 'rejected', updated_at = now(),
        notes = coalesce(notes, '') || ' | Rejected: ' || coalesce(p_reason, '')
    where id = p_id and status = 'pending_review';
  if not found then raise exception 'Cut sheet % is not pending review', p_id; end if;
end;
$$;

-- Manager actions: apply or reject a pending edit atomically.
create or replace function public.approve_cutsheet_edit(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare r public.cutsheet_edit_requests;
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  select * into r from public.cutsheet_edit_requests
    where id = p_request_id and status = 'pending' for update;
  if not found then
    raise exception 'Edit request % is not pending', p_request_id;
  end if;
  update public.cutsheet_submissions
    set answers = r.proposed_answers, status = 'approved', updated_at = now()
    where id = r.submission_id;
  update public.cutsheet_edit_requests
    set status = 'approved', decided_at = now(), decided_by = auth.email()
    where id = p_request_id;
end;
$$;

create or replace function public.reject_cutsheet_edit(p_request_id uuid, p_reason text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  update public.cutsheet_edit_requests
    set status = 'rejected', decided_at = now(), decided_by = auth.email(),
        decision_notes = coalesce(p_reason, '')
    where id = p_request_id and status = 'pending';
  if not found then
    raise exception 'Edit request % is not pending', p_request_id;
  end if;
end;
$$;

-- Access: clients (anon) may submit and request edits but cannot read anything.
-- Staff (authenticated manager account) may read and decide on edits.
alter table public.cutsheet_submissions   enable row level security;
alter table public.cutsheet_edit_requests enable row level security;
alter table public.cutsheet_audit         enable row level security;

grant usage on schema public to anon, authenticated;
grant insert on public.cutsheet_submissions to anon;
grant insert on public.cutsheet_edit_requests to anon;
grant select on public.cutsheet_submissions, public.cutsheet_edit_requests,
                public.cutsheet_audit to authenticated;
-- Least privilege: functions are executable by the manager role only, never
-- by PUBLIC/anon (Postgres grants EXECUTE to PUBLIC by default).
revoke all on function public.approve_cutsheet_edit(uuid) from public;
revoke all on function public.reject_cutsheet_edit(uuid, text) from public;
revoke all on function public.approve_cutsheet_submission(uuid) from public;
revoke all on function public.reject_cutsheet_submission(uuid, text) from public;
revoke all on function public.is_cps_manager() from public, anon;
revoke all on function public.can_read_cps() from public, anon;
revoke all on function public.jsonb_object_length(jsonb) from public, anon;
grant execute on function public.is_cps_manager() to authenticated;
grant execute on function public.can_read_cps() to authenticated;
grant execute on function public.approve_cutsheet_edit(uuid) to authenticated;
grant execute on function public.reject_cutsheet_edit(uuid, text) to authenticated;
grant execute on function public.approve_cutsheet_submission(uuid) to authenticated;
grant execute on function public.reject_cutsheet_submission(uuid, text) to authenticated;

drop policy if exists "client submit cutsheet" on public.cutsheet_submissions;
create policy "client submit cutsheet" on public.cutsheet_submissions
  for insert to anon with check (true);

drop policy if exists "client request edit" on public.cutsheet_edit_requests;
create policy "client request edit" on public.cutsheet_edit_requests
  for insert to anon with check (true);

drop policy if exists "staff read cutsheet" on public.cutsheet_submissions;
create policy "staff read cutsheet" on public.cutsheet_submissions
  for select to authenticated using (public.can_read_cps());

drop policy if exists "staff read edit requests" on public.cutsheet_edit_requests;
create policy "staff read edit requests" on public.cutsheet_edit_requests
  for select to authenticated using (public.can_read_cps());

drop policy if exists "staff read cutsheet audit" on public.cutsheet_audit;
create policy "staff read cutsheet audit" on public.cutsheet_audit
  for select to authenticated using (public.can_read_cps());
