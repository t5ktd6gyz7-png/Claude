// The app as a Claude artifact: same screens as public/app.js, with the data in
// the artifact's own shared database instead of on a server.
//   events/<id>    { name, date, currency, guests, createdAt }   guests = participants, 0 if not set
//   people/<id>    { event, name, heads, uid, settled }   uid = their Claude id here, when known;
//                    settled = [{ to, amount }], what they handed over to pay their share
//   expenses/<id>  { event, description, amount (cents), spentOn, paidBy, addedBy, createdAt }
import { parseAmount, settle, summarize } from './split.js';

const $ = s => document.querySelector(s);
const view = $('#view'), dialog = $('#dialog'), toast = $('#toast');
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const CURRENCIES = ['USD', 'EUR', 'UYU', 'ARS', 'BRL', 'CLP', 'MXN', 'COP', 'PEN', 'PYG', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR'];
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');

// Conveniences for this browser only.
const local = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* works without it */ } },
};

/* ---------- Data ---------- */
let db = null, uid = null, readOnly = false;
const raw = {};        // the latest docs of each collection
let confirmed = {};    // collections the store has answered for in full
let only = null;       // person whose expenses are being shown, or null for all
let form = null;       // the open form: { kind, id }
let pending = null;    // a form to put back after the page was updated

// Shared data can come from an older page or another program: coerce it here, once.
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const whole = (v, min, max) => (Number.isSafeInteger(v) && v >= min && v <= max ? v : min);
const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(new Date(v + 'T12:00:00'));
const clean = {
  events: d => ({ name: str(d.name, 80) || 'Untitled event', date: isDay(d.date) ? d.date : '', currency: /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'USD', guests: whole(d.guests, 0, 9999), createdAt: whole(d.createdAt, 0, 9e15) }),
  people: d => ({ event: str(d.event, 60), name: str(d.name, 60) || 'Someone', heads: whole(d.heads, 0, 99), uid: str(d.uid, 200),
    settled: (Array.isArray(d.settled) ? d.settled : []).slice(0, 100).map(t => ({ to: str(t?.to, 60), amount: whole(t?.amount, 0, 1e13) })).filter(t => t.amount) }),
  expenses: d => ({ event: str(d.event, 60), description: str(d.description, 120) || 'Expense', amount: whole(d.amount, 0, 1e13), spentOn: isDay(d.spentOn) ? d.spentOn : '', paidBy: str(d.paidBy, 60), addedBy: str(d.addedBy, 60), createdAt: whole(d.createdAt, 0, 9e15) }),
};
function load(id) {
  const e = raw.events.find(x => x.id === id);
  if (!e) return null;
  const people = raw.people.filter(p => p.event === id).sort((a, b) => a.name.localeCompare(b.name));
  const expenses = raw.expenses.filter(x => x.event === id)
    .sort((a, b) => b.spentOn.localeCompare(a.spentOn) || b.createdAt - a.createdAt);
  // Someone was removed while another person was adding their expense: keep the total right.
  for (const x of expenses) {
    if (!people.some(p => p.id === x.paidBy)) people.push({ id: x.paidBy, name: 'Removed person', heads: 0, gone: true });
  }
  return { ...e, people, expenses };
}
const eventId = () => (location.hash.startsWith('#event-') ? location.hash.slice(7) : null);
let ev = null;

async function write(fn) {
  try { return await fn(); }
  catch (e) {
    throw new Error({
      invalid_argument: "Your change wasn't saved. You may only have permission to view: ask the owner to make you an Editor in the Share menu.",
      quota_exceeded: 'The storage for this app is full. Delete some old expenses and try again.',
      resource_exhausted: 'Too many changes at once. Wait a moment and try again.',
      revoked: 'This page lost its connection to the saved data. Reopen it and try again.',
    }[e?.code] || "Your change couldn't be saved. Check your connection and try again.");
  }
}
async function save(path, data) {
  await write(() => db.doc(path).set(data));
  // Show it at once: the next step may need it before the store's update arrives.
  const [name, id] = path.split('/');
  if (!raw[name].some(x => x.id === id)) raw[name] = [...raw[name], { ...clean[name](data), id }];
  render();
}
async function edit(path, data) {
  await write(() => db.doc(path).update(data));
  const [name, id] = path.split('/');
  raw[name] = raw[name].map(x => (x.id === id ? { ...clean[name]({ ...x, ...data }), id } : x));
  render();
}
const remove = path => write(() => db.doc(path).delete());

/* ---------- Small helpers ---------- */
const money = (cents, cur = ev.currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(cents / 100);
const day = (s, opts) => new Date(s + 'T12:00:00').toLocaleDateString(undefined, opts);
const today = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const me = () => ev.people.find(p => p.id === local.get('me-' + ev.id) && !p.gone) || (uid && ev.people.find(p => p.uid === uid)) || null;
const nameOf = id => ev.people.find(p => p.id === id)?.name ?? 'Someone';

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
function render() {
  if (!raw.events || !raw.people || !raw.expenses) return;
  const focused = document.activeElement?.dataset?.key;
  const id = eventId();
  ev = id ? load(id) : null;
  if (ev) renderEvent();
  else if (id && !confirmed.events) return;
  else renderHome(id);
  if (focused && !dialog.open) view.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (pending) {
    const p = pending;
    pending = null;
    if ((p.event || null) === (ev?.id || null)) {
      forms[p.kind]?.(p.id);
      for (const [k, v] of Object.entries(p.values)) { const f = document.getElementById(k); if (f) f.value = v; }
    }
  }
}

function renderHome(missing) {
  const list = raw.events.map(e => load(e.id)).sort((a, b) => b.createdAt - a.createdAt);
  view.innerHTML = `
    <header class="band"><div class="wrap"><h1>Event expenses</h1>
      <p class="sub">${missing ? 'That event was deleted. Here are the others.' : 'Everyone logs what they paid. You see the total and the ticket per person.'}</p>
      ${readOnly ? '' : '<br><button data-act="event" data-key="new">New event</button>'}</div></header>
    <div class="wrap" style="padding-block:36px 72px"><h2>Events</h2>
      ${list.length ? `<ul>${list.map(e => {
        const s = summarize(e.people, e.expenses, e.guests);
        return `<li><a class="row" style="color:inherit;text-decoration:none" href="#event-${esc(e.id)}" data-key="${esc(e.id)}"><b>${esc(e.name)}</b><span class="n">${esc(money(s.total, e.currency))}</span>
          <small>${e.date ? esc(day(e.date, { dateStyle: 'medium' })) : 'No date'}</small><small class="n">${s.heads ? `${esc(money(s.perHead, e.currency))} per person` : ''}</small></a></li>`;
      }).join('')}</ul>` : `<p class="empty">No events yet.${readOnly ? '' : ' Create the first one, then invite people from the Share menu. Make them Editors so they can add expenses.'}</p>`}
    </div>`;
}

function renderEvent() {
  if (only && !ev.people.some(p => p.id === only)) only = null;
  const s = summarize(ev.people, ev.expenses, ev.guests), pay = settle(s.people), mine = me();
  const list = only ? ev.expenses.filter(x => x.paidBy === only) : ev.expenses;
  const most = Math.max(1, ...s.people.map(p => p.paid));
  const perHead = s.perHead === null ? '–' : money(s.perHead);
  view.innerHTML = `
    <header class="band"><div class="wrap">
      <div class="top"><a href="#home">All events</a>${readOnly ? '' : '<button class="plain" data-act="event" data-id="edit" data-key="event">Edit event</button>'}</div>
      <div class="hero"><div>
        <h1>${esc(ev.name)}</h1>
        <p class="sub">${ev.date ? esc(day(ev.date, { dateStyle: 'full' })) + '<br>' : ''}${readOnly ? 'You can view this event but not change it' : mine ? `You're ${esc(mine.name)}` : "You haven't joined yet"}</p>
        ${readOnly ? '' : `<div class="acts"><button data-act="expense" data-key="add">Add expense</button><button class="plain" data-act="who" data-key="who">${mine ? 'Not you?' : 'Join'}</button></div>`}
      </div>
      <div class="ticket"><div><p>Ticket per person</p><b class="${perHead.length > 10 ? 'long' : ''}">${esc(perHead)}</b><p>split between ${plural(s.heads, 'participant', 'participants')}${readOnly ? '' : ` <button data-act="event" data-id="edit" data-key="guests" aria-label="${ev.guests ? 'Change' : 'Set'} the number of participants">${ev.guests ? 'Change' : 'Set number'}</button>`}</p></div>
        <div><p>Total spent</p><b>${esc(money(s.total))}</b></div></div></div>
    </div></header>
    <div class="wrap cols">
      <section><div class="head"><h2>Who paid</h2>${readOnly ? '' : '<button class="plain" data-act="person" data-key="person">Add person</button>'}</div>
        ${s.people.length ? '' : '<p class="empty">Nobody has joined yet.</p>'}
        ${ev.guests && s.covered > ev.guests ? `<p class="warn">The people listed cover ${s.covered} participants, but this event is set to ${ev.guests}. Correct one of them so the amounts owed match the ticket.</p>` : ''}
        <ul>${s.people.map(p => p.others ? `<li class="row"><b>${plural(p.heads, 'other participant', 'other participants')}</b><span class="n"></span><small>Add them by name to tick who has paid</small><small class="n ${p.share ? 'down' : ''}">${p.share ? `${p.heads === 1 ? 'owes' : 'owe'} ${esc(money(p.share))}` : ''}</small></li>` : `<li class="person ${only === p.id ? 'on' : ''}">
          <button class="row" data-act="filter" data-id="${esc(p.id)}" data-key="f${esc(p.id)}" aria-pressed="${only === p.id}">
            <b>${esc(p.name)}</b><span class="n">${esc(money(p.paid))}</span>
            <span class="bar"><i style="width:${(p.paid / most) * 100}%"></i></span>
            <small>${p.heads === 1 ? 'Covers 1 person' : p.heads ? `Covers ${p.heads} people` : 'Not in the split'}</small>
            <small class="n ${p.balance > 0 ? 'up' : p.balance < 0 ? 'down' : ''}">${p.balance > 0 ? `is owed ${esc(money(p.balance))}` : p.balance < 0 ? `owes ${esc(money(-p.balance))}` : p.settled?.length ? 'settled up' : s.total ? 'even' : ''}</small>
          </button>${readOnly || p.gone ? '' : `<button class="plain" data-act="person" data-id="${esc(p.id)}" data-key="p${esc(p.id)}" aria-label="Edit ${esc(p.name)}">Edit</button>`}${p.balance < 0 || p.settled?.length ? `
          <label class="tick"><input type="checkbox" data-paid="${esc(p.id)}" data-key="c${esc(p.id)}" ${p.balance >= 0 ? 'checked' : ''} ${readOnly ? 'disabled' : ''}><span>Paid their share${p.settled?.length ? ` <small>${esc(money(p.settled.reduce((n, t) => n + t.amount, 0)))} so far</small>` : ''}<span class="sr">: ${esc(p.name)}</span></span></label>` : ''}</li>`).join('')}</ul>
        ${pay.length ? `<div class="settle"><h2>To settle up</h2><ul>${pay.map(t => `<li><span>${t.from === 'others' ? (s.heads - s.covered === 1 ? 'The other participant pays' : `The other ${s.heads - s.covered} participants pay`) : `${esc(nameOf(t.from))} pays`} ${esc(nameOf(t.to))}</span><b>${esc(money(t.amount))}</b></li>`).join('')}</ul></div>` : s.people.some(p => p.settled?.length) ? '<div class="settle"><h2>Everyone has settled up</h2></div>' : ''}
      </section>
      <section class="log"><div class="head"><h2>${only ? `Paid by ${esc(nameOf(only))}` : 'Expenses'}</h2>${only ? '<button class="plain" data-act="all" data-key="all">Show all</button>' : `<span class="note">${ev.expenses.length || ''}</span>`}</div>
        ${list.length ? `<ul>${list.map(x => `<li><button class="row" ${readOnly ? 'disabled style="opacity:1"' : ''} data-act="expense" data-id="${esc(x.id)}" data-key="x${esc(x.id)}">
          <b>${esc(x.description)}</b><span class="n">${esc(money(x.amount))}</span>
          <small>${esc(nameOf(x.paidBy))} paid${x.addedBy !== x.paidBy ? `, added by ${esc(nameOf(x.addedBy))}` : ''}</small><small class="n">${x.spentOn ? esc(day(x.spentOn, { month: 'short', day: 'numeric' })) : ''}</small></button></li>`).join('')}</ul>`
          : `<p class="empty">${only ? 'Nothing paid yet.' : 'No expenses yet.'}</p>`}
      </section></div>`;
}

/* ---------- Forms, all in one dialog ---------- */
function open(kind, id, title, fields, submit, onSave, onDelete, deleteLabel) {
  form = { kind, id };
  dialog.innerHTML = `<h2>${title}</h2><form>${fields}<p class="err" role="alert"></p>
    <div class="end"><button type="submit">${submit}</button><button type="button" class="plain" data-close>Cancel</button>${onDelete ? `<button type="button" class="plain del">${deleteLabel}</button>` : ''}</div></form>`;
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
  if (onDelete) f.querySelector('.del').onclick = () => run(onDelete);
}
// The event arrives late: by then the next form may already be open.
dialog.addEventListener('close', () => { if (dialog.open) return; form = null; dialog.innerHTML = ''; });

const required = (v, label) => { const s = v.trim(); if (!s) throw new Error(`${label} is required.`); return s; };
const headcount = v => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 99) throw new Error('People covered must be between 0 and 99.'); return n; };
const guestCount = v => { const n = Number(v || 0); if (!Number.isInteger(n) || n < 0 || n > 9999) throw new Error('Participants must be a whole number up to 9999.'); return n; };
function personName(v, except) {
  const name = required(v, 'Name');
  if (ev.people.some(p => p.id !== except && !p.gone && p.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is already on this event.`);
  return name;
}
const nameField = (id, label, value, max, hint = '') => `<label>${label}<input id="${id}" name="name" required maxlength="${max}" autocomplete="off" placeholder="${hint}" value="${esc(value)}"></label>`;
const headsField = (id, label, value) => `<label>${label}<input id="${id}" name="heads" type="number" min="0" max="99" required value="${value}"><small>2 for a couple, 4 for a family of four, 0 to stay out of the split.</small></label>`;

const forms = {
  event(id) {
    const e = id ? ev : null, cur = e?.currency || local.get('currency') || 'USD';
    open('event', id, e ? 'Edit event' : 'New event', `
      ${nameField('e-name', 'Event', e?.name ?? '', 80, 'Christmas Eve')}
      <div class="two"><label>Date (optional)<input id="e-date" name="date" type="date" value="${esc(e?.date ?? '')}"></label>
      <label>Currency<select id="e-currency" name="currency">${[...new Set([cur, ...CURRENCIES])].map(c => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label></div>
      <label>Number of participants (optional)<input id="e-guests" name="guests" type="number" inputmode="numeric" min="1" max="9999" value="${e?.guests || ''}"><small>Everyone sharing the cost, whether or not they use this app. Leave it empty to count only the people listed.</small></label>
      ${e ? '<p class="note">Changing the currency relabels the amounts. It doesn\'t convert them.</p>'
          : `<label>Your name<input id="e-me" name="me" required maxlength="60" autocomplete="name" value="${esc(local.get('name') || '')}"></label>`}`,
    e ? 'Save' : 'Create event', async f => {
      const data = { name: required(f.name, 'Event name'), date: f.date, currency: f.currency, guests: guestCount(f.guests) };
      if (e) await edit(`events/${e.id}`, data);
      else {
        const name = required(f.me, 'Your name'), eid = newId(), pid = newId();
        await save(`events/${eid}`, { ...data, createdAt: Date.now() });
        await save(`people/${pid}`, { event: eid, name, heads: 1, uid: uid || '' });
        local.set('me-' + eid, pid); local.set('name', name); local.set('currency', f.currency);
        location.hash = 'event-' + eid;
      }
      dialog.close();
    }, e && (async () => {
      // Only the event itself goes: its people and expenses stay, so Undo brings everything back.
      const { name, date, currency, guests, createdAt } = e;
      await remove(`events/${e.id}`);
      dialog.close();
      location.hash = 'home';
      say(`${name} deleted`, 'Undo', () => save(`events/${e.id}`, { name, date, currency, guests, createdAt }));
    }), 'Delete event');
  },

  who(then) {
    const pick = id => { local.set('me-' + ev.id, id); dialog.close(); render(); if (then === 'expense') forms.expense(); };
    const known = ev.people.filter(p => !p.gone);
    open('who', then, 'Who are you?', `
      ${known.length ? `<div class="names" style="margin:0">${known.map(p => `<button type="button" data-pick="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>` : ''}
      ${nameField('w-name', known.length ? 'Not listed? Add your name' : 'Your name', '', 60)}${headsField('w-heads', 'People you cover, including you', 1)}`,
    'Join event', async f => {
      const pid = newId(), name = personName(f.name);
      await save(`people/${pid}`, { event: ev.id, name, heads: headcount(f.heads), uid: uid || '' });
      local.set('name', name);
      pick(pid);
    });
    dialog.querySelectorAll('[data-pick]').forEach(b => { b.onclick = () => pick(b.dataset.pick); });
  },

  person(id) {
    const p = ev.people.find(x => x.id === id);
    if (id && !p) return;
    open('person', id, p ? `Edit ${esc(p.name)}` : 'Add person', nameField('p-name', 'Name', p?.name ?? '', 60) + headsField('p-heads', 'People they cover, including themselves', p?.heads ?? 1),
      p ? 'Save' : 'Add person', async f => {
        const data = { name: personName(f.name, id), heads: headcount(f.heads) };
        if (p) await edit(`people/${id}`, data);
        else await save(`people/${newId()}`, { event: ev.id, uid: '', ...data });
        dialog.close();
      }, p && (async () => {
        if (ev.expenses.some(x => x.paidBy === id || x.addedBy === id)) throw new Error(`${p.name} has expenses here, so they can't be removed. Set the people they cover to 0 to leave them out of the split.`);
        if (p.settled.length || ev.people.some(o => o.settled?.some(t => t.to === id))) throw new Error(`${p.name} is part of a payment already ticked as paid. Untick it first, then remove them.`);
        const { name, heads } = p, event = ev.id;
        await remove(`people/${id}`);
        dialog.close();
        say(`${name} removed`, 'Undo', () => save(`people/${id}`, { event, name, heads, uid: p.uid }));
      }), 'Remove');
  },

  expense(id) {
    const x = ev.expenses.find(y => y.id === id), mine = me(), event = ev.id;
    if (id && !x) return;
    if (!x && !mine) return forms.who('expense');
    const payer = x?.paidBy ?? mine.id;
    open('expense', id, x ? 'Edit expense' : 'Add expense', `
      <label>What was it for?<input id="x-desc" name="description" required maxlength="120" autocomplete="off" placeholder="Cake" value="${esc(x?.description ?? '')}"></label>
      <div class="two"><label>Amount (${esc(ev.currency)})<input id="x-amount" name="amount" inputmode="decimal" required autocomplete="off" value="${x ? (x.amount / 100).toFixed(x.amount % 100 ? 2 : 0) : ''}"></label>
      <label>Date<input id="x-date" name="spentOn" type="date" required value="${esc(x?.spentOn || today())}"></label></div>
      <label>Who paid?<select id="x-payer" name="paidBy">${ev.people.map(p => `<option value="${esc(p.id)}" ${p.id === payer ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`,
    x ? 'Save' : 'Add expense', async f => {
      const amount = parseAmount(f.amount);
      if (!amount || amount > 1e13) throw new Error('Enter an amount like 1250 or 1250.50.');
      const data = { description: required(f.description, 'Description'), amount, spentOn: f.spentOn, paidBy: f.paidBy };
      if (x) await edit(`expenses/${id}`, data);
      else await save(`expenses/${newId()}`, { event, ...data, addedBy: mine.id, createdAt: Date.now() });
      dialog.close();
      say(x ? 'Expense saved' : 'Expense added');
    }, x && (async () => {
      const { id: _, ...data } = x;
      await remove(`expenses/${id}`);
      dialog.close();
      say(`${x.description} deleted`, 'Undo', () => save(`expenses/${id}`, data));
    }), 'Delete');
  },
};

view.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'all') { only = null; render(); }
  else if (act === 'filter') { only = only === id ? null : id; render(); }
  else forms[act](id);
});
// Ticking records the payments this person still has to make right now, so a later
// expense shows up as a new, smaller debt. Unticking forgets all their payments.
view.addEventListener('change', async e => {
  const box = e.target.closest('[data-paid]');
  if (!box) return;
  const id = box.dataset.paid, person = ev.people.find(p => p.id === id);
  const due = settle(summarize(ev.people, ev.expenses, ev.guests).people).filter(t => t.from === id);
  const settled = box.checked ? [...person.settled, ...due.map(({ to, amount }) => ({ to, amount }))] : [];
  box.disabled = true;
  try { await edit(`people/${id}`, { settled }); }
  catch (x) { say(x.message); render(); return; }
  box.disabled = false;
});
addEventListener('hashchange', () => { only = null; if (dialog.open) dialog.close(); render(); scrollTo(0, 0); });

/* ---------- Start ---------- */
const trouble = message => { const s = $('#status'); if (s) s.textContent = message; else say(message); };
async function start(kept) {
  pending = kept?.kind ? kept : null;
  const slow = setTimeout(() => trouble("Can't reach the saved expenses yet. Still trying…"), 10000);
  const [store, user] = await Promise.all([claude.use('db'), claude.use('user')]);
  if (!store) { clearTimeout(slow); return trouble('Sign in to Claude to see and add expenses.'); }
  db = store;
  uid = (await user?.id()) || null;
  readOnly = (await user?.can('data.write')) === false;
  for (const name of ['events', 'people', 'expenses']) {
    db.collection(name).onSnapshot(snap => {
      raw[name] = snap.docs.map(d => ({ ...clean[name](d.data()), id: d.id }));
      if (!snap.metadata.fromCache) confirmed[name] = true;
      if (Object.keys(confirmed).length === 3) clearTimeout(slow);
      render();
    }, () => { clearTimeout(slow); trouble('This page lost its connection to the saved expenses. Reopen it to continue.'); });
  }
}
// Keep a half-filled form when a new version of the page reloads it.
const hot = window.claude?.hot;
hot?.snapshot?.(() => (form ? { ...form, event: ev?.id || null, values: Object.fromEntries([...dialog.querySelectorAll('input,select')].map(i => [i.id, i.value])) } : {}));
if (hot?.ready) hot.ready(start); else start(hot?.data);
