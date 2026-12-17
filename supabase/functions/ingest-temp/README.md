# `ingest-temp` — Dragino uplink webhook

This Supabase Edge Function is the **only** writer of temperature readings. The
PWA never writes data directly; it reads `temp_readings` and calls manager-only
RPCs. The service-role key stays in Supabase and is never exposed to the browser.

It accepts both ChirpStack webhooks and The Things Stack v3 webhooks, decodes
Dragino payloads (LTC2 and LHT65N/S), and appends rows to `temp_readings`.

## 1. Apply the migration first

In the Supabase SQL editor, run
`supabase/migrations/20261210000000_create_temperature_logs.sql`.
Until that is applied, the function has no tables to write to.

## 2. Set the ingest secret

```bash
supabase secrets set INGEST_SECRET="$(openssl rand -hex 24)"
```

Treat this like a password. It is sent by the network server in the
`x-ingest-secret` header. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are
provided automatically to Edge Functions; do not set them yourself.

## 3. Deploy the function

From the repository root:

```bash
supabase functions deploy ingest-temp --no-verify-jwt
```

`--no-verify-jwt` is required because a LoRaWAN network server cannot obtain a
Supabase user JWT. Access is still protected by `INGEST_SECRET`.

If deploying through the Supabase dashboard instead of the CLI, turn **off**
"Verify JWT with legacy secret" in the function's Settings tab before saving.
The `service_role` key used by the function also needs the grants in
`supabase/migrations/20261220000000_grant_service_role_temp.sql` — it bypasses
RLS but still needs table privileges.

## 4. Point the network server at it

The URL is:

```
https://<project-ref>.supabase.co/functions/v1/ingest-temp
```

Set a custom header on the integration:

```
x-ingest-secret: <the INGEST_SECRET value>
```

**ChirpStack v3/v4:** Application → Integrations → HTTP Integration; create an
integration for "Uplink" events with the URL above and the custom header.
If you use ChirpStack v4's webhook feature instead, select the uplink event and
add the same header.

**The Things Stack v3:** Application → Integrations → Webhooks → Add webhook;
base URL `https://<project-ref>.supabase.co/functions/v1/` with path
`ingest-temp`, or paste the full URL. Add the header under "Headers".

You can leave the network server's payload formatter installed if you like —
this function reads the raw base64 frame, so it does not depend on it.

## 5. Register the probe before powering it on

On the staff dashboard, open the **Temperature** tab → **Register a Dragino
probe**, and enter the DevEUI printed on the device label. Choose `LTC2` for a
PT100 transmitter (including the LTC2-FSA food-safety probe), or `LHT65N` for
an LHT65N/S with an external probe. Add the calibration reference and critical
limits while you are there.

An uplink from an unregistered DevEUI is rejected with HTTP 404 and an audit
entry, so nothing is silently lost.

## 6. Test with a known Dragino payload

`0CE9011422EC2D6073E83B` is a documented LTC2 sample: battery 3.305 V,
channel 1 = 51.54 °C, channel 2 = −50.75 °C.

```bash
curl -i -X POST "https://<project-ref>.supabase.co/functions/v1/ingest-temp" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
  -H "x-ingest-secret: $INGEST_SECRET" \
  -H 'content-type: application/json' \
  -d '{"deviceInfo":{"devEui":"a84041e781830ccc"},"fPort":2,"fCnt":1,"data":"DOkBFCLsLWBz6Ds=","time":"2026-12-09T12:00:00Z"}'
```

Replace the DevEUI with one you registered. A successful response contains
`ok: true`, `inserted: 2`, and the decoded readings. Repeating the same request
returns `duplicates: 2` — the unique index on `(device_eui, channel, f_cnt)`
prevents double-counting retransmits.

## Supported payloads

| Device | FPort | Decode |
|---|---|---|
| LTC2 | 2 | 11-byte frame: battery, EXT mode, two PT100 channels, device Unix time |
| LTC2 | 3 | Datalog / poll reply; marked `datalog_backfill`, one or more 11-byte records |
| LHT65N / LHT65S | 2 | 11-byte frame: battery, internal temp/RH, external probe |

Sentinel values (`-327.67`, `-327.6`) become `NULL` with a
`PROBE_DISCONNECTED` flag rather than a charted temperature. Other flags:
`LOW_BATTERY`, `CLOCK_DRIFT` (device time vs receipt time > 5 min),
`POLL_REPLY`, `RESISTANCE_MODE`.

Only the normal LHT65N uplink is decoded; datalog retrieval for that model is
not implemented here. The LTC2 is the recommended device for compliance work
because it has PT100 calibration support and channel-level datalog backfill.
