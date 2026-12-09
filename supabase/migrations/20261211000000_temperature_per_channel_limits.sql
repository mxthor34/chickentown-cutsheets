-- Per-channel critical limits for the two PT100 channels of an LTC2.
--
-- Run this only if 20261210000000_create_temperature_logs.sql was already
-- applied with the old single limit pair. It is idempotent, so running it
-- after a fresh install of the corrected base migration is harmless.

alter table public.temp_devices add column if not exists threshold1_min numeric(7,2);
alter table public.temp_devices add column if not exists threshold1_max numeric(7,2);
alter table public.temp_devices add column if not exists threshold2_min numeric(7,2);
alter table public.temp_devices add column if not exists threshold2_max numeric(7,2);

alter table public.temp_devices add column if not exists channel1_label text not null default 'Channel 1';
alter table public.temp_devices add column if not exists channel2_label text not null default 'Channel 2';

alter table public.temp_devices drop constraint if exists temp_device_thresholds;
alter table public.temp_devices add constraint temp_device_thresholds check (
  (threshold1_min is null or threshold1_max is null or threshold1_min < threshold1_max) and
  (threshold2_min is null or threshold2_max is null or threshold2_min < threshold2_max)
);

alter table public.temp_devices drop constraint if exists temp_device_text_lengths;
alter table public.temp_devices add constraint temp_device_text_lengths check (
  length(label) between 1 and 80 and
  length(location) <= 120 and
  length(probe_type) <= 60 and
  length(channel1_label) between 1 and 80 and
  length(channel2_label) between 1 and 80 and
  length(calibration_ref) <= 120
);

-- Remove the old overloads so RPC calls resolve unambiguously.
drop function if exists public.register_temp_device(text, text, text, text, text, text, date, numeric, numeric);
drop function if exists public.register_temp_device(text, text, text, text, text, text, date, numeric, numeric, numeric, numeric);

create or replace function public.register_temp_device(
  p_dev_eui text,
  p_label text,
  p_location text default '',
  p_decoder text default 'ltc2',
  p_probe_type text default 'PT100',
  p_channel1_label text default 'Channel 1',
  p_channel2_label text default 'Channel 2',
  p_calibration_ref text default '',
  p_calibration_due date default null,
  p_threshold1_min numeric default null,
  p_threshold1_max numeric default null,
  p_threshold2_min numeric default null,
  p_threshold2_max numeric default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_eui text;
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  v_eui := lower(btrim(coalesce(p_dev_eui, '')));
  if v_eui !~ '^[0-9a-f]{16}$' then raise exception 'DevEUI must be 16 hex characters'; end if;
  if btrim(coalesce(p_label, '')) = '' or length(p_label) > 80 then
    raise exception 'Label must be 1-80 characters';
  end if;
  if length(coalesce(p_location, '')) > 120
     or length(coalesce(p_probe_type, '')) > 60
     or length(coalesce(p_calibration_ref, '')) > 120 then
    raise exception 'Device text exceeds maximum length';
  end if;
  if coalesce(p_decoder, '') not in ('ltc2', 'lht65n') then
    raise exception 'Unknown decoder';
  end if;
  if btrim(coalesce(p_channel1_label, '')) = ''
     or length(p_channel1_label) > 80
     or btrim(coalesce(p_channel2_label, '')) = ''
     or length(p_channel2_label) > 80 then
    raise exception 'Channel labels must be 1-80 characters';
  end if;
  if p_threshold1_min is not null and p_threshold1_max is not null
     and p_threshold1_min >= p_threshold1_max then
    raise exception 'Channel 1 lower limit must be below its upper limit';
  end if;
  if p_threshold2_min is not null and p_threshold2_max is not null
     and p_threshold2_min >= p_threshold2_max then
    raise exception 'Channel 2 lower limit must be below its upper limit';
  end if;

  insert into public.temp_devices (
    dev_eui, label, location, decoder, probe_type, channel1_label,
    channel2_label, calibration_ref, calibration_due,
    threshold1_min, threshold1_max, threshold2_min, threshold2_max, created_by
  ) values (
    v_eui, btrim(p_label), btrim(coalesce(p_location, '')), p_decoder,
    btrim(coalesce(p_probe_type, 'PT100')), btrim(p_channel1_label),
    btrim(p_channel2_label), btrim(coalesce(p_calibration_ref, '')),
    p_calibration_due, p_threshold1_min, p_threshold1_max,
    p_threshold2_min, p_threshold2_max, coalesce(auth.email(), 'manager')
  )
  on conflict (dev_eui) do update set
    label = excluded.label,
    location = excluded.location,
    decoder = excluded.decoder,
    probe_type = excluded.probe_type,
    channel1_label = excluded.channel1_label,
    channel2_label = excluded.channel2_label,
    calibration_ref = excluded.calibration_ref,
    calibration_due = excluded.calibration_due,
    threshold1_min = excluded.threshold1_min,
    threshold1_max = excluded.threshold1_max,
    threshold2_min = excluded.threshold2_min,
    threshold2_max = excluded.threshold2_max,
    active = true,
    created_by = coalesce(auth.email(), 'manager');
end;
$$;

revoke all on function public.register_temp_device(text, text, text, text, text, text, text, text, date, numeric, numeric, numeric, numeric) from public;
grant execute on function public.register_temp_device(text, text, text, text, text, text, text, text, date, numeric, numeric, numeric, numeric) to authenticated;

-- Carry the channel-specific label into exports.
create or replace function public.begin_temp_export(
  p_from timestamptz,
  p_to timestamptz,
  p_device_eui text default ''
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_export_id uuid;
  v_rows jsonb;
  v_filter text := lower(btrim(coalesce(p_device_eui, '')));
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  if p_to is null or p_from is null or p_to <= p_from then
    raise exception 'End time must be after start time';
  end if;
  if p_to > now() + interval '1 minute' then
    raise exception 'End time cannot be in the future';
  end if;

  insert into public.temp_export_audit (actor, from_time, to_time, device_eui)
  values (coalesce(auth.email(), 'manager'), p_from, p_to, v_filter)
  returning export_id into v_export_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'time', r.time,
           'device_eui', r.device_eui,
           'probe_label', r.probe_label,
           'channel_label', case when r.channel = 2 then r.channel2_label else r.channel1_label end,
           'location', r.location,
           'channel', r.channel,
           'temperature_c', r.temperature_c,
           'battery_v', r.battery_v,
           'f_port', r.f_port,
           'f_cnt', r.f_cnt,
           'source', r.source,
           'quality_flags', r.quality_flags,
           'calibration_ref', r.calibration_ref
         ) order by r.time asc), '[]'::jsonb)
  into v_rows
  from (
    select t.*, d.label as probe_label, d.channel1_label, d.channel2_label,
           d.location, d.calibration_ref
    from public.temp_readings t
    join public.temp_devices d on d.dev_eui = t.device_eui
    where t.time >= p_from and t.time < p_to
      and (v_filter = '' or t.device_eui = v_filter)
    order by t.time asc
    limit 50000
  ) as r;

  return jsonb_build_object(
    'export_id', v_export_id,
    'generated_at', now(),
    'actor', coalesce(auth.email(), 'manager'),
    'from_time', p_from,
    'to_time', p_to,
    'device_filter', v_filter,
    'rows', v_rows
  );
end;
$$;
