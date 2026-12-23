// TEMPORARY read-only probe (approved by Ely Dec 23). Removed right after.
// Runs by itself each minute, 8 calls per run (one at a time), until the list is done, then does nothing.
// Saves only status codes, field names and a small sample of live sales/labor (no employee names or IDs) to km_sync_log kind 'audit5'.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
    let body = null; try { body = await r.json(); } catch {}
    return { status: r.status, code: body?.code || null, request_id: r.headers.get('x-request-id') || body?.request_id || null, remaining: +(r.headers.get('ratelimit-remaining') ?? 30), retry: +(r.headers.get('retry-after') || 0), body };
  } catch (e) { return { status: 'timeout', code: String(e?.name || 'error') }; }
  finally { clearTimeout(t); }
}
function shape(v, depth = 0) {
  if (Array.isArray(v)) return { list: v.length, fields: v[0] && typeof v[0] === 'object' ? Object.keys(v[0]) : undefined, first: v[0] && typeof v[0] === 'object' && depth < 2 ? shape(v[0], depth + 1) : undefined };
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = depth < 2 ? shape(v[k], depth + 1) : (Array.isArray(v[k]) ? `list(${v[k].length})` : typeof v[k]); return o; }
  return typeof v;
}
const D = '2025-12-22';
const PATHS = (s) => [
  ['live-stats', `/api/v1/stores/${s}/live-stats`],
  ['live-labor', `/api/v1/stores/${s}/live-labor`],
  ['items', `/api/v1/deferred-tickets?store=${s}&view=summary&include=items&page_size=1`],
  ['day-file ?date', `/api/v1/stores/${s}/day-file?date=${D}`],
  ['day-files ?date', `/api/v1/stores/${s}/day-files?date=${D}`],
  ['dayfile ?date', `/api/v1/stores/${s}/dayfile?date=${D}`],
  ['dayfiles ?date', `/api/v1/stores/${s}/dayfiles?date=${D}`],
  ['day-files/{date}', `/api/v1/stores/${s}/day-files/${D}`],
  ['/day-files?store', `/api/v1/day-files?store=${s}&date=${D}`],
  ['/dayfiles?store', `/api/v1/dayfiles?store=${s}&date=${D}`],
  ['end-of-day', `/api/v1/stores/${s}/end-of-day?date=${D}`],
  ['eod', `/api/v1/stores/${s}/eod?date=${D}`],
  ['daily-stats', `/api/v1/stores/${s}/daily-stats?date=${D}`],
  ['history', `/api/v1/stores/${s}/history?date=${D}`],
  ['stats ?date', `/api/v1/stores/${s}/stats?date=${D}`],
  ['tickets', `/api/v1/stores/${s}/tickets?page_size=1`],
  ['live-tickets', `/api/v1/stores/${s}/live-tickets?page_size=1`],
  ['/tickets?store', `/api/v1/tickets?store=${s}&page_size=1`],
  ['/live-tickets?store', `/api/v1/live-tickets?store=${s}&page_size=1`],
  ['open-tickets', `/api/v1/stores/${s}/open-tickets?page_size=1`],
];

export default async () => {
  const H = { apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' };
  const rows = await fetch(SB + '/rest/v1/km_sync_log?select=id,detail&kind=eq.audit5&limit=1', { headers: H }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!rows) return new Response('db error');
  let st = rows[0]?.detail;
  if (st?.done || st?.stopped) return new Response('already done');
  if (!rows.length) {
    const s0 = await km('/api/v1/stores');
    st = { at: new Date().toISOString(), stores: (s0.body?.data || []).map(x => x.store_code), store_fields: (s0.body?.data || [])[0] ? Object.keys(s0.body.data[0]) : [], notices: s0.body?.notices || [], calls: [{ name: 'stores', status: s0.status, code: s0.code, request_id: s0.request_id }], next: 0 };
    if (s0.status === 401) st.stopped = '401 on stores';
    await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit5', ok: false, detail: st }) });
    return new Response('started');
  }
  const queue = st.stores.flatMap(s => PATHS(s).map(([n, p]) => [s, n, p]));
  for (let i = 0; i < 8 && st.next < queue.length; i++) {
    const [s, name, path] = queue[st.next];
    const r = await km(path);
    if (r.status === 429) { st.calls.push({ store: s, name, status: 429, code: r.code }); break; } // wait for next run
    const c = { store: s, name, status: r.status, code: r.code, request_id: r.request_id };
    const d = r.body?.data;
    if (r.status === 200) {
      c.shape = shape(d ?? r.body); c.notices = r.body?.notices || [];
      if (name === 'live-stats') c.sample = { business_date: d.business_date, orders: d.orders, net_sales: d.net_sales, voids: { count: d.voids?.count, amount: d.voids?.amount } };
      if (name === 'live-labor') c.sample = { business_date: d.business_date, labor: d.labor, on_the_clock: d.on_the_clock, shifts: (d.shifts || []).slice(0, 40).map(x => ({ job: x.job, clock_in: x.clock_in, clock_out: x.clock_out, hours: x.hours })) };
      if (name === 'items') { const t = Array.isArray(d) ? d[0] : null; c.items_status = t?.items_status ?? null; c.items_sample = t && Array.isArray(t.items) ? t.items.slice(0, 3).map(x => ({ name: x.name, quantity: x.quantity, size: x.size })) : null; }
    } else c.detail = r.body?.detail ? String(r.body.detail).slice(0, 140) : null;
    st.calls.push(c); st.next++;
    if (r.status === 401) { st.stopped = `401 on ${name} ${s}`; break; }
    await sleep(2200);
  }
  if (st.next >= queue.length) st.done = true;
  await fetch(SB + '/rest/v1/km_sync_log?kind=eq.audit5', { method: 'PATCH', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ ok: !!st.done, detail: st }) });
  return new Response('ok');
};
export const config = { schedule: '* * * * *' };
