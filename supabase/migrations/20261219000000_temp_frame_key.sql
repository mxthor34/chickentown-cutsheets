-- ChirpStack v4 uplink events omit fCnt and carry a deduplicationId instead.
-- Store that as frame_key so retransmits can be deduplicated reliably.
alter table public.temp_readings add column if not exists frame_key text;

-- Existing rows (if any) get a unique key so the partial index covers them.
update public.temp_readings
   set frame_key = 'legacy:' || id::text
 where frame_key is null;

create unique index if not exists temp_reading_frame_key_idx
  on public.temp_readings (device_eui, channel, frame_key)
  where frame_key is not null;
