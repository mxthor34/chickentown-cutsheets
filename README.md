# Chickentown Cut Sheets

Client-facing cut-sheet form and staff dashboard for Chickentown Poultry Services.
Completely separate from the RBF production pipeline and the existing CPS
financial dashboard.

## Architecture

```
Client phone (shared PWA link, self-entered farm name/phone)
   → Supabase: cutsheet_submissions + cutsheet_edit_requests + cutsheet_audit
   → Staff dashboard (GitHub Pages, reads Supabase directly)

Dragino LoRaWAN probe → gateway → ChirpStack / TTN webhook
   → Supabase Edge Function (ingest-temp) → temp_readings + audit tables
   → Staff dashboard Temperature tab (same manager login)
```

There is no local bridge and no CSV archive. Supabase is the data store; git is
the version control/backup.

- `web/` — client cut-sheet PWA (broiler/turkey switch, multi-select options)
- `staff/` — staff dashboard (bird-flow view, farm/date/species filters,
  pending-edit approvals behind a manager login)
- `supabase/migrations/` — tables, RLS policies, audit triggers, approve/reject and temperature RPCs
- `supabase/functions/ingest-temp/` — webhook decoder that appends Dragino readings
- `tests/` — contract and logic checks
- `.github/workflows/deploy-pages.yml` — stages and deploys only the two apps (never SQL, tests or docs)

Both apps are served from the same GitHub Pages site:
`/cut-sheet/` for clients, `/staff/` for staff.

## Behavior

- One cut sheet per farm + slaughter date + species.
- Clients may submit an edit request, but it does not change the original;
  a manager approves or rejects it in the staff dashboard.
- Every submission and decision is logged server-side in `cutsheet_audit`.
- Clients cannot read any cut sheets (RLS insert-only). Staff read access and
  approve/reject rights require a Supabase Auth manager account.

## Status

- [x] Repo scaffold and shared field contract
- [x] Supabase schema + RLS + audit/approval RPCs
- [x] Client PWA
- [x] Staff dashboard (bird flow, per-farm toggle, edit approvals)
- [x] Tests
- [ ] Supabase migration applied + manager account created
- [x] GitHub Pages deployed
- [x] Dedicated Supabase project (separate from RBF)
- [x] Pilot: submit, staff view, multi-farm toggle, and edit approval verified
- [x] Temperature tab scaffold, schema/RPCs and ingest webhook (probes can be registered before purchase)
- [x] Per-cut-sheet production checklist (right rail, list progress, encrypted weekly export)
- [ ] Dragino hardware purchased, webhook connected, and end-to-end uplink verified

See `CONTRACT.md` for exact field names and REST endpoints, and `SETUP.md`
for deployment steps.
