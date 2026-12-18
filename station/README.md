# Weigh station agent

Local bridge between an NTEP-certified industrial scale and an Ethernet Zebra
label printer. It prints the label locally (so a network outage cannot stop the
line), then records the weigh event in Supabase through the `weigh-event` Edge
Function. No service-role key lives on this machine.

## Layout

| File | Purpose |
|---|---|
| `agent.py` | Main loop, local operator API, print + log orchestration |
| `config.example.json` | Copy to `config.json`; fill in Supabase and hardware settings |
| `scale.py` | Serial indicator adapter (`ST,+0001234` stable / `US,+0001231` unstable) |
| `settle.py` | "Weight has settled" detection over a short, consistent window |
| `zpl.py` | Placeholder rendering, `^FH` field escaping, optional PNG → `^GF` logo converter |
| `printer.py` | Raw TCP port 9100 print |
| `supabase_client.py` | Stdlib REST/Auth client |
| `offline.py` | SQLite queue for events pending sync + cached product data |
| `templates/example.zpl` | Sample label with net-weight, lot, barcode and logo fields |

## Setup

1. Apply `supabase/migrations/20261222000000_create_erp_core.sql`.
2. In Supabase Auth, create a dedicated user for this station (e.g.
   `scale01@example.com`) and put its password in `config.json`.
3. In the `stations` table, insert or update a row with `code` matching
   `station_code` and set `auth_user_id` to that user's UUID. The Edge Function
   rejects events from any other account/station pairing.
4. Add at least one approved `label_templates` row, set it as a product's
   `label_template_id`, and create a `label_assets` row named `DEFAULT`
   containing the logo's `^GF` snippet (generate one with
   `python3 -c "from zpl import png_to_zpl_graphic; print(png_to_zpl_graphic('logo.png'))"`).
5. Set the function secrets and deploy with JWT verification **on**:

   ```bash
   supabase secrets set SUPABASE_ANON_KEY="<anon key>"
   supabase functions deploy weigh-event
   ```

6. Configure the indicator's serial output and the printer's IP in
   `config.json`, then run:

   ```bash
   python3 -m pip install pyserial Pillow   # Pillow only needed to change logos
   python3 agent.py --config config.json
   ```

## Operator API

- `GET /api/status` — current weight, stable flag, online state, pending count
- `GET /api/products` — cached SKUs with target weight and tolerance
- `POST /api/print` — `{"sku":"...","lot_code":"...","run_code":"...","operator_initials":"AB"}`

The print path refuses to print when the weight is outside the SKU's tolerance,
when the template is unapproved, or when no settled weight is available. If the
Edge Function is unreachable, the label still prints and the event is queued in
`queue.sqlite3` and retried every 10 seconds.

## Simulator (no hardware)

Feed the reader with a text file of lines such as:

```
US,+0001230
ST,+0001234
ST,+0001234
ST,+0001235
ST,+0001234
```

```bash
python3 agent.py --config config.json --simulate samples.txt
```

A `config.json` with the live CPS URL, anon key, the `SCALE-01` Auth account
and printer placeholder is already present locally (gitignored). Before the
plant PC goes live, replace `establishment_no` with the real USDA establishment
number, set the printer IP/host, and adapt the scale tokens to the indicator.

## Hardware-free validation

Run the full integration test with no scale, printer or Supabase account:

```bash
python3 selftest.py
```

It starts a mock Supabase (Auth, master-data REST, weigh-event function) and a
mock Zebra printer, runs the real agent against `samples.txt`, and verifies the
net weight on the label, the logged event, offline queueing and recovery sync.

## Compliance notes

- Use an NTEP-certified scale, keep its certificate number and verification
  date in the `stations` row, and re-verify on the state's schedule.
- Only managers should edit products or approve label templates. Each weigh
  event records the template version actually printed.
- The indicator protocol above is intentionally generic. Adapt `parse_line()`
  and the `stable_tokens` list to the indicator's manual before commissioning.
