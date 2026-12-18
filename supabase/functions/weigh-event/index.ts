/*
 * Weigh-station -> Supabase write bridge
 * --------------------------------------
 * The local station agent prints the label itself (it must work offline), then
 * calls this function to record the weigh event. The function verifies the
 * station's Supabase JWT, hands the payload to public.record_weigh_event() with
 * the service-role key, and is the only path that can create weigh events.
 *
 * Deploy with JWT verification ENABLED (the default):
 *   supabase functions deploy weigh-event
 *
 * Environment:
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (injected by Supabase)
 *   SUPABASE_ANON_KEY                        (set with `supabase secrets set`)
 *
 * The browser never sees the service-role key.
 */

type Payload = {
  event_id: string;
  station_code: string;
  product_sku: string;
  run_code: string;
  lot_code: string;
  operator_initials: string;
  gross_g: number;
  tare_g: number;
  net_g: number;
  stable: boolean;
  label_template_version: number;
  printed_barcode: string;
  print_status: string;
  weighed_at: string;
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, content-type'
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json' }
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validate(input: any): { payload?: Payload; error?: string } {
  if (!input || typeof input !== 'object') return { error: 'Body must be a JSON object' };

  const p: Payload = {
    event_id: String(input.event_id || ''),
    station_code: String(input.station_code || ''),
    product_sku: String(input.product_sku || ''),
    run_code: String(input.run_code || ''),
    lot_code: String(input.lot_code || ''),
    operator_initials: String(input.operator_initials || ''),
    gross_g: Number(input.gross_g),
    tare_g: Number(input.tare_g),
    net_g: Number(input.net_g),
    stable: input.stable === true,
    label_template_version: Number(input.label_template_version),
    printed_barcode: String(input.printed_barcode || ''),
    print_status: String(input.print_status || 'printed'),
    weighed_at: String(input.weighed_at || '')
  };

  if (!UUID_RE.test(p.event_id)) return { error: 'event_id must be a UUID v4' };
  if (!p.station_code || p.station_code.length > 64) return { error: 'station_code is invalid' };
  if (!p.product_sku || p.product_sku.length > 64) return { error: 'product_sku is invalid' };
  if (p.operator_initials.length > 20) return { error: 'operator_initials is too long' };
  if (p.run_code.length > 64 || p.lot_code.length > 64) return { error: 'run/lot code is too long' };
  if (p.printed_barcode.length > 128) return { error: 'printed_barcode is too long' };

  for (const key of ['gross_g', 'tare_g', 'net_g'] as const) {
    if (!Number.isFinite(p[key]) || p[key] < 0) return { error: `${key} must be a non-negative number` };
  }
  if (Math.abs((p.gross_g - p.tare_g) - p.net_g) > 1) {
    return { error: 'NET_WEIGHT_MISMATCH', code: 'NET_WEIGHT_MISMATCH' } as any;
  }
  if (!p.stable) return { error: 'WEIGHT_NOT_STABLE', code: 'WEIGHT_NOT_STABLE' } as any;
  if (!Number.isInteger(p.label_template_version) || p.label_template_version < 1) {
    return { error: 'label_template_version is invalid' };
  }
  if (!['printed', 'failed', 'pending'].includes(p.print_status)) {
    return { error: 'INVALID_PRINT_STATUS', code: 'INVALID_PRINT_STATUS' } as any;
  }
  if (!p.weighed_at || !Number.isFinite(Date.parse(p.weighed_at))) {
    return { error: 'weighed_at must be an ISO timestamp' };
  }
  return { payload: p };
}

async function stationUserId(
  supabaseUrl: string,
  anonKey: string,
  token: string
): Promise<string | null> {
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const user = await res.json();
  return typeof user?.id === 'string' ? user.id : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!supabaseUrl || !serviceKey || !anonKey) {
    return json({ error: 'Server configuration is incomplete' }, 500);
  }

  // With JWT verification enabled, Supabase rejects invalid tokens before the
  // function runs. Calling /auth/v1/user gives us the verified station user id.
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return json({ error: 'Missing bearer token' }, 401);
  const userId = await stationUserId(supabaseUrl, anonKey, token);
  if (!userId) return json({ error: 'Invalid or expired session' }, 401);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Request body is not valid JSON' }, 400);
  }

  const checked = validate(body);
  if (!checked.payload) {
    const err = checked as any;
    return json({ error: checked.error, code: err.code || 'INVALID_PAYLOAD' }, 400);
  }
  const p = checked.payload;

  const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/record_weigh_event`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      p_event_id: p.event_id,
      p_station_user_id: userId,
      p_station_code: p.station_code,
      p_product_sku: p.product_sku,
      p_run_code: p.run_code,
      p_lot_code: p.lot_code,
      p_operator_initials: p.operator_initials,
      p_gross_g: p.gross_g,
      p_tare_g: p.tare_g,
      p_net_g: p.net_g,
      p_stable: p.stable,
      p_label_template_version: p.label_template_version,
      p_printed_barcode: p.printed_barcode,
      p_print_status: p.print_status,
      p_weighed_at: p.weighed_at
    })
  });

  const text = await rpcRes.text();
  if (!rpcRes.ok) {
    let message = text;
    let code = 'WRITE_FAILED';
    try {
      const parsed = JSON.parse(text);
      message = parsed.message || parsed.error || text;
      code = typeof message === 'string' && /^[A-Z_]{4,}$/.test(message) ? message : 'WRITE_FAILED';
    } catch { /* keep the raw body */ }

    const status = code === 'STATION_NOT_AUTHORIZED' ? 403
      : code === 'PRODUCT_NOT_FOUND_OR_INACTIVE' || code === 'RUN_NOT_FOUND' || code === 'LOT_NOT_FOUND' ? 404
      : code === 'LABEL_TEMPLATE_NOT_APPROVED' || code === 'LABEL_TEMPLATE_VERSION_MISMATCH'
        || code === 'WEIGHT_OUT_OF_TOLERANCE' || code === 'WEIGHT_NOT_STABLE'
        || code === 'NET_WEIGHT_MISMATCH' ? 422
      : 502;
    return json({ error: message, code }, status);
  }

  let result: any;
  try { result = JSON.parse(text); } catch { result = {}; }
  // The RPC returns a rejection result (rather than raising) for an
  // out-of-tolerance weight so its audit row is not rolled back.
  if (result && result.ok === false) {
    return json({ ok: false, error: result.code, ...result }, 422);
  }
  return json({ ok: true, result });
});
