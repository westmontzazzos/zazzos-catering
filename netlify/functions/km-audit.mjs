// TEMPORARY read-only access test (to be removed right after use).
// Calls each Kitchen Magic endpoint once per store, one at a time,
// and returns ONLY status codes, error codes, request IDs and field names / counts.
// Never returns sales amounts, employee names, receipt text or the credentials.
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJrcmdlZmRkeWN1bGloZmRoandiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAzNzM0ODEsImV4cCI6MjA5NTk0OTQ4MX0.YhIsgS3IkRyTSeVG011EPqhZvX0UbR-tXcCLGoOSMEI';
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
      let body = null; try { body = await r.json(); } catch {}
      const res = { status: r.status, code: body?.code || null, request_id: r.headers.get('x-request-id') || body?.request_id || null, remaining: r.headers.get('ratelimit-remaining'), body };
      if (r.status === 429 && attempt < 3) { const ra = +(r.headers.get('retry-after') || 5); await sleep(Math.min(ra, 20) * 1000); continue; }
      if ((r.status === 500 || r.status === 503 || r.status === 504) && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
      return res;
    } catch (e) { if (attempt === 3) return { status: 'timeout', code: String(e?.name || 'error') }; }
    finally { clearTimeout(t); }
  }
}

// shape only: field names, and how many entries lists have. No values.
function shape(v, depth = 0) {
  if (Array.isArray(v)) return { list: v.length, fields: v[0] && typeof v[0] === 'object' ? Object.keys(v[0]) : undefined };
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = depth < 1 ? shape(v[k], depth + 1) : (Array.isArray(v[k]) ? `list(${v[k].length})` : typeof v[k]); return o; }
  return typeof v;
}

// Runs ONCE by itself on the timer: if a result is already saved, it does nothing.
// The result (codes and field names only) goes into km_sync_log as kind 'audit'.
export default async () => {
  const H = { apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' };
  const prev = await fetch(SB + '/rest/v1/km_sync_log?select=id&kind=eq.audit2&limit=1', { headers: H }).then(r => r.ok ? r.json() : [{}]).catch(() => [{}]);
  if (prev.length) return new Response('already done');
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit2', ok: false, detail: { running: true } }) });
  const out0 = await audit();
  await fetch(SB + '/rest/v1/km_sync_log?kind=eq.audit2', { method: 'PATCH', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ ok: true, detail: out0 }) });
  return new Response('done');
};
export const config = { schedule: '* * * * *' };

async function audit() {

  const out = { at: new Date().toISOString(), calls: [] };
  const add = (name, store, r, extra) => { out.calls.push({ name, store, status: r.status, code: r.code, request_id: r.request_id, remaining: r.remaining, ...extra }); return r; };

  const st = await km('/api/v1/stores');
  add('stores', null, st, { stores: (st.body?.data || []).map(s => ({ code: s.store_code, name: s.name, order_types: (s.order_types || []).length, has_last_upload: !!s.last_upload_at })), notices: (st.body?.notices || []).map(n => n.code || n.type || 'notice') });
  if (st.status === 401) { out.stopped = '401 on stores, stopped'; return out; }
  out.stores_top_fields = st.body ? Object.keys(st.body) : [];
  out.store_fields = (st.body?.data || [])[0] ? Object.keys(st.body.data[0]) : [];
  for (const p of ['/api/v1', '/api/v1/']) { const r = await km(p); add('api index ' + p, null, r, { shape: r.status === 200 ? shape(r.body) : undefined, detail: r.status !== 200 ? (r.body?.detail ? String(r.body.detail).slice(0,160) : null) : undefined }); await sleep(2500); }
  const stores = (st.body?.data || []).map(s => s.store_code);

  for (const s of stores) {
    const calls = [
      ['live-stats', `/api/v1/stores/${s}/live-stats`],
      ['live-labor', `/api/v1/stores/${s}/live-labor`],
      ['deferred summary', `/api/v1/deferred-tickets?store=${s}&view=summary&page_size=1`],
      ['deferred summary + items', `/api/v1/deferred-tickets?store=${s}&view=summary&include=items&page_size=1`],
      ['day file A', `/api/v1/stores/${s}/day-files`],
      ['day file B', `/api/v1/day-files?store=${s}&page_size=1`],
      ['day file C', `/api/v1/stores/${s}/day-file`],
    ];
    for (const [name, path] of calls) {
      const r = await km(path);
      const extra = {};
      if (r.status === 200) {
        const d = r.body?.data;
        if (name.startsWith('deferred')) { const t = Array.isArray(d) ? d[0] : null; extra.tickets_returned = Array.isArray(d) ? d.length : null; extra.ticket_fields = t ? Object.keys(t) : []; extra.items_status = t?.items_status ?? null; extra.item_fields = t && Array.isArray(t.items) && t.items[0] ? Object.keys(t.items[0]) : []; extra.has_receipt_text = t ? typeof t.text_copy === 'string' : null; }
        else extra.shape = shape(d ?? r.body);
      } else extra.detail = r.body?.detail ? String(r.body.detail).slice(0, 160) : null;
      add(name, s, r, extra);
      if (r.status === 401) { out.stopped = `401 on ${name} ${s}, stopped`; return out; }
      await sleep(2500); // sequential, well under 30/min
    }
  }
  return out;
}
