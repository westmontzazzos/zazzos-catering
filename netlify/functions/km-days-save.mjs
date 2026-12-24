// Saves every closed day into our own database, numbers only (Kitchen Magic's day files hold no names):
//  - day_file: the end-of-day totals (sales, charges, order types, voids, discounts, labor, customers)
//  - day_halfhour: the half-hour Hourly Labor vs Sales report (orders, sales, labor per half hour)
// Each run: the last 5 days (catches tonight's close), then one 31-day chunk of older history until it reaches
// back as far as Kitchen Magic goes. Runs every hour; a few requests a run, one at a time.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const STORES = { '14796': 'Westmont', '14866': 'Darien' };
const HISTORY_START = '2025-11-15'; // how far back the back-fill tries (Kitchen Magic is loading 400+ days)

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: AbortSignal.timeout(15000) });
      let body = null; try { body = await r.json(); } catch {}
      if (r.status === 200) return { ok: true, data: body?.data || [] };
      if (r.status >= 500 && attempt < 3) { await sleep(2000 * attempt); continue; }
      return { ok: false, status: r.status, code: body?.code || null };
    } catch { if (attempt === 3) return { ok: false, status: 'timeout' }; }
  }
}
const H = () => ({ apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' });
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

async function have(kind, store, from, to) {
  const r = await fetch(`${SB}/rest/v1/km_sync_log?select=detail->>business_date,detail->>eod_id&kind=eq.${kind}&detail->>store=eq.${store}&detail->>business_date=gte.${from}&detail->>business_date=lte.${to}&limit=1000`, { headers: H() }).then(x => x.ok ? x.json() : null).catch(() => null);
  return r ? new Set(r.map(x => x.business_date + '|' + x.eod_id)) : null;
}
async function save(kind, store, rows) {
  if (!rows.length) return 0;
  const r = await fetch(`${SB}/rest/v1/km_sync_log`, { method: 'POST', headers: { ...H(), Prefer: 'return=minimal' }, body: JSON.stringify(rows.map(d => ({ kind, ok: true, detail: { store, ...d } }))) });
  return r.ok ? rows.length : 0;
}
async function pull(code, from, to, out) {
  const store = STORES[code];
  const ds = await km(`/api/v1/stores/${code}/day-summaries?from=${from}&to=${to}`);
  if (!ds.ok) { out.push(`${store} days ${from}..${to}: ${ds.status} ${ds.code || ''}`); return ds.status; }
  const h1 = await have('day_file', store, from, to);
  if (h1) out.push(`${store} days ${from}..${to}: +${await save('day_file', store, ds.data.filter(d => !h1.has(d.business_date + '|' + d.eod_id)))}`);
  await sleep(2500);
  const hl = await km(`/api/v1/stores/${code}/hourly-labor?from=${from}&to=${to}`);
  if (!hl.ok) { out.push(`${store} half-hours ${from}..${to}: ${hl.status} ${hl.code || ''}`); return hl.status; }
  const h2 = await have('day_halfhour', store, from, to);
  if (h2) out.push(`${store} half-hours ${from}..${to}: +${await save('day_halfhour', store, hl.data.filter(d => !h2.has(d.business_date + '|' + d.eod_id)))}`);
  await sleep(2500);
  return 200;
}

export default async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const out = [];
  // 1) recent days
  for (const code of Object.keys(STORES)) { const s = await pull(code, addDays(today, -5), addDays(today, -1), out); if (s === 401) break; }
  // 2) one older chunk per store, walking back until Kitchen Magic has nothing more
  const cur = await fetch(`${SB}/rest/v1/km_sync_log?select=id,detail&kind=eq.day_backfill2&limit=1`, { headers: H() }).then(x => x.ok ? x.json() : null).catch(() => null);
  if (cur) {
    let st = cur[0]?.detail || { next_to: addDays(today, -6), done: false, empty_runs: 0 };
    if (!st.done) {
      const to = st.next_to, from = addDays(to, -30) < HISTORY_START ? HISTORY_START : addDays(to, -30);
      let got = 0;
      for (const code of Object.keys(STORES)) {
        const before = out.length; const s = await pull(code, from, to, out);
        got += out.slice(before).reduce((n, l) => n + (+(l.match(/\+(\d+)/) || [0, 0])[1]), 0);
        if (s === 401) break;
      }
      // a chunk that comes back empty is tried again next hour (history may not be loaded yet); after 2 days of nothing, stop
      const empty = got === 0;
      st = empty ? { ...st, empty_runs: (st.empty_runs || 0) + 1, done: false, last_run: new Date().toISOString(), last_chunk: `${from}..${to}`, last_saved: 0 }
                 : { next_to: addDays(from, -1), done: from <= HISTORY_START, empty_runs: 0, last_run: new Date().toISOString(), last_chunk: `${from}..${to}`, last_saved: got };
      if (cur[0]) await fetch(`${SB}/rest/v1/km_sync_log?id=eq.${cur[0].id}`, { method: 'PATCH', headers: { ...H(), Prefer: 'return=minimal' }, body: JSON.stringify({ detail: st }) });
      else await fetch(`${SB}/rest/v1/km_sync_log`, { method: 'POST', headers: { ...H(), Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'day_backfill2', ok: true, detail: st }) });
    }
  }
  // 3) fill holes: any missing day between a store's first saved day and yesterday gets pulled again (a month at a time),
  // up to 3 tries per day so a day the store was closed doesn't keep coming back
  if (cur) {
    const meta = (await fetch(`${SB}/rest/v1/km_sync_log?select=id,detail&kind=eq.day_gaps&limit=1`, { headers: H() }).then(x => x.ok ? x.json() : null).catch(() => null)) || [];
    const tries = meta[0]?.detail?.tries || {};
    const firstAll = (await fetch(`${SB}/rest/v1/km_sync_log?select=detail->>business_date&kind=eq.day_file&order=detail->>business_date.asc&limit=1`, { headers: H() }).then(x => x.ok ? x.json() : []).catch(() => []))[0]?.business_date;
    for (const code of Object.keys(STORES)) {
      const store = STORES[code];
      const rows = await fetch(`${SB}/rest/v1/km_sync_log?select=detail->>business_date&kind=eq.day_file&detail->>store=eq.${store}&limit=2000`, { headers: H() }).then(x => x.ok ? x.json() : []).catch(() => []);
      const have = new Set(rows.map(x => x.business_date)); if (!have.size) continue;
      // check from the earliest day saved for EITHER store, so a month one store missed in the back-fill gets refilled too
      const first = firstAll && firstAll < [...have].sort()[0] ? firstAll : [...have].sort()[0], last = addDays(today, -1);
      let gap = null;
      for (let d = first; d <= last; d = addDays(d, 1)) if (!have.has(d) && (tries[store + '|' + d] || 0) < 3) { gap = d; break; }
      if (!gap) continue;
      const to = addDays(gap, 30) > last ? last : addDays(gap, 30);
      for (let d = gap; d <= to; d = addDays(d, 1)) if (!have.has(d)) tries[store + '|' + d] = (tries[store + '|' + d] || 0) + 1;
      if (await pull(code, gap, to, out) === 401) break;
    }
    if (meta[0]) await fetch(`${SB}/rest/v1/km_sync_log?id=eq.${meta[0].id}`, { method: 'PATCH', headers: { ...H(), Prefer: 'return=minimal' }, body: JSON.stringify({ detail: { tries } }) });
    else await fetch(`${SB}/rest/v1/km_sync_log`, { method: 'POST', headers: { ...H(), Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'day_gaps', ok: true, detail: { tries } }) });
  }
  console.log('km-days-save', out.join(' | '));
  return new Response('ok');
};
export const config = { schedule: '17 * * * *' };
