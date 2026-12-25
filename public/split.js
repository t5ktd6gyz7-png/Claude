// Money maths, shared by the page and the tests. Amounts are whole cents.

// "1.500,50", "1,500.50", "1500" -> cents. A final separator followed by one or
// two digits is the decimal point; every other separator groups thousands.
export function parseAmount(text) {
  const s = String(text).replace(/[\s'’]/g, '');
  const m = /^(\d[\d.,]*?)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const groups = m[1].split(/[.,]/);
  if (groups.length > 1 && !groups.every((g, i) => (i ? g.length === 3 : g.length >= 1 && g.length <= 3))) return null;
  const cents = Number(groups.join('')) * 100 + Number((m[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

// Totals per payer, cost per head, and what each person still owes or is owed.
// `guests` is the event's own number of participants (0 = count the people listed).
// Participants nobody listed covers become one extra row, `others`, so that their
// part of the cost is not pushed onto the people who are listed.
// A person's `settled` lists what they already handed over, [{ to, amount }]: it moves
// money between two people, so it changes balances but never the total or the ticket.
export function summarize(listed, expenses, guests = 0) {
  const covered = listed.reduce((sum, p) => sum + p.heads, 0);
  const people = guests > covered ? [...listed, { id: 'others', name: '', heads: guests - covered, others: true }] : listed;
  const paid = new Map(people.map(p => [p.id, 0]));
  for (const x of expenses) paid.set(x.paidBy, (paid.get(x.paidBy) || 0) + x.amount);
  const total = expenses.reduce((sum, x) => sum + x.amount, 0);
  const heads = Math.max(guests, covered);

  // Round each share down, then hand the leftover cents to the largest remainders,
  // so the shares always add up to the total exactly.
  const rows = people.map(p => {
    const exact = heads ? (total * p.heads) / heads : 0;
    return { ...p, paid: paid.get(p.id), share: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = heads ? total - rows.reduce((sum, r) => sum + r.share, 0) : 0;
  for (const r of [...rows].sort((a, b) => b.rest - a.rest)) {
    if (left <= 0) break;
    if (r.heads) { r.share++; left--; }
  }
  for (const r of rows) { r.balance = heads ? r.paid - r.share : 0; delete r.rest; }
  for (const r of rows) {
    for (const t of r.settled || []) {
      const to = rows.find(x => x.id === t.to);
      if (to) { r.balance += t.amount; to.balance -= t.amount; }
    }
  }
  rows.sort((a, b) => !!a.others - !!b.others || b.paid - a.paid || a.name.localeCompare(b.name));
  const split = guests || covered;
  return { total, covered, heads: split, perHead: split ? total / split : null, people: rows };
}

// A short list of payments that brings every balance to zero.
export function settle(rows) {
  const owes = rows.filter(r => r.balance < 0).map(r => ({ id: r.id, n: -r.balance })).sort((a, b) => b.n - a.n);
  const owed = rows.filter(r => r.balance > 0).map(r => ({ id: r.id, n: r.balance })).sort((a, b) => b.n - a.n);
  const out = [];
  while (owes.length && owed.length) {
    const amount = Math.min(owes[0].n, owed[0].n);
    out.push({ from: owes[0].id, to: owed[0].id, amount });
    if (!(owes[0].n -= amount)) owes.shift();
    if (!(owed[0].n -= amount)) owed.shift();
  }
  return out;
}
