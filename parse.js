// Reads the text of a POS "Deferred Tickets" report and returns catering orders with their items.
// cleanItem() turns a raw ticket item into { item, sub, size, qty, detail } for the Catering breakdown.
// Works in the browser (window.parseDeferred, window.cleanItem) and in Node (module.exports) for testing.
(function (root) {
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const pad = n => String(n).padStart(2, '0');
  const tidy = s => s.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
  const junk = l => /^(https?:|Page \d+ of \d+|\?\s*location|location\s*_?\s*id)/i.test(l) || /2k-designs/i.test(l) || /^\d{1,2}\/\d{1,2}\/\d{2},/.test(l);

  // Item lines sit between the first two "-----" rules of a ticket.
  function parseItems(lines) {
    const rules = [];
    lines.forEach((l, i) => { if (/^-{10,}$/.test(l.replace(/\s/g, ''))) rules.push(i); });
    if (rules.length < 2) return [];
    const out = [];
    let qty = 1, cur = null, sawMod = false;
    for (const l of lines.slice(rules[0] + 1, rules[1])) {
      if (junk(l)) continue;
      const q = l.match(/^\*\*\s*Qty\s*(\d+)\s*Of\s*\*\*$/i);
      if (q) { qty = +q[1]; continue; }
      if (/^\+/.test(l)) { if (cur) { cur.mods.push(tidy(l.slice(1))); sawMod = true; } continue; }
      const m = l.match(/^(.*\S)\s+\(?([\d,]+\.\d{2})\)?$/);
      if (m) {
        cur = { name: tidy(m[1]), qty, price: Number(m[2].replace(/,/g, '')), mods: [], more: '', note: '' };
        out.push(cur); qty = 1; sawMod = false; continue;
      }
      if (cur) {
        if (!sawMod && !cur.more) cur.more = tidy(l);
        else cur.note = tidy((cur.note ? cur.note + ' ' : '') + l);
      }
    }
    return out.filter(i => !/^(Delivery Fee|Party Deposit|Gift Card)/i.test(i.name));
  }

  function parseDeferred(text) {
    const locM = text.match(/Deferred Tickets\s*[—–-]\s*Zazzo'?s\s+(Darien|Westmont)/i);
    const location = locM ? locM[1][0].toUpperCase() + locM[1].slice(1).toLowerCase() : null;
    const re = /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)\s*·\s*Ticket\s*#\s*(\d+)\s*·\s*\$([\d,]+\.\d{2})/g;
    const hits = [];
    let m;
    while ((m = re.exec(text))) hits.push({ m, at: m.index, end: re.lastIndex });
    const out = [], seen = new Set();
    hits.forEach((h, i) => {
      const [, mon, day, yr, hh, mm, ap, ticket, amt] = h.m;
      if (seen.has(ticket)) return;
      seen.add(ticket);
      const body = text.slice(h.end, i + 1 < hits.length ? hits[i + 1].at : undefined);
      let H = +hh % 12; if (ap.toLowerCase() === 'pm') H += 12;
      const type = /\*+\s*(PICK\s*UP|TO\s*GO)\s*\*+/i.test(body) ? 'Pickup'
        : /\*+\s*DELIVERY\s*\*+/i.test(body) ? 'Delivery'
        : /\*+\s*DINE\s*IN\s*\*+/i.test(body) ? 'Dine-in' : null;
      const lines = body.split('\n').map(tidy).filter(Boolean);
      const bad = l => /^(\*|Visa|MasterCard|Amex|Discover|House Account|Print:|Required:|Assigned|https?:|Page \d|-{5})/i.test(l);
      let customer = '';
      const pi = lines.findIndex(l => /^\(\d{3}\)\s*\d{3}-\d{4}/.test(l));
      const di = lines.findIndex(l => /^\d{3}-\d{3}-\d{4}/.test(l));
      if (pi >= 0 && lines[pi + 1] && !bad(lines[pi + 1])) customer = lines[pi + 1].replace(/,$/, '');
      else if (di > 0 && !bad(lines[di - 1])) customer = lines[di - 1];
      else { const ri = lines.findIndex(l => /^Required:/i.test(l)); if (ri >= 0 && lines[ri + 1] && !bad(lines[ri + 1])) customer = lines[ri + 1]; }
      out.push({
        location, ticket, type, customer,
        date: `${yr}-${pad(MON[mon])}-${pad(day)}`,
        time: `${pad(H)}:${mm}`,
        amount: Number(amt.replace(/,/g, '')),
        items: parseItems(lines)
      });
    });
    return out;
  }

  // ---------- clean names for the breakdown ----------
  const WORDS = [
    [/\bChese\b|\bChz\b|\bChez\b/gi, 'Cheese'], [/\bSaus\b/gi, 'Sausage'], [/\bPepp?\b|\bPep\b/gi, 'Pepperoni'],
    [/\bStks?\b|\bSTX\b/gi, 'Sticks'], [/\bChx\b/gi, 'Chicken'], [/\bFngrs?\b|\bfing\b/gi, 'Fingers'],
    [/\bPrtzl\b/gi, 'Pretzel'], [/\bItln\b/gi, 'Italian'], [/\bRstd\b/gi, 'Roasted'],
    [/\bmt bl\b/gi, 'Meatballs'], [/\bAcct\b/gi, ''], [/\bSndwch\b/gi, 'Sandwich'], [/\bMac (n|and|&)\b/gi, 'Mac &']
  ];
  const fix = s => { for (const [a, b] of WORDS) s = s.replace(a, b); return s.replace(/\s{2,}/g, ' ').trim(); };
  const cap = s => s.toLowerCase().replace(/(^|[\s(\/-])([a-z])/g, (_, p, c) => p + c.toUpperCase()).replace(/\bN\b/g, 'n').replace(/\bW\//g, 'w/').replace(/\bBbq\b/g, 'BBQ');
  const SIZE_MODS = /^(Small|Medium|Large|X-?Large|Half|Full)$/i;
  const PIZZA_SKIP = /^(Thin Crust|Double Dough|Pie Cut|Square Cut|Party Cut|Well Done|Light Bake|Extra Crispy)$/i;

  // Salad type words, in the order to test (longer names first)
  const SALAD_TYPES = [
    [/b\.?b\.?q|barbecue/i, 'BBQ Chicken'], [/buff/i, 'Buffalo Chicken'],
    [/(chx|chicken).*(cesr|caesar|ceasar)|(cesr|caesar|ceasar).*(chx|chicken)/i, 'Chicken Caesar'],
    [/cesr|caesar|ceasar/i, 'Caesar'], [/chpd|chopped/i, 'Chopped'], [/spin/i, 'Spinach'],
    [/pasta/i, 'Pasta'], [/tsd|toss|house|hse/i, 'Tossed'], [/greek/i, 'Greek'], [/cobb/i, 'Cobb'], [/italian|itln/i, 'Italian']
  ];

  // returns null to hide the item, or { item, sub, size, qty, detail }
  function cleanItem(it) {
    const mods = (it.mods || []).map(tidy);
    const name = it.name.replace(/([a-z])([A-Z])/g, '$1 $2'), more = it.more || '';

    // Salads: only catering (CT ...) or banquet salads count
    if (/s(a)?l(a)?d\b|\bsld\b/i.test(name)) {
      const isCatering = /^(CT|catering)\b/i.test(name), isBanquet = /\b(BQ|bnqt|banq\w*)\b/i.test(name);
      if (!isCatering && !isBanquet) return null;
      const rest = name.replace(/^(CT|catering)\b|\b(BQ|bnqt|banq\w*)\b|salad|\bsld\b/gi, ' ');
      const t = SALAD_TYPES.find(([re]) => re.test(rest));
      const sub = (t ? t[1] : cap(fix(rest)) || 'Salad') + (isBanquet ? ' (banquet)' : '');
      const size = cap(mods.find(m => SIZE_MODS.test(m)) || '');
      const dressings = mods.filter(m => !SIZE_MODS.test(m)).map(m => /^(house|hse)$/i.test(m) ? 'House' : cap(fix(m)).replace(/Ceasar/i, 'Caesar'));
      return { item: 'Salad', sub, size, qty: it.qty, detail: dressings.join(', ') };
    }

    // Pizza: 18" / 16" Acct Saus / -7" Chese Pizza
    const pz = name.match(/^-?(\d{1,2})"\s*(.*)$/);
    if (pz) {
      let kind = fix(pz[2].replace(/\bPizza\b/i, ''));
      const crust = /crust/i.test(more) && !/^thin crust$/i.test(more) ? cap(more) : '';
      const tops = mods.filter(m => !PIZZA_SKIP.test(m)).map(cap);
      if (!kind) kind = tops.length ? tops.join(', ') : 'Cheese';
      else if (tops.length) kind += ', ' + tops.join(', ');
      const notes = mods.filter(m => PIZZA_SKIP.test(m)).map(cap);
      if (crust) notes.unshift(crust);
      return { item: 'Pizza', sub: cap(kind), size: pz[1] + '"', qty: it.qty, detail: notes.join(', ') };
    }

    // Pans: "Full Pan" then "Mostaccioli"
    const pan = name.match(/^(Full|Half|X-Large|Large|Small)\s+Pan$/i);
    if (pan) return { item: cap(fix(more || 'Pan')), sub: '', size: (/^x-?large$/i.test(pan[1]) ? 'XL' : cap(pan[1])) + ' pan', qty: it.qty, detail: mods.map(cap).join(', ') };

    // Counted pieces: "(100) Chx Fingers", "(3) Bosco Stks", "(501/2)Pretzel STX"
    const pc = name.match(/^\((\d+?)(1\/2)?\)\s*(.+)$/) || name.match(/^(\d+)()\s+(?!oz)(.+)$/i);
    if (pc) {
      const w = /^w\//i.test(more) ? more.replace(/^w\/\s*/i, '') : '';
      return { item: cap(fix(pc[3] + (more && !w ? ' ' + more : ''))), sub: '', size: pc[1] + (pc[2] ? ' half-size' : ' pc'), qty: it.qty, detail: [w && 'w/ ' + cap(w), ...mods.map(cap)].filter(Boolean).join(', ') };
    }

    // Everything else
    const sz = mods.find(m => SIZE_MODS.test(m));
    let item = cap(fix(name + (more && !/^w\//i.test(more) ? ' ' + more : '')));
    let size = sz ? cap(sz) : '';
    const detail = [/^w\//i.test(more) ? 'w/ ' + cap(more.replace(/^w\/\s*/i, '')) : '', ...mods.filter(m => m !== sz).map(cap)].filter(Boolean);
    const oz = item.match(/^(\d+)\s*oz\s*(.+)$/i);
    if (oz) { size = oz[1] + ' oz'; item = cap(oz[2]); }
    const lb = name.match(/^per lb\s+(.+)$/i);
    if (lb) { item = cap(fix(lb[1])); size = 'lb'; }
    item = item.replace(/\s+Tray$/i, '').replace(/^Sausage Peppers?$/i, 'Sausage & Peppers');
    return { item, sub: '', size, qty: it.qty, detail: detail.join(', ') };
  }

  const api = { parseDeferred, cleanItem };
  if (typeof module !== 'undefined') module.exports = api; else { root.parseDeferred = parseDeferred; root.cleanItem = cleanItem; }
})(this);
