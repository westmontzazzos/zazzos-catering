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


/* ======================= Real sync: Kitchen Magic → catering_orders ======================= */
import parseApi from '../../parse.js';
const { parseDeferred } = parseApi;

// Same "real change" rules as the app (index.html): payments, fees, prices, totals and order taker don't count
const PAYRE = /^(visa|master\s*card|mastercard|amex|american express|discover|cash|check|house account|gift card|credit|debit)\b|\(balance|^\*{3,}\s*\d*$|^balance owing/i;
function realLines(lines) { const L = (lines || []).map(l => String(l).trim()); const ds = L.map((l, i) => /^-{5,}/.test(l) ? i : -1).filter(i => i >= 0);
  const si = L.findIndex(l => /^Subtotal\b/i.test(l));
  const head = (ds.length ? L.slice(0, ds[0]) : L.slice(0, si >= 0 ? si : L.length))
    .filter((l, i) => i > 0 && l && !/^Print:|^Required:/i.test(l) && !/^\d+\/\d+\/\d+\s+\d+:\d+\s*(am|pm)\b/i.test(l) && !PAYRE.test(l) && !/^-?\$?[\d,]+\.\d{2}$/.test(l));
  const body = ds.length > 1 ? L.slice(ds[0] + 1, ds[1]) : ds.length ? L.slice(ds[0] + 1) : [];
  const items = body.filter(l => l && !/^(delivery fee|delivery charge|credit card fee|service charge|gratuity|tip)\b/i.test(l)).map(l => l.replace(/\s+-?\(?\$?[\d,]+\.\d{2}\)?$/, ''));
  return [head, items]; }
// A change = the date or the food (items, quantities, sizes, add-ons), same rule as the app
const tkSig = (date, time, type, amount, lines) => JSON.stringify([date, lines ? realLines(lines)[1] : Number(amount).toFixed(2)]);
const mark = (items, k) => (items || []).find(i => i && typeof i === 'object' && k in i)?.[k];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dueOf(t) {
  // store-local date and time; from required_at, else the receipt's "Required:" line
  if (t.required_at) return { date: t.required_at.slice(0, 10), time: t.required_at.slice(11, 16) };
  const m = String(t.text_copy || '').match(/Required:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)/i);
  if (!m) return null; let H = +m[4] % 12; if (/pm/i.test(m[6])) H += 12;
  return { date: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, time: `${String(H).padStart(2, '0')}:${m[5]}` };
}
function parseOne(t, store) {
  const due = dueOf(t); if (!due || !t.text_copy) return null;
  const [y, mo, d] = due.date.split('-').map(Number), [hh, mm] = due.time.split(':').map(Number);
  const wd = DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()], h12 = (hh % 12) || 12, ap = hh < 12 ? 'am' : 'pm';
  const text = `Deferred Tickets — Zazzo's ${store}\n${wd}, ${MONS[mo - 1]} ${d}, ${y} ${h12}:${String(mm).padStart(2, '0')} ${ap} · Ticket #${t.ticket_number} · $${Number(t.amount || 0).toFixed(2)}\n${t.text_copy}\n`;
  const p = parseDeferred(text)[0]; if (!p) return null;
  p.date = due.date; p.time = due.time;
  p.lines = (p.lines || []).filter(l => !PAYRE.test(String(l).trim())); // no payment / card lines stored
  return p;
}
const printAt = (lines) => { const m = (lines || []).join('\n').match(/Print:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)/i);
  if (!m) return null; let H = +m[4] % 12; if (/pm/i.test(m[6])) H += 12; return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T${String(H).padStart(2, '0')}:${m[5]}`; };
const localNow = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, stamp: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` }; };

async function sb(path, opt = {}) {
  const r = await fetch(SB + '/rest/v1/' + path, { ...opt, headers: { apikey: env('SUPABASE_SERVICE_KEY'), 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  if (!r.ok) throw new Error('database ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return opt.method && opt.method !== 'GET' ? null : r.json();
}

export async function runSync(by) {
  const ts = new Date().toISOString(), now = localNow();
  const out = { step: 'sync', by: by || 'timer', new: 0, changed: 0, same: 0, flagged: 0, reopened: 0, parse_failed: [], stale: [], held_back: null, by_store: {} };
  const missing = ['KM_BASE_URL', 'KM_CLIENT_ID', 'KM_CLIENT_KEY', 'SUPABASE_SERVICE_KEY'].filter(k => !env(k));
  if (missing.length) { out.missing = missing; await log({ kind: 'sync', ok: false, detail: out }).catch(() => {}); return out; }
  try {
    const st = await km('/api/v1/stores');
    out.stores_status = st.status; out.stores_code = st.body?.code || null; out.request_id = st.reqId || st.body?.request_id || null;
    if (st.status !== 200) { await log({ kind: 'sync', ok: false, detail: out }); return out; }
    out.notices = st.body.notices || [];
    const LOC = {}; for (const s of st.body.data || []) { const n = /darien/i.test(s.name) ? 'Darien' : /westmont/i.test(s.name) ? 'Westmont' : null; if (n) LOC[s.store_code] = n;
      if (!s.last_upload_at || Date.now() - Date.parse(s.last_upload_at) > 15 * 60 * 1000) out.stale.push(n || s.store_code); }
    // every open ticket, full receipt, 100 per page
    const tickets = []; let token = null, pages = 0, complete = true;
    do {
      const r = await km('/api/v1/deferred-tickets?view=full&page_size=100' + (token ? '&page_token=' + encodeURIComponent(token) : ''));
      pages++;
      if (r.status !== 200) { complete = false; out.list_status = r.status; out.list_code = r.body?.code; out.list_request_id = r.reqId || r.body?.request_id; break; }
      tickets.push(...(r.body.data || [])); token = r.body.next_page_token;
    } while (token && pages < 20);
    if (token) complete = false;
    out.pages = pages; out.complete = complete;
    const existing = await sb('catering_orders?select=*');
    const byKey = new Map(existing.map(r => [r.location + '|' + r.ticket, r]));
    const seenKeys = new Set(), up = [];
    for (const t of tickets) {
      const loc = LOC[t.store_code]; if (!loc || t.ticket_number == null) continue;
      const tk = String(t.ticket_number), key = loc + '|' + tk; seenKeys.add(key);
      const bs = out.by_store[loc] = out.by_store[loc] || { open: 0, new: 0, changed: 0 }; bs.open++;
      const ex = byKey.get(key), exKm = ex && mark(ex.items, '__km');
      if (ex && exKm && exKm.last_edited === t.last_edited && !mark(ex.items, '__cancel')) { out.same++; continue; }
      const p = parseOne(t, loc);
      if (!p) { out.parse_failed.push(loc + ' #' + tk); continue; }
      const exLines = ex && mark(ex.items, '__ticket');
      let prev = (ex && mark(ex.items, '__prev')) || [];
      const isNew = !ex;
      const changed = !!ex && tkSig(ex.event_date, ex.event_time, ex.order_type, ex.amount, exLines || null) !== tkSig(p.date, p.time, p.type || 'Delivery', p.amount, exLines ? p.lines : null);
      if (changed) prev = [{ at: ts, row: { event_date: ex.event_date, event_time: ex.event_time, order_type: ex.order_type, amount: ex.amount, customer: ex.customer, items: (ex.items || []).filter(i => !(i && typeof i === 'object' && ('__prev' in i || '__cancel' in i || '__seen' in i || '__made' in i))) } }, ...prev].slice(0, 10);
      if (ex && mark(ex.items, '__cancel')) out.reopened++;
      if (isNew) { out.new++; bs.new++; } else if (changed) { out.changed++; bs.changed++; } else out.same++;
      const seen = ex && mark(ex.items, '__seen');
      const made = ex && mark(ex.items, '__made');
      up.push({ location: loc, ticket: tk, event_date: p.date, event_time: p.time, order_type: p.type || 'Delivery', amount: p.amount, customer: p.customer || null,
        items: [...(p.items || []), ...(p.check ? [{ __check: p.check }] : []), ...(p.charges ? [{ __charges: p.charges }] : []), ...(p.lines ? [{ __ticket: p.lines }] : []), ...(prev.length ? [{ __prev: prev }] : []), ...(seen ? [{ __seen: seen }] : []), ...(made ? [{ __made: made }] : []),
          { __km: { last_edited: t.last_edited || null, store_code: t.store_code, synced: ts } }],
        updated_at: ts });
    }
    for (let i = 0; i < up.length; i += 50) await sb('catering_orders?on_conflict=location,ticket', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(up.slice(i, i + 50)) });
    // tickets that dropped off Kitchen Magic's list: due today = went active, fine; due a later day = Cancelled to verify
    if (complete) {
      for (const loc of ['Darien', 'Westmont']) {
        if (out.stale.includes(loc) || !Object.values(LOC).includes(loc)) continue;
        const gone = existing.filter(r => r.location === loc && r.ticket && !seenKeys.has(loc + '|' + r.ticket) && !mark(r.items, '__cancel') && r.event_date > now.date); // today's tickets leave the deferred list when they go active (online orders early): never flag those
        const future = existing.filter(r => r.location === loc && r.event_date >= now.date && !mark(r.items, '__cancel')).length;
        if (gone.length > Math.max(5, Math.ceil(future * 0.3))) { out.held_back = (out.held_back || []).concat([`${loc}: ${gone.length} would be flagged, held back`]); continue; }
        for (const r of gone) {
          const items = [...(r.items || []).filter(i => !(i && typeof i === 'object' && '__cancel' in i)), { __cancel: { at: ts, via: 'kitchenmagic' } }];
          await sb('catering_orders?id=eq.' + r.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ items, updated_at: ts }) });
          out.flagged++;
        }
      }
    }
    out.written = up.length;
    await log({ kind: 'sync', ok: complete && out.parse_failed.length === 0, detail: out });
  } catch (e) {
    out.error = String(e && e.message || e).slice(0, 300);
    await log({ kind: 'sync', ok: false, detail: out }).catch(() => {});
  }
  return out;
}
export { parseOne as _parseOne, tkSig as _tkSig, printAt as _printAt };
