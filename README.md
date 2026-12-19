# Chickentown ERP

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

NTEP scale → local station agent (station/) → Zebra printer (ZPL)
   → Supabase Edge Function (weigh-event) → weigh_events + stock_ledger
   → Staff dashboard ERP tabs (products, labels, lots, inventory, traceability)
```

There is no local bridge for the client form and no CSV archive. Supabase is
the data store; git is the version control/backup. The weigh station is the one
local component: a Python agent sitting next to the scale and printer.

- `web/` — client cut-sheet PWA (broiler/turkey switch, multi-select options)
- `staff/` — staff dashboard (bird-flow view, farm/date/species filters,
  pending-edit approvals behind a manager login)
- `supabase/migrations/` — tables, RLS policies, audit triggers, approve/reject and temperature RPCs, plus the ERP core migration
- `supabase/functions/ingest-temp/` — webhook decoder that appends Dragino readings
- `supabase/functions/weigh-event/` — verifies the station session and records weigh events through a service-role RPC
- `station/` — local scale/printer agent, ZPL renderer and offline queue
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
- The weigh station prints one retail label per unit and one case label per
  finished case (auto at `units_per_case`, or manual for a partial case). Case
  labels are logged append-only in `case_labels`.
- Staff select the active customer and production date at the station. Labels
  auto-populate the `YYDDD-<producer code>` lot and that customer's logo, so
  everything packed under one lot traces to the same customer.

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
- [x] Dragino hardware purchased, webhook connected, and end-to-end uplink verified
- [x] ERP core migration, weigh-event function and station agent drafted
- [x] Staff Labels tab (SKUs, versioned ZPL templates, PNG → logo conversion)
- [x] Product groups in the Labels tab (VistaTrac-style SKU classification)
- [x] Retail + case labels (shared case template, auto at case pack, manual partial)
- [x] Internal labels for non-customer SKUs (shared internal template, product flag)
- [x] Station customer selection with auto lot code and customer-specific logos
- [x] Staff Production & Trace tab (units, cases, weight, dates, lot codes, CSV)
- [x] Hardware-free station selftest (mock Supabase + mock printer) passing
- [x] Seed data for starting SKUs, logo and label template prepared
- [x] ERP migrations applied, seed data loaded, station Auth account created, weigh-event function deployed
- [ ] Industrial scale and Zebra printer sourced; station simulator validated

See `CONTRACT.md` for exact field names and REST endpoints, and `SETUP.md`
for deployment steps.
