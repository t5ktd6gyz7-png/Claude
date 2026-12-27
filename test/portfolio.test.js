import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annualReturn, byYear, parseAmount, summarize, toCsv } from '../investments/portfolio.js';

let n = 0;
const e = (kind, date, amount, more) => ({ kind, date, amount, left: 0, note: '', createdAt: n++, ...more });

test('zero is a valid amount, for investments that became worthless', () => {
  assert.equal(parseAmount('0'), 0);
  assert.equal(parseAmount('1.500,50'), 150050);
  assert.equal(parseAmount('-5'), null);
});

test('ROI counts expenses, income, sales and the value still held', () => {
  const s = summarize([e('buy', '2024-01-01', 100000), e('expense', '2024-01-01', 5000), e('dividend', '2024-06-01', 3000),
    e('interest', '2024-07-01', 2000), e('sale', '2025-01-01', 60000, { left: 70000 }), e('value', '2025-06-01', 75000)], '2025-06-01');
  assert.equal(s.putIn, 105000);
  assert.equal(s.gotBack, 140000);
  assert.equal(s.gain, 35000);
  assert.equal(s.roi, 35000 / 105000);
  assert.equal(s.closed, false);
});

test('a new investment is held at cost, so only its expenses count as a loss', () => {
  const s = summarize([e('buy', '2025-01-01', 100000), e('expense', '2025-01-01', 1000)], '2025-02-01');
  assert.deepEqual([s.value, s.valuedOn, s.gain, s.annual], [100000, null, -1000, null]);
});

test('buying more after a valuation adds to it, whatever order entries were typed in', () => {
  const more = e('buy', '2025-03-01', 5000);
  assert.equal(summarize([more, e('value', '2025-02-01', 12000), e('buy', '2025-01-01', 10000)], '2025-04-01').value, 17000);
});

test('selling everything closes an investment, and buying again reopens it', () => {
  const sold = [e('buy', '2024-01-01', 10000), e('sale', '2024-05-01', 12000), e('dividend', '2024-06-01', 100)];
  assert.deepEqual([summarize(sold, '2026-01-01').closed, summarize(sold, '2026-01-01').gain], [true, 2100]);
  assert.equal(summarize([...sold, e('buy', '2024-07-01', 100)], '2026-01-01').closed, false);
});

test('yearly return', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
  near(annualReturn([e('buy', '2023-01-01', 10000)], 12100, '2024-12-31'), 0.1);
  near(annualReturn([e('buy', '2023-01-01', 10000), e('interest', '2024-01-01', 1000)], 11000, '2024-12-31'), 0.1);
  near(annualReturn([e('buy', '2023-01-01', 10000)], 2500, '2024-12-31'), -0.5);
  assert.equal(annualReturn([e('buy', '2023-01-01', 10000), e('value', '2024-06-01', 0)], 0, '2025-01-01'), -1);
  assert.equal(annualReturn([e('buy', '2024-06-01', 10000)], 11000, '2025-01-01'), null);
  assert.equal(annualReturn([], 0, '2025-01-01'), null);
});

test('capital gain is split between sales and what is still held', () => {
  const half = [e('buy', '2024-01-01', 10000), e('expense', '2024-01-01', 500), e('sale', '2025-01-01', 6000, { left: 6000 }), e('value', '2025-06-01', 7000), e('interest', '2025-06-01', 300)];
  const s = summarize(half, '2025-07-01');
  assert.deepEqual([s.realised, s.unrealised, s.capital, s.cost], [1000, 2000, 3000, 5000]);
  assert.equal(s.capital + s.income - s.expense, s.gain);
  const own = summarize(half.map(x => (x.kind === 'sale' ? { ...x, cost: 4000 } : x)), '2025-07-01');
  assert.deepEqual([own.realised, own.unrealised, own.gain], [2000, 1000, s.gain]);
  const all = summarize([...half, e('sale', '2025-07-01', 4000)], '2025-07-01');
  assert.deepEqual([all.realised, all.unrealised], [0, 0]);
  assert.equal(summarize([e('buy', '2024-01-01', 10000), e('value', '2024-02-01', 0)], '2025-07-01').unrealised, -10000);
});

const inv = entries => ({ entries, s: summarize(entries, '2026-01-01') });
test('income and sales gains are grouped by year', () => {
  assert.deepEqual(byYear([inv([e('buy', '2024-01-01', 1000), e('interest', '2024-12-31', 100), e('dividend', '2025-01-01', 50), e('interest', '2025-02-01', 7), e('sale', '2025-02-01', 900)])]),
    [{ year: '2025', interest: 7, dividend: 50, other: 0, realised: -100, total: -43 }, { year: '2024', interest: 100, dividend: 0, other: 0, realised: 0, total: 100 }]);
});

test('CSV keeps quotes and defuses formulas', () => {
  const csv = toCsv([{ name: '=1+1', type: 'Bond "A"', currency: 'USD', ...inv([e('buy', '2025-01-01', 150050)]) }]);
  assert.equal(csv.split('\r\n')[1], `"'=1+1","Bond ""A""",USD,2025-01-01,"Amount invested",1500.50,,,,""`);
});
