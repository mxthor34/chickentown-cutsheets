# Chickentown ERP cut-sheet contract

Shared contract for the client PWA (`web/`), the staff dashboard (`staff/`), the
Supabase schema, and tests. All submissions store their answers in one JSONB
column called `answers`. Unknown/missing keys are treated as `0` / `false` /
`'bulk'` as appropriate.

## Common keys (both species)

| Key | Type | Meaning |
|---|---|---|
| `farm_name` | string | Self-entered farm name |
| `contact_phone` | string | Farm contact phone |
| `slaughter_date` | `YYYY-MM-DD` | One cut sheet per farm + date + species |
| `species` | `broiler` \| `turkey` | Selector on the form |
| `approx_birds` | integer | Expected bird count |
| `custom_labels` | boolean | Client toggles this; labels must be physically supplied |
| `custom_label_notes` | string | Label text/instructions supplied by client |
| `notes` | string | Optional free notes |

## Broiler keys (`b_` prefix)

All counts are integers (number of birds unless stated). Multiple cut styles may
be selected at once, each with its own bird count.

| Key | Meaning |
|---|---|
| `b_cut_whole` | Whole birds (leave whole) |
| `b_cut_half` | Half birds |
| `b_cut_spatch` | Spatch-cocked birds |
| `b_cut_quarter` | Quarter cut birds |
| `b_cut_full` | Full cut birds |
| `b_wing_style` | `split` (12-pk split wings) or `whole` (6-pk whole wings), shown next to full-cut birds |
| `b_whole_leg` | # of birds requesting the whole leg option (not included in the cut-instructions total) |
| `b_deboned_drumsticks` | # of birds with drumsticks deboned for grinding |
| `b_deboned_thighs` | # of birds with thighs deboned for grinding |
| `b_thighs_retail` | # of birds with thighs deboned for retail pack |
| `b_ground_plain_pct` | % of birds designated for plain ground chicken (0-100) |
| `b_sausage_hot_italian_pct` | % of birds for Hot Italian sausage (0-100) |
| `b_sausage_sweet_italian_pct` | % of birds for Sweet Italian sausage (0-100) |
| `b_sausage_breakfast_pct` | % of birds for Breakfast sausage (0-100) |
| `b_sausage_chorizo_pct` | % of birds for Chorizo sausage (0-100) |
| `b_livers_bulk_pct` | % of livers for $2 per 10-lb bag (0-100) |
| `b_livers_retail_pct` | % of livers for $2 per 1-lb retail-ready pack (0-100) |
| `b_livers_pet_treat_pct` | % of livers for $4 per 4-oz dehydrated pack (0-100) |
| `b_livers_no_back_pct` | % of livers for Do not want back ($0) (0-100) |
| `b_hearts_bulk_pct` | % of hearts for $2 per 10-lb bag (0-100) |
| `b_hearts_retail_pct` | % of hearts for $2 per 1-lb retail-ready pack (0-100) |
| `b_hearts_pet_treat_pct` | % of hearts for $4 per 4-oz dehydrated pack (0-100) |
| `b_hearts_no_back_pct` | % of hearts for Do not want back ($0) (0-100) |
| `b_feet_retail_pct` | % of feet for $2 per 1-lb retail pack (0-100) |
| `b_feet_bulk_pct` | % of feet for $2 per ~30-lb lined bulk box (0-100) |
| `b_feet_pet_treat_pct` | % of feet for $4 per 4-oz dehydrated pet treat pack (0-100) |
| `b_feet_no_back_pct` | % of feet for Do not want back ($0) (0-100) |
| `b_feet_broth_pct` | % of feet for $4 per quart bone broth production (0-100) |
| `b_neck_retail_pct` | % of necks for $2 per 1-lb retail pack (0-100) |
| `b_neck_bulk_pct` | % of necks for $2 per ~30-lb lined bulk box (0-100) |
| `b_neck_pet_treat_pct` | % of necks for $4 per 4-oz dehydrated pet treat pack (0-100) |
| `b_neck_no_back_pct` | % of necks for Do not want back ($0) (0-100) |
| `b_neck_broth_pct` | % of necks for $4 per quart bone broth production (0-100) |
| `b_backs_retail_pct` | % of backs for $2 per 3-5-lb retail pack / stock bag (0-100) |
| `b_backs_bulk_pct` | % of backs for $2 per ~30-lb lined bulk box (0-100) |
| `b_backs_pet_meal_pct` | % of backs for $5 per 1-lb ground pet meal (0-100) |
| `b_backs_broth_pct` | % of backs for $4 per quart bone broth production (0-100) |
| `b_backs_no_back_pct` | % of backs for Do not want back ($0) (0-100) |


Bone-part percentages describe how each part (feet, necks, backs) is split between the
priced options, including the $0 “Do not want back” option. Older submissions may
still carry b_feet / b_neck / b_stock_bag or t_feet / t_neck / t_giblets with an
`ALL`/`BULK`/pack-count value, but those legacy fields are no longer displayed.

## Turkey keys (`t_` prefix)

| Key | Meaning |
|---|---|
| `t_whole_turkeys` | Whole turkeys |
| `t_full_cut` | Full-cut turkeys |
| `t_breast_pack` | `1` or `2` packs per bird |
| `t_bone` | `bone_in` or `boneless` |
| `t_skin` | `skin_on` or `skinless` |
| `t_wings_pack` | `2` or `4` packs per bird |
| `t_thighs_pack` | `2` or `4` packs per bird |
| `t_legs_pack` | `2` or `4` packs per bird |
| `t_deboned_drumsticks` | # of birds with drumsticks deboned for grinding |
| `t_deboned_thighs` | # of birds with thighs deboned for grinding |
| `t_thighs_retail` | # of birds with thighs deboned for retail pack |
| `t_ground_plain_pct` | % of birds designated for ground turkey (0-100) |
| `t_sausage_hot_italian_pct`, `t_sausage_sweet_italian_pct`, `t_sausage_breakfast_pct`, `t_sausage_chorizo_pct` | % of birds per sausage flavor (0-100) |
| `t_livers_bulk_pct` | % of livers for $2 per 10-lb bag (0-100) |
| `t_livers_retail_pct` | % of livers for $2 per 1-lb retail-ready pack (0-100) |
| `t_livers_no_back_pct` | % of livers for Do not want back ($0) (0-100) |
| `t_hearts_bulk_pct` | % of hearts for $2 per 10-lb bag (0-100) |
| `t_hearts_retail_pct` | % of hearts for $2 per 1-lb retail-ready pack (0-100) |
| `t_hearts_no_back_pct` | % of hearts for Do not want back ($0) (0-100) |
| `t_feet_retail_pct` | % of feet for $2 per 1-lb retail pack (0-100) |
| `t_feet_bulk_pct` | % of feet for $2 per ~30-lb lined bulk box (0-100) |
| `t_feet_no_back_pct` | % of feet for Do not want back ($0) (0-100) |
| `t_feet_broth_pct` | % of feet for $4 per quart bone broth production (0-100) |
| `t_neck_retail_pct` | % of necks for $2 per 1-lb retail pack (0-100) |
| `t_neck_bulk_pct` | % of necks for $2 per ~30-lb lined bulk box (0-100) |
| `t_neck_no_back_pct` | % of necks for Do not want back ($0) (0-100) |
| `t_neck_broth_pct` | % of necks for $4 per quart bone broth production (0-100) |
| `t_backs_bulk_pct` | % of backs for $2 per ~30-lb lined bulk box (0-100) |
| `t_backs_broth_pct` | % of backs for $4 per quart bone broth production (0-100) |
| `t_backs_no_back_pct` | % of backs for Do not want back ($0) (0-100) |

## Multi-farm production week

Multiple farms may submit cut sheets for the same production week. The staff
dashboard must build a farm selector from the distinct `farm_name` values in
the loaded submissions (with an "All farms" option) so staff can toggle
between each farm's cut sheets while keeping the date/species filters.

Producer codes are appended to the date-based lot code (`YYDDD-CODE`):
`Maranatha Farms` → `101`, `Pamplin Poultry` → `100`. Farms without a code keep
the plain `YYDDD` lot code. Add new farms to the `PRODUCER_CODES` map in
`staff/app.js`.

## Bird flow the staff view must make obvious

**Broiler primary buckets** (sum should be compared with `approx_birds`):

`whole + half + spatch + quarter + full` (ground and sausage are now percentages, not bird counts)

Deboned thighs/drumsticks counts are *services* applied to birds and may
overlap the primary buckets — show them separately and label them as services,
not as additional birds.

Expected parts per bird:
- Quarter cut: 2 leg-quarter packs, 2 split-breast packs, 1 whole-wings (6 pk), bulk back boxes (30 lb)
- Full cut: 1 lb boneless breasts, 1 lb tenders, 4-pk bone-in thighs, 4-pk drumsticks, 12-pk split wings / 6-pk whole wings, bulk back boxes (30 lb)
- Whole-leg birds (`b_whole_leg`) leave whole and are not cut into separate legs: bone-in thigh and drumstick pieces are `max(0, full_cut - b_whole_leg - deboned for that part) * 2`. Whole-leg pieces are shown as `b_whole_leg * 2`.
- Whole / Half / Spatch: as labelled, no further breakdown

**Turkey full cut:** show the selected breast-pack count, bone-in/boneless,
skin-on/skinless, and wings/thighs/legs pack sizes, multiplied by `t_full_cut`
so staff know how many packs to expect.

Organs and bone parts use the same percentage menu: each priced option (plus
`Do not want back` at $0) gets a `0-100` share of that organ or part. Older
organ packaging/pack counts and bone-part ALL/BULK/pack-count fields are no
longer displayed in the staff view.

## REST contract

- Client creates: plain `POST {URL}/rest/v1/cutsheet_submissions` with headers
  `apikey`, `Authorization: Bearer <anon key>`, `Content-Type: application/json`
  and **no `Prefer` header** (anon has no SELECT privilege, so `return=representation`
  fails). The client generates the UUID itself and sends one object:
  `{"id": "<uuid v4>", "farm_name", "contact_phone", "slaughter_date",
  "species", "approx_birds", "custom_labels", "custom_label_notes", "notes",
  "answers": {...}}`. It keeps that id locally for later edits.
- Client requests an edit: plain POST to `/rest/v1/cutsheet_edit_requests` with
  `{"id": "<new uuid v4>", "submission_id": "<original id>",
  "proposed_answers": {...}, "notes": "..."}` and the same headers.
  No `Prefer` header, no `resolution=merge-duplicates` — a plain insert lets
  the one-per-farm/date/species unique constraint reject duplicate submissions.
- Staff sign-in: `POST {URL}/auth/v1/token?grant_type=password` with
  `{"email": "...", "password": "<manager code>"}` and the anon `apikey` header.
- Staff reads with the returned `access_token` as `Authorization: Bearer`.
- Approve: `POST {URL}/rest/v1/rpc/approve_cutsheet_edit` with
  `{"p_request_id": "<uuid>"}`.
- Reject: `POST {URL}/rest/v1/rpc/reject_cutsheet_edit` with
  `{"p_request_id": "<uuid>", "p_reason": "..."}`.
- Manager direct edit (any status, including `approved`/`submitted`):
  `POST {URL}/rest/v1/rpc/edit_cutsheet_submission` with
  `{"p_submission_id": "<uuid>", "p_answers": {...}, "p_reason": "...",
  "p_initials": "AB"}`. The status is preserved; the before/after row is written
  to `cutsheet_audit` with `edit_reason` and `edit_initials`. Top-level
  farm/phone/date/bird/label fields are kept in sync from matching answer keys.

Config is injected at deploy time into `web/config.js` and `staff/config.js`
as `window.RBF_CUTSHEET_CONFIG = { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' }`.

## HACCP daily sanitation logs

Staff-only (manager Supabase Auth) logs based on `CPS/HACCP/PRPs.odt`:

- Tables: `haccp_logs` and append-only `haccp_log_audit` in the CPS project.
- Log types: `pre_op`, `operational`, `post_op`. One active (`submitted`) log
  per date and type; a correction marks the old row `superseded` and inserts a
  new row linked by `supersedes`.
- Check answers are JSONB keyed by the checklist item names defined in
  `staff/app.js` and `scripts/export_haccp_binder.py`. Each step is a checkbox:
  `true` means checked/completed, `false` means unchecked. There is no N/A
  option and no corrective-action field.
  - Pre-Op has four additional optional process selectors at the top of the
    form, below the Objective text: `preop_process_slaughter`,
    `preop_process_post_processing`, `preop_process_grinding`,
    `preop_process_rte` and `preop_process_pet_treats`. They are booleans stored in `answers` but are **not**
    required for the log to be submittable — only the processes running that
    day are ticked. Completed logs and the printable binder show them as
    Running / Not running. Those selections also gate the Operations log for the
  same date: Slaughter enables "Slaughter — CCP1B"; Post-Processing or Grinding
  enables "Debone / Further Processing / Ground Production"; RTE enables "Bone
  Broth Production — CCP4B"; Pet Treats enables "Pet Treat Production [VDACS]".
  "General" in Operations is always available. If no Pre-Op log exists for the
  date, all process-specific Operations sections are disabled and shown as
  "not applicable"; disabled items are omitted from the submitted answers. The Operational log is grouped into a
  General table and four Specific sections from PRPs.odt: Slaughter — CCP1B,
  Debone / Further Processing / Ground Production, Bone Broth Production —
  CCP4B, and Pet Treat Production [VDACS]. The Operational checklist mirrors
  the "Operations – Generic - Sanitation SOP Log" and "Operations - Specific -
  Sanitation SOP Log" forms in `PRPs.odt` updated 12/8/2026 (including Product
  Re-Conditioning, secondary sanitation, the pour sequence and sealed transport).
  The CCP1B log is a multi-row table
  (at least 25 rows) stored under `answers.ccp_rows`; each row has `time`,
  `visual`, `spray`, `rack` and `feet_bin`, and the server accepts 1-100 rows.
  Each form has a separate
  Pre-Shipment Review block with a `pass`/`fail` dropdown and its own initials
  field, stored in `preshipment_result` and `preshipment_initials`.
- Objective text from PRPs.odt is displayed beneath the log header for Pre-Op,
  Post-Op, Operational and Establishment/Grounds/Facilities logs; other logs
  have no Objective line in the source document and display none. The CCP1B
  log instead displays its Critical Limit, Frequency and Deviation text beneath
  its header.
- Sign-off fields: `initials` and `notes` on every log; `product_disposition`
  on operational logs only. `completed_by` and `completed_at` are stamped by
  the server. The legacy `corrective_action` column remains empty.
- Write path: `POST {URL}/rest/v1/rpc/submit_haccp_log` with
  `p_log_date`, `p_log_type`, `p_answers`, `p_initials`, `p_corrective_action`,
  `p_product_disposition`, `p_notes`. The RPC rejects non-managers and
  validates every key/value; clients have no direct INSERT/UPDATE/DELETE.
- Reads: `GET {URL}/rest/v1/haccp_logs?select=*&order=log_date.desc` with the
  manager bearer token. Anon has no access at all.
- Retention: rows are included in the daily encrypted Supabase backup; a
  printable monthly binder is written to
  `/media/veracrypt1/CPS HACCP Logs/YYYY-MM/HACCP-YYYY-MM.html`.

## Temperature monitoring (third staff page)

The Temperature tab is a read-only view plus manager-only RPCs. No Dragino
hardware is required for the UI to function: an empty range is an expected
state, and probes can be registered before devices are purchased.

- Tables: `temp_devices` (DevEUI, label, location, decoder, calibration
  reference/due date, **separate labels and lower/upper limits for channel 1
  and channel 2**), `temp_readings` (append-only),
  `temp_ingest_audit`, `temp_export_audit`. Same manager/backup read policy as
  HACCP via `public.can_read_temperature()`; anon has no access at all. The
  browser has no INSERT/UPDATE/DELETE grant on any of them.
- Reads: `GET {URL}/rest/v1/temp_devices?select=*&active=eq.true&order=label.asc`
  and `GET {URL}/rest/v1/temp_readings?select=*&order=time.asc&limit=5000`
  with the manager bearer token, filtered by `time=gte.<UTC>`, `time=lt.<UTC>`,
  `device_eui=eq.<eui>`. Channel filtering is client-side.
- Probe registration: `POST {URL}/rest/v1/rpc/register_temp_device` with
  `p_dev_eui` (16 lowercase hex characters), `p_label`, `p_location`,
  `p_decoder` (`ltc2` | `lht65n`), `p_probe_type`, `p_calibration_ref`,
  `p_calibration_due`, `p_channel1_label`, `p_channel2_label`,
  `p_threshold1_min`, `p_threshold1_max`, `p_threshold2_min`,
  `p_threshold2_max`. Labels and limits are per channel, so two probes on one
  LTC2 can have different names and different critical limits. The RPC is
  manager-only and upserts on DevEUI.
- Export: `POST {URL}/rest/v1/rpc/begin_temp_export` with `p_from`, `p_to`,
  `p_device_eui`; it creates an audit row and returns
  `{ export_id, generated_at, actor, from_time, to_time, device_filter, rows }`
  (max 50 000 rows). Each row carries `channel_label` so the two probes stay
  distinguishable. The PWA builds the CSV (metadata header + per-reading
  rows), computes SHA-256, downloads it, and calls
  `POST {URL}/rest/v1/rpc/finalize_temp_export` with `p_export_id`, `p_sha256`,
  `p_row_count`.
- Write path: network server → `supabase/functions/ingest-temp` webhook with
  header `x-ingest-secret`. The function decodes the raw base64 frame and
  inserts with `Prefer: resolution=ignore-duplicates`. Unregistered DevEUIs
  are rejected with a 404 and an audit entry. Duplicate `(device_eui, channel,
  f_cnt)` frames are ignored by the unique index.
- Reading fields: `time` (device timestamp when sane, otherwise receipt time),
  `device_time`, `received_at`, `device_eui`, `channel`, `temperature_c`,
  `humidity_pct`, `battery_v`, `f_port`, `f_cnt`, `frame_key`
  (ChirpStack `deduplicationId` or TTN `f_cnt`), `source`
  (`live` | `datalog_backfill`), `quality_flags`. Flags: `LOW_BATTERY`,
  `CLOCK_DRIFT`, `POLL_REPLY`, `RESISTANCE_MODE`, `PROBE_DISCONNECTED`.
  Probe-disconnected sentinel values are stored as `NULL` + flag, never as a
  temperature.
- Interpretive links: the HACCP Operational items `op_cooler`,
  `op_temperature_monitoring` and `op_post_processing_temp`, and Pre-Op item
  `preop_thermometer_calibration`, are the checklist side of the same records.

## Per-cut-sheet production checklist

A running checklist shown as a right-side rail on each cut sheet's detail view
and summarized as a progress bar on the submissions list.

- One row per cut sheet: `cutsheet_progress`, keyed by `submission_id`.
- `answers` is JSONB with exactly nine keys: `whole_birds`, `half_birds`,
  `spatch_birds`, `quarter_cut_birds`, `full_cut_birds`, `deboning_services`,
  `ground_product`, `organs`, `bone_parts`. Each
  value is `''` (not started), `'WIP'`, or `'DONE'`. There is no separate
  checkbox — the dropdown is the single source of truth. The progress bar
  counts `DONE` as complete and `WIP` as half complete.
- Voiding: a section backed by a bird count (`b_cut_whole`/`t_whole_turkeys`,
  `b_cut_half`, `b_cut_spatch`, `b_cut_quarter`, `b_cut_full`/`t_full_cut`, and
  the deboning-service counts) is voided automatically when all of those counts
  are `0`. Ground product (`b_ground_plain_pct`/`t_ground_plain_pct`) is voided
  when the allocation is `0%`. Voided rows are disabled, stored as blank, and
  excluded from the progress denominator. Organs and bone parts are never
  voided.
- Sign-off fields: `initials`, `updated_by` and `updated_at` are stamped by the
  server on every save; `status` is `open` or `submitted`, with `submitted_at`
  set at week-end finalization. `cutsheet_progress_audit` is append-only and
  records `saved`, `finalized` and `reopened` events.
- Write path: `POST {URL}/rest/v1/rpc/save_cutsheet_progress` with
  `{"p_submission_id": "<uuid>", "p_answers": {...}, "p_initials": "AB"}`.
  Any signed-in plant account may save. Week-end sign-off is
  `POST {URL}/rest/v1/rpc/finalize_cutsheet_progress` with
  `{"p_submission_id": "<uuid>", "p_initials": "AB"}` — manager only. A manager
  may `POST {URL}/rest/v1/rpc/reopen_cutsheet_progress` with
  `{"p_submission_id": "<uuid>"}` to permit corrections.
- Reads: `GET {URL}/rest/v1/cutsheet_progress?select=*` with the staff/manager
  bearer token. Anon has no access at all; the browser has no INSERT,
  UPDATE or DELETE grant on either table.
- Export: rows are included in the daily encrypted Supabase backup, and a
  weekly HTML log is written to
  `/media/veracrypt1/CPS Production Checklists/YYYY-Www/checklist-YYYY-Www.html`.

## Weigh station / lightweight ERP contract

The staff dashboard is being extended into a lightweight traceability and
inventory platform. The scale and printer are attached to a local station
agent; Supabase remains the single system of record.

- Tables: `customers`, `products` (SKU master with target net weight, tolerance,
  tare, ingredients and an approved label template), `label_templates`
  (versioned ZPL text with an approval gate), `label_assets` (logo `^GF`
  snippets), `lots`, `production_runs`, `stations` (NTEP certificate and
  verification date), `weigh_events` (append-only), `stock_ledger`
  (append-only), `erp_audit` (append-only), and the `weigh_trace` view.
- `lots` and `production_runs` carry `cut_sheet_id` so a finished package can be
  traced back to the original cut sheet, HACCP logs and temperature records for
  the same date/process.
- Station accounts authenticate with Supabase Auth. They may read master data
  and their own station row, but cannot write any table directly. Managers may
  edit products/templates/logos; anon has no access.
- Read path: `GET /rest/v1/products?...`, `label_assets` and `stations`, using
  the station bearer token. Master data is cached locally so the station keeps
  printing if Supabase is unavailable.
- Print path is local: the agent waits for a settled stable weight, renders the
  approved ZPL template, injects the net weight and sends the label to the
  printer on raw TCP port 9100. It refuses to print when the weight is outside
  the SKU tolerance, when the template is unapproved, or when no settled weight
  exists.
- Write path: `POST /functions/v1/weigh-event` with the station bearer token.
  The function verifies the session and calls `record_weigh_event` with the
  service-role key. That RPC is the only way to create a weigh event; it also
  writes the matching `production` row to `stock_ledger`. `event_id` is a
  client-generated UUID v4 and makes retries idempotent.

Weigh-event payload sent by the agent:

| Field | Type | Meaning |
|---|---|---|
| `event_id` | UUID v4 | Idempotency key; a retry returns the original event |
| `station_code` | string | Must match an active station whose `auth_user_id` is the caller |
| `product_sku` | string | Must match an active SKU |
| `run_code`, `lot_code` | string | Optional production run and lot identities |
| `operator_initials` | string | 1-20 characters |
| `gross_g`, `tare_g`, `net_g` | number | Grams; `net_g` must equal gross minus tare within 1 g |
| `stable` | boolean | Must be true; server rejects unstable weights |
| `label_template_version` | integer | Must match the active approved template version |
| `printed_barcode` | string | Barcode actually printed on the label |
| `print_status` | `printed` / `failed` / `pending` | Print outcome |
| `weighed_at` | ISO timestamp | When the weight settled |

Server-side validation: active station + matching auth user, active product,
approved template with a matching version, stable weight, net-weight agreement,
tolerance check, and a sane weigh time. An out-of-tolerance attempt is written
to `erp_audit` and returned as a rejection (not an exception) so the evidence
survives.

ZPL template placeholders (all dynamic text is `^FH`-escaped): `{{LOGO}}`,
`{{PRODUCT_NAME}}`, `{{CUSTOMER_NAME}}`, `{{NET_WEIGHT_DISPLAY}}`, `{{LOT_CODE}}`,
`{{RUN_CODE}}`, `{{PRODUCTION_DATE}}`, `{{PRINTED_BARCODE}}`,
`{{ESTABLISHMENT_NO}}`. Case templates additionally use `{{UNIT_COUNT}}` and
`{{TOTAL_NET_WEIGHT_DISPLAY}}`.

Local agent API (same machine as the scale/printer):

- `GET /api/status` — current settled weight, stable flag, online state,
  pending event and pending case-label counts
- `GET /api/products` — cached SKUs with target weight and tolerance
- `POST /api/print` — a JSON body with `sku`, optional `lot_code`, `run_code`
  and `operator_initials`; prints the retail label, logs the weigh event, and
  prints the case label when `units_per_case` units are reached
- `POST /api/print-case` — same body; prints the current case label early for a
  partial case and resets that case's counter. Rejected with 422 when no units
  have been weighed for that SKU/lot/run.
- `POST /api/select-customer` — body with `customer` (name or producer code) and
  `production_date` (`YYYY-MM-DD`). Sets the active production customer, derives
  the lot code `YYDDD-<code>` exactly like the dashboard, registers the lot, and
  switches the label logo to that customer's asset. Printing is blocked until a
  customer is selected; switching customer starts a new lot for the same date.

Offline events and case labels are queued in SQLite by the agent and retried
every 10 seconds; printing never blocks on the network. See `station/README.md`
for hardware and deployment steps.

### Case labels

Every unit prints a **retail** label from the SKU's approved
`label_template_id`. Every finished case prints one **case** label from a
single shared, approved template (`label_templates.kind = 'case'`, newest
approved version). The station counts units and sums net weight per
`sku | lot_code | run_code` in a local SQLite table; at `units_per_case` it
prints and resets, and `POST /api/print-case` allows an early partial-case
print. Case label records go to the append-only `case_labels` table with unit
count, total net weight, lot/run, barcode and timestamp. Stations may insert
their own rows; only CPS staff may read them; nobody may update or delete them
(the append-only trigger). Added by
`supabase/migrations/20261225000000_add_case_labels.sql`.

Products with `is_internal = true` use the shared approved `internal` template
instead of a customer-facing retail label. It omits customer name and logo and
is marked "INTERNAL - NOT FOR CUSTOMER". The flag is managed in the Labels tab
and does not change weigh-event or case-label logging. Added by
`supabase/migrations/20261226000000_add_internal_labels.sql`.

### Production customer and lot selection

Customers are master data in the Labels tab: a name, a producer code and a
`^GF` logo asset. Current codes: Maranatha Farms `101`, Pamplin Poultry `100`,
Chicory Hill Farm `103`, Snyder Family Farm `104`. The station holds an active
customer plus an operator-entered production date; it derives the lot code as
`YYDDD-<code>` (same rule as `julianLot()` in the staff dashboard) and calls
`ensure_station_lot()` so a matching `lots` row exists. Every subsequent unit
and case label uses that lot automatically, with the customer name in
`{{CUSTOMER_NAME}}` and the customer's graphic in `{{LOGO}}`. Switching customer
changes the producer-code suffix while keeping the same date, so all SKUs
packed under one lot trace together. `weigh_trace` reports the lot's customer,
not a product-level one. Added by
`supabase/migrations/20261227000000_production_customer_selection.sql`.

### Target weights and normal variation

Tolerances are symmetric around `target_net_g`, and the schema requires
`tolerance_g <= target_net_g`. Current values:

- **1 lb products** (454 g target): actual weights typically **0.7–1.8 lb**.
  Tolerance is 362.87 g (0.8 lb), which accepts up to 1.8 lb; the lower bound is
  correspondingly wider than 0.7 lb.
- **`92` WHOLE BIRD**: target **4.0 lb** (1814.37 g), typically **2.5–6 lb**.
  Tolerance 907.18 g (2 lb), accepting up to 6 lb.
- **`308` WHOLE TURKEY**: target **12 lb** (5443.11 g), typically **10–25 lb**.
  Tolerance is capped at the target (5443.11 g = 12 lb), so the station accepts
  up to about **24 lb**. Weights above 24 lb require relaxing the
  `tolerance_g <= target_net_g` constraint.

The station re-pulls product master data every ~10 seconds, so target/tolerance
edits in the Labels tab reach it without a restart.

### Staff dashboard tabs

Two staff tabs consume this data (manager login required for all writes):

- **Labels** — lists SKUs and edits product master data (name, group, species,
  target/tolerance/tare, units per case, ingredients, assigned template, active
  flag). Products are customer-free; the customer belongs to the production
  run (see below). SKUs are classified into **product groups** (see below);
  the tab also adds, renames and deletes groups and manages customers with
  their producer codes and logos. ZPL templates are
  versioned and typed (`retail` per unit, `case` per finished case, `internal`
  for non-customer SKUs): saving
  creates a new unapproved version and approval marks exactly one version
  approved per template name. Logos are
  stored as `^GF` snippets; the tab converts a PNG to a monochrome `^GF` graphic
  in the browser. Stations re-pull master data about every 10 seconds, so edits
  reach them without a restart.
- **Production & Trace** — reads `weigh_trace` with date/SKU/lot filters. Shows
  units, cases (units ÷ the SKU's `units_per_case`), total net weight and lot
  code count, then a grouped table by date + SKU + lot and a detail table of
  weigh events. CSV export is built client-side; a hashed server-side export
  audit is a future enhancement.

The `units_per_case` field is added by
`supabase/migrations/20261223000000_add_erp_ui_fields.sql`.

### Product groups

`product_groups` (`id`, unique `name`, `created_at`) is the SKU classification
list shown in the Labels tab. It mirrors the "Product Master → Groups" list in
VistaTrac and is seeded with `CUTS`, `GROUND`, `MISC`, `ORGANS`, `PET TREATS`,
`STOCK PARTS`, `TURKEY` and `WHOLE`. `products.group_id` references
`product_groups(id)` with `on delete set null`: deleting a group unassigns its
products, it never deletes them. The SKU form has a Group selector and the SKU
table shows the assigned group. Reads use the same master-data policy as the
other ERP tables (`can_read_cps()` or `is_cps_station()`); all group writes
require `is_cps_manager()`. Added by
`supabase/migrations/20261224000000_create_product_groups.sql`.
