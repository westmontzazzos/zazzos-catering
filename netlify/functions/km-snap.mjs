// Every 30 minutes: write down today's running totals per store (numbers only, no names) so Live can show
// sales and labor by half hour. Saved in km_sync_log as kind 'live_snap'. 3 Kitchen Magic calls per store.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const LOC = { '14796': 'Westmont', '14866': 'Darien' };
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
      let body = null; try { body = await r.json(); } catch {}
      if (r.status === 200) return { ok: true, body };
      if ((r.status >= 500) && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
      return { ok: false, status: r.status, code: body?.code || null };   // 401/403/429: never retry here
    } catch { if (attempt === 3) return { ok: false, status: 'timeout' }; }
    finally { clearTimeout(t); }
  }
}

export default async () => {
  const svc = env('SUPABASE_SERVICE_KEY');
  const H = { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  const at = new Date().toISOString();
  for (const code of Object.keys(LOC)) {
    const s = await km(`/api/v1/stores/${code}/live-stats`); await sleep(1500);
    if (s.status === 401) return new Response('401');
    const l = s.ok ? await km(`/api/v1/stores/${code}/live-labor`) : null; await sleep(1500);
    if (!s.ok || !l?.ok || !s.body?.data || !l.body?.data) {
      await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: H, body: JSON.stringify({ kind: 'live_snap', ok: false, detail: { store: LOC[code], at, error: s.ok ? (l?.status || 'empty') : s.status } }) });
      continue;
    }
    const day = s.body.data.business_date;
    const d = await km(`/api/v1/deferred-tickets?store=${code}&required_from=${day}&required_to=${day}&view=summary`); await sleep(1500);
    const lab = l.body.data.labor, o = s.body.data.orders;
    const snap = {
      store: LOC[code], business_date: day, at,
      km_net: +s.body.data.net_sales.amount || 0,
      orders: o.total || 0,
      hourly: +lab.hourly_amount || 0, salary: +lab.salary_amount || 0, total: +lab.total_amount || 0,
      on_the_clock: l.body.data.on_the_clock || 0,
      open_today: d.ok ? (d.body.data || []).map(t => t.ticket_number).filter(Boolean) : null,   // catering not yet fired
    };
    await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: H, body: JSON.stringify({ kind: 'live_snap', ok: true, detail: snap }) });
  }
  return new Response('ok');
};
export const config = { schedule: '0,30 * * * *' };
