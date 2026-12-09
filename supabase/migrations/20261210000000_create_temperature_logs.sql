-- Temperature monitoring for CPS food-safety records.
--
-- Design mirrors the HACCP migration: only the manager may read, the browser
-- never writes data directly, every write goes through a SECURITY DEFINER RPC
-- or the ingest service, and each insert / export leaves an audit trail.
--
-- Deploy after both earlier migrations: this file reuses is_cps_manager() and
-- the backup-account UUID from 20261209000000_create_haccp_logs.sql.

create or replace function public.is_cps_manager()
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() = 'f25a6e08-7de8-4697-939f-9afdb3283973'::uuid;
$$;

create or replace function public.can_read_temperature()
returns boolean language sql stable set search_path = '' as $$
  select public.is_cps_manager()
      or auth.uid() = '0cd8ba6b-a3c0-4725-a7ec-a00b6b72ef5e'::uuid;
$$;

-- ------------------------------------------------------------------ devices
-- Probes can be registered from the Temperature tab before any hardware has
-- been purchased or powered on. The DevEUI is the key used by the webhook.
create table if not exists public.temp_devices (
  dev_eui          text primary key check (dev_eui ~ '^[0-9a-fA-F]{16}$'),
  label            text not null,
  location         text not null default '',
  decoder          text not null default 'ltc2'
                     check (decoder in ('ltc2', 'lht65n')),
  probe_type       text not null default 'PT100',
  channel1_label   text not null default 'Channel 1',
  channel2_label   text not null default 'Channel 2',
  calibration_ref  text not null default '',
  calibration_due  date,
  threshold1_min   numeric(7,2),
  threshold1_max   numeric(7,2),
  threshold2_min   numeric(7,2),
  threshold2_max   numeric(7,2),
  active           boolean not null default true,
  commissioned_at  timestamptz,
  created_at       timestamptz not null default now(),
  created_by       text not null default '',
  constraint temp_device_text_lengths check (
    length(label) between 1 and 80 and
    length(location) <= 120 and
    length(probe_type) <= 60 and
    length(channel1_label) between 1 and 80 and
    length(channel2_label) between 1 and 80 and
    length(calibration_ref) <= 120
  ),
  constraint temp_device_thresholds check (
    (threshold1_min is null or threshold1_max is null or threshold1_min < threshold1_max) and
    (threshold2_min is null or threshold2_max is null or threshold2_min < threshold2_max)
  )
);

create index if not exists temp_devices_active_idx on public.temp_devices (active, label);

-- ------------------------------------------------------------------ readings
-- Append-only: there is deliberately no UPDATE/DELETE grant. A duplicate
-- transmission is ignored, and a recovered datalog record is marked as such.
create table if not exists public.temp_readings (
  id             uuid primary key default gen_random_uuid(),
  time           timestamptz not null,
  device_eui     text not null references public.temp_devices (dev_eui) on update cascade,
  channel        smallint not null check (channel between 0 and 3),
  temperature_c  numeric(7,2),
  humidity_pct   numeric(5,2),
  battery_v      numeric(4,2),
  f_port         smallint,
  f_cnt          bigint,
  device_time    timestamptz,
  received_at    timestamptz not null default now(),
  ingested_at    timestamptz not null default now(),
  source         text not null default 'live'
                   check (source in ('live', 'datalog_backfill')),
  quality_flags  text[] not null default '{}',
  constraint temp_reading_value check (
    temperature_c is null or (temperature_c between -300 and 500)
  )
);

-- One row per channel per LoRa frame. Replays are ignored by the ingest
-- function with Prefer: resolution=ignore-duplicates.
create unique index if not exists temp_reading_dedupe
  on public.temp_readings (device_eui, channel, f_cnt) where f_cnt is not null;
create index if not exists temp_reading_time_idx on public.temp_readings (time desc);
create index if not exists temp_reading_device_time_idx
  on public.temp_readings (device_eui, time desc);

-- -------------------------------------------------------------------- audit
create table if not exists public.temp_ingest_audit (
  event_id  uuid primary key default gen_random_uuid(),
  event_at  timestamptz not null default now(),
  device_eui text,
  action    text not null check (action in ('inserted', 'duplicate', 'rejected')),
  detail    jsonb not null default '{}'::jsonb
);
create index if not exists temp_ingest_audit_device_idx
  on public.temp_ingest_audit (device_eui, event_at desc);

create table if not exists public.temp_export_audit (
  export_id     uuid primary key default gen_random_uuid(),
  requested_at  timestamptz not null default now(),
  finalized_at  timestamptz,
  actor         text,
  from_time     timestamptz not null,
  to_time       timestamptz not null,
  device_eui    text not null default '',
  row_count     integer not null default 0,
  sha256        text not null default ''
);

create or replace function public.log_temp_reading()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.temp_ingest_audit (device_eui, action, detail)
  values (
    new.device_eui,
    'inserted',
    jsonb_build_object(
      'time', new.time, 'channel', new.channel,
      'temperature_c', new.temperature_c, 'source', new.source,
      'f_cnt', new.f_cnt, 'quality_flags', new.quality_flags
    )
  );
  return new;
end;
$$;

drop trigger if exists temp_reading_ingest_trigger on public.temp_readings;
create trigger temp_reading_ingest_trigger
after insert on public.temp_readings
for each row execute function public.log_temp_reading();

-- ------------------------------------------------------------------- writes
-- Manager-only device registration. Upsert makes re-registering a device after
-- a firmware change harmless.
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
  if btrim(coalesce(p_channel1_label, '')) = ''
     or length(p_channel1_label) > 80
     or btrim(coalesce(p_channel2_label, '')) = ''
     or length(p_channel2_label) > 80 then
    raise exception 'Channel labels must be 1-80 characters';
  end if;
  if coalesce(p_decoder, '') not in ('ltc2', 'lht65n') then
    raise exception 'Unknown decoder';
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

-- Manager export: records the request, returns the rows, and stamps provenance
-- onto every row. The browser computes the SHA-256 and finalizes the audit row.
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

create or replace function public.finalize_temp_export(
  p_export_id uuid,
  p_sha256 text,
  p_row_count integer
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_cps_manager() then raise exception 'Not authorized'; end if;
  update public.temp_export_audit
     set finalized_at = now(),
         sha256 = coalesce(p_sha256, ''),
         row_count = greatest(coalesce(p_row_count, 0), 0)
   where export_id = p_export_id and finalized_at is null;
end;
$$;

-- ------------------------------------------------------------------- access
alter table public.temp_devices      enable row level security;
alter table public.temp_readings     enable row level security;
alter table public.temp_ingest_audit enable row level security;
alter table public.temp_export_audit enable row level security;

revoke all on public.temp_devices, public.temp_readings,
             public.temp_ingest_audit, public.temp_export_audit
  from anon, authenticated;
grant select on public.temp_devices, public.temp_readings,
               public.temp_ingest_audit, public.temp_export_audit
  to authenticated;

drop policy if exists "temperature staff read devices" on public.temp_devices;
drop policy if exists "temperature staff read readings" on public.temp_readings;
drop policy if exists "temperature staff read ingest audit" on public.temp_ingest_audit;
drop policy if exists "temperature staff read export audit" on public.temp_export_audit;
create policy "temperature staff read devices" on public.temp_devices
  for select to authenticated using (public.can_read_temperature());
create policy "temperature staff read readings" on public.temp_readings
  for select to authenticated using (public.can_read_temperature());
create policy "temperature staff read ingest audit" on public.temp_ingest_audit
  for select to authenticated using (public.can_read_temperature());
create policy "temperature staff read export audit" on public.temp_export_audit
  for select to authenticated using (public.can_read_temperature());

revoke all on function public.can_read_temperature() from public, anon;
revoke all on function public.register_temp_device(text, text, text, text, text, text, text, text, date, numeric, numeric, numeric, numeric) from public;
revoke all on function public.begin_temp_export(timestamptz, timestamptz, text) from public;
revoke all on function public.finalize_temp_export(uuid, text, integer) from public;
revoke all on function public.log_temp_reading() from public;

grant execute on function public.can_read_temperature() to authenticated;
grant execute on function public.register_temp_device(text, text, text, text, text, text, text, text, date, numeric, numeric, numeric, numeric) to authenticated;
grant execute on function public.begin_temp_export(timestamptz, timestamptz, text) to authenticated;
grant execute on function public.finalize_temp_export(uuid, text, integer) to authenticated;
