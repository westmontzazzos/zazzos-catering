// TEMPORARY read-only test: how far back day-summaries and hourly-labor go (asked by Ely Dec 23). Removed right after.
// Saves only dates, row counts and day totals. No names exist in this data.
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
  const rows = await fetch(SB + '/rest/v1/km_sync_log?select=id&kind=eq.audit9&limit=1', { headers: H }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!rows || rows.length) return new Response('done');
  const out = { at: new Date().toISOString(), calls: [] };
  for (const s of ['14796', '14866']) {
    for (const [name, path] of [
      ['days year', `/api/v1/stores/${s}/day-summaries?from=2025-12-23&to=2026-12-22`],
      ['hourly 12/22', `/api/v1/stores/${s}/hourly-labor?date=2026-12-22`],
    ]) {
      const r = await km(path); const d = r.body?.data;
      const c = { store: s, name, status: r.status, code: r.code };
      if (r.status === 200 && Array.isArray(d)) {
        if (name === 'days year') { c.count = d.length; c.first = d[0]?.business_date; c.last = d.at(-1)?.business_date; }
        else c.days = d.map(x => ({ date: x.business_date, rows: (x.rows || []).length, totals: x.totals, sample: (x.rows || []).filter(y => y.orders).slice(0, 4).map(y => [y.start.slice(11, 16), y.orders, y.pos_net_sales]) }));
      } else c.detail = r.body?.detail ? String(r.body.detail).slice(0, 160) : null;
      out.calls.push(c);
      if (r.status === 401) break;
      await sleep(2500);
    }
  }
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit9', ok: true, detail: out }) });
  return new Response('ok');
};
export const config = { schedule: '* * * * *' };
