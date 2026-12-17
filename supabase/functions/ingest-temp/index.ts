/*
 * Dragino -> Supabase temperature ingest webhook
 * ----------------------------------------------
 * Receives an HTTP uplink from ChirpStack or The Things Stack, decodes the
 * Dragino payload, and appends normalized rows to public.temp_readings.
 *
 * There are no third-party imports: Supabase Edge Functions provide Deno,
 * fetch and atob, and the service-role key is injected as an environment
 * variable. The browser never sees that key.
 *
 * Required secrets:
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (set automatically by Supabase)
 *   INGEST_SECRET                            (set with `supabase secrets set`)
 *
 * Every request must send header `x-ingest-secret: <INGEST_SECRET>`.
 */

type Frame = {
  devEui: string;
  fPort: number;
  // ChirpStack v4 omits fCnt and supplies a deduplicationId instead.
  fCnt: number | null;
  frameKey: string;
  bytes: number[];
  receivedAt: string;
  network: string;
};

type Reading = {
  time: string;
  device_eui: string;
  channel: number;
  temperature_c: number | null;
  humidity_pct: number | null;
  battery_v: number;
  f_port: number;
  f_cnt: number | null;
  frame_key: string;
  device_time: string;
  received_at: string;
  source: 'live' | 'datalog_backfill';
  quality_flags: string[];
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-ingest-secret'
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json' }
  });
}

function decodeBase64(input: string): number[] {
  const clean = String(input || '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '');
  if (!clean) return [];
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out: number[] = [];
  for (let i = 0; i < binary.length; i++) out.push(binary.charCodeAt(i));
  return out;
}

function normalize(body: any): Frame | null {
  let devEui = '';
  let fPort = 0;
  let fCnt: number | null = null;
  let frameKey = '';
  let b64 = '';
  let receivedAt = '';
  let network = 'unknown';

  // ChirpStack v3/v4 webhook ("Uplink" event). v4 omits fCnt; use the
  // deduplicationId that ChirpStack supplies for the same purpose.
  if (body && body.deviceInfo && typeof body.data === 'string') {
    devEui = body.deviceInfo.devEui || body.deviceInfo.dev_eui || '';
    fPort = Number(body.fPort ?? body.port ?? 0);
    if (body.fCnt != null || body.fcnt != null) fCnt = Number(body.fCnt ?? body.fcnt);
    b64 = body.data;
    receivedAt = body.time || body.receivedAt || new Date().toISOString();
    frameKey = body.deduplicationId
      ? `dedup:${body.deduplicationId}`
      : `cs:${receivedAt}:${devEui}:${fPort}:${b64}`;
    network = 'chirpstack';
  // The Things Stack v3 webhook / MQTT JSON.
  } else if (body && body.uplink_message && body.end_device_ids) {
    devEui = body.end_device_ids.dev_eui || '';
    fPort = Number(body.uplink_message.f_port ?? 0);
    if (body.uplink_message.f_cnt != null) fCnt = Number(body.uplink_message.f_cnt);
    b64 = body.uplink_message.frm_payload || '';
    receivedAt = body.uplink_message.received_at || body.received_at || new Date().toISOString();
    frameKey = fCnt != null
      ? `cnt:${fCnt}`
      : `ttn:${receivedAt}:${devEui}:${fPort}:${b64}`;
    network = 'ttn';
  } else {
    return null;
  }

  if (!/^[0-9a-fA-F]{16}$/.test(devEui)) return null;
  const bytes = decodeBase64(b64);
  if (!bytes.length) return null;
  const parsed = Date.parse(receivedAt);
  if (!isFinite(parsed)) receivedAt = new Date().toISOString();
  return {
    devEui: devEui.toLowerCase(), fPort, fCnt, frameKey,
    bytes, receivedAt, network
  };
}

function signed16(bytes: number[], i: number): number {
  const value = (bytes[i] << 8) | bytes[i + 1];
  return value > 0x7fff ? value - 65536 : value;
}

function unsigned32(bytes: number[], i: number): number {
  return ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
}

/*
 * PT100 resistance (ohms) -> degrees C, IEC 751 Callendar-Van Dusen with
 * R0 = 100 ohm. Used when the LTC2 is in EXT=3 (resistance) mode, so a
 * working temperature reading does not depend on reconfiguring the device.
 */
function pt100ToC(ohms: number): number | null {
  if (!isFinite(ohms) || ohms < 20 || ohms > 300) return null;
  const a = 3.9083e-3;
  const b = -5.775e-7;
  const c = -4.183e-12;
  const ratio = ohms / 100 - 1;
  if (ratio >= 0) {
    const disc = a * a + 4 * b * ratio;
    if (disc < 0) return null;
    return (-a + Math.sqrt(disc)) / (2 * b);
  }
  // Below 0 C the c term matters; solve iteratively.
  let t = ratio / a;
  for (let i = 0; i < 12; i++) {
    const f = a * t + b * t * t + c * (t - 100) * t * t * t - ratio;
    const d = a + 2 * b * t + c * (4 * t * t * t - 300 * t * t);
    if (!isFinite(d) || d === 0) return null;
    t -= f / d;
    if (!isFinite(t)) return null;
  }
  return t;
}

function baseReading(frame: Frame, batteryMv: number, deviceTimeIso: string | null): Reading {
  const batteryV = Number((batteryMv / 1000).toFixed(3));
  const flags: string[] = [];
  if (batteryV < 2.6) flags.push('LOW_BATTERY');
  let time = frame.receivedAt;
  if (deviceTimeIso) {
    const drift = Math.abs(Date.parse(deviceTimeIso) - Date.parse(frame.receivedAt));
    if (drift > 5 * 60 * 1000) flags.push('CLOCK_DRIFT');
    if (drift <= 24 * 3600 * 1000) time = deviceTimeIso;
  }
  return {
    time,
    device_eui: frame.devEui,
    channel: 0,
    temperature_c: null,
    humidity_pct: null,
    battery_v: batteryV,
    f_port: frame.fPort,
    f_cnt: frame.fCnt,
    frame_key: frame.frameKey,
    device_time: deviceTimeIso || frame.receivedAt,
    received_at: frame.receivedAt,
    source: 'live',
    quality_flags: flags
  };
}

/*
 * LTC2: BAT(2) | Status+EXT(1) | Channel1(2) | Channel2(2) | Unix time(4).
 * EXT 1 => 0.01 C, EXT 2 => 0.1 C, EXT 3 => resistance (no temperature).
 * FPort 3 carries datalog/poll replies; -327.67 means "no probe connected".
 */
function decodeLtc2(frame: Frame): { rows: Reading[]; error?: string } {
  if (frame.fPort !== 2 && frame.fPort !== 3) {
    return { rows: [], error: `Unsupported LTC2 fPort ${frame.fPort}` };
  }
  const rows: Reading[] = [];
  for (let i = 0; i + 11 <= frame.bytes.length; i += 11) {
    const batteryMv = ((frame.bytes[i] << 8) | frame.bytes[i + 1]) & 0x3fff;
    const ext = frame.bytes[i + 2] & 0x0f;
    const pollReply = ((frame.bytes[i + 2] & 0x40) >> 6) === 1;
    const deviceTime = new Date(unsigned32(frame.bytes, i + 7) * 1000).toISOString();
    const base = baseReading(frame, batteryMv, deviceTime);
    base.source = frame.fPort === 3 || pollReply ? 'datalog_backfill' : 'live';
    if (pollReply) base.quality_flags.push('POLL_REPLY');
    const scale = ext === 1 ? 100 : ext === 2 ? 10 : 0;

    for (let channel = 1; channel <= 2; channel++) {
      const reading: Reading = { ...base, channel, quality_flags: base.quality_flags.slice() };
      // Payload layout: BAT(2) | Status+EXT(1) | Ch1(2) | Ch2(2) | Unix(4).
      // Channel starts at byte 3, so Ch1 = i+3, Ch2 = i+5.
      const raw = signed16(frame.bytes, i + 1 + channel * 2);
      if (scale === 0) {
        // EXT=3 sends ohms (raw/100); convert to temperature so the reading
        // is still usable without having to reconfigure the sensor.
        const ohms = raw / 100;
        if (ohms <= -327) {
          reading.quality_flags.push('PROBE_DISCONNECTED');
        } else {
          const derived = pt100ToC(ohms);
          if (derived === null || derived < -200 || derived > 500) {
            reading.quality_flags.push('OUT_OF_RANGE');
          } else {
            reading.temperature_c = Number(derived.toFixed(2));
            reading.quality_flags.push('FROM_RESISTANCE');
          }
        }
      } else {
        const value = raw / scale;
        if (value <= -327) {
          // -327.67 is the device's "no probe connected" sentinel.
          reading.quality_flags.push('PROBE_DISCONNECTED');
        } else if (!isFinite(value) || value < -300 || value > 500) {
          // Never let one implausible value violate temp_reading_value and
          // fail the whole batch insert; keep the row but omit the reading.
          reading.quality_flags.push('OUT_OF_RANGE');
        } else {
          reading.temperature_c = Number(value.toFixed(2));
        }
      }
      rows.push(reading);
    }
  }
  return { rows };
}

/*
 * LHT65N/S: BAT(2) | internal temp(2, /100) | humidity(2, /10) |
 * Ext#(1) | Ext value(4, /100). Channel 0 is the built-in sensor, channel 1
 * is an E3 temperature probe. Normal uplinks use FPort 2.
 */
function decodeLht65n(frame: Frame): { rows: Reading[]; error?: string } {
  if (frame.fPort !== 2 || frame.bytes.length < 7) {
    return { rows: [], error: `Unsupported LHT65N fPort ${frame.fPort} / payload length` };
  }
  const batteryMv = ((frame.bytes[0] << 8) | frame.bytes[1]) & 0x3fff;
  const base = baseReading(frame, batteryMv, null);
  const internal = signed16(frame.bytes, 2) / 100;
  const humidity = ((frame.bytes[4] << 8) | frame.bytes[5]) / 10;
  const ext = frame.bytes[6] & 0x0f;

  const internalRow: Reading = {
    ...base,
    channel: 0,
    temperature_c: Number(internal.toFixed(2)),
    humidity_pct: Number(humidity.toFixed(1))
  };
  const rows = [internalRow];

  if ((ext === 1 || ext === 9) && frame.bytes.length >= 9) {
    const external = signed16(frame.bytes, 7) / 100;
    rows.push({
      ...base,
      channel: 1,
      temperature_c: external <= -327 ? null : Number(external.toFixed(2)),
      humidity_pct: null,
      quality_flags: external <= -327
        ? base.quality_flags.concat('PROBE_DISCONNECTED')
        : base.quality_flags.slice()
    });
  }
  return { rows };
}

async function audit(
  headers: Record<string, string>,
  supabaseUrl: string,
  devEui: string,
  action: 'duplicate' | 'rejected',
  detail: Record<string, unknown>
) {
  try {
    await fetch(`${supabaseUrl}/rest/v1/temp_ingest_audit`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({ device_eui: devEui, action, detail })
    });
  } catch { /* audit is best effort; the uplink still matters */ }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const expected = Deno.env.get('INGEST_SECRET') || '';
  const supplied = req.headers.get('x-ingest-secret') || '';
  if (!expected || supplied !== expected) {
    return json({ error: 'Invalid or missing x-ingest-secret' }, 401);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Request body is not valid JSON' }, 400);
  }

  const frame = normalize(body);
  if (!frame) {
    return json({ error: 'Unrecognised webhook payload (expected ChirpStack or TTN uplink)' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceKey) {
    return json({ error: 'Server configuration is incomplete' }, 500);
  }
  const headers: Record<string, string> = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json'
  };

  // Reject frames from devices that have not been registered on the
  // Temperature tab. This is the normal state before hardware is purchased.
  const deviceRes = await fetch(
    `${supabaseUrl}/rest/v1/temp_devices?select=dev_eui,decoder,label&dev_eui=eq.${frame.devEui}&active=eq.true`,
    { headers }
  );
  if (!deviceRes.ok) {
    return json({ error: 'Could not look up device', detail: await deviceRes.text() }, 502);
  }
  const devices = await deviceRes.json();
  if (!Array.isArray(devices) || devices.length === 0) {
    await audit(headers, supabaseUrl, frame.devEui, 'rejected', { reason: 'device_not_registered' });
    return json({
      error: 'Device is not registered',
      hint: 'Add this DevEUI on the Temperature tab (Register a probe) before powering on the device.',
      devEui: frame.devEui
    }, 404);
  }

  const device = devices[0];
  const decoded = device.decoder === 'lht65n' ? decodeLht65n(frame) : decodeLtc2(frame);
  if (decoded.error || decoded.rows.length === 0) {
    await audit(headers, supabaseUrl, frame.devEui, 'rejected', { reason: decoded.error || 'no_rows' });
    return json({ error: decoded.error || 'No readings decoded', devEui: frame.devEui }, 422);
  }

  // ChirpStack's deduplicationId is the reliable identity for a frame: fCnt
  // restarts after a rejoin, so it must never be used to reject readings.
  // Pre-filter on frame_key because ignore-duplicates does not cover the
  // schema's partial unique indexes (a 23505 would fail the whole batch).
  const frameKeys = Array.from(new Set(decoded.rows.map((r) => r.frame_key)));
  const keyFilter = frameKeys.map((k) => `"${k.replace(/"/g, '\\"')}"`).join(',');
  const existingRes = await fetch(
    `${supabaseUrl}/rest/v1/temp_readings?select=frame_key` +
    `&device_eui=eq.${frame.devEui}&frame_key=in.(${keyFilter})`,
    { headers }
  );
  if (!existingRes.ok) {
    return json({
      error: 'Could not check for duplicate readings',
      detail: await existingRes.text()
    }, 502);
  }
  const existing = await existingRes.json();
  const seen = new Set(
    (Array.isArray(existing) ? existing : []).map((r: any) => r.frame_key)
  );
  const before = decoded.rows.length;
  decoded.rows = decoded.rows.filter((r) => !seen.has(r.frame_key));
  const skipped = before - decoded.rows.length;

  if (decoded.rows.length === 0) {
    if (skipped > 0) {
      await audit(headers, supabaseUrl, frame.devEui, 'duplicate', {
        count: skipped, f_cnt: frame.fCnt
      });
    }
    return json({
      ok: true,
      network: frame.network,
      device: device.label || frame.devEui,
      received: 0,
      inserted: 0,
      duplicates: skipped,
      readings: []
    });
  }

  const insertRes = await fetch(`${supabaseUrl}/rest/v1/temp_readings?select=id`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(decoded.rows)
  });
  if (!insertRes.ok) {
    const detail = await insertRes.text();
    await audit(headers, supabaseUrl, frame.devEui, 'rejected', { reason: 'insert_failed', detail });
    return json({ error: 'Could not store readings', detail }, 502);
  }
  const inserted = await insertRes.json();
  const duplicates = skipped + decoded.rows.length - (Array.isArray(inserted) ? inserted.length : 0);
  if (duplicates > 0) {
    await audit(headers, supabaseUrl, frame.devEui, 'duplicate', { count: duplicates, f_cnt: frame.fCnt });
  }

  return json({
    ok: true,
    network: frame.network,
    device: device.label || frame.devEui,
    received: decoded.rows.length,
    inserted: Array.isArray(inserted) ? inserted.length : 0,
    duplicates,
    readings: decoded.rows.map((r) => ({
      channel: r.channel,
      time: r.time,
      temperature_c: r.temperature_c,
      humidity_pct: r.humidity_pct,
      battery_v: r.battery_v,
      flags: r.quality_flags
    }))
  });
});
