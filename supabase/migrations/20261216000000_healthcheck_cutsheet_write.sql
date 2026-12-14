-- Read-only-in-effect smoke test for the client submission path.
--
-- Inserts a synthetic cut sheet through the real validation/audit triggers,
-- then rolls the insert (and its audit row) back inside an exception block.
-- Grants EXECUTE to anon so the host health check can call it over REST with
-- the public anon key, exactly as the client PWA does. No parameters, fixed
-- payload, no persistent data.

create or replace function public.healthcheck_cutsheet_write()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  begin
    insert into public.cutsheet_submissions (
      id, farm_name, contact_phone, slaughter_date, species,
      approx_birds, custom_labels, custom_label_notes, notes, answers
    ) values (
      '00000000-0000-4000-8000-000000000001'::uuid,
      'HEALTHCHECK - ROLLED BACK',
      '555-0100',
      current_date + 30,
      'broiler',
      1,
      false,
      '',
      'Automated health check - rolled back',
      jsonb_build_object(
        'farm_name', 'HEALTHCHECK - ROLLED BACK',
        'contact_phone', '555-0100',
        'slaughter_date', (current_date + 30)::text,
        'species', 'broiler',
        'approx_birds', 1,
        'custom_labels', false,
        'custom_label_notes', '',
        'notes', 'Automated health check - rolled back',
        'b_cut_whole', 1
      )
    );
    raise exception using errcode = 'P0001', message = 'healthcheck rollback';
  exception when sqlstate 'P0001' then
    null;  -- rolls back the insert and its audit entry
  end;
  return true;
end;
$$;

revoke all on function public.healthcheck_cutsheet_write() from public;
grant execute on function public.healthcheck_cutsheet_write() to anon, authenticated;
