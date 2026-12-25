import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { parseAmount, settle, summarize } from '../public/split.js';
import { createApp } from '../server.js';

test('amounts are read in either decimal style', () => {
  const cases = { '1500': 150000, '1.500,50': 150050, '1,500.50': 150050, '1.500': 150000, '12,5': 1250, '0.05': 5, '1,234,567': 123456700 };
  for (const [s, cents] of Object.entries(cases)) assert.equal(parseAmount(s), cents, s);
  for (const s of ['', '0', '-5', 'abc', '1.5000', '12.34.56', '1..5']) assert.equal(parseAmount(s), null, s);
});

test('shares follow people covered and add up to the cent', () => {
  const people = [{ id: 'a', name: 'Ana', heads: 1 }, { id: 'b', name: 'Beto', heads: 2 }, { id: 'c', name: 'Caro', heads: 0 }];
  const s = summarize(people, [{ paidBy: 'a', amount: 1000 }, { paidBy: 'c', amount: 1 }]);
  assert.equal(s.total, 1001);
  assert.equal(s.heads, 3);
  assert.equal(s.people.reduce((n, p) => n + p.share, 0), 1001);
  assert.equal(s.people.find(p => p.id === 'c').share, 0);
  const left = Object.fromEntries(s.people.map(p => [p.id, p.balance]));
  for (const t of settle(s.people)) { left[t.from] += t.amount; left[t.to] -= t.amount; }
  assert.deepEqual(left, { a: 0, b: 0, c: 0 });
});

test('a set number of participants drives the ticket, and unlisted ones owe their part', () => {
  const people = [{ id: 'a', name: 'Ana', heads: 1 }, { id: 'b', name: 'Beto', heads: 2 }];
  const s = summarize(people, [{ paidBy: 'a', amount: 1001 }], 10);
  assert.equal(s.heads, 10);
  assert.equal(s.perHead, 100.1);
  const others = s.people.at(-1);
  assert.equal(others.heads, 7);
  assert.equal(s.people.reduce((n, p) => n + p.share, 0), 1001);
  assert.equal(s.people.reduce((n, p) => n + p.balance, 0), 0);
  assert.equal(settle(s.people).find(t => t.from === 'others').amount, others.share);
  const over = summarize(people, [{ paidBy: 'a', amount: 900 }], 2);
  assert.equal(over.perHead, 450);
  assert.equal(over.covered, 3);
  assert.equal(over.people.length, 2);
});

test('a recorded payment clears the debt, and a later expense reopens only the difference', () => {
  const people = [{ id: 'a', name: 'Ana', heads: 1 }, { id: 'b', name: 'Beto', heads: 1, settled: [{ to: 'a', amount: 500 }] }];
  const first = [{ paidBy: 'a', amount: 1000 }];
  const s = summarize(people, first);
  assert.equal(s.total, 1000);
  assert.deepEqual(s.people.map(p => p.balance), [0, 0]);
  assert.deepEqual(settle(summarize(people, [...first, { paidBy: 'a', amount: 200 }]).people), [{ from: 'b', to: 'a', amount: 100 }]);
});

test('nobody in the split gives no cost per person', () => {
  const s = summarize([{ id: 'a', name: 'Ana', heads: 0 }], [{ paidBy: 'a', amount: 500 }]);
  assert.equal(s.perHead, null);
  assert.deepEqual(settle(s.people), []);
});

let server, base;
before(async () => {
  server = createApp(':memory:');
  await new Promise(r => server.listen(0, r));
  base = `http://localhost:${server.address().port}/api/events`;
});
after(() => { server.close(); server.closeAllConnections(); });
const call = async (method, path, data) => {
  const r = await fetch(base + path, { method, body: data && JSON.stringify(data) });
  return { status: r.status, ...(await r.json()) };
};
const newEvent = () => call('POST', '', { name: 'Birthday', date: '', currency: 'USD', myName: 'Ana' });

test('two people add expenses to one event; delete and undo work', async () => {
  const { id, me } = await newEvent();
  const { made: beto } = await call('POST', `/${id}/people`, { name: 'Beto', heads: 2 });
  await call('POST', `/${id}/expenses`, { description: 'Cake', amount: 3000, spentOn: '2026-12-24', paidBy: me, addedBy: me });
  const two = await call('POST', `/${id}/expenses`, { description: 'Wine', amount: 6000, spentOn: '2026-12-24', paidBy: beto, addedBy: me });
  assert.equal(two.expenses.length, 2);
  assert.equal(two.expenses[0].addedBy, me);
  assert.equal((await call('DELETE', `/${id}/people/${beto}`)).status, 409);
  assert.equal((await call('DELETE', `/${id}/expenses/${two.made}`)).expenses.length, 1);
  const back = await call('PATCH', `/${id}/expenses/${two.made}`, { restore: true });
  assert.equal(back.expenses.length, 2);
  assert.deepEqual(await call('GET', `/${id}?rev=${back.rev}`), { status: 200, rev: back.rev });
});

test('bad input is refused and changes nothing', async () => {
  const { id, me } = await newEvent();
  const other = await newEvent();
  const good = { description: 'Cake', amount: 100, spentOn: '2026-12-24', paidBy: me, addedBy: me };
  for (const bad of [{ amount: 0 }, { amount: 1.5 }, { amount: '5' }, { description: ' ' }, { spentOn: '2026-02-30' }, { paidBy: other.me }]) {
    assert.equal((await call('POST', `/${id}/expenses`, { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('POST', `/${id}/people`, { name: 'ana', heads: 1 })).status, 409);
  const mine = await call('POST', `/${id}/expenses`, good);
  assert.equal((await call('DELETE', `/${other.id}/expenses/${mine.made}`)).status, 404);
  assert.equal((await call('GET', `/${id}`)).expenses.length, 1);
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('GET', '')).status, 405);
});
