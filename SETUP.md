# Setup checklist

## 1. Push the repo

```bash
cd /home/ham-been/chickentown-erp
git remote add origin https://github.com/<account>/chickentown-erp.git
git push -u origin main
```

Leave any starter README/license unchecked when creating the GitHub repo.

## 2. Apply the database schema

In the Supabase SQL editor, run these in order (all are idempotent):

1. `supabase/migrations/20261203000000_create_cutsheet.sql`
2. `supabase/migrations/20261209000000_create_haccp_logs.sql`
3. `supabase/migrations/20261210000000_create_temperature_logs.sql`
4. `supabase/migrations/20261211000000_temperature_per_channel_limits.sql`
   (idempotent; adds per-channel labels and limits. Only strictly needed if
   step 3 was already applied before those fields were added, but safe to run
   in all cases)
5. `supabase/migrations/20261215000000_qualify_jsonb_object_length.sql`
   (idempotent; repairs validators whose `search_path = ''` broke unqualified
   calls to `jsonb_object_length`, which blocked all cut-sheet and HACCP writes)
6. `supabase/migrations/20261216000000_healthcheck_cutsheet_write.sql`
   (idempotent; adds a rollback-only anon RPC used by the daily health check
   to verify the client submission path without leaving any test data)
7. `supabase/migrations/20261217000000_add_preop_processes.sql`
   (idempotent; allows the optional Pre-Op process selector keys in
   `submit_haccp_log`)
8. `supabase/migrations/20261218000000_add_preop_pet_treats.sql`
   (idempotent; adds the Pet Treats selector key)
9. `supabase/migrations/20261219000000_temp_frame_key.sql`
   (idempotent; deduplicates ChirpStack v4 frames which have no `fCnt`)
10. `supabase/migrations/20261220000000_grant_service_role_temp.sql`
    (grants the `service_role` key table access used by the ingest Edge Function)
5. `supabase/migrations/20261212000000_create_cutsheet_progress.sql`
   (running per-cut-sheet checklist; idempotent)
6. `supabase/migrations/20261212010000_add_checklist_sections.sql`
   (adds Organs and Bone parts; replaces the save RPC; idempotent)
7. `supabase/migrations/20261212020000_fix_checklist_function_lookup.sql`
   (schema-qualifies the helper lookup in the save RPC; idempotent)
8. `supabase/migrations/20261212030000_add_quarter_cut_checklist.sql`
   (adds Quarter cut birds; replaces the save RPC; idempotent)
9. `supabase/migrations/20261219000000_update_haccp_operational_sop.sql`
   (aligns Operational items with PRPs.odt 12/8/2026; replaces `submit_haccp_log`)
10. `supabase/migrations/20261220000000_add_manager_cutsheet_edit.sql`
    (manager edit RPC; audits reason/initials; idempotent)

Verify these exist: `cutsheet_submissions`, `cutsheet_edit_requests`,
`cutsheet_audit`, functions `approve_cutsheet_edit`, `reject_cutsheet_edit`,
`haccp_logs`, `haccp_log_audit`, `submit_haccp_log`, `temp_devices`,
`temp_readings`, `temp_ingest_audit`, `temp_export_audit`, `register_temp_device`,
`begin_temp_export`, `finalize_temp_export`, `cutsheet_progress`,
`cutsheet_progress_audit`, `save_cutsheet_progress`,
`finalize_cutsheet_progress`, `reopen_cutsheet_progress` and
`edit_cutsheet_submission`.

## 3. Create the manager login

In Supabase → Authentication → Users → Add user, create one user with an email
and a password. That password is the login code the plant manager enters on the
staff dashboard. You may also create ordinary Supabase Auth accounts for plant
staff who need to update the production checklist; they can read cut sheets and
save checklist progress, but only the manager account can approve edits or
finalize/reopen a week.

Staff access is enforced by RLS: anonymous visitors can only submit cut sheets
and edit requests; only the authenticated manager account can read cut sheets
or approve/reject edits.

## 4. Configure GitHub Pages

In the GitHub repo, add Actions secrets:

| Secret | Value |
|---|---|
| `CUTSHEET_SUPABASE_URL` | `https://<project>.supabase.co` |
| `CUTSHEET_SUPABASE_ANON_KEY` | the project's anon/public key |

Settings → Pages → Source: **GitHub Actions**. The workflow generates
`config.js` for both apps from these secrets.

URLs after deploy:
- Client form: `https://<account>.github.io/chickentown-erp/cut-sheet/`
- Staff dashboard: `https://<account>.github.io/chickentown-erp/staff/`

## 5. Pilot

1. Open the client form on a phone, choose Broiler or Turkey, enter a test farm,
   date and bird counts, and submit.
2. Open the staff dashboard, sign in with the manager account, and confirm the
   cut sheet appears with the bird-flow breakdown.
3. If multiple farms submit in the same week, use the farm selector to toggle
   between them.
4. Submit an edit from the client form, confirm it appears as pending in the
   staff dashboard, then approve or reject it.

## 6. Temperature ingest (can be configured before buying devices)

The Temperature tab works from day one with no hardware: it shows an empty
chart and lets a manager register probes in advance. To connect devices later:

1. Set the webhook secret and deploy the function (from the repo root):

   ```bash
   supabase secrets set INGEST_SECRET="$(openssl rand -hex 24)"
   supabase functions deploy ingest-temp --no-verify-jwt
   ```

   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are supplied automatically.

2. Create a ChirpStack HTTP integration or The Things Stack webhook pointing to
   `https://<project-ref>.supabase.co/functions/v1/ingest-temp`, with header
   `x-ingest-secret: <the INGEST_SECRET value>`. Full steps and a test `curl`
   are in `supabase/functions/ingest-temp/README.md`.

3. On the staff dashboard, open **Temperature → Register a Dragino probe** and
   enter the DevEUI from the device label. Nothing is recorded until a device
   with a registered DevEUI actually joins the network and uplinks.

4. When the hardware arrives: confirm the frequency band matches the gateway,
   register the device in ChirpStack/TTN with its OTAA keys, set the reporting
   interval (the LTC2 default is 20 minutes; use 1–5 minutes or alarm mode for
   critical limits), and record the calibration certificate in the probe form.

5. Send the documented test payload from the function README to verify the
   whole path before commissioning the real probe.

## 7. Dragino hardware commissioning (field checklist)

Use this when adding another transmitter. Keep device EUIs, AppKeys and the
webhook secret out of git; enter them only in ChirpStack and the phone app.

### Before powering the device

1. Change the gateway and built-in ChirpStack default passwords. Keep their
   admin ports on the LAN/VPN only — never port-forward them to the internet.
2. Confirm the frequency band and sub-band match the gateway radio. For US915
   FSB2 the ChirpStack device profile region config is `us915_1`; a profile on
   the wrong sub-band produces join requests with no join accept.
3. In ChirpStack: create/locate the application, device profile, and device
   (DevEUI, JoinEUI, AppKey from the label). Register the same DevEUI on the
   staff Temperature tab, with channel labels and limits. Limits are entered in
   °F and stored in °C.
4. Confirm the HTTP integration points at the ingest function with the
   `x-ingest-secret` header. Config downlinks use **fPort 2**.

### Verify in this order

1. **Gateway traffic log** (`https://<gateway>/cgi-bin/log-traffic.has`) — look
   for `Join Accept`, then periodic `Data Up` frames and the fPort/counter.
   Short button press (~1 s) sends an uplink immediately; a press over ~3 s
   forces a rejoin and resets the frame counter.
2. **ChirpStack** — device last-seen, LoRaWAN frames, and the downlink queue.
3. **Supabase** — `temp_readings` (new rows with non-null `temperature_c`) and
   `temp_ingest_audit` (reject reasons such as unsupported fPort or device not
   registered). Edge Function logs show 4xx/5xx.
4. **Staff Temperature tab** — two points per uplink, labelled channels. The
   default date range rolls forward; if a point is missing, check the From/To
   fields before suspecting the device. Times display in Eastern, readings in °F.

### Decoder rule

Always fetch the **model-specific** decoder from
`dragino/dragino-end-node-decoder` rather than trusting generic docs. The
LTC2‑LB differs from the LTC2: byte 2 is interrupt/alarm flags (not an EXT
mode), temperatures are `signed16 / 10` at bytes 3–4 (Ch1) and 5–6 (Ch2) on
fPort 2; fPort 3 datalog records put Ch1 at +4 and Ch2 at +2; `-327.6` means
"no probe connected". The ingest function implements this in
`supabase/functions/ingest-temp/index.ts`.

### Useful downlinks (hex, fPort 2)

| Command | Bytes | Purpose |
| --- | --- | --- |
| `AT+TDC` | `01 00 01 2c` | 300 s (5 minute) transmit interval — busy season |
| `AT+TDC` | `01 00 07 08` | 1800 s (30 minute) interval — off-season battery saving |
| `AT+ENPTCHNUM=2` | `a1 02` | enable both PT100 channels |
| `AT+EXT=1` | `a2 01` | temperature mode (ignored by the LTC2‑LB decoder) |

The off-season runs from the end of December through March. Queue the 30‑minute
command at the start of that window and restore the 5‑minute command when
processing resumes; a quick button press delivers the queued downlink on the
next uplink. Reducing transmissions from every 5 minutes to every 30 minutes
cuts radio use by six times and substantially extends battery life.

Bluetooth/AT configuration was unreliable in the field; prefer LoRaWAN
downlinks, and note that the decoder must handle whatever mode the device
actually sends.

### Pitfalls already solved

- **No readings after a rejoin:** the frame counter restarts and collides with
  old rows. Dedupe on `frame_key` (ChirpStack `deduplicationId`), never on
  `fCnt`; the old partial unique index was dropped in migration
  `20261221000000_drop_temp_fcnt_dedupe.sql`.
- **HTTP 502 on every uplink:** one implausible value violated
  `temp_reading_value` and failed the whole batch. Out-of-range readings are
  now kept as rows with a flag, and failed inserts are audited.
- **Stale dashboard after code changes:** bump both the `app.js?v=` query in
  `staff/index.html` and `CACHE_VERSION` in `staff/sw.js`.
- After any change, verify with two consecutive runs of the health check.

## 8. Weigh station / ERP core

1. Apply `supabase/migrations/20261222000000_create_erp_core.sql`, then
   `supabase/migrations/20261223000000_add_erp_ui_fields.sql`, then
   `supabase/migrations/20261224000000_create_product_groups.sql`, then
   `supabase/migrations/20261225000000_add_case_labels.sql`, then
   `supabase/migrations/20261226000000_add_internal_labels.sql`, then
   `supabase/migrations/20261227000000_production_customer_selection.sql` in the
   SQL editor (all idempotent). They add the product, label, lot, run, station, weigh
   event, ledger and audit tables, the `record_weigh_event` RPC, the
   `units_per_case` field used by the traceability report, the seeded product
   groups used to classify SKUs in the Labels tab, and the typed label
   templates plus append-only `case_labels` log.
2. In Supabase Auth, create one dedicated user per physical station. In the
   `stations` table insert a row with a matching `code` and set `auth_user_id`
   to that user's UUID; record the scale model, NTEP certificate number and
   verification date.
3. Deploy the write function. `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and
   `SUPABASE_ANON_KEY` are default project secrets, so no extra secret is
   needed. JWT verification must stay enabled (do not pass `--no-verify-jwt`):

   ```bash
   supabase functions deploy weigh-event
   ```

4. Add customers, an approved `label_templates` row and its `^GF` logo asset,
   then products with target net weight, tolerance and tare. Only the manager
   account can edit these; station accounts read them.
5. Copy `station/config.example.json` to `station/config.json`, fill in the
   Supabase URL/anon key, station credentials, printer IP and indicator serial
   settings, then run `python3 agent.py --simulate samples.txt` from `station/`
   to validate rendering and the offline path before connecting hardware.
6. Confirm end to end: place a known test weight, check the printed label's net
   weight, then verify the row in `weigh_events` and `stock_ledger`.
7. Optionally load customers, a logo and the starter label templates from
   `supabase/seed/erp_seed.sql` (idempotent). It no longer seeds products: all
   SKUs must be assigned to a product group in the Labels tab. Replace the
   placeholder logo and confirm all target weights and tolerances with plant
   staff (see CONTRACT.md for the expected weight-variation ranges).
8. In the staff dashboard, use **Labels** to add or rename product groups,
   assign each SKU a group, edit SKUs, convert/paste a logo, save a new template
   version and approve it. Templates are typed: the SKU's retail template
   prints per unit; the shared approved `case` template prints once per case.
   Case labels print automatically at `units_per_case`, or early via
   `POST /api/print-case` for a partial case, and are logged in `case_labels`.
   Tick **Internal label** on a product to make it use the shared internal
   template instead of a customer-facing retail label. In **Customers**, confirm
   each producer code and assign that customer's `^GF` logo asset; upload the
   real graphics when ready (until then the DEFAULT graphic is printed).
   Use **Production & Trace** to
   filter by date/SKU/lot and review units, cases, total net weight and lot
   codes, then export CSV if needed.
9. Before hardware arrives, run `python3 station/selftest.py` from `station/`
   to validate weighing, printing, logging, offline queueing and recovery with
   mock services.

## 9. Supabase CLI (recommended for migrations)

The Supabase CLI is installed at `~/.local/bin/supabase` (v3.7.0). It is
device-logged-in with a token at `~/.supabase/access-token` (mode 600, outside
the repo), and this repo is linked to the CPS project
(`fmdloqhenjggcoanenqf`). No browser login is needed for routine SQL work.
The local link state in `supabase/.temp/` is gitignored.

From the repo root:

```sh
# Read-only check against the linked production project
~/.local/bin/supabase db query --remote --read-only \
  "select count(*) from public.product_groups"

# Apply one migration explicitly
~/.local/bin/supabase db query --remote --yes \
  --file supabase/migrations/<name>.sql
```

Prefer an explicit `--file` over `supabase db push`: this project's migrations
were originally applied in the SQL editor and
`supabase_migrations.schema_migrations` is absent, so `db push` would treat
every file as unapplied. The migration files are idempotent, but explicitly
naming the file makes the change unambiguous.

## Security notes

- The anon key is public by design; RLS is the access boundary.
- Client submissions cannot read other farms' data (no SELECT policy for anon).
- Custom labels are toggled by the client but must be physically supplied by
  the farm; CPS bills per bag on the backend.
- The service-role key belongs only in Supabase Edge Functions, never in the
  browser or on the station PC. Station PCs authenticate with their own Auth
  account and can only read master data and post through `weigh-event`.
