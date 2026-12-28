// ITEM SALES + MODIFIER SALES for the Darien liquor inventory app (read-only).
// - Same pattern as Live: the Kitchen Magic key stays on this site (KM_BASE_URL, KM_CLIENT_ID, KM_CLIENT_KEY);
//   the inventory app never sees it.
// - Locked: the request must carry the Private Report PIN (same PIN and same lockout as Live, checked here).
// - Whitelisted: only the store list, item-sales and modifier-sales can be asked for. GET only.
// - ONE Kitchen Magic request per call. The app sends them one at a time, at least 2.5 s apart.
// - Cache: the same answer is kept for 10 minutes, so pressing Pull twice does not spend the shared
//   5,000-a-day limit twice. Item sales cover closed days only.
// - Nothing is logged but status, code and request id. No receipt text, names or keys.
import { createHash } from 'node:crypto';

const PIN_HASH = '63687b3c8db8b41b4137682a27eb99f14c9e1c8ebe08584537f605846aca2a1f'; // sha256 of the Private Report PIN (same as live.mjs)
const ORIGINS = ['https://darien-liquor-app.netlify.app', 'https://zazzos-liquor.netlify.app', 'https://zazzos-catering.netlify.app']; // Darien app, Westmont app, catering
const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k] ?? '').trim();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, STORE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PATH = { 'item-sales': 'item-sales', 'modifier-sales': 'modifier-sales' };

const FAILS = new Map(), CACHE = new Map();
const TTL = 10 * 60 * 1000;

const cors = (origin) => ({ 'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0], 'Access-Control-Allow-Headers': 'x-live-pin, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Vary': 'Origin', 'Cache-Control': 'no-store' });

export default async (req) => {
  const origin = req.headers.get('origin') || '';
  const H = cors(origin);
  const out = (body) => Response.json(body, { headers: H });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
  if (req.method !== 'GET') return out({ ok: false, status: 405, code: 'method_not_allowed' });

  const now = Date.now();
  const ip = (req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || 'x').split(',')[0].trim();
  const failKey = sha(ip).slice(0, 16);
  const f = FAILS.get(failKey) || { n: 0, t: now };
  if (f.n >= 10 && now - f.t < 3600000) return out({ ok: false, status: 429, code: 'locked', message: 'Too many wrong PINs. Try again in an hour.' });
  const pin = (req.headers.get('x-live-pin') || '').replace(/^\s*\*6{1,2}7/, '').replace(/\D/g, '');
  if (sha('zazzos-live|' + pin) !== PIN_HASH) {
    FAILS.set(failKey, { n: (now - f.t < 3600000 ? f.n : 0) + 1, t: now - f.t < 3600000 ? f.t : now });
    return out({ ok: false, status: 401, code: 'app_unauthorized', message: 'PIN missing or wrong.' });
  }
  FAILS.delete(failKey);

  if (!env('KM_BASE_URL') || !env('KM_CLIENT_ID') || !env('KM_CLIENT_KEY')) return out({ ok: false, status: 500, code: 'not_configured', message: 'Kitchen Magic is not set up on the catering site.' });

  const q = new URL(req.url).searchParams;
  const op = q.get('op');
  let path;
  if (op === 'stores') path = '/api/v1/stores';
  else if (Object.prototype.hasOwnProperty.call(PATH, op || '')) {
    const store = q.get('store') || '', from = q.get('from') || '', to = q.get('to') || '', cat = q.get('category');
    if (!STORE_RE.test(store) || !DATE_RE.test(from) || !DATE_RE.test(to)) return out({ ok: false, status: 400, code: 'invalid_request', message: 'Bad store or dates.' });
    const p = new URLSearchParams({ from, to });
    if (cat) { if (cat.length > 60 || /[\u0000-\u001f]/.test(cat)) return out({ ok: false, status: 400, code: 'invalid_request', message: 'Bad category.' }); p.append('category', cat); }
    path = `/api/v1/stores/${encodeURIComponent(store)}/${PATH[op]}?${p.toString()}`;
  } else return out({ ok: false, status: 400, code: 'invalid_request', message: 'Unknown op.' });

  const hit = CACHE.get(path);
  if (hit && now - hit.t < TTL) return out({ ...hit.v, cached: true });

  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(env('KM_BASE_URL').replace(/\/+$/, '') + path, { headers: { 'X-KitchenMagic-Client-Id': env('KM_CLIENT_ID'), Authorization: 'Bearer ' + env('KM_CLIENT_KEY'), Accept: 'application/json' }, signal: ctl.signal });
    const requestId = r.headers.get('x-request-id') || null;
    let body = null; try { body = await r.json(); } catch {}
    if (!r.ok) {
      const ra = r.headers.get('retry-after');
      console.log('km-sales', op, r.status, body?.code || '', requestId);
      return out({ ok: false, status: r.status, code: body?.code || 'error', request_id: requestId || body?.request_id || null, retry_after: ra ? Number(ra) : null });
    }
    console.log('km-sales', op, r.status, requestId);
    const v = { ok: true, status: 200, request_id: requestId, data: body.data, notices: body.notices || [], remaining: r.headers.get('ratelimit-remaining') };
    if (CACHE.size > 50) CACHE.clear();
    CACHE.set(path, { t: now, v });
    return out(v);
  } catch (e) {
    console.log('km-sales', op, 'network', e && e.name);
    return out({ ok: false, status: 504, code: 'request_timeout' });
  } finally { clearTimeout(timer); }
};
