// Investment maths, shared by the page and the tests. Amounts are whole cents,
// dates are YYYY-MM-DD.

// What an entry can be. `dir` is the way the money moves: -1 out of your pocket,
// 1 back to you, 0 no money moves (you only note what the investment is worth).
export const KINDS = {
  buy: { label: 'Amount invested', dir: -1 },
  expense: { label: 'Expense', dir: -1 },
  interest: { label: 'Interest', dir: 1 },
  dividend: { label: 'Dividend', dir: 1 },
  other: { label: 'Rent or other income', dir: 1 },
  sale: { label: 'Sale', dir: 1 },
  value: { label: 'Current value', dir: 0 },
};

// "1.500,50", "1,500.50", "1500" -> cents. A final separator followed by one or
// two digits is the decimal point; every other separator groups thousands.
export function parseAmount(text) {
  const s = String(text).replace(/[\s'’]/g, '');
  const m = /^(\d[\d.,]*?)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const groups = m[1].split(/[.,]/);
  if (groups.length > 1 && !groups.every((g, i) => (i ? g.length === 3 : g.length >= 1 && g.length <= 3))) return null;
  const cents = Number(groups.join('')) * 100 + Number((m[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export const byDate = (a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt;

// What is still held, walking the entries in order. Buying adds at cost, noting a
// value replaces it, and a sale leaves whatever was entered as left (0 = sold it all).
// Also splits the cost, to tell capital gain from sales (realised) from the gain on
// what is still held (unrealised). A partial sale uses up the same share of the cost
// as its share of the value, unless the entry says what the part sold had cost.
// Expenses are not part of the cost here; they are counted on their own.
export function holding(entries) {
  let value = 0, valuedOn = null, closed = false, cost = 0;
  const sales = [];
  for (const x of [...entries].sort(byDate)) {
    if (x.kind === 'buy') { value += x.amount; cost += x.amount; closed = false; }
    else if (x.kind === 'value') { value = x.amount; valuedOn = x.date; closed = false; }
    else if (x.kind === 'sale') {
      const used = !x.left ? cost : Math.min(cost, x.cost ?? Math.round(cost * (x.amount / (x.amount + x.left))));
      sales.push({ entry: x, cost: used, gain: x.amount - used });
      cost -= used; value = x.left; valuedOn = x.date; closed = !x.left;
    }
  }
  const realised = sales.reduce((n, s) => n + s.gain, 0), unrealised = value - cost;
  return { value, valuedOn, closed, cost, sales, realised, unrealised, capital: realised + unrealised };
}

// Adds up entries and the value still held.
//   ROI = (sales + income + value held - invested - expenses) / (invested + expenses)
export function totals(entries, value, today) {
  const sum = Object.fromEntries(Object.keys(KINDS).map(k => [k, 0]));
  for (const x of entries) sum[x.kind] += x.amount;
  const income = sum.interest + sum.dividend + sum.other;
  const putIn = sum.buy + sum.expense, gotBack = sum.sale + income + value, gain = gotBack - putIn;
  return { ...sum, income, value, putIn, gotBack, gain, roi: putIn ? gain / putIn : null, annual: annualReturn(entries, value, today) };
}

export function summarize(entries, today) {
  const h = holding(entries);
  return { ...h, ...totals(entries, h.value, today) };
}

const dayNumber = s => Date.parse(s + 'T00:00:00Z') / 864e5;

// Money-weighted yearly return (XIRR): the rate at which every amount, on its own
// date, nets to zero. Null under a year, where a yearly rate would mislead.
export function annualReturn(entries, value, today) {
  const flows = entries.filter(x => KINDS[x.kind].dir && x.amount).map(x => ({ t: dayNumber(x.date), v: KINDS[x.kind].dir * x.amount }));
  if (value) flows.push({ t: dayNumber(today), v: value });
  if (!flows.some(f => f.v < 0)) return null;
  // Writing an investment down to zero moves no money, but its date still counts as history.
  const start = Math.min(...flows.map(f => f.t)), end = Math.max(...flows.map(f => f.t), ...entries.map(x => dayNumber(x.date)));
  if (end - start < 365) return null;
  if (!flows.some(f => f.v > 0)) return -1;
  const net = rate => flows.reduce((s, f) => s + f.v / (1 + rate) ** ((f.t - start) / 365), 0);
  let lo = -0.9999, hi = 1;
  while (net(hi) > 0 && hi < 1e6) hi *= 4;
  if (!(net(lo) > 0 && net(hi) <= 0)) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (net(mid) > 0) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// Income collected and capital gain realised in each calendar year, newest first.
// Takes investments as [{ entries, s: summarize(entries) }].
export function byYear(investments) {
  const years = {};
  const add = (date, key, amount) => {
    const year = date.slice(0, 4), y = years[year] ??= { year, interest: 0, dividend: 0, other: 0, realised: 0, total: 0 };
    y[key] += amount; y.total += amount;
  };
  for (const { entries, s } of investments) {
    for (const x of entries) if (['interest', 'dividend', 'other'].includes(x.kind)) add(x.date, x.kind, x.amount);
    for (const x of s.sales) add(x.entry.date, 'realised', x.gain);
  }
  return Object.values(years).sort((a, b) => b.year.localeCompare(a.year));
}

// Every entry as CSV. Text that a spreadsheet would run as a formula is quoted out.
export function toCsv(investments) {
  const text = v => `"${(/^[=+\-@\t\r]/.test(v) ? "'" : '') + v.replace(/"/g, '""')}"`;
  const num = c => (c / 100).toFixed(2);
  const rows = investments.flatMap(i => [...i.entries].sort(byDate).map(x => {
    const sale = i.s.sales.find(s => s.entry === x);
    return [text(i.name), text(i.type), i.currency, x.date, text(KINDS[x.kind].label), num(x.amount), sale ? num(x.left) : '', sale ? num(sale.cost) : '', sale ? num(sale.gain) : '', text(x.note)].join(',');
  }));
  return ['Investment,Type,Currency,Date,Entry,Amount,Value left after sale,Cost of what was sold,Capital gain,Note', ...rows].join('\r\n');
}
