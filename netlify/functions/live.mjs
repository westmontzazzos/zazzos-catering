// LIVE sales + labor for the schedule apps (Westmont, Darien, combined).
// - Kitchen Magic key stays here on the server; the apps never see it.
// - Locked: the request must carry the Private Report PIN (checked here, server-side).
//   Too many wrong PINs from one address = locked out for an hour.
// - Cache: live-stats / live-labor at most once per 2 minutes per store, today's open catering list once per 5 minutes.
//   Phones only ask while the Live screen is open and visible, and stop on their own after 20 minutes.
// - Catering: Kitchen Magic counts a catering ticket when it goes live in the morning. We take those out
//   and add each ticket back at its own order time, so sales follow when the food actually goes out.
// - Employee names are returned to the PIN holder only and never logged or stored.
import { createHash } from 'node:crypto';

const PIN_HASH = '63687b3c8db8b41b4137682a27eb99f14c9e1c8ebe08584537f605846aca2a1f'; // sha256 of the Private Report PIN
const ORIGINS = ['https://zazzos-schedule-app.netlify.app', 'https://darien-schedule-app.netlify.app', 'https://zazzos-catering.netlify.app'];
const LOC = { '14796': 'Westmont', '14866': 'Darien' };
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEM = (() => { const m = new Map(); return { get: async (k) => m.has(k) ? JSON.parse(m.get(k)) : null, setJSON: async (k, v) => { m.set(k, JSON.stringify(v)); } }; })();
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
      let body = null; try { body = await r.json(); } catch {}
      if (r.status === 200) return { ok: true, body };
      if (r.status === 401) return { ok: false, status: 401, code: 'unauthorized' };           // never retry
      if (r.status === 429) return { ok: false, status: 429, code: body?.code, retry: +(r.headers.get('retry-after') || 60) };
      if ((r.status >= 500) && attempt < 3) { await sleep(1000 * 2 ** attempt + Math.random() * 500); continue; }
      return { ok: false, status: r.status, code: body?.code || null, request_id: body?.request_id || r.headers.get('x-request-id') };
    } catch (e) { if (attempt === 3) return { ok: false, status: 'timeout' }; }
    finally { clearTimeout(t); }
  }
}

const cors = (origin) => ({ 'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0], 'Access-Control-Allow-Headers': 'x-live-pin, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Vary': 'Origin', 'Cache-Control': 'no-store' });

// net sales of a catering ticket the way Kitchen Magic counts it: subtotal + delivery charge (no tax, fees, tips)
function cateringNet(o) {
  const ch = (o.items || []).find(i => i && i.__charges)?.__charges;
  if (Array.isArray(ch)) {
    const get = (re) => ch.filter(([k]) => re.test(k)).reduce((s, [, v]) => s + (+v || 0), 0);
    const sub = get(/^subtotal$/i);
    if (sub) return Math.round((sub + get(/delivery/i)) * 100) / 100;
  }
  return +o.amount || 0;
}

async function loadStore(cache, code, nowMs) {
  const key = 'store-' + code;
  let c = await cache.get(key, { type: 'json' }).catch(() => null);
  if (c?.blockedUntil && nowMs < c.blockedUntil) return c;
  const fresh = (t, ms) => t && nowMs - t < ms;
  let changed = false;
  if (!fresh(c?.liveAt, 120000)) {
    const s = await km(`/api/v1/stores/${code}/live-stats`);
    const l = s.status === 429 ? s : await km(`/api/v1/stores/${code}/live-labor`);
    if (s.ok && l.ok && s.body?.data && l.body?.data) { c = { ...(c || {}), stats: s.body.data, labor: l.body.data, statsMeta: s.body.meta, notices: [...(s.body.notices || []), ...(l.body.notices || [])], liveAt: nowMs, err: null }; changed = true; }
    else { const e = !s.ok ? s : !l.ok ? l : { status: 'empty', code: null }; c = { ...(c || {}), err: { status: e.status, code: e.code }, blockedUntil: e.status === 429 ? nowMs + (e.retry || 60) * 1000 : (e.status === 401 ? nowMs + 3600000 : c?.blockedUntil) }; changed = true; }
  }
  if (!c?.err && c?.stats && !fresh(c?.openAt, 300000)) {
    const d = await km(`/api/v1/deferred-tickets?store=${code}&required_from=${c.stats.business_date}&required_to=${c.stats.business_date}&view=summary`);
    if (d.ok) { c.openToday = (d.body.data || []).map(t => t.ticket_number).filter(Boolean); c.openAt = nowMs; changed = true; }
  }
  if (changed) await cache.setJSON(key, c).catch(() => {});
  return c;
}

export default async (req) => {
  const origin = req.headers.get('origin') || '';
  const H = cors(origin);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
  const cache = MEM; // shared by every request this server handles; phones only poll while the screen is open (max 20 min)
  const ip = (req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || 'x').split(',')[0].trim();
  const now = Date.now();
  // PIN lock with lockout
  const failKey = 'fail-' + sha(ip).slice(0, 16);
  const fails = await cache.get(failKey, { type: 'json' }).catch(() => null) || { n: 0, t: now };
  if (fails.n >= 10 && now - fails.t < 3600000) return Response.json({ error: 'locked', message: 'Too many wrong PINs. Try again in an hour.' }, { status: 429, headers: H });
  // accept the PIN even if a phone sends it with the *667 'remember me' code or spaces in front
  const pin = (req.headers.get('x-live-pin') || '').replace(/^\s*\*6{1,2}7/, '').replace(/\D/g, '');
  if (sha('zazzos-live|' + pin) !== PIN_HASH) {
    await cache.setJSON(failKey, { n: (now - fails.t < 3600000 ? fails.n : 0) + 1, t: now - fails.t < 3600000 ? fails.t : now }).catch(() => {});
    return Response.json({ error: 'pin' }, { status: 401, headers: H });
  }

  const out = { as_of: new Date(now).toISOString(), stores: [] };
  // today's catering from our own catering tracker (not cancelled, not made at the other store)
  const svc = env('SUPABASE_SERVICE_KEY');
  for (const code of Object.keys(LOC)) {
    const c = await loadStore(cache, code, now);
    const L = LOC[code];
    if (!c?.stats) { out.stores.push({ code, name: L, error: c?.err || { status: 'no data' } }); continue; }
    const day = c.stats.business_date;
    let cat = [];
    try {
      const rows = await fetch(`${SB}/rest/v1/catering_orders?select=ticket,event_time,order_type,amount,customer,items&location=eq.${L}&event_date=eq.${day}`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(r => r.ok ? r.json() : []);
      cat = rows.filter(o => !(o.items || []).some(i => i && (i.__cancel || i.__made))).map(o => ({ ticket: o.ticket, time: o.event_time, type: o.order_type, net: cateringNet(o) }));
    } catch {}
    // store-local clock
    const tz = c.statsMeta?.stores?.[0]?.time_zone || 'America/Chicago';
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(now));
    const open = new Set(c.openToday || []);
    for (const t of cat) { t.fired = !open.has(+t.ticket); t.due = (t.time || '99:99').slice(0, 5) <= hm; }
    const r2 = (x) => Math.round(x * 100) / 100;
    const firedNet = r2(cat.filter(t => t.fired).reduce((s, t) => s + t.net, 0));
    const dueNet = r2(cat.filter(t => t.due).reduce((s, t) => s + t.net, 0));
    const kmNet = +c.stats.net_sales.amount || 0;
    const adjNet = r2(kmNet - firedNet + dueNet);
    const lab = c.labor.labor;
    out.stores.push({
      code, name: L, business_date: day, local_time: hm,
      last_upload_at: c.statsMeta?.stores?.[0]?.last_upload_at || null, fetched_at: new Date(c.liveAt).toISOString(),
      orders: c.stats.orders, voids: { count: c.stats.voids.count, amount: c.stats.voids.amount, by_reason: c.stats.voids.by_reason },
      sales: { km_net: kmNet, net: adjNet, catering_total: r2(cat.reduce((s, t) => s + t.net, 0)), catering_count: cat.length, catering_counted: dueNet, catering_fired: firedNet },
      catering: cat.sort((a, b) => (a.time || '').localeCompare(b.time || '')),
      labor: { hourly: +lab.hourly_amount, salary: +lab.salary_amount, total: +lab.total_amount, salaried: lab.salaried_employees,
        pct_km: +lab.total_percent_of_net_sales, pct: adjNet > 0 ? r2(+lab.total_amount / adjNet * 100) : 0 },
      on_the_clock: c.labor.on_the_clock,
      shifts: (c.labor.shifts || []).map(s => ({ name: s.employee_name, job: s.job, in: s.clock_in, out: s.clock_out, on: s.on_the_clock, hours: +s.hours, del: s.delivery_orders, din: s.dinein_orders })),
      notices: c.notices || [], error: c.err || null,
    });
  }
  return Response.json(out, { headers: H });
};
