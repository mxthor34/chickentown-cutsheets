-- Repair: functions hardened with `set search_path = ''` must schema-qualify
-- calls to other public functions. The three validators below called
-- jsonb_object_length() unqualified, so every INSERT failed with SQLSTATE
-- 42883 ("function jsonb_object_length(jsonb) does not exist"). The two
-- cut-sheet validators also run as the invoking anon role, which has no
-- EXECUTE on the helper, so they are made SECURITY DEFINER (as the HACCP
-- submission function already is). The helper stays private to anon.
--
-- This migration is idempotent and safe to run on a fresh install too.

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
returns uuid language plpgsql security definer set search_path = '' as $$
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
  if length(p_answers::text) > 20000 or public.jsonb_object_length(p_answers) > 100 then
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
