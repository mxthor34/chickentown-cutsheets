# Chickentown cut-sheet contract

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

## Bird flow the staff view must make obvious

**Broiler primary buckets** (sum should be compared with `approx_birds`):

`whole + half + spatch + quarter + full` (ground and sausage are now percentages, not bird counts)

Deboned thighs/drumsticks counts are *services* applied to birds and may
overlap the primary buckets — show them separately and label them as services,
not as additional birds.

Expected parts per bird:
- Quarter cut: 2 leg-quarter packs, 2 split-breast packs, 1 whole-wings (6 pk), bulk back boxes (30 lb)
- Full cut: 1 lb boneless breasts, 1 lb tenders, 4-pk bone-in thighs, 4-pk drumsticks, 12-pk split wings / 6-pk whole wings, bulk back boxes (30 lb)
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
  option and no corrective-action field. The Operational log is grouped into a
  General table and four Specific sections from PRPs.odt: Slaughter — CCP1B,
  Debone / Further Processing / Ground Production, Bone Broth Production —
  CCP4B, and Pet Treat Production [VDACS]. The CCP1B log is a multi-row table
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
