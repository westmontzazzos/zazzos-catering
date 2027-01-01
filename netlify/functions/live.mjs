// LIVE sales + labor for the schedule apps (Westmont, Darien, combined).
// - Kitchen Magic key stays here on the server; the apps never see it.
// - Locked: the request must carry the Private Report PIN (checked here, server-side).
//   Too many wrong PINs from one address = locked out for an hour.
// - Cache: live-stats / live-labor at most once per 2 minutes per store, today's open catering list once per 5 minutes.
//   Phones only ask while the Live screen is open and visible, and stop on their own after 20 minutes.
// - Catering: Kitchen Magic counts a catering ticket when it goes live in the morning. We take those out
//   and add each ticket back at its own order time, so sales follow when the food actually goes out.
// - Employee names are returned to the PIN holder only and never logged or stored.
import { createHash } from 'node:crypto';
import parseApi from '../../parse.js';
const { parseDeferred } = parseApi;
// card / payment lines never leave the server
const PAYRE = /^(visa|master\s*card|mastercard|amex|american express|discover|cash|check|house account|gift card|credit|debit)\b|\(balance|^\*{3,}\s*\d*$|^balance owing|^(acct|account|card)\s*(#|no|number)|x{4,}\d{2,4}|\*{4,}\d{2,4}|^auth|^approval|^ref\s*#|^tip\b/i;
// a receipt laid out the way the catering app shows a ticket: header lines, items, charges, footer
function shapeReceipt(store, num, amount, text) {
  if (!text) return null;
  const clean = String(text).replace(/\r/g, '').split('\n').filter(l => !PAYRE.test(l.trim()) || /fee|surcharge|discount|charge|comp\b/i.test(l)).join('\n');
  let p = null;
  try { p = parseDeferred(`Deferred Tickets — Zazzo's ${store}\nWed, Jan 1, 2025 12:00 pm · Ticket #${num} · $${Number(amount || 0).toFixed(2)}\n${clean}\n`)[0] || null; } catch {}
  const L = clean.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const d1 = L.findIndex(l => /^-{5}/.test(l)), ti = L.findIndex(l => /^Total -?\(?\$?[\d,]+\.\d{1,2}/i.test(l));
  if (!p || !(p.items || []).length) return { raw: clean };
  return { type: p.type || null, head: d1 > 0 ? L.slice(0, d1) : [], items: (p.items || []).map(i => ({ qty: i.qty, name: i.name, more: i.more, mods: i.mods, note: i.note, price: i.price, parts: (i.comps || []).map(c => (c.qty > 1 ? c.qty + ' × ' : '') + c.name + ((c.mods || []).length ? ' (' + c.mods.join(', ') + ')' : '') + (c.more ? ' ' + c.more : '')) })),
    charges: p.charges || null, foot: ti >= 0 ? L.slice(ti + 1).filter(l => !/^-{5}/.test(l)) : [] };
}

const PIN_HASH = '63687b3c8db8b41b4137682a27eb99f14c9e1c8ebe08584537f605846aca2a1f'; // sha256 of the Private Report PIN
const ORIGINS = ['https://zazzos-scheduling.netlify.app', 'https://darien-schedule-app.netlify.app', 'https://zazzos-catering.netlify.app'];
const LOC = { '14796': 'Westmont', '14866': 'Darien' };
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MEM = (() => { const m = new Map(); return { get: async (k) => m.has(k) ? JSON.parse(m.get(k)) : null, setJSON: async (k, v) => { m.set(k, JSON.stringify(v)); } }; })();
const VOID_AT = new Map(), OPEN_AT = new Map();
// when an open ticket was rung: the first date and time printed on its receipt, else its last edit (store-local "YYYY-MM-DDTHH:MM")
const tkAt = (t) => { const m = String(t.text_copy || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)/i);
  if (m) { let h = +m[4] % 12; if (/pm/i.test(m[6])) h += 12; return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T${String(h).padStart(2, '0')}:${m[5]}`; }
  return t.last_edited ? String(t.last_edited).slice(0, 16) : null; };
const localStamp = (ms, tz) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
// overdue: pickup still open after 30 minutes, delivery not out the door after an hour, dine-in still open after an hour and a half (deferred tickets never count)
const isLate = (g, m) => m != null && ((g === 'pickup' && m > 30) || (g === 'delivery' && m > 60) || (g === 'dinein' && m > 90));
// a ticket the receipt marks as a timed (future) order is never overdue
const isTimed = (t) => /timed\s*order|future\s*order|was\s+deferred|required\s*:/i.test(String(t.text_copy || ''));
const minsAgo = (stamp, nowStamp) => stamp ? (Date.parse(nowStamp + ':00Z') - Date.parse(stamp + ':00Z')) / 60000 : null;
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function km(path) {
  const base = env('KM_BASE_URL').replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), 'Authorization': 'Bearer ' + env('KM_CLIENT_KEY') }, signal: ctl.signal });
      let body = null; try { body = await r.json(); } catch {}
      if (r.status === 200) return { ok: true, body };
      if (r.status === 401) return { ok: false, status: 401, code: 'unauthorized' };           // never retry
      if (r.status === 429) return { ok: false, status: 429, code: body?.code, retry: +(r.headers.get('retry-after') || 60) };
      if ((r.status >= 500) && attempt < 3) { await sleep(1000 * 2 ** attempt + Math.random() * 500); continue; }
      return { ok: false, status: r.status, code: body?.code || null, request_id: body?.request_id || r.headers.get('x-request-id') };
    } catch (e) { if (attempt === 3) return { ok: false, status: 'timeout' }; }
    finally { clearTimeout(t); }
  }
}

const cors = (origin) => ({ 'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0], 'Access-Control-Allow-Headers': 'x-live-pin, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin', 'Cache-Control': 'no-store' });

// net sales of a catering ticket the way Kitchen Magic counts it: subtotal + delivery charge (no tax, fees, tips)
function cateringNet(o) {
  const ch = (o.items || []).find(i => i && i.__charges)?.__charges;
  if (Array.isArray(ch)) {
    const get = (re) => ch.filter(([k]) => re.test(k)).reduce((s, [, v]) => s + (+v || 0), 0);
    const sub = get(/^subtotal$/i);
    if (sub) return Math.round((sub + get(/delivery/i) + get(/discount|coupon|comp\b|promo/i)) * 100) / 100; // discounts are negative lines
  }
  return +o.amount || 0;
}

async function loadStore(cache, code, nowMs, force, age) {
  const AGE = force ? 60000 : (age || 120000); // a forced refresh still asks Kitchen Magic at most once a minute per store
  const key = 'store-' + code;
  let c = await cache.get(key, { type: 'json' }).catch(() => null);
  if (c?.blockedUntil && nowMs < c.blockedUntil) return c;
  const fresh = (t, ms) => t && nowMs - t < ms;
  let changed = false;
  if (!fresh(c?.liveAt, AGE)) {
    const s = await km(`/api/v1/stores/${code}/live-stats`);
    const l = s.status === 429 ? s : await km(`/api/v1/stores/${code}/live-labor`);
    if (s.ok && l.ok && s.body?.data && l.body?.data) { c = { ...(c || {}), stats: s.body.data, labor: l.body.data, statsMeta: s.body.meta, notices: [...(s.body.notices || []), ...(l.body.notices || [])], liveAt: nowMs, err: null }; changed = true; }
    else { const e = !s.ok ? s : !l.ok ? l : { status: 'empty', code: null }; c = { ...(c || {}), err: { status: e.status, code: e.code }, blockedUntil: e.status === 429 ? nowMs + (e.retry || 60) * 1000 : (e.status === 401 ? nowMs + 3600000 : c?.blockedUntil) }; changed = true; }
  }
  if (!c?.err && c?.stats && !fresh(c?.openAt, AGE)) { // which catering already fired: checked as often as sales
    const d = await km(`/api/v1/deferred-tickets?store=${code}&required_from=${c.stats.business_date}&required_to=${c.stats.business_date}&view=summary`);
    if (d.ok) { c.openToday = (d.body.data || []).map(t => t.ticket_number).filter(Boolean); c.openAt = nowMs; changed = true; }
  }
  if (!c?.err && c?.stats && !fresh(c?.otAt, AGE)) { // open tickets: only when they were rung is kept here, never the receipt
    const o = await km(`/api/v1/stores/${code}/open-tickets`);
    if (o.ok) { c.openTk = (o.body.data || []).map(t => ({ n: t.ticket_number, at: tkAt(t), g: t.group || null, timed: isTimed(t) })); c.otAt = nowMs; changed = true; }
    else if (o.status === 403) { c.openTk = null; c.otAt = nowMs; c.otErr = 'not_granted'; changed = true; }
  }
  if (changed) await cache.setJSON(key, c).catch(() => {});
  return c;
}

export default async (req) => {
  const origin = req.headers.get('origin') || '';
  const H = cors(origin);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
  const cache = MEM; // shared by every request this server handles; phones only poll while the screen is open (max 20 min)
  const ip = (req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || 'x').split(',')[0].trim();
  const now = Date.now();
  // PIN lock with lockout
  const failKey = 'fail-' + sha(ip).slice(0, 16);
  const fails = await cache.get(failKey, { type: 'json' }).catch(() => null) || { n: 0, t: now };
  // LABOR COLOR for the home screen word "Zazzo's" (no PIN): only 'over', 'under' or null — no amounts.
  // Uses Kitchen Magic numbers up to 10 minutes old so a screen left open all day costs few requests.
  { const fq = new URL(req.url).searchParams.get('flag');
    if (fq) {
      const code = Object.keys(LOC).find(k => LOC[k] === fq); if (!code) return Response.json({ flag: null }, { headers: H });
      try {
        const c = await loadStore(cache, code, now, false, 600000), lab = c?.labor?.labor, day = c?.stats?.business_date;
        if (!lab || !day) return Response.json({ flag: null }, { headers: H });
        const svc = env('SUPABASE_SERVICE_KEY');
        // CLOSED: nobody on the clock, or the day's end-of-day report is already saved (no extra Kitchen Magic requests)
        if (!(+c.labor.on_the_clock > 0)) return Response.json({ flag: 'closed' }, { headers: H });
        const eod = await fetch(`${SB}/rest/v1/km_sync_log?select=id&kind=eq.day_file&detail->>store=eq.${fq}&detail->>business_date=eq.${day}&limit=1`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(x => x.ok ? x.json() : []).catch(() => []);
        if (eod.length) return Response.json({ flag: 'closed' }, { headers: H });
        const pr = await fetch(`${SB}/rest/v1/km_sync_log?select=detail&kind=eq.live_proj&detail->>store=eq.${fq}&detail->>week_start=lte.${day}&order=id.desc&limit=4`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(x => x.ok ? x.json() : []);
        let slots = null; for (const row of pr) { const d = (row.detail.days || []).find(x => x.date === day); if (d) { slots = d.slots; break; } }
        if (!slots) return Response.json({ flag: null }, { headers: H });
        const tz = c.statsMeta?.stores?.[0]?.time_zone || 'America/Chicago';
        const t = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(c.liveAt || now));
        const m = (+t.slice(0, 2)) * 60 + (+t.slice(3, 5));
        let proj = 0; for (let k = 0; k < 48; k++) { const lo = Math.max(0, k * 30), hi = Math.min(m, k * 30 + 30); if (hi > lo) proj += (+slots[k] || 0) * (hi - lo) / 30; }
        // total labor so far (hourly + salary up to now) vs projected total so far (projected hourly + the same salary up to now)
        const sal = (+lab.salary_amount || 0) * m / 1440, act = (+lab.hourly_amount || 0) + sal, pj = proj + sal;
        return Response.json({ flag: act > pj ? 'over' : 'under' }, { headers: H });
      } catch { return Response.json({ flag: null }, { headers: H }); }
    } }
  if (fails.n >= 10 && now - fails.t < 3600000) return Response.json({ error: 'locked', message: 'Too many wrong PINs. Try again in an hour.' }, { status: 429, headers: H });
  // accept the PIN even if a phone sends it with the *667 'remember me' code or spaces in front
  const pin = (req.headers.get('x-live-pin') || '').replace(/^\s*\*6{1,2}7/, '').replace(/\D/g, '');
  if (sha('zazzos-live|' + pin) !== PIN_HASH) {
    await cache.setJSON(failKey, { n: (now - fails.t < 3600000 ? fails.n : 0) + 1, t: now - fails.t < 3600000 ? fails.t : now }).catch(() => {});
    return Response.json({ error: 'pin' }, { status: 401, headers: H });
  }

  // PROJECTED LABOR sent by a schedule app (PIN holders only): wages per half hour for each day of the week,
  // worked out there from the schedule with the Heat Map's rates. Kept as numbers only, no names.
  if (req.method === 'POST') {
    let b = null; try { b = await req.json(); } catch {}
    const okDay = (d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Array.isArray(d.slots) && d.slots.length === 48 && d.slots.every(x => typeof x === 'number' && x >= 0 && x < 20000);
    if (!b || !['Darien', 'Westmont'].includes(b.store) || !/^\d{4}-\d{2}-\d{2}$/.test(b.week_start || '') || !Array.isArray(b.days) || b.days.length !== 7 || !b.days.every(okDay))
      return Response.json({ error: 'bad' }, { status: 400, headers: H });
    const svc = env('SUPABASE_SERVICE_KEY'), SH = { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json' };
    const days = b.days.map(d => ({ date: d.date, slots: d.slots.map(x => Math.round(x * 100) / 100) }));
    const last = await fetch(`${SB}/rest/v1/km_sync_log?select=detail&kind=eq.live_proj&detail->>store=eq.${b.store}&detail->>week_start=eq.${b.week_start}&order=id.desc&limit=1`, { headers: SH }).then(x => x.ok ? x.json() : []).catch(() => []);
    if (last[0] && JSON.stringify(last[0].detail.days) === JSON.stringify(days)) return Response.json({ ok: true, same: true }, { headers: H });
    await fetch(`${SB}/rest/v1/km_sync_log`, { method: 'POST', headers: { ...SH, Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'live_proj', ok: true, detail: { store: b.store, week_start: b.week_start, at: new Date(now).toISOString(), days } }) }).catch(() => {});
    return Response.json({ ok: true }, { headers: H });
  }

  // ONE CATERING TICKET as saved in the catering app, for the half-hour breakdown. Shown to the PIN holder only, never logged.
  { const u = new URL(req.url).searchParams, cq = u.get('cticket');
    if (cq) {
      const L = Object.values(LOC).find(x => x === cq), tk = String(u.get('t') || ''), dq = String(u.get('d') || '');
      if (!L || !/^\d{1,8}$/.test(tk) || !/^\d{4}-\d{2}-\d{2}$/.test(dq)) return Response.json({ error: 'bad' }, { status: 400, headers: H });
      const svc = env('SUPABASE_SERVICE_KEY');
      const o = (await fetch(`${SB}/rest/v1/catering_orders?select=order_type,customer,event_date,event_time,amount,items&location=eq.${L}&event_date=eq.${dq}&ticket=eq.${tk}&limit=1`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(r => r.ok ? r.json() : []).catch(() => []))[0];
      if (!o) return Response.json({ error: 'none' }, { headers: H });
      const hm12 = (t) => { const [h, m] = String(t || '').slice(0, 5).split(':').map(Number); return isNaN(h) ? '' : ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' am' : ' pm'); };
      const items = (o.items || []).filter(i => i && i.name && !Object.keys(i).some(k => k.startsWith('__'))).map(i => ({ qty: i.qty, name: i.name, more: i.more || '', mods: i.mods || [], note: i.note || '', price: i.price }));
      return Response.json({ receipt: { type: o.order_type || '', head: ['#' + tk + (o.customer ? ' · ' + o.customer : ''), dq + (o.event_time ? ' · ' + hm12(o.event_time) : '')], items, charges: [['Total', +o.amount || 0]] } }, { headers: H });
    } }

  // VOID RECEIPTS for one store, asked for only when someone taps Voids. Receipt text has customer details:
  // it goes straight to the PIN holder and is never logged or saved. At most once a minute per store.
  const vq = new URL(req.url).searchParams.get('voids');
  if (vq) {
    const code = Object.keys(LOC).find(k => LOC[k] === vq || k === vq);
    if (!code) return Response.json({ error: 'store' }, { status: 400, headers: H });
    const hit = VOID_AT.get(code);
    if (hit && now - hit.t < 60000) return Response.json(hit.v, { headers: H }); // held in memory 60 seconds at most
    const r = await km(`/api/v1/stores/${code}/live-stats?include=void_receipts`);
    if (!r.ok) return Response.json({ error: r.status === 403 ? 'not_granted' : 'km', status: r.status, code: r.code || null }, { headers: H });
    const v = r.body?.data?.voids || {};
    const res = { store: LOC[code], count: v.count || 0, amount: v.amount || 0,
      tickets: (v.tickets || []).map(t => ({ ticket: t.ticket_number, amount: t.amount, reason: t.reason, receipt: shapeReceipt(LOC[code], t.ticket_number, t.amount, t.text_copy) })) };
    VOID_AT.set(code, { t: now, v: res });
    return Response.json(res, { headers: H });
  }

  // OPEN TICKET RECEIPTS for one store, only when tapped (win = all, 15 or 60 minutes). Not logged or saved; held 60 s at most.
  // WAITING FOR PICKUP: a manager marks a made pickup ticket as waiting. Saved in our own log only — Kitchen Magic stays read-only.
  const RSVC = () => { const k = env('SUPABASE_SERVICE_KEY'); return { apikey: k, Authorization: 'Bearer ' + k }; };
  const readyOf = async (L, day) => { const rows = await fetch(`${SB}/rest/v1/km_sync_log?select=detail&kind=eq.pickup_ready&detail->>store=eq.${L}&detail->>day=eq.${day}&order=id&limit=2000`, { headers: RSVC() }).then(x => x.ok ? x.json() : []).catch(() => []);
    const m = {}; rows.forEach(r => { const d = r.detail || {}; if (d.on) m[d.ticket] = d.at; else delete m[d.ticket]; }); return m; };
  { const u = new URL(req.url).searchParams, mq = u.get('mark');
    if (mq) {
      const L = Object.values(LOC).find(x => x === mq), tk = String(u.get('t') || ''), on = u.get('on') === '1';
      if (!L || !/^\d{1,8}$/.test(tk)) return Response.json({ error: 'bad' }, { status: 400, headers: H });
      const day = localStamp(now, 'America/Chicago').slice(0, 10), at = new Date(now).toISOString();
      const w = await fetch(`${SB}/rest/v1/km_sync_log`, { method: 'POST', headers: { ...RSVC(), 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ kind: 'pickup_ready', ok: true, detail: { store: L, day, ticket: tk, on, at } }) }).catch(() => null);
      if (!w || !w.ok) return Response.json({ error: 'save' }, { status: 502, headers: H });
      return Response.json({ ok: true, ticket: tk, on, at }, { headers: H });
    } }

  const oq = new URL(req.url).searchParams.get('open');
  if (oq) {
    const code = Object.keys(LOC).find(k => LOC[k] === oq || k === oq);
    if (!code) return Response.json({ error: 'store' }, { status: 400, headers: H });
    const wq = new URL(req.url).searchParams.get('win'), late = wq === 'late', win = late ? 0 : (+wq || 0);
    let hit = OPEN_AT.get(code);
    if (!hit || now - hit.t >= 60000) {
      const r = await km(`/api/v1/stores/${code}/open-tickets`);
      if (!r.ok) return Response.json({ error: r.status === 403 ? 'not_granted' : 'km', status: r.status }, { headers: H });
      hit = { t: now, list: (r.body.data || []).map(t => ({ ticket: t.ticket_number, at: tkAt(t), timed: isTimed(t), group: t.group, type: t.order_type_name, net: t.net_sales, status: t.status, receipt: shapeReceipt(LOC[code], t.ticket_number, t.net_sales, t.text_copy) })) };
      OPEN_AT.set(code, hit);
    }
    const ns = localStamp(now, 'America/Chicago');
    let def = new Set();
    if (late || win) { try { const svc = env('SUPABASE_SERVICE_KEY'); const rows = await fetch(`${SB}/rest/v1/catering_orders?select=ticket&location=eq.${LOC[code]}&event_date=eq.${ns.slice(0, 10)}`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(x => x.ok ? x.json() : []); def = new Set(rows.map(x => +x.ticket)); } catch {} }
    const gq = new URL(req.url).searchParams.get('g');
    const list = hit.list.filter(t => late ? (!def.has(+t.ticket) && !t.timed && (!gq || t.group === gq) && isLate(t.group, minsAgo(t.at, ns))) : ((!gq || t.group === gq) && (!win || (!t.timed && !def.has(+t.ticket) && minsAgo(t.at, ns) != null && minsAgo(t.at, ns) <= win))))
      .map(t => ({ ...t, mins: minsAgo(t.at, ns), timed: !!(t.timed || def.has(+t.ticket)) })).sort((a, b) => late ? (b.mins - a.mins) : String(b.at).localeCompare(String(a.at)));
    const rdy = late ? {} : await readyOf(LOC[code], ns.slice(0, 10));
    return Response.json({ store: LOC[code], win: late ? 'late' : win, tickets: list.map(t => rdy[String(t.ticket)] ? { ...t, ready: rdy[String(t.ticket)] } : t) }, { headers: H });
  }

  // PAST DAY (?day=YYYY-MM-DD): built only from what we saved — the register's end-of-day file and its half-hour report,
  // plus our catering list and any projected labor. Same shape as today so the apps show it the same way.
  const dq = new URL(req.url).searchParams.get('day');
  if (dq && /^\d{4}-\d{2}-\d{2}$/.test(dq)) {
    const svc0 = env('SUPABASE_SERVICE_KEY'), SH0 = { apikey: svc0, Authorization: 'Bearer ' + svc0 };
    const get = (q) => fetch(`${SB}/rest/v1/${q}`, { headers: SH0 }).then(x => x.ok ? x.json() : []).catch(() => []);
    const r2 = (x) => Math.round(x * 100) / 100;
    const res = { as_of: new Date(now).toISOString(), past: true, day: dq, stores: [] };
    for (const code of Object.keys(LOC)) {
      const L = LOC[code];
      const df = (await get(`km_sync_log?select=detail&kind=eq.day_file&detail->>store=eq.${L}&detail->>business_date=eq.${dq}&order=id.desc&limit=1`))[0]?.detail;
      const hh = (await get(`km_sync_log?select=detail&kind=eq.day_halfhour&detail->>store=eq.${L}&detail->>business_date=eq.${dq}&order=id.desc&limit=1`))[0]?.detail;
      if (!df) { res.stores.push({ code, name: L, error: { status: 'not saved' } }); continue; }
      const cat = (await get(`catering_orders?select=ticket,event_time,order_type,customer,amount,items,created_at&location=eq.${L}&event_date=eq.${dq}`))
        .filter(o => !(o.items || []).some(i => i && i.__cancel)).map(o => ({ ticket: +o.ticket, customer: o.customer || '', type: o.order_type || '', time: (o.event_time || '').slice(0, 5), born: o.created_at ? Date.parse(o.created_at) : 0, full: +o.amount || 0, net: cateringNet(o), old: o.created_at && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(o.created_at)) < dq }));
      let projSlots = null;
      for (const row of await get(`km_sync_log?select=detail&kind=eq.live_proj&detail->>store=eq.${L}&detail->>week_start=lte.${dq}&order=id.desc&limit=4`)) { const d = (row.detail.days || []).find(x => x.date === dq); if (d) { projSlots = d.slots; break; } }
      const projFor = (a, b) => { let t = 0; for (let k = 0; k < 48; k++) { const lo = Math.max(a, k * 30), hi = Math.min(b, k * 30 + 30); if (hi > lo) t += projSlots[k] * (hi - lo) / 30; } return t; };
      // half hours: the report's POS sales, with the day's delivery / card fee / surcharge charges spread by each half hour's share,
      // so the half hours add up to the day's net sales exactly
      const rows = (hh?.rows || []).filter(x => x.orders || x.pos_net_sales || x.labor);
      const pos = rows.reduce((t, x) => t + (+x.pos_net_sales || 0), 0), extra = (+df.net_sales || 0) - (+df.pos_net_sales || 0);
      const salDay = (+df.labor?.salaried_cost || 0), hm = (iso) => String(iso).slice(11, 16), mins = (h) => (+h.slice(0, 2)) * 60 + (+h.slice(3, 5));
      const R = rows.map(x => ({ x, a: mins(hm(x.start)), b: mins(hm(x.end)) || 1440, orders: x.orders || 0, net: (+x.pos_net_sales || 0) + (pos > 0 ? extra * (+x.pos_net_sales || 0) / pos : 0) }));
      // CATERING moves to its event time, same as today's Live: take each deferred ticket out of the half hour the register
      // counted it (when it fired) and put it back in the half hour of its event time. The day's total doesn't change.
      const rowAt = (m) => R.find(q => q.a <= m && m < q.b) || (m < (R[0]?.a ?? 0) ? R[0] : R[R.length - 1]);
      if (R.length && cat.length) {
        const loc = (iso) => { const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)); return mins(t); };
        const snaps = (await get(`km_sync_log?select=detail&kind=eq.live_snap&detail->>store=eq.${L}&detail->>business_date=eq.${dq}&order=id.asc`)).map(z => z.detail).filter(z => Array.isArray(z.open_today));
        const groups = new Map(); // fire row -> tickets
        for (const t of cat) {
          // it fired between the last note that still had it waiting and the first that didn't: use the half hour in that
          // window where the register counted the most orders
          let fr = null, prev = 0;
          for (const z of snaps) {
            const zm = loc(z.at);
            if (Date.parse(z.at) >= t.born && !z.open_today.includes(t.ticket)) {
              const win = R.filter(q => q.b > prev && q.a < zm && q.orders > 0);
              fr = win.sort((p1, p2) => p2.orders - p1.orders)[0] || null; break; }
            prev = zm;
          }
          if (!fr) { // no notes for that day: it fired with the morning catering, before the store was busy
            const early = R.filter(q => q.orders > 0 && q.b <= 630); fr = early[0] || null; }
          if (!fr) continue;
          if (!groups.has(fr)) groups.set(fr, []); groups.get(fr).push(t);
        }
        for (const [fr, ts] of groups) {
          const gNet = ts.reduce((u, t) => u + t.net, 0) || 1;
          const take = fr.orders <= ts.length ? fr.net : Math.min(fr.net, gNet); // only catering in that half hour: take all of it
          for (const t of ts) { const amt = take * t.net / gNet, ev = rowAt(t.time ? mins(t.time) : fr.a); fr.net -= amt; ev.net += amt; t.amt = Math.round(amt * 100) / 100; if (fr.orders > 0) { fr.orders--; ev.orders++; } }
        }
      }
      let cn = 0, cl = 0, cp = 0;
      const hourly = R.map(q => {
        const net = r2(Math.max(0, q.net)); cn += net; cl += (+q.x.labor || 0);
        const pj = projSlots ? r2(projFor(q.a, q.b) + salDay * (q.b - q.a) / 1080) : null; if (pj != null) cp += pj;
        return { from: hm(q.x.start), to: hm(q.x.end), orders: q.orders, net, labor: r2(+q.x.labor || 0), cum_net: r2(cn), cum_labor: r2(cl), proj: pj, cum_proj: projSlots ? r2(cp) : null };
      });
      const labTot = +df.labor?.total_cost || r2(cl);
      res.stores.push({ code, name: L, business_date: dq, catering: cat.map(c => ({ ticket: c.ticket, customer: c.customer, type: c.type, time: c.time || null, full: c.full, old: !!c.old, amt: c.amt != null ? c.amt : null })),
        sales: { net: +df.net_sales || 0, total: r2((+df.net_sales || 0) + (+df.tax || 0)), tax: +df.tax || 0, pos_net: +df.pos_net_sales || 0, charges: df.charges || null,
          catering_total: r2(cat.reduce((t, c) => t + c.full, 0)), catering_count: cat.length, catering_open: r2(cat.filter(c => c.old).reduce((t, c) => t + c.full, 0)), catering_open_left: 0, catering_new: r2(cat.filter(c => !c.old).reduce((t, c) => t + c.full, 0)) },
        orders: { total: df.orders?.total || 0, by_type: df.orders_by_type || [] }, voids: df.voids || null, credits: df.credits || null, customers: df.customers || null,
        labor: { total: labTot, salary: salDay, hourly: r2(labTot - salDay), detail: df.labor || null },
        // full-day projected hourly wages from the scheduling app (null when none was saved for that day)
        proj_hourly: projSlots ? r2(projFor(0, 1440)) : null,
        proj_total: projSlots ? r2(projFor(0, 1440) + salDay) : null,
        on_the_clock: null, open_tickets: null, hourly });
    }
    return Response.json(res, { headers: H });
  }

  const out = { as_of: new Date(now).toISOString(), stores: [] };
  // today's catering from our own catering tracker (not cancelled, not made at the other store)
  const svc = env('SUPABASE_SERVICE_KEY');
  for (const code of Object.keys(LOC)) {
    const c = await loadStore(cache, code, now, new URL(req.url).searchParams.get('fresh') === '1');
    const L = LOC[code];
    if (!c?.stats) { out.stores.push({ code, name: L, error: c?.err || { status: 'no data' } }); continue; }
    const day = c.stats.business_date;
    let cat = [];
    try {
      const rows = await fetch(`${SB}/rest/v1/catering_orders?select=ticket,event_time,order_type,amount,customer,items,created_at&location=eq.${L}&event_date=eq.${day}`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(r => r.ok ? r.json() : []);
      // a ticket made at the other store still rings in this store's register, so it stays here
      cat = rows.filter(o => !(o.items || []).some(i => i && i.__cancel)).map(o => ({ ticket: o.ticket, customer: o.customer || '', time: o.event_time, type: o.order_type, full: +o.amount || 0, net: cateringNet(o), born: o.created_at ? Date.parse(o.created_at) : 0 }));
    } catch {}
    // store-local clock
    const tz = c.statsMeta?.stores?.[0]?.time_zone || 'America/Chicago';
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(now));
    const open = new Set(c.openToday || []);
    const r2 = (x) => Math.round(x * 100) / 100;
    const kmNet = +c.stats.net_sales.amount || 0;
    const lab = c.labor.labor;
    const loc = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
    let snaps = [];
    try { snaps = (await fetch(`${SB}/rest/v1/km_sync_log?select=detail&kind=eq.live_snap&ok=eq.true&detail->>store=eq.${L}&detail->>business_date=eq.${day}&order=id.asc`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(r => r.ok ? r.json() : [])).map(x => x.detail); } catch {}
    const pts = snaps.concat([{ at: new Date(now).toISOString(), km_net: kmNet, orders: c.stats.orders.total || 0, hourly: +lab.hourly_amount, salary: +lab.salary_amount, total: +lab.total_amount, open_today: c.openToday || null, now: true }]);
    // a ticket has fired at a point once it existed and is no longer waiting in the register
    const firedAt = (t, p) => { const op = p.open_today ? new Set(p.open_today) : open; return Date.parse(p.at) >= t.born && !op.has(+t.ticket); };
    // use what the register actually counted for a ticket: when tickets fire between two notes with no other orders,
    // the register's jump is exactly what they counted (split by receipt size). Otherwise fall back to the receipt.
    for (const t of cat) t.km = t.net;
    { let a = { km_net: 0, orders: 0, at: pts[0]?.at, fired: new Set() };
      for (const p of pts) {
        const f = new Set(cat.filter(t => firedAt(t, p)).map(t => t.ticket));
        const here = cat.filter(t => f.has(t.ticket) && !a.fired.has(t.ticket));
        const dOrd = (p.orders || 0) - (a.orders || 0), dNet = (+p.km_net || 0) - (+a.km_net || 0);
        if (here.length && dOrd === here.length && dNet > 0) { const sum = here.reduce((s2, t) => s2 + t.net, 0) || 1; for (const t of here) t.km = r2(dNet * t.net / sum); }
        a = { km_net: p.km_net, orders: p.orders, fired: f };
      } }
    for (const t of cat) { t.fired = firedAt(t, pts[pts.length - 1]); t.due = (t.time || '99:99').slice(0, 5) <= hm; }
    const firedNet = r2(cat.filter(t => t.fired).reduce((s, t) => s + t.km, 0));
    const dueNet = r2(cat.filter(t => t.due).reduce((s, t) => s + t.km, 0));
    // what's left after taking out fired catering: under $1 is just rounding from splitting the register's jump across tickets
    // the register's live feed has no tax, so the total with tax (what customers pay, the catering app's number) uses
    // this store's tax rate from its last closed day: tax / net sales
    let taxRate = 0;
    try { const ld = (await fetch(`${SB}/rest/v1/km_sync_log?select=detail->tax,detail->net_sales&kind=eq.day_file&detail->>store=eq.${L}&order=detail->>business_date.desc&limit=1`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(x => x.ok ? x.json() : []))[0];
      if (ld && +ld.net_sales > 0) taxRate = Math.round((+ld.tax / +ld.net_sales) * 10000) / 10000; } catch {}
    const left = kmNet - firedNet;
    const adjNet0 = Math.max(0, r2((Math.abs(left) < 1 ? 0 : left) + dueNet));
    // MATCH LY: the register's live net leaves out card fees and some delivery charges that its end-of-day net (what LY and
    // past days use) includes. Once today's end of day is saved, use its real net; until then add this store's average
    // gap over its last 14 closed days (end-of-day net vs the last live net we saw that day).
    let netF = 1, netEst = null, netClosed = false;
    try {
      const gk = 'gap-' + L + '-' + day; let g = cache[gk];
      if (!g || now - g.t > 3600000) {
        const H2 = { headers: { apikey: svc, Authorization: 'Bearer ' + svc } };
        const dfs = await fetch(`${SB}/rest/v1/km_sync_log?select=detail->business_date,detail->net_sales&kind=eq.day_file&detail->>store=eq.${L}&detail->>business_date=lte.${day}&order=detail->>business_date.desc&limit=15`, H2).then(x => x.ok ? x.json() : []);
        const todayDf = dfs.find(d => d.business_date === day), past = dfs.filter(d => d.business_date < day).slice(0, 14);
        let rate = null;
        if (past.length) {
          const lo = past[past.length - 1].business_date;
          const sn = await fetch(`${SB}/rest/v1/km_sync_log?select=detail->business_date,detail->km_net&kind=eq.live_snap&ok=eq.true&detail->>store=eq.${L}&detail->>business_date=gte.${lo}&detail->>business_date=lt.${day}&order=id.asc&limit=5000`, H2).then(x => x.ok ? x.json() : []);
          const lastLive = {}; for (const r of sn) if (+r.km_net > 0) lastLive[r.business_date] = +r.km_net;
          let gap = 0, base = 0; for (const d of past) if (lastLive[d.business_date] && +d.net_sales > 0) { gap += +d.net_sales - lastLive[d.business_date]; base += lastLive[d.business_date]; }
          if (base > 0) rate = gap / base;
        }
        g = cache[gk] = { t: now, rate, closedNet: todayDf ? +todayDf.net_sales : null };
      }
      if (g.closedNet && kmNet > 0) { netF = g.closedNet / kmNet; netClosed = true; }
      else if (g.rate != null && g.rate > 0) { netF = 1 + g.rate; netEst = Math.round(g.rate * 10000) / 100; }
    } catch {}
    const adjNet = r2(adjNet0 * netF);
    // opened with = on the books before midnight (store time); came in today = placed today for today
    const ldate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    const catOld = cat.filter(t => t.born && ldate(t.born) < day), catNew = cat.filter(t => !(t.born && ldate(t.born) < day));
    // PROJECTED labor for today, from the latest schedule the store's app sent (wages per half hour)
    let projSlots = null;
    try {
      const pr = await fetch(`${SB}/rest/v1/km_sync_log?select=detail&kind=eq.live_proj&detail->>store=eq.${L}&detail->>week_start=lte.${day}&order=id.desc&limit=4`, { headers: { apikey: svc, Authorization: 'Bearer ' + svc } }).then(x => x.ok ? x.json() : []);
      for (const row of pr) { const d = (row.detail.days || []).find(x => x.date === day); if (d) { projSlots = d.slots; break; } }
    } catch {}
    const projFor = (a, b) => { let t = 0; for (let k = 0; k < 48; k++) { const lo = Math.max(a, k * 30), hi = Math.min(b, k * 30 + 30); if (hi > lo) t += projSlots[k] * (hi - lo) / 30; } return t; };
    // HOURLY: half-hour rows from the saved snapshots (km-snap), plus right now
    let hourly = [];
    try {
      const adj = (p) => { const hmP = loc(p.at);
        const lf = p.km_net - cat.filter(t => firedAt(t, p)).reduce((s2, t) => s2 + t.km, 0);
        return Math.max(0, r2((Math.abs(lf) < 1 ? 0 : lf) + cat.filter(t => (t.time || '99:99').slice(0, 5) < hmP || (p.now && (t.time || '99:99').slice(0, 5) <= hmP)).reduce((s2, t) => s2 + t.km, 0))); };
      let prev = { hm: '00:00', net: 0, orders: 0, hourly: 0, mins: 0 };
      for (const p of pts) {
        const hmP = loc(p.at), net = adj(p), mins = (+hmP.slice(0, 2)) * 60 + (+hmP.slice(3, 5));
        if (mins <= prev.mins) continue;
        const span = Math.max(0, mins - prev.mins);
        hourly.push({ from: prev.hm, to: hmP, now: !!p.now, orders: p.orders - prev.orders, net: r2((net - prev.net) * netF),
          labor: r2((p.hourly - prev.hourly) + (p.salary || 0) * span / 1440), cum_net: r2(net * netF), cum_labor: r2(p.hourly + (p.salary || 0) * mins / 1440),
          proj: projSlots ? r2(projFor(prev.mins, mins) + (p.salary || 0) * span / 1440) : null, cum_proj: projSlots ? r2(projFor(0, mins) + (p.salary || 0) * mins / 1440) : null });
        prev = { hm: hmP, net, orders: p.orders, hourly: p.hourly, mins };
      }
      // the first row covers midnight to the first note; mark it when notes started late in the day
      if (hourly.length && snaps.length === 0) hourly = [];
    } catch {}
    // pickup tickets a manager marked waiting for pickup (still open in Kitchen Magic)
    const rdyM = c.openTk ? await readyOf(L, localStamp(now, 'America/Chicago').slice(0, 10)) : {};
    out.stores.push({
      code, name: L, business_date: day, local_time: hm,
      last_upload_at: c.statsMeta?.stores?.[0]?.last_upload_at || null, fetched_at: new Date(c.liveAt).toISOString(),
      orders: c.stats.orders, voids: { count: c.stats.voids.count, amount: c.stats.voids.amount, by_reason: c.stats.voids.by_reason },
      sales: { km_net: kmNet, net: adjNet, net_est_pct: netEst, net_closed: netClosed, tax_rate: taxRate, total: r2(adjNet * (1 + taxRate)), catering_total: r2(cat.reduce((s, t) => s + t.full, 0)), catering_count: cat.length, catering_counted: r2(cat.filter(t => t.due).reduce((s, t) => s + t.full, 0)), catering_open: r2(catOld.reduce((s, t) => s + t.full, 0)), catering_open_count: catOld.length, catering_open_left: r2(catOld.filter(t => !t.due).reduce((s, t) => s + t.full, 0)), catering_new: r2(catNew.reduce((s, t) => s + t.full, 0)), catering_new_count: catNew.length, catering_fired: firedNet },
      catering: cat.map(t => ({ ...t, net: t.full, old: catOld.includes(t), amt: t.due ? t.km : null })).sort((a, b) => (a.time || '').localeCompare(b.time || '')), // shown at full ticket total
      labor: { hourly: +lab.hourly_amount, salary: +lab.salary_amount, total: +lab.total_amount, salaried: lab.salaried_employees,
        pct_km: +lab.total_percent_of_net_sales, pct: adjNet > 0 ? r2(+lab.total_amount / adjNet * 100) : 0 },
      on_the_clock: c.labor.on_the_clock,
      open_tickets: c.openTk ? (() => { const ns = localStamp(now, tz), def = new Set(cat.map(t => +t.ticket)); const a = c.openTk.filter(t => !t.timed && !def.has(+t.n)).map(t => minsAgo(t.at, ns)); // timed / deferred tickets aren't 'busy right now'
        const od = c.openTk.filter(t => !def.has(+t.n) && !t.timed && isLate(t.g, minsAgo(t.at, ns)));
        return { now: c.openTk.length, m15: a.filter(x => x != null && x <= 15).length, m60: a.filter(x => x != null && x <= 60).length,
          late: od.length, late_pickup: od.filter(t => t.g === 'pickup').length, late_delivery: od.filter(t => t.g === 'delivery').length, late_dinein: od.filter(t => t.g === 'dinein').length, waiting_pickup: c.openTk.filter(t => t.g === 'pickup' && rdyM[String(t.n)]).length }; })() : null,
      shifts: (c.labor.shifts || []).map(s => ({ name: s.employee_name, job: s.job, in: s.clock_in, out: s.clock_out, on: s.on_the_clock, hours: +s.hours, del: s.delivery_orders, din: s.dinein_orders })),
      hourly, notices: c.notices || [], error: c.err || null,
    });
  }
  return Response.json(out, { headers: H });
};
