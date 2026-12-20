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
    const PKGRE = /package|sports pack|buffet|family style|pizza and pasta|pasta pack/i;
    const body = lines.slice(rules[0] + 1, rules[1]).filter(l => !junk(l));
    const priced = l => /^(.*\S)\s+\(?([\d,]+\.\d{2})\)?$/.test(l);
    const isQ = l => /^\*\*\s*Qty\s*(\d+)\s*Of\s*\*\*$/i.test(l);
    const PARTS = /^(veggies|mixed veggies|mashed( pot\w*)?|banquet salad|ctr salad|chopped salad|caesar salad|tossed salad|mostaccioli|spaghetti|fettuccine|penne|rigatoni|garlic bread|4" rolls|rolls|bread|dessert platter|utensils|sausage (&|and) peppers?|mac (n|and|&) chee\w*|wings|italian beef|chicken per piece|broasted chicken)$/i;
    const SIZED = /^(full|half|x-large|large|small)\s+(pan|tray)$|^dozen|^per lb/i;
    let comp = null, cqty = 1, lastPkg = null, inParts = false, half = '';
    for (let k = 0; k < body.length; k++) {
      const l = body[k];
      if (isQ(l)) {
        const n = +l.match(/(\d+)/)[1];
        const next = body.slice(k + 1).find(x => !isQ(x)) || '';
        if (priced(next)) qty = n; else { cqty = n; if (lastPkg) inParts = true; }   // qty for the next priced item, or for a package part
        continue;
      }
      const m = l.match(/^(.*\S)\s+\(?([\d,]+\.\d{2})\)?$/);
      if (m) {
        cur = { name: tidy(m[1]), qty, price: Number(m[2].replace(/,/g, '')), mods: [], more: '', note: '' };
        if (PKGRE.test(cur.name) && !/^catering package$/i.test(cur.name)) { cur.comps = []; lastPkg = cur; }
        out.push(cur); qty = 1; sawMod = false; comp = null; cqty = 1; inParts = false; half = ''; continue;
      }
      // half-and-half pizzas: "First 1/2" / "Second 1/2" mark the next topping
      if (/^(first|second) 1\/2$/i.test(l)) { half = '½ '; continue; }
      // unpriced lines belong to a package: right after it, or package parts printed further down the ticket
      if (lastPkg && !(cur && cur.comps) && !inParts) {
        const sizeLine = /^-?\d{1,2}"$/.test(l);
        const partName = PARTS.test(l) && !(cur && SIZED.test(cur.name) && !cur.more);
        if (sizeLine || partName) inParts = true;
      }
      const pkg = cur && cur.comps ? cur : (inParts ? lastPkg : null);
      if (pkg) {
        if (/^[_\-\s]*$/.test(l)) continue;
        if (/^\+/.test(l)) { (comp && comp.pkg === pkg ? comp : pkg).mods.push(half + tidy(l.slice(1))); half = ''; continue; }
        if (comp && comp.pkg === pkg && !comp.more && /^(thin crust|deep dish|thick)$/i.test(l)) { comp.more = tidy(l); continue; }
        comp = { name: tidy(l), qty: cqty, mods: [], more: '', pkg }; pkg.comps.push(comp); cqty = 1; continue;
      }
      if (/^\+/.test(l)) { if (cur) { cur.mods.push(half + tidy(l.slice(1))); half = ''; sawMod = true; } continue; }
      if (cur) {
        if (!sawMod && !cur.more) cur.more = tidy(l);
        else cur.note = tidy((cur.note ? cur.note + ' ' : '') + l);
      }
    }
    for (const it of out) if (it.comps) it.comps.forEach(c => delete c.pkg);
    // keep the old fields filled for packages so older screens still work
    for (const it of out) if (it.comps && it.comps.length) {
      it.more = it.comps[0].name;
      it.mods = it.comps.flatMap(c => c.mods.length ? c.mods : []);
    }
    const kept = out.filter(i => !/^(Delivery Fee|Party Deposit|Gift Card)/i.test(i.name));
    kept.priceSum = Math.round(out.reduce((s, i) => s + (i.price || 0), 0) * 100) / 100;
    return kept;
  }

  function parseDeferred(text) {
    const locM = text.match(/Deferred Tickets\s*[—–-]\s*Zazzo'?s\s+(Darien|Westmont)/i);
    const location = locM ? locM[1][0].toUpperCase() + locM[1].slice(1).toLowerCase() : null;
    // today's tickets print without a date ("11:00 am · Ticket #20169 · $50.00"): use the report's date
    const gen = text.match(/Report generated:\s*([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s+(\d{4})/i);
    const re = /(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})\s+)?(\d{1,2}):(\d{2})\s*(am|pm)\s*·\s*Ticket\s*#\s*(\d+)\s*·\s*\$([\d,]+\.\d{2})/g;
    const hits = [];
    let m;
    while ((m = re.exec(text))) hits.push({ m, at: m.index, end: re.lastIndex });
    const out = [], seen = new Set();
    hits.forEach((h, i) => {
      let [, mon, day, yr, hh, mm, ap, ticket, amt] = h.m;
      if (!mon) { if (!gen) return; [, mon, day, yr] = gen; }
      if (seen.has(ticket)) return;
      seen.add(ticket);
      const body = text.slice(h.end, i + 1 < hits.length ? hits[i + 1].at : undefined);
      let H = +hh % 12; if (ap.toLowerCase() === 'pm') H += 12;
      // also online orders: "*** ONL-PICKUP ***", "*** ONL-DELIVERY ***"
      const type = /\*+\s*(?:[A-Z]{2,4}[-\s])?(PICK\s*UP|TO\s*GO|CARRY\s*OUT)\s*\*+/i.test(body) ? 'Pickup'
        : /\*+\s*(?:[A-Z]{2,4}[-\s])?DELIVERY\s*\*+/i.test(body) ? 'Delivery'
        : /\*+\s*(?:[A-Z]{2,4}[-\s])?DINE[-\s]*IN\s*\*+/i.test(body) ? 'Dine-in' : null;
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
        // the ticket's own Total line wins; the report header amount is only a fallback
        amount: (() => { const t = lines.map(l => l.match(/^Total\s+(-?\(?[\d,]+\.\d{1,2})\)?$/i)).find(Boolean); return t ? Number(t[1].replace(/[,(]/g, '')) : Number(amt.replace(/,/g, '')); })(),
        items: (() => { const its = parseItems(lines); const st = body.match(/Subtotal\s+([\d,]+\.\d{1,2})/i);
          const sub = st ? Number(st[1].replace(/,/g, '')) : null;
          its.check = { subtotal: sub, read: its.priceSum, ok: sub == null || Math.abs(sub - its.priceSum) < 0.1 };
          its.charges = (() => { const L = body.split('\n').map(s => s.replace(/\s+/g, ' ').trim()); const i = L.findIndex(s => /^Subtotal [\d,]+\.\d{1,2}$/i.test(s)); if (i < 0) return [];
            const ch = []; for (let j = i; j < L.length && j < i + 25; j++) { const m = L[j].match(/^(.+?) (\(?-?\$?[\d,]+\.\d{1,2}\)?)$/); if (!m) continue; const v = Number(m[2].replace(/[$,()-]/g, '')); ch.push([m[1], /[(-]/.test(m[2]) ? -v : v]); if (/^total$/i.test(m[1])) break; } return ch; })();
          return its; })()
      });
      const last = out[out.length - 1]; last.check = last.items.check; last.charges = last.items.charges; last.lines = lines.filter(l => !/^(https?:\/\/|Page \d+ of \d+$)/i.test(l) && !/^https?:|km\.2k-designs/i.test(l)); last.items = Array.from(last.items);
    });
    return out;
  }

  // ---------- clean names for the breakdown ----------
  const WORDS = [
    [/\bChese\b|\bChz\b|\bChez\b/gi, 'Cheese'], [/\bSaus\b/gi, 'Sausage'], [/\bSweet\s+Pep(p|s|pers?)?\b/gi, 'Sweet Peppers'], [/\bPepp?\b|\bPep\b/gi, 'Pepperoni'],
    [/\bStks?\b|\bSTX\b/gi, 'Sticks'], [/\bChx\b/gi, 'Chicken'], [/\bFngrs?\b|\bfing\b/gi, 'Fingers'],
    [/\bPrtzl\b/gi, 'Pretzel'], [/\bItln\b/gi, 'Italian'], [/\bRstd\b/gi, 'Roasted'],
    [/\bmt bl\b/gi, 'Meatballs'], [/\bChs\b/gi, 'Cheese'], [/\bBrdsticks\b/gi, 'Breadsticks'], [/\bLemn\b/gi, 'Lemon'], [/\bChix\b/gi, 'Chicken'], [/\bBwlng\b/gi, 'Bowling'], [/\bPiza\b/gi, 'Pizza'], [/\bSasg\b/gi, 'Sausage'], [/\bSaug\b/gi, 'Sausage'], [/\bDZN\b/gi, 'Dozen'], [/\bIND\b/g, 'Individual'], [/\bCaprs\b/gi, 'Caprese'], [/\bAcct\b/gi, ''], [/\bSndwch\b/gi, 'Sandwich'], [/\bMac (n|and|&)\b/gi, 'Mac &']
  ];
  const fix = s => { for (const [a, b] of WORDS) s = s.replace(a, b); return s.replace(/\s{2,}/g, ' ').trim(); };
  const cap = s => s.toLowerCase().replace(/(^|[\s(\/-])([a-z])/g, (_, p, c) => p + c.toUpperCase()).replace(/\bN\b/g, 'n').replace(/\bW\//g, 'w/').replace(/\bBbq\b/g, 'BBQ').replace(/\bPd\b/g, 'PD').replace(/\bDgn\b/g, 'DGN').replace(/\bByo\b/g, 'BYO');
  // items the app already knows how to read (anything else gets a red "?" on Prep)
  const KNOWN = new Set(['appetizer plate','appetizer tray','baked mostaccioli','blue cheese cup','broasted chicken','calamari','catering package special','catering package','cauliflower crust','cheese fries','cheeseburger','cheesecake','chicken fingers sandwich','chicken parm sandwich','chicken parmesan','chicken sandwich','chicken tetrazzini','chips','chocolate chip cookie','coconut shrimp','dessert tray','dessert tray assorted cookies and brownies','fettuccini alfredo','french fries','fried mushrooms','fried zucchini','fruit tray','garlic bread','gnocchi','grilled veggies','hot pepperoni jar','italian beef','jumbo shrimp','lemon chicken/rice','mac & cheese','meat and cheese tray','meatballs','mini beef','onion rings','pasta sauce','ranch cup','ribs half slab','salmon dinner','sausage','sausage & peppers','soup of the day','sterno/rack','sweet peppers','table cloths','tenderloin','tiramisu','veggie tray',"zazzo's platter"].map(s => s.toLowerCase()));
  const SIZE_MODS = /^(Small|Medium|Large|X-?Large|Half|Full)$/i;
  const PIZZA_SKIP = /^(Thin Crust|Double Dough|Pie Cut|Square Cut|Party Cut|Well Done|Light Bake|Extra Crispy)$/i;

  // Salad type words, in the order to test (longer names first)
  const SALAD_TYPES = [
    [/b\.?b\.?q|barbecue/i, 'BBQ Chicken'], [/buff/i, 'Buffalo Chicken'],
    [/(chx|chicken).*(cesr|caesar|ceasar)|(cesr|caesar|ceasar).*(chx|chicken)/i, 'Chicken Caesar'],
    [/cesr|caesar|ceasar/i, 'Caesar'], [/chpd|chopped/i, 'Chopped'], [/spin/i, 'Spinach'],
    [/pasta/i, 'Pasta'], [/tsd|toss|house|hse/i, 'Tossed'], [/greek/i, 'Greek'], [/capr/i, 'Caprese'], [/cobb/i, 'Cobb'], [/italian|itln/i, 'Italian']
  ];

  // returns null to hide the item, or { item, sub, size, qty, detail }
  function cleanItem(it) {
    let mods = (it.mods || []).map(tidy);
    const name = it.name.replace(/([a-z])([A-Z])/g, '$1 $2');
    let more = it.more || '', note = '';
    // a shouted second line is a kitchen note, not part of the name
    if (/special instructions|ketchup|extra |side if|on side/i.test(more) || (more.length > 14 && more === more.toUpperCase() && /[A-Z]{4}/.test(more))) { note = cap(more); more = ''; }
    if (/^(BYO DESSERT FEE|Sc Upchrg|Service|Delivery|Gratuity)/i.test(name)) return null;
    const withNote = r => { if (note) r.detail = [r.detail, note].filter(Boolean).join(', '); return r; };

    // Packages: name is the package, the second line and add-ons are what's in it
    if (/package|sports pack|buffet|family style|pizza and pasta|pasta pack/i.test(name) && !/^catering package$/i.test(name)) {
      return withNote({ item: cap(fix(name)), sub: '', size: 'people', qty: it.qty, detail: [more, ...mods].filter(Boolean).map(cap).join(', ') });
    }
    // Trays sized Small / Large: "Large Tray" + "Wings"
    const tr = name.match(/^(Small|Large|Half|Full)\s+Tray$/i);
    if (tr) return withNote({ item: cap(fix(more.replace(/\s*tray$/i, '') || 'Tray')) + (/wing/i.test(more) ? ' Tray' : /tray$/i.test(more) ? ' Tray' : ''), sub: '', size: cap(tr[1]), qty: it.qty, detail: mods.map(cap).join(', ') });
    // Chicken by the piece
    if (/^chicken per piece$/i.test(name)) return withNote({ item: (mods.some(m => /broast/i.test(m)) ? 'Broasted ' : '') + 'Chicken', sub: '', size: '', qty: it.qty, detail: mods.filter(m => !/broast/i.test(m)).map(cap).join(', ') });
    // "Open Food" + "UPGRADE TO CHOPPED SALAD"
    if (/^open food$/i.test(name)) return { item: cap(note || more || 'Open Food'), sub: '', size: '', qty: it.qty, detail: '' };
    // Dozen breads
    const dz = name.match(/^(?:dozen|dzn)\s+(.+)$/i);
    if (dz) return withNote({ item: cap(fix(dz[1])), sub: '', size: 'dozen', qty: it.qty, detail: mods.map(cap).join(', ') });
    // 12oz Dressing / 12oz Sauce -> listed with sauces
    const oz2 = name.match(/^(\d+)\s*oz\s*(Dressing|Sauce)$/i);
    if (oz2) return { item: 'SAUCE', sub: mods[0] || oz2[2], size: oz2[1] + ' oz', qty: it.qty, detail: '' };
    const ppl = name.match(/^(.+?)\s+(\d+)\s+people$/i);
    if (ppl) return withNote({ item: cap(fix(ppl[1])), sub: '', size: ppl[2] + ' people', qty: it.qty, detail: '' });
    // DGN individual pizzas
    if (/^DGN IND/i.test(name)) return { item: 'Pizza', sub: 'DGN ' + cap(mods[0] || 'Cheese'), size: (name.match(/\((\d+)\)/) || [, ''])[1] ? name.match(/\((\d+)\)/)[1] + '"' : '', qty: it.qty, detail: '' };

    // Salads: only catering (CT ...) or banquet salads count
    if (/s(a)?l(a)?d\b|\bsld\b/i.test(name)) {
      const isCatering = /^(CT|catering)\b/i.test(name) || /salad tray$/i.test(name), isBanquet = /\b(BQ|bnqt|banq\w*)\b/i.test(name);
      if (!isCatering && !isBanquet) return null;
      const rest = name.replace(/\btray\b/gi, ' ').replace(/^(CT|catering)\b|\b(BQ|bnqt|banq\w*)\b|salad|\bsld\b/gi, ' ');
      const t = SALAD_TYPES.find(([re]) => re.test(rest));
      const sub = (t ? t[1] : cap(fix(rest)) || 'Salad') + (isBanquet ? ' (banquet)' : '');
      const size = cap(mods.find(m => SIZE_MODS.test(m)) || '');
      const dressings = mods.filter(m => !SIZE_MODS.test(m) && !/^catering$/i.test(m)).map(m => /^(house|hse)$/i.test(m) ? 'House' : cap(fix(m)).replace(/Ceasar/i, 'Caesar'));
      return { item: 'Salad', sub, size, qty: it.qty, detail: dressings.join(', ') };
    }

    // Pizza: 18" / 16" Acct Saus / -7" Chese Pizza
    const pz = name.match(/^-?(\d{1,2})"\s*(.*)$/);
    if (pz) {
      let kind = fix(pz[2].replace(/\bPizza\b/i, '').replace(/^thin$/i, ''));
      const isCrust = /crust|deep dish|thin|pan$/i.test(more);
      const crust = isCrust && !/^thin crust$/i.test(more) ? cap(more) : '';
      if (more && !isCrust && !kind) kind = fix(more.replace(/\bPizza\b/i, ''));
      mods = mods.filter(m => !/^thin crust$/i.test(m));
      const tops = mods.filter(m => !PIZZA_SKIP.test(m)).map(cap);
      if (!kind) kind = tops.length ? tops.join(', ') : 'Cheese';
      else if (tops.length) kind += ', ' + tops.join(', ');
      const notes = mods.filter(m => PIZZA_SKIP.test(m)).map(cap);
      if (crust) notes.unshift(crust);
      return withNote({ item: 'Pizza', sub: cap(kind), size: pz[1] + '"', qty: it.qty, detail: notes.join(', ') });
    }

    // Pans: "Full Pan" then "Mostaccioli"
    const pan = name.match(/^(Full|Half|X-Large|Large|Small)\s+Pan$/i);
    if (pan) return withNote({ item: cap(fix(more || note || 'Pan')).replace(/^Baked Mostaccioli$/, 'Mostaccioli'), sub: '', size: (/^x-?large$/i.test(pan[1]) ? 'XL' : cap(pan[1])) + ' pan', qty: it.qty, detail: mods.map(cap).join(', ') });

    // Counted pieces: "(100) Chx Fingers", "(3) Bosco Stks", "(501/2)Pretzel STX"
    const pc = name.match(/^\((\d+?)(1\/2)?\)\s*(.+)$/) || name.match(/^(\d+)()\s+(?!oz)(.+)$/i);
    if (pc) {
      const w = /^w\//i.test(more) ? more.replace(/^w\/\s*/i, '') : '';
      return { item: cap(fix(pc[3] + (more && !w ? ' ' + more : ''))), sub: '', size: pc[1] + (pc[2] ? ' half-size' : ' pc'), qty: it.qty, detail: [w && 'w/ ' + cap(w), ...mods.map(cap)].filter(Boolean).join(', ') };
    }

    // Ravioli: "+ 30 Piece" / "+ 60 Piece" is the size. A note with a different number gets a question.
    if (/ravioli/i.test(name)) {
      const pm = mods.find(m => /^\d+\s*(pc|pcs|piece|pieces)$/i.test(m));
      if (pm) {
        const n = +pm.match(/\d+/)[0];
        const nt = [note, it.note].filter(Boolean).join(' ');
        const nn = (nt.match(/\d+/) || [])[0];
        const r = withNote({ item: cap(fix(name)), sub: '', size: n + ' pc', qty: it.qty, detail: mods.filter(m => m !== pm).map(cap).join(', ') });
        if (nn && +nn !== n) r.q = `Rung in as ${n} piece, but the note says "${nt}". Check with whoever took the order.`;
        return r;
      }
    }

    // Everything else
    const sz = mods.find(m => SIZE_MODS.test(m));
    let item = cap(fix(name + (more && !/^w\//i.test(more) ? ' ' + more : '')));
    let size = sz ? cap(sz) : '';
    const detail = [/^w\//i.test(more) ? 'w/ ' + cap(more.replace(/^w\/\s*/i, '')) : '', ...mods.filter(m => m !== sz).map(cap)].filter(Boolean);
    const oz = item.match(/^(\d+)\s*oz\s*(.+)$/i);
    if (oz) { size = oz[1] + ' oz'; item = cap(oz[2]); }
    const lb = name.match(/^per lb\s+(.+)$/i);
    if (lb) { item = cap(fix(lb[1])).replace(/^Beef$/, 'Italian Beef'); size = 'lb'; }
    item = item.replace(/^Sausage Peppers?( Tray)?$/i, 'Sausage & Peppers');
    const out = withNote({ item, sub: '', size, qty: it.qty, detail: detail.join(', ') });
    // not a known item: red flag it so someone checks what the ticket means
    if (!KNOWN.has(item.toLowerCase())) out.q = `Ticket reads "${[name, more].filter(Boolean).join(' ')}". Reading it as "${item}${size ? ' (' + size + ')' : ''}". Check with whoever took the order.`;
    return out;
  }

  const api = { parseDeferred, cleanItem };
  if (typeof module !== 'undefined') module.exports = api; else { root.parseDeferred = parseDeferred; root.cleanItem = cleanItem; }
})(this);
