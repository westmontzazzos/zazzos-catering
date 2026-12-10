// Reads the text of a POS "Deferred Tickets" report and returns catering orders.
// Works in the browser (window.parseDeferred) and in Node (module.exports) for testing.
(function (root) {
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const pad = n => String(n).padStart(2, '0');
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
      const type = /\*+\s*PICK\s*UP\s*\*+/i.test(body) ? 'Pickup' : /\*+\s*DELIVERY\s*\*+/i.test(body) ? 'Delivery' : null;
      let customer = '';
      const lines = body.split('\n').map(s => s.trim()).filter(Boolean);
      const pi = lines.findIndex(l => /^\(\d{3}\)\s*\d{3}-\d{4}$/.test(l));
      if (pi >= 0 && lines[pi + 1]) customer = lines[pi + 1].replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ');
      out.push({
        location, ticket, type, customer,
        date: `${yr}-${pad(MON[mon])}-${pad(day)}`,
        time: `${pad(H)}:${mm}`,
        amount: Number(amt.replace(/,/g, ''))
      });
    });
    return out;
  }
  if (typeof module !== 'undefined') module.exports = parseDeferred; else root.parseDeferred = parseDeferred;
})(this);
