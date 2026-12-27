// Investment tracker, published as a Claude artifact. The data is in the artifact's
// own database:
//   investments/<id>  { name, type, currency, notes, createdAt }
//   entries/<id>      { investment, kind, date, amount (cents), left (cents, sales only),
//                      cost (cents or null, partial sales only: what the part sold had cost), note, createdAt }
// See portfolio.js for the kinds of entry and all the maths.
import { KINDS, byDate, byYear, parseAmount, summarize, toCsv, totals } from './portfolio.js';

const $ = s => document.querySelector(s);
const view = $('#view'), dialog = $('#dialog'), toast = $('#toast');
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const CURRENCIES = ['USD', 'EUR', 'UYU', 'ARS', 'BRL', 'CLP', 'MXN', 'COP', 'PEN', 'PYG', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR'];
const TYPES = ['Stocks', 'Fund or ETF', 'Bond', 'Term deposit', 'Property', 'Business', 'Loan', 'Crypto', 'Other'];
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');

// Conveniences for this browser only.
const kept = {};
const local = {
  get(k) { try { return kept[k] ?? localStorage.getItem(k); } catch { return null; } },
  set(k, v) { kept[k] = v; try { localStorage.setItem(k, v); } catch { /* lasts until the page closes */ } },
};

/* ---------- Data ---------- */
let db = null, downloads = null, readOnly = false;
const raw = {};         // the latest docs of each collection
const confirmed = {};   // collections the store has answered for in full
let form = null;        // the open form: { kind, id }
let pending = null;     // a form to put back after the page was updated
const list = { q: '', show: local.get('inv-show') || 'all', sort: local.get('inv-sort') || 'value' };

// Saved data can come from an older page or another program: coerce it here, once.
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const whole = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(new Date(v + 'T12:00:00'));
const clean = {
  investments: d => ({ name: str(d.name, 80) || 'Untitled', type: str(d.type, 40) || 'Other', currency: /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'USD', notes: str(d.notes, 2000), createdAt: whole(d.createdAt) }),
  entries: d => ({ investment: str(d.investment, 60), kind: Object.hasOwn(KINDS, d.kind) ? d.kind : '', date: isDay(d.date) ? d.date : '', amount: whole(d.amount), left: whole(d.left), cost: Number.isSafeInteger(d.cost) && d.cost >= 0 ? d.cost : null, note: str(d.note, 200), createdAt: whole(d.createdAt) }),
};
const today = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
function loadAll() {
  const now = today();
  return raw.investments.map(i => {
    const entries = raw.entries.filter(x => x.investment === i.id && x.kind && x.date);
    return { ...i, entries, s: summarize(entries, now) };
  });
}

async function write(fn) {
  try { return await fn(); }
  catch (e) {
    throw new Error({
      invalid_argument: "Your change wasn't saved. You may only have permission to view this page.",
      quota_exceeded: 'The storage for this page is full. Delete something and try again.',
      resource_exhausted: 'Too many changes at once. Wait a moment and try again.',
      revoked: 'This page lost its connection to the saved data. Reopen it and try again.',
    }[e?.code] || "Your change couldn't be saved. Check your connection and try again.");
  }
}
// Both show the change at once, without waiting for the store's own update.
async function save(name, id, data) {
  await write(() => db.doc(`${name}/${id}`).set(data));
  raw[name] = [...raw[name].filter(x => x.id !== id), { ...clean[name](data), id }];
}
async function remove(name, id) {
  await write(() => db.doc(`${name}/${id}`).delete());
  raw[name] = raw[name].filter(x => x.id !== id);
}

/* ---------- Small helpers ---------- */
function money(cents, cur, { signed = false, round = false } = {}) {
  const big = round && Math.abs(cents) >= 100000;
  let f;
  try { f = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, signDisplay: signed ? 'exceptZero' : 'auto', ...(big ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }); }
  catch { return `${cur} ${(cents / 100).toFixed(2)}`; }
  return f.format(cents / 100);
}
const pct = r => (r === null ? '–' : new Intl.NumberFormat(undefined, { style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(r));
const day = s => new Date(s + 'T12:00:00').toLocaleDateString(undefined, { dateStyle: 'medium' });
const tone = n => (n > 0 ? 'up' : n < 0 ? 'down' : '');
// An amount as it goes back into a form field, in a style parseAmount reads.
const plain = c => (c % 100 ? (c / 100).toFixed(2) : String(c / 100));

let toastTimer;
function say(message, action, onAction) {
  toast.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { toast.hidden = true; onAction().catch(e => say(e.message)); };
    toast.append(b);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, action ? 10000 : 4000);
}

/* ---------- Screens ---------- */
const openId = () => (location.hash.startsWith('#investment-') ? location.hash.slice(12) : null);
let all = [], current = null;

function render() {
  if (!raw.investments || !raw.entries) return;
  const active = document.activeElement, key = active?.dataset?.key, caret = active?.selectionStart;
  const id = openId();
  all = loadAll();
  current = all.find(i => i.id === id) || null;
  if (id && !current && !confirmed.investments) return;
  if (current) renderOne(current); else renderHome(id);
  if (key && !dialog.open) {
    const el = view.querySelector(`[data-key="${CSS.escape(key)}"]`);
    el?.focus({ preventScroll: true });
    if (el?.type === 'search') el.setSelectionRange(caret, caret);
  }
  if (pending) {
    const p = pending;
    pending = null;
    if ((p.on || null) === (current?.id || null)) {
      forms[p.kind]?.(p.id);
      for (const [k, v] of Object.entries(p.values)) {
        const f = document.getElementById(k);
        if (!f) continue;
        if (f.type === 'checkbox') f.checked = v; else f.value = v;
      }
      dialog.querySelector('form')?.dispatchEvent(new Event('change'));
    }
  }
}

// The panel at the top of both screens: gain, returns, and money in against money back.
function panel(s, cur, extra = '') {
  const max = Math.max(s.putIn, s.gotBack, 1);
  const bar = (label, total, parts) => {
    const shown = parts.filter(p => p[1]);
    return `<div><p><span>${label}</span><b>${esc(money(total, cur, { round: true }))}</b></p>
      <div class="bar" aria-hidden="true">${shown.map(([name, v, c]) => `<i style="width:${(v / max) * 100}%;background:var(--${c})" title="${name}: ${esc(money(v, cur))}"></i>`).join('')}</div>
      <ul class="key">${shown.map(([name, v, c]) => `<li style="--c:var(--${c})">${name} ${esc(money(v, cur))}</li>`).join('')}</ul></div>`;
  };
  return `<div class="sum"><div>
      <p>${s.gain < 0 ? 'Net loss' : 'Net gain'}</p>
      <p class="gain ${tone(s.gain)}">${esc(money(s.gain, cur, { signed: true, round: true }))}</p>
      <dl><div><dt>ROI</dt><dd>${esc(pct(s.roi))}</dd></div>
        <div><dt>Yearly return</dt><dd>${s.annual === null ? '–' : esc(pct(s.annual))}</dd></div>
        <div><dt>Capital gain</dt><dd>${esc(money(s.capital, cur, { signed: true, round: true }))}</dd></div>
        ${extra}</dl></div>
    <div class="flow">
      ${bar('Money put in', s.putIn, [['Invested', s.buy, 'invested'], ['Expenses', s.expense, 'expenses']])}
      ${bar('Money back, plus what you still hold', s.gotBack, [['Value held', s.value, 'invested'], ['Sales', s.sale, 'sales'], ['Income', s.income, 'income']])}
    </div>
    <div class="parts"><p>Where the ${s.gain < 0 ? 'net loss' : 'net gain'} comes from</p><dl>${[['Capital gain from sales', s.realised], ['Capital gain on what you hold', s.unrealised], ['Income', s.income], ['Expenses', -s.expense]]
      .map(([label, v]) => `<div><dt>${label}</dt><dd class="${tone(v)}">${esc(money(v, cur, { signed: true }))}</dd></div>`).join('')}</dl></div>
    <p class="note">ROI is the net gain divided by everything you put in. ${s.annual === null ? 'The yearly return appears once there is a year of history.' : 'The yearly return also takes the date of each payment into account.'}</p></div>`;
}

const yearTable = (investments, cur) => {
  const years = byYear(investments);
  if (!years.length) return '';
  const cols = [['interest', 'Interest'], ['dividend', 'Dividends'], ['other', 'Rent and other'], ['realised', 'Capital gain from sales']].filter(([k]) => years.some(y => y[k]));
  if (cols.length > 1) cols.push(['total', 'Total']);
  return `<section><div class="head"><h2>Income and sales gains by year</h2></div>
    <table class="stack"><thead><tr><th scope="col">Year</th>${cols.map(c => `<th scope="col">${c[1]}</th>`).join('')}</tr></thead>
    <tbody>${years.map(y => `<tr><td>${esc(y.year)}</td>${cols.map(([k]) => `<td data-l="${cols.find(c => c[0] === k)[1]}">${y[k] ? esc(money(y[k], cur)) : '–'}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`;
};

const option = (v, label, now) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(label)}</option>`;

// Amounts in different currencies are never added together: the home screen shows one at a time.
function shownCurrency() {
  const used = [...new Set(all.map(i => i.currency))].sort((a, b) => all.filter(i => i.currency === b).length - all.filter(i => i.currency === a).length || a.localeCompare(b));
  const wanted = local.get('inv-currency');
  return { used, cur: used.includes(wanted) ? wanted : used[0] };
}

function renderHome(missing) {
  const { used, cur } = shownCurrency();
  const mine = all.filter(i => i.currency === cur), entries = mine.flatMap(i => i.entries);
  const sum = k => mine.reduce((n, i) => n + i.s[k], 0);
  const add = readOnly ? '' : '<button data-act="investment" data-key="new">Add investment</button>';
  view.innerHTML = `<div class="wrap"><header class="top"><h1>Investments</h1>
      ${used.length > 1 ? `<div class="tabs" role="group" aria-label="Currency">${used.map(c => `<button data-act="currency" data-id="${c}" data-key="c${c}" aria-pressed="${c === cur}">${c}</button>`).join('')}</div>` : ''}
      ${all.length ? add : ''}</header>
    ${missing ? '<p style="padding-bottom:16px">That investment was deleted. Here are the others.</p>' : ''}
    ${!all.length ? (confirmed.investments ? `<div class="sum" style="display:block"><h2>Start with your first investment</h2>
      <p class="empty" style="padding:12px 0 0">Enter what you paid and when. Then add expenses, interest, dividends and sales as they happen, and your gain and ROI stay up to date.<br>${add}</p></div>` : '<p id="status" role="status">Loading your investments…</p>')
    : `${panel({ ...totals(entries, sum('value'), today()), realised: sum('realised'), unrealised: sum('unrealised'), capital: sum('capital') }, cur)}
      <section><div class="head"><h2>Your investments</h2><div class="tools">
        ${mine.length > 5 ? `<input type="search" id="search" data-key="search" placeholder="Search" aria-label="Search investments" value="${esc(list.q)}">` : ''}
        <select id="show" data-key="show" aria-label="Show">${option('all', 'Open and sold', list.show)}${option('open', 'Open only', list.show)}${option('sold', 'Sold only', list.show)}</select>
        <select id="sort" data-key="sort" aria-label="Sort by">${option('value', 'Largest value', list.sort)}${option('gain', 'Largest gain', list.sort)}${option('roi', 'Highest ROI', list.sort)}${option('name', 'Name', list.sort)}</select>
      </div></div>
      <div class="row inv cols" aria-hidden="true"><span>Name</span><span class="n">Put in</span><span class="n">Value or sales</span><span class="n">Income</span><span class="n">Capital gain</span><span class="n">Net gain and ROI</span></div>
      <ul class="rows" id="rows"></ul></section>
      ${yearTable(mine, cur)}
      ${downloads ? '<section><div class="head"><p class="soft">All your entries, in every currency, for Excel or your accountant.</p><button class="plain" data-act="csv" data-key="csv">Download CSV</button></div></section>' : ''}`}</div>`;
  if (all.length) renderRows(mine);
}

function renderRows(mine) {
  const q = mine.length > 5 ? list.q.trim().toLowerCase() : '';
  const by = { name: (a, b) => a.name.localeCompare(b.name), value: (a, b) => b.s.value - a.s.value, gain: (a, b) => b.s.gain - a.s.gain, roi: (a, b) => (b.s.roi ?? -9) - (a.s.roi ?? -9) }[list.sort] || (() => 0);
  const shown = mine.filter(i => (list.show === 'all' || (list.show === 'sold') === i.s.closed) && `${i.name} ${i.type}`.toLowerCase().includes(q))
    .sort((a, b) => a.s.closed - b.s.closed || by(a, b) || a.name.localeCompare(b.name));
  $('#rows').innerHTML = shown.map(i => {
    const s = i.s, m = (v, o) => esc(money(v, i.currency, { round: true, ...o }));
    return `<li><a class="row inv" href="#investment-${esc(i.id)}" data-key="i${esc(i.id)}">
      <span><b>${esc(i.name)}</b><small>${esc(i.type)}${s.closed ? ', sold' : ''}</small></span>
      <span class="n wide">${m(s.putIn)}</span>
      <span class="n wide">${m(s.closed ? s.sale : s.value)}<small>${s.closed ? 'sold' : s.valuedOn ? esc(day(s.valuedOn)) : 'at cost'}</small></span>
      <span class="n wide">${s.income ? m(s.income) : '–'}</span><span class="n wide">${s.capital ? m(s.capital, { signed: true }) : '–'}</span>
      <span class="n"><strong class="${tone(s.gain)}">${m(s.gain, { signed: true })}</strong><small>${esc(pct(s.roi))}</small></span></a></li>`;
  }).join('') || '<li class="empty">Nothing matches.</li>';
}

function renderOne(i) {
  const s = i.s, cur = i.currency;
  const held = s.closed ? 'Sold' : s.valuedOn ? `Valued ${day(s.valuedOn)}` : 'Valued at cost';
  const quick = [['buy', 'Invest more'], ['expense', 'Expense'], ['interest', 'Interest'], ['dividend', 'Dividend'], ['other', 'Other income'], ['sale', 'Sale']];
  view.innerHTML = `<div class="wrap"><a class="back" href="#home">All investments</a>
    <header class="top"><div><h1>${esc(i.name)}</h1><p class="soft">${esc(i.type)}, ${esc(cur)}</p></div>
      ${readOnly ? '' : '<div class="acts"><button data-act="entry" data-id="new:value" data-key="value">Update value</button><button class="plain" data-act="investment" data-id="edit" data-key="edit">Edit</button></div>'}</header>
    ${panel(s, cur, `<div><dt>Status</dt><dd>${esc(held)}</dd></div>`)}
    ${i.notes ? `<section><div class="head"><h2>Notes</h2></div><p class="memo">${esc(i.notes)}</p></section>` : ''}
    <section><div class="head"><h2>Entries</h2>${readOnly ? '' : `<div class="acts" role="group" aria-label="Add an entry">${quick.map(([k, l]) => `<button class="plain" data-act="entry" data-id="new:${k}" data-key="q${k}">${l}</button>`).join('')}</div>`}</div>
      ${i.entries.length ? `<ul class="rows">${[...i.entries].sort(byDate).reverse().map(x => {
        const dir = KINDS[x.kind].dir;
        const sale = s.sales.find(y => y.entry === x);
        const detail = [sale ? `Capital gain ${money(sale.gain, cur, { signed: true })} on a cost of ${money(sale.cost, cur)}` : '', sale ? (x.left ? `${money(x.left, cur)} still held` : 'Sold everything') : '', x.note].filter(Boolean).join('. ');
        return `<li><button class="row entry" data-act="entry" data-id="${esc(x.id)}" data-key="x${esc(x.id)}" ${readOnly ? 'disabled' : ''}>
          <span class="soft when">${esc(day(x.date))}</span><span><b>${KINDS[x.kind].label}</b>${detail ? `<br><small>${esc(detail)}</small>` : ''}</span>
          <span class="n">${dir ? esc(money(dir * x.amount, cur, { signed: true })) : `<span class="soft">${esc(money(x.amount, cur))}</span>`}</span></button></li>`;
      }).join('')}</ul>` : '<p class="empty">No entries yet. Add the amount you invested to begin.</p>'}</section>
    ${yearTable([i], cur)}</div>`;
}

/* ---------- Forms, all in one dialog ---------- */
function open(kind, id, title, fields, submit, onSave, onDelete) {
  form = { kind, id };
  dialog.innerHTML = `<h2 id="dialog-title">${title}</h2><form novalidate>${fields}<p class="err" role="alert"></p>
    <div class="end"><button type="submit">${submit}</button><button type="button" class="plain" data-close>Cancel</button>${onDelete ? '<button type="button" class="plain del">Delete</button>' : ''}</div></form>`;
  if (!dialog.open) dialog.showModal();
  const f = dialog.querySelector('form'), buttons = f.querySelectorAll('.end button');
  const run = async fn => {
    buttons.forEach(b => { b.disabled = true; });
    f.querySelector('.err').textContent = '';
    try { await fn(); }
    catch (x) { if (f.isConnected) f.querySelector('.err').textContent = x.message; else say(x.message); }
    buttons.forEach(b => { b.disabled = false; });
  };
  f.addEventListener('submit', e => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); run(() => onSave(d)); });
  f.querySelector('[data-close]').onclick = () => dialog.close();
  if (onDelete) f.querySelector('.del').onclick = e => run(() => onDelete(e.target));
  return f;
}
// The event arrives late: by then the next form may already be open.
dialog.addEventListener('close', () => { if (dialog.open) return; form = null; dialog.innerHTML = ''; });

const field = (id, label, control, hint = '', cls = '') => `<label class="${cls}">${label}${hint ? `<small>${hint}</small>` : ''}${control.replace(/^<(\w+)/, `<$1 id="${id}" name="${id}"`)}</label>`;
const amountInput = (v = '') => `<input inputmode="decimal" autocomplete="off" value="${esc(v)}">`;
const dateInput = v => `<input type="date" max="${today()}" value="${esc(v)}">`;

function amount(v, label, { zero = false, optional = false } = {}) {
  if (optional && !v.trim()) return null;
  const c = parseAmount(v);
  if (c === null || (!c && !zero)) throw new Error(`${label}: enter an amount${zero ? '' : ' above zero'}, such as 1500.50.`);
  return c;
}
function date(v) {
  if (!isDay(v) || v < '1900') throw new Error('Enter the date.');
  if (v > today()) throw new Error("The date can't be in the future.");
  return v;
}

const forms = {
  investment(id) {
    const i = id === 'edit' ? current : null;
    if (id === 'edit' && !i) return;
    const cur = i?.currency || shownCurrency().cur || 'USD', type = i?.type || TYPES[0];
    // Ids are fixed when the form opens, so trying again after a failed save never makes a second copy.
    const newInv = newId(), ids = [newId(), newId(), newId()];
    open('investment', id, i ? 'Edit investment' : 'Add investment',
      field('name', 'Name', `<input maxlength="80" autocomplete="off" value="${esc(i?.name || '')}">`, '', 'full')
      + field('type', 'Type', `<select>${[...new Set([...TYPES, type])].map(t => option(t, t, type)).join('')}</select>`)
      + field('currency', 'Currency', `<select>${[...new Set([...CURRENCIES, cur])].map(c => option(c, c, cur)).join('')}</select>`)
      + (i ? '' : field('buy', 'Amount invested', amountInput()) + field('date', 'Date', dateInput(today()))
        + field('expense', 'Buying expenses', amountInput(), 'Optional: fees, commission, taxes')
        + field('value', 'Worth today', amountInput(), 'Optional: if it has changed since'))
      + field('notes', 'Notes', `<textarea rows="2" maxlength="2000">${esc(i?.notes || '')}</textarea>`, '', 'full'),
      i ? 'Save' : 'Add investment',
      async d => {
        const name = d.name.trim(), now = Date.now();
        if (!name) throw new Error('Give the investment a name.');
        const doc = { name, type: d.type, currency: d.currency, notes: d.notes.trim(), createdAt: i?.createdAt ?? now };
        if (i) { await save('investments', i.id, doc); }
        else {
          const buy = amount(d.buy, 'Amount invested'), expense = amount(d.expense, 'Buying expenses', { optional: true, zero: true }), value = amount(d.value, 'Worth today', { optional: true, zero: true }), on = date(d.date);
          const rows = [['buy', buy, on], ['expense', expense, on], ['value', value, today()]];
          for (const [n, [kind, cents, when]] of rows.entries()) {
            if (cents || (kind === 'value' && cents === 0)) await save('entries', ids[n], { investment: newInv, kind, date: when, amount: cents, left: 0, note: '', createdAt: now + n });
          }
          await save('investments', newInv, doc);
        }
        local.set('inv-currency', d.currency);
        dialog.close();
        if (i) render(); else location.hash = 'investment-' + newInv;
      },
      i && (async button => {
        if (!button.dataset.sure) {
          button.dataset.sure = 1;
          button.textContent = 'Delete for good';
          throw new Error(`This deletes ${i.name} and its ${i.entries.length} entries. It can't be undone. Press the button again to go ahead.`);
        }
        await remove('investments', i.id);
        dialog.close();
        location.hash = 'home';
        for (const x of i.entries) await remove('entries', x.id);
        say(`${i.name} deleted.`);
      }));
  },

  entry(id) {
    const i = current;
    if (!i) return;
    const x = i.entries.find(e => e.id === id), preset = id.startsWith('new:') ? id.slice(4) : null;
    if (!x && !preset) return;
    const kind = x?.kind || preset, docId = x?.id || newId();
    const f = open('entry', id, x ? 'Edit entry' : 'Add entry',
      field('kind', 'What happened', `<select>${Object.entries(KINDS).map(([k, v]) => option(k, v.label, kind)).join('')}</select>`, '', 'full')
      + field('amount', `Amount (${esc(i.currency)})`, amountInput(x ? plain(x.amount) : ''))
      + field('date', 'Date', dateInput(x?.date || today()))
      + `<label class="tick full" data-sale><input type="checkbox" id="everything" name="everything" ${x?.left ? '' : 'checked'}>I sold everything</label>`
      + field('left', 'Worth of what you still hold', amountInput(x?.left ? plain(x.left) : ''), '', 'full').replace('<label', '<label data-left')
      + field('cost', 'What the part you sold had cost', amountInput(x?.left && x.cost !== null ? plain(x.cost) : ''), 'Optional: used for the capital gain. Left empty, it is worked out from the share you sold.', 'full').replace('<label', '<label data-left')
      + field('note', 'Note', `<input maxlength="200" autocomplete="off" value="${esc(x?.note || '')}">`, 'Optional', 'full'),
      x ? 'Save' : 'Add entry',
      async d => {
        const cents = amount(d.amount, 'Amount', { zero: d.kind === 'value' });
        const left = d.kind === 'sale' && !d.everything ? amount(d.left, 'Worth of what you still hold') : 0;
        const cost = left ? amount(d.cost, 'What the part you sold had cost', { optional: true, zero: true }) : null;
        await save('entries', docId, { investment: i.id, kind: d.kind, date: date(d.date), amount: cents, left, cost, note: d.note.trim(), createdAt: x?.createdAt ?? Date.now() });
        dialog.close();
        render();
        say(x ? 'Entry saved.' : `${KINDS[d.kind].label} added.`);
      },
      x && (async () => {
        await remove('entries', x.id);
        dialog.close();
        render();
        const { id: _, ...doc } = x;
        say('Entry deleted.', 'Undo', async () => { await save('entries', x.id, doc); render(); });
      }));
    const sync = () => {
      const sale = f.elements.kind.value === 'sale';
      f.querySelector('[data-sale]').hidden = !sale;
      f.querySelectorAll('[data-left]').forEach(l => { l.hidden = !sale || f.elements.everything.checked; });
    };
    f.addEventListener('change', sync);
    sync();
    f.elements.amount.focus();
  },
};

const actions = {
  ...forms,
  currency(c) { local.set('inv-currency', c); list.q = ''; render(); },
  async csv() {
    try { await downloads.save({ filename: `investments-${today()}.csv`, data: '\ufeff' + toCsv([...all].sort((a, b) => a.name.localeCompare(b.name))) }); }
    catch { say("The file wasn't downloaded."); }
  },
};
view.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) actions[b.dataset.act](b.dataset.id);
});
view.addEventListener('input', e => {
  const k = { search: 'q', show: 'show', sort: 'sort' }[e.target.id];
  if (!k) return;
  list[k] = e.target.value;
  if (k !== 'q') local.set('inv-' + k, list[k]);
  renderRows(all.filter(i => i.currency === shownCurrency().cur));
});
addEventListener('hashchange', () => { if (dialog.open) dialog.close(); render(); scrollTo(0, 0); });

/* ---------- Start ---------- */
const trouble = message => { const s = $('#status'); if (s) s.textContent = message; else say(message); };
async function start(before) {
  pending = before?.kind ? before : null;
  const slow = setTimeout(() => trouble("Can't reach your saved investments yet. Still trying…"), 10000);
  window.claude?.use('downloads').then(d => { downloads = d; if (d) render(); }, () => {});
  const [store, user] = await Promise.all([window.claude?.use('db'), window.claude?.use('user')]);
  if (!store) { clearTimeout(slow); return trouble('Sign in to Claude to see and add investments.'); }
  db = store;
  readOnly = (await user?.can('data.write')) === false;
  for (const name of ['investments', 'entries']) {
    db.collection(name).onSnapshot(snap => {
      raw[name] = snap.docs.map(d => ({ ...clean[name](d.data()), id: d.id }));
      if (!snap.metadata.fromCache) confirmed[name] = true;
      if (Object.keys(confirmed).length === 2) clearTimeout(slow);
      render();
    }, () => { clearTimeout(slow); trouble('This page lost its connection to your saved investments. Reopen it to continue.'); });
  }
}
// Keep a half-filled form when a new version of the page reloads it.
const hot = window.claude?.hot;
hot?.snapshot?.(() => (form ? { ...form, on: current?.id || null, values: Object.fromEntries([...dialog.querySelectorAll('input,select,textarea')].map(i => [i.id, i.type === 'checkbox' ? i.checked : i.value])) } : {}));
if (hot?.ready) hot.ready(start); else start(hot?.data);
