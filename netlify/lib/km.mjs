// Kitchen Magic: shared code for the timer and the hidden Sync now button.
// Reads Kitchen Magic, writes ONLY a summary row to km_sync_log. Never stores receipt text in this step.
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';

export const envGet = env;
async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
    let body = null; try { body = await r.json(); } catch {}
    return { status: r.status, body, reqId: r.headers.get('x-request-id'), remaining: r.headers.get('ratelimit-remaining'), www: r.headers.get('www-authenticate') };
  } finally { clearTimeout(t); }
}

export async function log(row) {
  await fetch(SB + '/rest/v1/km_sync_log', { method: 'POST', headers: { apikey: env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(row) });
}

export async function runCheck(by) {
  const out = { step: 'check', by: by || 'timer', missing: ['KM_BASE_URL', 'KM_CLIENT_ID', 'KM_CLIENT_KEY', 'SUPABASE_SERVICE_KEY'].filter(k => !env(k)) };
  if (out.missing.length) { await log({ kind: 'check', ok: false, detail: out }).catch(() => {}); return out; }
  try {
    const st = await km('/api/v1/stores');
    out.stores_status = st.status; out.stores_code = st.body?.code || null; out.request_id = st.reqId || st.body?.request_id || null;
    { const k = env('KM_CLIENT_KEY'), b = env('KM_BASE_URL');
      out.key_check = { length: k.length, has_space: /\s/.test(k), starts_with_bearer: /^bearer/i.test(k), has_quotes: /["']/.test(k) };
      out.base_check = { https: /^https:\/\//.test(b), host: (b.match(/^https?:\/\/([^\/]+)/) || [])[1] || null, has_path: /^https?:\/\/[^\/]+\/./.test(b) };
      out.km_time_utc = new Date().toISOString(); out.www_authenticate = st.www || null; out.error_detail = st.body?.detail || null; }
    out.id_looks_like_uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(env('KM_CLIENT_ID'));
    out.stores = (st.body?.data || []).map(s => ({ code: s.store_code, name: s.name, tz: s.time_zone, last_upload_at: s.last_upload_at, order_types: (s.order_types || []).map(o => `${o.code}:${o.name}:${o.category}`) }));
    out.notices = st.body?.notices || [];
    if (st.status === 200) {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
      const per = {}; let token = null, pages = 0, first = null, parseBad = 0;
      do {
        const q = `/api/v1/deferred-tickets?view=summary&required_from=${today}&page_size=500` + (token ? `&page_token=${encodeURIComponent(token)}` : '');
        const r = await km(q); pages++;
        if (r.status !== 200) { out.list_status = r.status; out.list_code = r.body?.code; out.list_request_id = r.reqId; break; }
        for (const t of r.body.data || []) { per[t.store_code] = (per[t.store_code] || 0) + 1; if (!t.parse_ok) parseBad++; if (!first) first = t; }
        token = r.body.next_page_token; out.rate_remaining = r.remaining;
      } while (token && pages < 10);
      out.tickets_by_store = per; out.pages = pages; out.parse_not_ok = parseBad;
      out.sample_summary = first ? { store_code: first.store_code, ticket_number: first.ticket_number, required_at: first.required_at, amount: first.amount, order_type: first.order_type, order_type_name: first.order_type_name, last_edited: first.last_edited } : null;
      if (first) {
        const f = await km(`/api/v1/stores/${first.store_code}/deferred-tickets/${first.ticket_number}?view=full`);
        out.receipt_status = f.status; out.receipt_code = f.body?.code || null;
        const txt = f.body?.data?.text_copy;
        if (typeof txt === 'string') {
          const lines = txt.split(/\r?\n/);
          out.receipt = { lines: lines.length, first_line_shape: (lines.find(l => l.trim()) || '').replace(/\d/g, '9').replace(/[A-Za-z]{4,}/g, w => /deferred/i.test(w) ? w : 'Word').slice(0, 40), has_dashes: lines.some(l => /^-{5,}/.test(l.trim())), has_total: lines.some(l => /^\s*Total\b/i.test(l)) };
        }
      }
    }
    await log({ kind: 'check', ok: st.status === 200, detail: out });
  } catch (e) {
    out.error = String(e && e.message || e).slice(0, 300);
    await log({ kind: 'check', ok: false, detail: out }).catch(() => {});
  }
  return out;
}

