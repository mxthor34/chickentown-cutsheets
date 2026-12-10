-- Add Quarter cut birds to the running per-cut-sheet checklist.
-- CREATE OR REPLACE preserves the existing grants; they are repeated below so
-- the migration is safe to apply on its own.

create or replace function public.save_cutsheet_progress(
  p_submission_id uuid,
  p_answers jsonb,
  p_initials text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  expected constant text[] := array[
    'whole_birds', 'half_birds', 'spatch_birds', 'quarter_cut_birds',
    'full_cut_birds', 'deboning_services', 'ground_product',
    'organs', 'bone_parts'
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
    raise exception 'Checklist must contain exactly nine sections';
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

revoke all on function public.save_cutsheet_progress(uuid, jsonb, text) from public, anon;
grant execute on function public.save_cutsheet_progress(uuid, jsonb, text) to authenticated;
