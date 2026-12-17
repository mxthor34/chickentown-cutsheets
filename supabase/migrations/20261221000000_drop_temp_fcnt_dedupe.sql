-- A device rejoin restarts the LoRaWAN frame counter, so fCnt is not a stable
-- identity for a reading. The partial unique index on (device_eui, channel,
-- f_cnt) caused valid uplinks after a rejoin to fail with 23505. The ingest
-- function now deduplicates on frame_key (ChirpStack's deduplicationId), which
-- also covers exact retransmits, so this index is both redundant and harmful.
drop index if exists public.temp_reading_dedupe;
