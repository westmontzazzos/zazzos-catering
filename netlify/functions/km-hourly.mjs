// TEMPORARY read-only test of hourly-labor for Dec 24, 2025 (asked by Ely Dec 23). Removed right after.
// Saves only half-hour orders/sales/labor numbers and totals. No names exist in this data.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
    let body = null; try { body = await r.json(); } catch {}
    return { status: r.status, code: body?.code || null, body };
  } catch (e) { return { status: 'timeout', code: String(e?.name || 'error') }; }
  finally { clearTimeout(t); }
}
export default async () => {
  const H = { apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' };
  const rows = await fetch(SB + '/rest/v1/km_sync_log?select=id&kind=eq.audit8&limit=1', { headers: H }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!rows || rows.length) return new Response('done');
  const out = { at: new Date().toISOString(), calls: [] };
  for (const s of ['14796', '14866']) {
    const r = await km(`/api/v1/stores/${s}/hourly-labor?date=2025-12-24`); const d = r.body?.data;
    const c = { store: s, status: r.status, code: r.code };
    if (r.status === 200 && Array.isArray(d)) c.days = d.map(x => ({ date: x.business_date, totals: x.totals, rows: (x.rows || []).map(y => ({ start: y.start, orders: y.orders, sales: y.pos_net_sales, labor: y.labor })) }));
    else c.detail = r.body?.detail ? String(r.body.detail).slice(0, 160) : null;
    out.calls.push(c);
    if (r.status === 401) break;
    await sleep(2500);
  }
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit8', ok: true, detail: out }) });
  return new Response('ok');
};
export const config = { schedule: '* * * * *' };
