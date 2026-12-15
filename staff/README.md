# Chickentown cut-sheet staff dashboard

A static, no-build-step dashboard for plant staff. It reads Supabase directly at
runtime — there is no local generation step and no bridge service. It renders
cut sheets (with extra emphasis on **BIRD FLOW**) and lets a manager approve or
reject client edit requests.

Everything lives in this folder: `index.html`, `styles.css`, `app.js`, `sw.js`,
`manifest.webmanifest`, `config.example.js`, and this README.

## 1. Configure

Copy `config.example.js` to `config.js` in this same folder and fill in the two
values:

```js
window.RBF_CUTSHEET_CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-PUBLIC-ANON-KEY'
};
```

`index.html` loads `config.example.js` first and `config.js` second, so the real
config overrides the placeholder. If `config.js` is absent or still empty, the
sign-in screen shows a clear warning instead of failing silently.

The anon key is **public by design**: it identifies the Supabase project, not a
user. It is not a secret and it is safe to commit `config.js` to a public repo.
Data access is controlled by Supabase **Row Level Security (RLS)** and the two
server-side RPCs — not by hiding the key.

`config.js` is intentionally not committed in this scaffold. Create it at deploy
time (or inject it in your deploy workflow) before publishing.

## 2. Host on GitHub Pages

1. Commit the whole `staff/` folder with your filled-in `config.js`.
2. In the repository, go to **Settings → Pages**, choose **Deploy from a
   branch**, select `main` and the `/root` folder (or `/docs` if you move this
   folder there).
3. Save. Pages will serve the dashboard at
   `https://<owner>.github.io/<repo>/staff/` (with `/docs`, at the site root).
4. Open that URL on each plant machine. All paths are relative, so either layout
   works. Optionally "Add to home screen" — the manifest and service worker give
   it a standalone PWA shell.

The service worker caches only the static shell (`index.html`, CSS, JS, manifest)
with a network-first strategy. Supabase requests bypass it completely, so staff
always see current data. Deploying a changed shell requires bumping
`CACHE_VERSION` in `sw.js`.

## 3. Manager login

The sign-in screen is a **Supabase Auth account** (email + password), the same
kind of account a manager creates in **Authentication → Users** in the Supabase
dashboard (or via the Auth sign-up/invite flow). There is no separate hardcoded
password in this app — the "manager code" is that account's password.

- Sign-in: `POST {SUPABASE_URL}/auth/v1/token?grant_type=password` with
  `{"email": "...", "password": "..."}` and the anon `apikey` header.
- The returned `access_token` is stored in **sessionStorage only** (never
  localStorage or a cookie) and is cleared on sign-out or when the browser
  session ends.
- Every data call sends `Authorization: Bearer <access_token>` in addition to
  the anon `apikey` header. A 401 response signs the user out automatically.

## 4. Data access and writes

Reads (with the manager's Bearer token):

- `GET /rest/v1/cutsheet_submissions?select=*&order=answers->>slaughter_date.desc`
  (falls back to a generated `slaughter_date` column ordering if that JSON path
  is not allowed, and always sorts client-side as well)
- `GET /rest/v1/cutsheet_edit_requests?select=*&status=eq.pending`

The only writes staff can make are the approval RPCs from `CONTRACT.md`:

- `POST /rest/v1/rpc/approve_cutsheet_edit` with `{"p_request_id": "<uuid>"}`
- `POST /rest/v1/rpc/reject_cutsheet_edit` with `{"p_request_id": "<uuid>", "p_reason": "..."}`

No submission data is ever written directly from this dashboard. RLS must allow
the manager role to read submissions and edit requests; the RPCs should be
`security definer` so the write is controlled there. Missing/unknown answer keys
are treated as `0`, `false`, or `'bulk'` per `CONTRACT.md`.

## 5. Using the dashboard

- **Submissions** defaults to the current week (Monday–Sunday). Change the date
  mode, species, and farm search as needed.
- **Farm picker:** a dropdown and a chip row are built from the distinct
  `farm_name` values in the loaded submissions. Multiple farms in one week are
  all listed; choose one (or **All farms**) and the "Viewing:" bar always shows
  the active farm. The farm picker combines with the date/species/search filters.
- Open any cut sheet to see the detail view — including the BIRD FLOW totals and
  mismatch flag, expected pack counts, deboning services, organs, bone parts,
  and notes — for that farm's submission.
- **Pending edits** shows each request's original vs proposed answers
  field-by-field with changed fields highlighted. Approve, or reject with a
  reason; both actions refresh the list. Edit approval always targets the
  submission identified by the request's `submission_id`, so it works for
  whichever farm's cut sheet was opened.

## 6. Temperature tab

The **Temperature** tab reads `temp_readings` through the same manager token and
`apiFetch` helper as the other views. If the temperature tables have not been
migrated yet, the tab simply shows an empty state — no error toasts on sign-in. It renders a dependency-free SVG line
chart (gaps are left as gaps, threshold bands come from the registered probe),
a readings table, and a range filter. All three are usable while offline: the
service worker caches the shell, and Supabase requests stay network-only.

Use **Register a Dragino probe** to add a device by DevEUI before any hardware
has been purchased. Give each channel its own **label** (e.g. "Cooler air" and "Product internal")
and its own lower/upper limits — two probes on one LTC2 then have distinct
names, distinct shaded bands, and separate excursion counts. Labels are also
written into the CSV export. Readings arrive
only from the `ingest-temp` Edge Function;
the browser has no write access to those tables. **Export CSV** calls the
`begin_temp_export` RPC, computes a SHA-256 in the browser, downloads the file
and records the export in `temp_export_audit`.

See `supabase/functions/ingest-temp/README.md` for the webhook configuration
and a test payload.

## 7. Production checklist

Every cut sheet has its own running checklist in a sticky panel to the right of
the detail view. It has one dropdown per cut-sheet section (whole birds, half
birds, spatch birds, quarter cut birds, full cut birds, deboning services,
ground product, organs, bone parts): blank
means not started, `WIP` means in progress, `DONE` means complete. Enter your
initials and click **Save progress** at any point during the week — every save
is timestamped and audited. The submissions list shows each farm's progress bar
and the initials/time of the last update.

Sections with no birds indicated on the cut instructions are voided
automatically: the row is disabled and marked `VOID · 0 birds`, saved as blank,
and left out of the progress percentage. This applies to whole, half, spatch,
quarter cut and full cut birds, and to deboning services when all deboning
counts are zero. Ground product is voided when the client allocated 0% to
ground. Organs and bone parts stay active.

The manager clicks **Finalize week** at the end of the week to lock the log;
**Reopen week** unlocks it for corrections. Both actions are manager-only on
the server. Signed-in staff accounts can read and save progress, but cannot
finalize.

The browser never writes directly to the encrypted volume. Completed rows are
included in the daily Supabase backup, and a weekly HTML log is rendered to
`/media/veracrypt1/CPS Production Checklists/YYYY-Www/` by
`scripts/export_cutsheet_checklists.py` in the dashboard repo. See
`CONTRACT.md` for the RPC payloads and field names.

## 8. Editing a submitted cut sheet

The **Edit cut sheet** card at the bottom of the detail view lets a manager
correct any client answer even after approval — status is preserved. Expand
"Edit client answers", change the fields, then enter a reason and your initials
and click **Save edit**. The RPC validates the full submission the same way a
client submission is validated, and the append-only `cutsheet_audit` records the
before/after row with your reason and initials. Clients cannot make this call;
only the manager account can.

## Assumptions

- `cutsheet_submissions` has a JSONB `answers` column plus an id (`id` or
  `submission_id`); `cutsheet_edit_requests` has `submission_id`,
  `proposed_answers`, `notes`, `status`, and an id (`id` or `request_id`). The
  code accepts either id naming convention.
- "Current week" means Monday–Sunday in the plant machine's local time, compared
  against the `slaughter_date` string (`YYYY-MM-DD`).
- Status is displayed from a top-level `status` column when present, otherwise
  from `answers.status`, otherwise as "Submitted".
- The service worker is optional: the app still works fully online without it
  (e.g. when opened via `file://`).
