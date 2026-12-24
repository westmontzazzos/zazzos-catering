// TEMPORARY read-only test: is open-tickets access on? (asked by Ely Dec 23). Removed right after.
// Saves only the status code and how many tickets came back. No receipt text is kept.
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
export default async () => {
  const H = { apikey: env('SUPABASE_SERVICE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json' };
  const rows = await fetch(SB + '/rest/v1/km_sync_log?select=id&kind=eq.audit10&limit=1', { headers: H }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!rows || rows.length) return new Response('done');
  const base = env('KM_BASE_URL').replace(/\/+$/, ''), out = { at: new Date().toISOString(), calls: [] };
  for (const s of ['14796', '14866']) {
    let c = { store: s };
    try {
      const r = await fetch(base + `/api/v1/stores/${s}/open-tickets`, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: AbortSignal.timeout(15000) });
      let b = null; try { b = await r.json(); } catch {}
      c.status = r.status; c.code = b?.code || null;
      if (r.status === 200) { c.count = (b?.data || []).length; c.with_receipt = (b?.data || []).filter(t => t.text_copy).length; }
      if (r.status === 401) { out.calls.push(c); break; }
    } catch (e) { c.status = 'timeout'; }
    out.calls.push(c); await sleep(2500);
  }
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'audit10', ok: true, detail: out }) });
  return new Response('ok');
};
export const config = { schedule: '* * * * *' };
