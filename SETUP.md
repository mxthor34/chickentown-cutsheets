# Setup checklist

## 1. Push the repo

```bash
cd /home/ham-been/chickentown-cutsheets
git remote add origin https://github.com/<account>/chickentown-cutsheets.git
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
- Client form: `https://<account>.github.io/chickentown-cutsheets/cut-sheet/`
- Staff dashboard: `https://<account>.github.io/chickentown-cutsheets/staff/`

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

## Security notes

- The anon key is public by design; RLS is the access boundary.
- Client submissions cannot read other farms' data (no SELECT policy for anon).
- Custom labels are toggled by the client but must be physically supplied by
  the farm; CPS bills per bag on the backend.
