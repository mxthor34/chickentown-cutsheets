-- Running production checklist attached to one cut sheet.
--
-- One row per submission, updated in place as the week progresses. Every save,
-- finalization and reopening is recorded in an append-only audit table. Anon
-- has no access at all; any authenticated plant account may save progress and
-- read the checklist, but only the manager may finalize or reopen it.

-- Define these helpers here too so this migration can be applied on its own.
create or replace function public.is_cps_manager()
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() = 'f25a6e08-7de8-4697-939f-9afdb3283973'::uuid;
$$;
create or replace function public.jsonb_object_length(v jsonb)
returns integer language sql immutable set search_path = '' as $$
  select count(*)::integer from jsonb_each(coalesce(v, '{}'::jsonb));
$$;

create table if not exists public.cutsheet_progress (
  submission_id uuid primary key
    references public.cutsheet_submissions(id) on delete cascade,
  answers       jsonb not null default '{}'::jsonb,
  initials      text not null default '',
  status        text not null default 'open' check (status in ('open', 'submitted')),
  updated_by    text not null default '',
  updated_at    timestamptz not null default now(),
  submitted_at  timestamptz,
  constraint cutsheet_progress_answers_shape check (
    jsonb_typeof(answers) = 'object' and length(answers::text) <= 4000
  ),
  constraint cutsheet_progress_text_lengths check (
    length(initials) between 1 and 20 and length(updated_by) <= 120
  ),
  constraint cutsheet_progress_submitted_stamp check (
    (status = 'submitted') = (submitted_at is not null)
  )
);

create index if not exists cutsheet_progress_updated_idx
  on public.cutsheet_progress (updated_at desc);

create table if not exists public.cutsheet_progress_audit (
  event_id      uuid primary key default gen_random_uuid(),
  event_at      timestamptz not null default now(),
  submission_id uuid not null,
  action        text not null check (action in ('saved', 'finalized', 'reopened')),
  actor         text,
  detail        jsonb not null default '{}'::jsonb
);

create index if not exists cutsheet_progress_audit_submission_idx
  on public.cutsheet_progress_audit (submission_id, event_at desc);

-- Append-only audit trail. SECURITY DEFINER keeps it unwritable by clients.
create or replace function public.log_cutsheet_progress_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.cutsheet_progress_audit (submission_id, action, actor, detail)
  values (
    new.submission_id,
    case
      when tg_op = 'INSERT' then 'saved'
      when old.status = 'open' and new.status = 'submitted' then 'finalized'
      when old.status = 'submitted' and new.status = 'open' then 'reopened'
      else 'saved'
    end,
    coalesce(auth.email(), new.updated_by),
    jsonb_build_object('status', new.status, 'answers', new.answers,
                       'initials', new.initials)
  );
  return new;
end;
$$;

drop trigger if exists cutsheet_progress_audit_trigger on public.cutsheet_progress;
create trigger cutsheet_progress_audit_trigger
after insert or update of answers, initials, status on public.cutsheet_progress
for each row execute function public.log_cutsheet_progress_change();

-- The only write path used during the week. Any authenticated plant account
-- may save; the six section keys and their three states are validated here.
create or replace function public.save_cutsheet_progress(
  p_submission_id uuid,
  p_answers jsonb,
  p_initials text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  expected constant text[] := array[
    'whole_birds', 'half_birds', 'spatch_birds',
    'full_cut_birds', 'deboning_services', 'ground_product'
  ];
  current_status text;
  k text;
  v jsonb;
begin
  if auth.uid() is null then raise exception 'Not authorized'; end if;
  if not exists (select 1 from public.cutsheet_submissions where id = p_submission_id) then
    raise exception 'Cut sheet % does not exist', p_submission_id;
  end if;

  select status into current_status
    from public.cutsheet_progress where submission_id = p_submission_id;
  if current_status = 'submitted' then
    raise exception 'Checklist is finalized; a manager must reopen it';
  end if;

  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Checklist answers must be an object';
  end if;
  if length(p_answers::text) > 4000
     or public.jsonb_object_length(p_answers) <> cardinality(expected) then
    raise exception 'Checklist must contain exactly six sections';
  end if;
  for k, v in select key, value from jsonb_each(p_answers) loop
    if not (k = any(expected)) then raise exception 'Unknown checklist section %', k; end if;
    if jsonb_typeof(v) <> 'string' or (v #>> '{}') not in ('', 'WIP', 'DONE') then
      raise exception 'Invalid status for %', k;
    end if;
  end loop;
  if btrim(coalesce(p_initials, '')) = '' or length(btrim(p_initials)) > 20 then
    raise exception 'Initials are required (1-20 characters)';
  end if;

  insert into public.cutsheet_progress (submission_id, answers, initials, updated_by, updated_at)
  values (p_submission_id, p_answers, btrim(p_initials),
          coalesce(auth.email(), 'staff'), now())
  on conflict (submission_id) do update
    set answers = excluded.answers,
        initials = excluded.initials,
        updated_by = excluded.updated_by,
        updated_at = now();
end;
$$;

-- Week-end sign-off. Manager-only; the audit trigger records the transition.
create or replace function public.finalize_cutsheet_progress(
  p_submission_id uuid,
  p_initials text
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  if btrim(coalesce(p_initials, '')) = '' or length(btrim(p_initials)) > 20 then
    raise exception 'Initials are required (1-20 characters)';
  end if;
  update public.cutsheet_progress
     set status = 'submitted', submitted_at = now(), updated_at = now(),
         updated_by = coalesce(auth.email(), 'manager'), initials = btrim(p_initials)
   where submission_id = p_submission_id and status = 'open';
  if not found then raise exception 'Checklist is missing or already finalized'; end if;
end;
$$;

create or replace function public.reopen_cutsheet_progress(p_submission_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  update public.cutsheet_progress
     set status = 'open', submitted_at = null, updated_at = now(),
         updated_by = coalesce(auth.email(), 'manager')
   where submission_id = p_submission_id and status = 'submitted';
  if not found then raise exception 'Checklist is missing or not finalized'; end if;
end;
$$;

-- Access: any signed-in plant account reads and saves; only the manager
-- finalizes or reopens, and that is enforced inside the RPCs as well.
alter table public.cutsheet_progress      enable row level security;
alter table public.cutsheet_progress_audit enable row level security;

revoke all on public.cutsheet_progress, public.cutsheet_progress_audit from public, anon, authenticated;
grant select on public.cutsheet_progress, public.cutsheet_progress_audit to authenticated;

drop policy if exists "staff read cutsheet progress" on public.cutsheet_progress;
create policy "staff read cutsheet progress" on public.cutsheet_progress
  for select to authenticated using (auth.uid() is not null);
drop policy if exists "staff read cutsheet progress audit" on public.cutsheet_progress_audit;
create policy "staff read cutsheet progress audit" on public.cutsheet_progress_audit
  for select to authenticated using (auth.uid() is not null);

revoke all on function public.save_cutsheet_progress(uuid, jsonb, text) from public, anon;
revoke all on function public.finalize_cutsheet_progress(uuid, text) from public, anon;
revoke all on function public.reopen_cutsheet_progress(uuid) from public, anon;
revoke all on function public.log_cutsheet_progress_change() from public, anon;
revoke all on function public.is_cps_manager() from public, anon;
revoke all on function public.jsonb_object_length(jsonb) from public, anon;
grant execute on function public.is_cps_manager() to authenticated;
grant execute on function public.jsonb_object_length(jsonb) to authenticated;
grant execute on function public.save_cutsheet_progress(uuid, jsonb, text) to authenticated;
grant execute on function public.finalize_cutsheet_progress(uuid, text) to authenticated;
grant execute on function public.reopen_cutsheet_progress(uuid) to authenticated;
