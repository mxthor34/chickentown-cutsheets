-- Manager edits to an already-approved/submitted cut sheet.
-- The original status is preserved. Every update is audited by the existing
-- trigger with before/after values; this migration adds the reason and editor
-- initials to that audit row.

alter table public.cutsheet_audit
  add column if not exists edit_reason text,
  add column if not exists edit_initials text;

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
  insert into public.cutsheet_audit
    (entity, entity_id, action, actor, old_values, new_values, edit_reason, edit_initials)
  values (
    tg_table_name,
    v_entity_id,
    case tg_op when 'INSERT' then 'insert' else 'update' end,
    coalesce(auth.email(), 'client'),
    case when tg_op = 'INSERT' then null else to_jsonb(old) end,
    to_jsonb(new),
    nullif(current_setting('cutsheet.edit_reason', true), ''),
    nullif(current_setting('cutsheet.edit_initials', true), '')
  );
  return new;
end;
$$;

create or replace function public.edit_cutsheet_submission(
  p_submission_id uuid,
  p_answers jsonb,
  p_reason text,
  p_initials text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Answers must be an object';
  end if;
  if length(p_answers::text) > 20000 or public.jsonb_object_length(p_answers) > 100 then
    raise exception 'Submission content exceeds maximum size';
  end if;
  if btrim(coalesce(p_reason, '')) = '' or length(btrim(p_reason)) > 500 then
    raise exception 'Edit reason is required (1-500 characters)';
  end if;
  if btrim(coalesce(p_initials, '')) = '' or length(btrim(p_initials)) > 20 then
    raise exception 'Initials are required (1-20 characters)';
  end if;
  if not exists (select 1 from public.cutsheet_submissions where id = p_submission_id) then
    raise exception 'Cut sheet % does not exist', p_submission_id;
  end if;

  perform set_config('cutsheet.edit_reason', btrim(p_reason), true);
  perform set_config('cutsheet.edit_initials', btrim(p_initials), true);

  update public.cutsheet_submissions
     set answers = p_answers,
         farm_name = coalesce(p_answers ->> 'farm_name', farm_name),
         contact_phone = coalesce(p_answers ->> 'contact_phone', contact_phone),
         approx_birds = coalesce((p_answers ->> 'approx_birds')::integer, approx_birds),
         slaughter_date = coalesce((p_answers ->> 'slaughter_date')::date, slaughter_date),
         custom_labels = coalesce((p_answers ->> 'custom_labels')::boolean, custom_labels),
         custom_label_notes = coalesce(p_answers ->> 'custom_label_notes', custom_label_notes),
         notes = coalesce(p_answers ->> 'notes', notes),
         updated_at = now()
   where id = p_submission_id;
end;
$$;

revoke all on function public.edit_cutsheet_submission(uuid, jsonb, text, text) from public, anon;
grant execute on function public.edit_cutsheet_submission(uuid, jsonb, text, text) to authenticated;
