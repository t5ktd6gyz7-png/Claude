import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PUBLIC = path.join(import.meta.dirname, 'public');
const FILES = {
  '/app.js': 'text/javascript', '/split.js': 'text/javascript', '/style.css': 'text/css',
  '/font.woff2': 'font/woff2', '/icon.svg': 'image/svg+xml',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer', // the event link is the key to the event: never leak it
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const newId = () => randomBytes(16).toString('base64url');

function text(v, label, max) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new Fail(400, `${label} is required.`);
  if (s.length > max) throw new Fail(400, `${label} is too long (${max} characters at most).`);
  return s;
}
function int(v, label, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw new Fail(400, `${label} must be between ${min} and ${max}.`);
  return v;
}
function date(v, optional) {
  if (optional && !v) return '';
  const d = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v + 'T00:00:00Z') : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== v) throw new Fail(400, 'That date is not valid.');
  return v;
}
function currency(v) {
  if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v)) throw new Fail(400, 'Choose a currency.');
  return v;
}
const amount = v => {
  if (!Number.isSafeInteger(v) || v < 1 || v > 1e13) throw new Fail(400, 'Enter an amount greater than zero.');
  return v;
};

export function createApp(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL, currency TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
      name TEXT NOT NULL, heads INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
      description TEXT NOT NULL, amount INTEGER NOT NULL, spent_on TEXT NOT NULL,
      paid_by TEXT NOT NULL REFERENCES people(id), added_by TEXT NOT NULL REFERENCES people(id),
      deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE INDEX IF NOT EXISTS people_event ON people(event_id);
    CREATE INDEX IF NOT EXISTS expenses_event ON expenses(event_id);
  `);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  const state = id => ({
    ...get('SELECT id, name, date, currency, rev FROM events WHERE id = ?', id),
    people: all('SELECT id, name, heads FROM people WHERE event_id = ? ORDER BY rowid', id),
    expenses: all(`SELECT id, description, amount, spent_on AS spentOn, paid_by AS paidBy, added_by AS addedBy
      FROM expenses WHERE event_id = ? AND deleted = 0 ORDER BY spent_on DESC, rowid DESC`, id),
  });
  const person = (eventId, id) => {
    const p = typeof id === 'string' && get('SELECT * FROM people WHERE id = ? AND event_id = ?', id, eventId);
    if (!p) throw new Fail(400, 'That person is no longer on this event.');
    return p;
  };
  const personName = (eventId, v, except = '') => {
    const name = text(v, 'Name', 60);
    const taken = all('SELECT id, name FROM people WHERE event_id = ?', eventId)
      .some(p => p.id !== except && p.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new Fail(409, `${name} is already on this event.`);
    return name;
  };
  const heads = v => int(v, 'People covered', 0, 99);

  function api(method, parts, b, query) {
    const [, , eventId, kind, itemId] = parts; // api / events / :id / kind / :item
    if (parts[1] !== 'events' || parts.length > 5) throw new Fail(404, 'Not found.');

    if (!eventId) {
      if (method !== 'POST') throw new Fail(405, 'Not allowed.');
      const id = newId(), me = newId();
      run('INSERT INTO events (id, name, date, currency) VALUES (?, ?, ?, ?)',
        id, text(b.name, 'Event name', 80), date(b.date, true), currency(b.currency));
      run('INSERT INTO people VALUES (?, ?, ?, ?)', me, id, personName(id, b.myName), 1);
      return { id, me };
    }

    const event = get('SELECT * FROM events WHERE id = ?', eventId);
    if (!event) throw new Fail(404, 'This event does not exist. Check that the link is complete.');
    if (method === 'GET' && !kind) return query.get('rev') === String(event.rev) ? { rev: event.rev } : state(eventId);

    let made = {};
    if (method === 'PATCH' && !kind) {
      run('UPDATE events SET name = ?, date = ?, currency = ? WHERE id = ?',
        text(b.name, 'Event name', 80), date(b.date, true), currency(b.currency), eventId);
    } else if (method === 'POST' && kind === 'people' && !itemId) {
      made = { made: newId() };
      run('INSERT INTO people VALUES (?, ?, ?, ?)', made.made, eventId, personName(eventId, b.name), heads(b.heads));
    } else if (method === 'PATCH' && kind === 'people' && itemId) {
      person(eventId, itemId);
      run('UPDATE people SET name = ?, heads = ? WHERE id = ?', personName(eventId, b.name, itemId), heads(b.heads), itemId);
    } else if (method === 'DELETE' && kind === 'people' && itemId) {
      const p = person(eventId, itemId);
      if (get('SELECT 1 FROM expenses WHERE (paid_by = ? OR added_by = ?) AND deleted = 0', itemId, itemId)) {
        throw new Fail(409, `${p.name} has expenses here, so they can't be removed. Set the people they cover to 0 to leave them out of the split.`);
      }
      run('DELETE FROM expenses WHERE paid_by = ? OR added_by = ?', itemId, itemId); // only deleted ones are left
      run('DELETE FROM people WHERE id = ?', itemId);
    } else if (method === 'POST' && kind === 'expenses' && !itemId) {
      made = { made: newId() };
      run(`INSERT INTO expenses (id, event_id, description, amount, spent_on, paid_by, added_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        made.made, eventId, text(b.description, 'Description', 120), amount(b.amount), date(b.spentOn),
        person(eventId, b.paidBy).id, person(eventId, b.addedBy).id);
    } else if (['PATCH', 'DELETE'].includes(method) && kind === 'expenses' && itemId) {
      if (!get('SELECT 1 FROM expenses WHERE id = ? AND event_id = ?', itemId, eventId)) throw new Fail(404, 'That expense no longer exists.');
      if (method === 'DELETE') run('UPDATE expenses SET deleted = 1 WHERE id = ?', itemId);
      else if (b.restore === true) run('UPDATE expenses SET deleted = 0 WHERE id = ?', itemId);
      else {
        run('UPDATE expenses SET description = ?, amount = ?, spent_on = ?, paid_by = ? WHERE id = ?',
          text(b.description, 'Description', 120), amount(b.amount), date(b.spentOn), person(eventId, b.paidBy).id, itemId);
      }
    } else throw new Fail(405, 'Not allowed.');

    run('UPDATE events SET rev = rev + 1 WHERE id = ?', eventId);
    return { ...state(eventId), ...made };
  }

  async function body(req) {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 10_000) throw new Fail(413, 'Too much data.');
    }
    if (!raw) return {};
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object') return v;
    } catch { /* reported below */ }
    throw new Fail(400, 'The request was not valid JSON.');
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, type, data) => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Cache-Control': type === 'font/woff2' ? 'max-age=604800' : 'no-cache' });
      res.end(data);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'api') {
        const b = req.method === 'GET' ? {} : await body(req);
        // The database calls are synchronous, so nothing interleaves with this transaction.
        db.exec('BEGIN');
        let out;
        try { out = api(req.method, parts, b, url.searchParams); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); throw e; }
        return send(200, 'application/json', JSON.stringify(out));
      }
      if (FILES[url.pathname]) return send(200, FILES[url.pathname], readFileSync(path.join(PUBLIC, url.pathname)));
      if (url.pathname === '/' || (parts[0] === 'e' && parts.length === 2)) {
        return send(200, 'text/html; charset=utf-8', readFileSync(path.join(PUBLIC, 'index.html')));
      }
      send(404, 'text/plain', 'Not found');
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      send(e.status || 500, 'application/json', JSON.stringify({ error: e instanceof Fail ? e.message : 'Something went wrong on the server.' }));
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp(process.env.DB_PATH || 'data/expenses.db');
  server.listen(port, () => console.log(`Event expenses is running at http://localhost:${port}`));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
