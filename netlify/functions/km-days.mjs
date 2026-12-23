// TEMPORARY read-only test of the new day-summaries endpoint (asked by Ely Dec 23). Removed right after.
// Runs once: one call per store, one at a time. Saves only totals (no names exist in this data) to km_sync_log kind 'audit7'.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
    let body = null; try { body = await r.json(); } catch {}
    return { status: r.status, code: body?.code || null, request_id: r.headers.get('x-request-id') || body?.request_id || null, body };
  } catch (e) { return { status: 'timeout', code: String(e?.name || 'error') }; }
  finally { clearTimeout(t); }
}
export default async () => {
  const H = { apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' };
  const rows = await fetch(SB + '/rest/v1/km_sync_log?select=id&kind=eq.audit7&limit=1', { headers: H }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!rows || rows.length) return new Response('done');
  const out = { at: new Date().toISOString(), calls: [] };
  for (const s of ['14796', '14866']) {
    const r = await km(`/api/v1/stores/${s}/day-summaries?from=2026-12-16&to=2026-12-22`);
    const c = { store: s, status: r.status, code: r.code, request_id: r.request_id };
    if (r.status === 200) {
      c.notices = r.body?.notices || [];
      c.fields = Array.isArray(r.body?.data) && r.body.data[0] ? Object.keys(r.body.data[0]) : [];
      c.days = (r.body?.data || []).map(d => ({ date: d.business_date, eod: d.eod_id, net: d.net_sales, pos_net: d.pos_net_sales, charges: d.charges, gross: d.gross_sales, orders: d.orders?.total, by_type: (d.orders_by_type || []).map(o => ({ name: o.name, count: o.count, net: o.net_sales })), labor: d.labor, received: d.received_at }));
    } else c.detail = r.body?.detail ? String(r.body.detail).slice(0, 140) : null;
    out.calls.push(c);
    if (r.status === 401) break;
    await sleep(2500);
  }
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit7', ok: true, detail: out }) });
  return new Response('ok');
};
export const config = { schedule: '* * * * *' };
