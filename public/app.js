import { parseAmount, settle, summarize } from './split.js';

const $ = s => document.querySelector(s);
const view = $('#view'), dialog = $('#dialog'), toast = $('#toast');
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const CURRENCIES = ['USD', 'EUR', 'UYU', 'ARS', 'BRL', 'CLP', 'MXN', 'COP', 'PEN', 'PYG', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR'];

// Which events this device knows, and who its user is on each: { eventId: { name, me } }
let known = {};
try { known = JSON.parse(localStorage.getItem('events')) || {}; } catch { /* storage may be off */ }
const remember = (id, data) => {
  known[id] = { ...known[id], ...data };
  try { localStorage.setItem('events', JSON.stringify(known)); } catch { /* keeps working for this visit */ }
};

const eventId = location.pathname.startsWith('/e/') ? location.pathname.split('/')[2] : null;
let ev = null;        // latest state from the server
let only = null;      // person whose expenses are being shown, or null for all

async function call(method, path, data) {
  let res;
  try {
    res = await fetch('/api/events' + path, { method, headers: { 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) });
  } catch { throw new Error("Can't reach the server. Check your connection and try again."); }
  const out = await res.json().catch(() => ({ error: 'The server gave an unexpected answer.' }));
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
async function change(method, path, data) {
  const out = await call(method, `/${eventId}${path}`, data);
  apply(out);
  return out;
}
function apply(next) {
  if (ev && next.rev <= ev.rev) return; // a slower, older answer, or nothing new
  ev = next;
  remember(eventId, { name: ev.name });
  if (only && !ev.people.some(p => p.id === only)) only = null;
  renderEvent();
}

const money = (cents, cur = ev.currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(cents / 100);
const day = (s, opts) => new Date(s + 'T12:00:00').toLocaleDateString(undefined, opts);
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const me = () => ev.people.find(p => p.id === known[eventId]?.me);
const nameOf = id => ev.people.find(p => p.id === id)?.name ?? 'Someone';

let toastTimer;
function say(message, action, onAction) {
  toast.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { toast.hidden = true; onAction(); };
    toast.append(b);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, action ? 8000 : 4000);
}

// Runs a form's save; shows its error in the form and blocks double submits.
function onSubmit(form, save) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const button = form.querySelector('[type=submit]'), err = form.querySelector('.err');
    button.disabled = true;
    err.textContent = '';
    try { await save(Object.fromEntries(new FormData(form))); }
    catch (x) { err.textContent = x.message; }
    button.disabled = false;
  });
}
function open(html, save) {
  dialog.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
  if (save) onSubmit(dialog.querySelector('form'), save);
}
const currencyOptions = cur => [...new Set([cur, ...CURRENCIES])].map(c => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('');

/* ---------- Home ---------- */
function renderHome() {
  let cur = 'USD';
  try { cur = localStorage.getItem('currency') || cur; } catch { /* fine */ }
  const ids = Object.keys(known).reverse();
  view.innerHTML = `
    <header class="band"><div class="wrap"><h1>Event expenses</h1>
      <p class="sub">Everyone logs what they paid. You see the total and the cost per person.</p></div></header>
    <div class="wrap home">
      <section><h2>New event</h2><br>
        <form id="new">
          <label>Event<input id="new-name" name="name" required maxlength="80" placeholder="Christmas Eve"></label>
          <div class="two"><label>Date (optional)<input id="new-date" name="date" type="date"></label>
          <label>Currency<select id="new-currency" name="currency">${currencyOptions(cur)}</select></label></div>
          <label>Your name<input id="new-me" name="myName" required maxlength="60" autocomplete="name"></label>
          <p class="err" role="alert"></p>
          <div><button type="submit">Create event</button></div>
        </form></section>
      <section><h2>Your events</h2>
        ${ids.length ? `<ul>${ids.map(id => `<li><a class="row" style="color:inherit" href="/e/${esc(id)}"><b>${esc(known[id].name)}</b><span class="n" data-total="${esc(id)}"></span><small data-info="${esc(id)}"></small></a></li>`).join('')}</ul>`
          : '<p class="empty">Events you create or join on this device are listed here.</p>'}
      </section></div>`;
  onSubmit($('#new'), async f => {
    const out = await call('POST', '', f);
    try { localStorage.setItem('currency', f.currency); } catch { /* fine */ }
    remember(out.id, { name: f.name.trim(), me: out.me });
    location.href = `/e/${out.id}`;
  });
  for (const id of ids) {
    call('GET', `/${id}`).then(e => {
      const s = summarize(e.people, e.expenses);
      $(`[data-total="${id}"]`).textContent = money(s.total, e.currency);
      $(`[data-info="${id}"]`).textContent = [e.date && day(e.date, { dateStyle: 'medium' }), s.heads && `${money(s.perHead, e.currency)} per person`].filter(Boolean).join(', ');
    }).catch(x => { $(`[data-info="${id}"]`).textContent = x.message; });
  }
}

/* ---------- Event ---------- */
function renderEvent() {
  const s = summarize(ev.people, ev.expenses), pay = settle(s.people), mine = me();
  const list = only ? ev.expenses.filter(x => x.paidBy === only) : ev.expenses;
  const most = Math.max(1, ...s.people.map(p => p.paid));
  const perHead = s.perHead === null ? '–' : money(s.perHead);
  const focused = document.activeElement?.dataset?.key;
  document.title = ev.name;
  view.innerHTML = `
    <header class="band"><div class="wrap">
      <div class="top"><a href="/">All events</a><button class="plain" data-act="event" data-key="event">Edit event</button></div>
      <div class="hero"><div>
        <h1>${esc(ev.name)}</h1>
        <p class="sub">${ev.date ? esc(day(ev.date, { dateStyle: 'full' })) + '<br>' : ''}${mine ? `You're ${esc(mine.name)}` : 'You haven’t said who you are'}</p>
        <div class="acts"><button data-act="add" data-key="add">Add expense</button><button class="plain" data-act="share" data-key="share">Copy invite link</button><button class="plain" data-act="who" data-key="who">${mine ? 'Not you?' : 'Join'}</button></div>
      </div>
      <div class="ticket"><div><p>Ticket per person</p><b class="${perHead.length > 10 ? 'long' : ''}">${esc(perHead)}</b><p>split between ${plural(s.heads, 'person', 'people')}</p></div>
        <div><p>Total spent</p><b>${esc(money(s.total))}</b></div></div></div>
    </div></header>
    <div class="wrap cols">
      <section><div class="head"><h2>Who paid</h2><button class="plain" data-act="person" data-key="person">Add person</button></div>
        <ul>${s.people.map(p => `<li class="person ${only === p.id ? 'on' : ''}">
          <button class="row" data-act="filter" data-id="${p.id}" data-key="f${p.id}" aria-pressed="${only === p.id}">
            <b>${esc(p.name)}</b><span class="n">${esc(money(p.paid))}</span>
            <span class="bar"><i style="width:${(p.paid / most) * 100}%"></i></span>
            <small>${p.heads === 1 ? 'Covers 1 person' : p.heads ? `Covers ${p.heads} people` : 'Not in the split'}</small>
            <small class="n ${p.balance > 0 ? 'up' : p.balance < 0 ? 'down' : ''}">${p.balance > 0 ? `is owed ${esc(money(p.balance))}` : p.balance < 0 ? `owes ${esc(money(-p.balance))}` : s.total ? 'even' : ''}</small>
          </button><button class="plain" data-act="person" data-id="${p.id}" data-key="p${p.id}" aria-label="Edit ${esc(p.name)}">Edit</button></li>`).join('')}</ul>
        ${pay.length ? `<div class="settle"><h2>To settle up</h2><ul>${pay.map(t => `<li><span>${esc(nameOf(t.from))} pays ${esc(nameOf(t.to))}</span><b>${esc(money(t.amount))}</b></li>`).join('')}</ul></div>` : ''}
      </section>
      <section class="log"><div class="head"><h2>${only ? `Paid by ${esc(nameOf(only))}` : 'Expenses'}</h2>${only ? '<button class="plain" data-act="all" data-key="all">Show all</button>' : `<span class="note">${ev.expenses.length || ''}</span>`}</div>
        ${list.length ? `<ul>${list.map(x => `<li><button class="row" data-act="edit" data-id="${x.id}" data-key="x${x.id}">
          <b>${esc(x.description)}</b><span class="n">${esc(money(x.amount))}</span>
          <small>${esc(nameOf(x.paidBy))} paid${x.addedBy !== x.paidBy ? `, added by ${esc(nameOf(x.addedBy))}` : ''}</small><small class="n">${esc(day(x.spentOn, { month: 'short', day: 'numeric' }))}</small></button></li>`).join('')}</ul>`
          : `<p class="empty">${only ? 'Nothing paid yet.' : 'No expenses yet. Add the first one, or copy the invite link so others can add theirs.'}</p>`}
      </section></div>`;
  if (focused && !dialog.open) view.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function whoDialog(then) {
  open(`<h2>Who are you?</h2>
    <div class="names">${ev.people.map(p => `<button type="button" data-pick="${p.id}">${esc(p.name)}</button>`).join('')}</div>
    <form><label>Not listed? Add your name<input id="who-name" name="name" required maxlength="60" autocomplete="name"></label>
    <label>People you cover, including you<input id="who-heads" name="heads" type="number" min="0" max="99" value="1" required><small>For example, 2 for a couple.</small></label>
    <p class="err" role="alert"></p><div class="end"><button type="submit">Join event</button><button type="button" class="plain" data-close>Just looking</button></div></form>`,
  async f => {
    const out = await change('POST', '/people', { name: f.name, heads: Number(f.heads) });
    done(out.made);
  });
  const done = id => { remember(eventId, { me: id }); dialog.close(); renderEvent(); then?.(); };
  dialog.querySelectorAll('[data-pick]').forEach(b => { b.onclick = () => done(b.dataset.pick); });
}

function expenseDialog(x) {
  if (!x && !me()) return whoDialog(() => expenseDialog());
  const payer = x?.paidBy ?? me().id;
  open(`<h2>${x ? 'Edit expense' : 'Add expense'}</h2><form>
    <label>What was it for?<input id="x-desc" name="description" required maxlength="120" placeholder="Cake" value="${esc(x?.description ?? '')}"></label>
    <div class="two"><label>Amount (${esc(ev.currency)})<input id="x-amount" name="amount" inputmode="decimal" required autocomplete="off" value="${x ? (x.amount / 100).toFixed(x.amount % 100 ? 2 : 0) : ''}"></label>
    <label>Date<input id="x-date" name="spentOn" type="date" required value="${x?.spentOn ?? today()}"></label></div>
    <label>Who paid?<select id="x-payer" name="paidBy">${ev.people.map(p => `<option value="${p.id}" ${p.id === payer ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <p class="err" role="alert"></p>
    <div class="end"><button type="submit">${x ? 'Save' : 'Add expense'}</button><button type="button" class="plain" data-close>Cancel</button>${x ? '<button type="button" class="plain del">Delete</button>' : ''}</div></form>`,
  async f => {
    const amount = parseAmount(f.amount);
    if (!amount) throw new Error('Enter an amount like 1250 or 1250.50.');
    const data = { ...f, amount };
    if (x) await change('PATCH', `/expenses/${x.id}`, data);
    else await change('POST', '/expenses', { ...data, addedBy: me()?.id });
    dialog.close();
    say(x ? 'Expense saved' : `${money(amount)} added`);
  });
  dialog.querySelector('.del')?.addEventListener('click', () => attempt(async () => {
    await change('DELETE', `/expenses/${x.id}`);
    dialog.close();
    say(`${x.description} deleted`, 'Undo', () => change('PATCH', `/expenses/${x.id}`, { restore: true }).catch(e => say(e.message)));
  }));
}

function personDialog(p) {
  open(`<h2>${p ? `Edit ${esc(p.name)}` : 'Add person'}</h2><form>
    <label>Name<input id="p-name" name="name" required maxlength="60" autocomplete="off" value="${esc(p?.name ?? '')}"></label>
    <label>People they cover, including themselves<input id="p-heads" name="heads" type="number" min="0" max="99" required value="${p?.heads ?? 1}"><small>2 for a couple, 4 for a family of four, 0 to leave them out of the split.</small></label>
    <p class="err" role="alert"></p>
    <div class="end"><button type="submit">${p ? 'Save' : 'Add person'}</button><button type="button" class="plain" data-close>Cancel</button>${p ? '<button type="button" class="plain del">Remove</button>' : ''}</div></form>`,
  async f => {
    await change(p ? 'PATCH' : 'POST', p ? `/people/${p.id}` : '/people', { name: f.name, heads: Number(f.heads) });
    dialog.close();
  });
  dialog.querySelector('.del')?.addEventListener('click', () => attempt(async () => {
    await change('DELETE', `/people/${p.id}`);
    dialog.close();
    say(`${p.name} removed`);
  }));
}
async function attempt(fn) {
  try { await fn(); } catch (e) { dialog.querySelector('.err').textContent = e.message; }
}

function eventDialog() {
  open(`<h2>Edit event</h2><form>
    <label>Event<input id="e-name" name="name" required maxlength="80" value="${esc(ev.name)}"></label>
    <div class="two"><label>Date (optional)<input id="e-date" name="date" type="date" value="${esc(ev.date)}"></label>
    <label>Currency<select id="e-currency" name="currency">${currencyOptions(ev.currency)}</select></label></div>
    <p class="note">Changing the currency relabels the amounts. It doesn't convert them.</p>
    <p class="err" role="alert"></p>
    <div class="end"><button type="submit">Save</button><button type="button" class="plain" data-close>Cancel</button></div></form>`,
  async f => { await change('PATCH', '', f); dialog.close(); });
}

async function share() {
  try { await navigator.clipboard.writeText(location.href); say('Invite link copied. Anyone who has it can see and edit this event.'); }
  catch {
    open(`<h2>Invite link</h2><form><label>Anyone who has it can see and edit this event<input id="link" readonly value="${esc(location.href)}"></label><div class="end"><button type="button" data-close>Close</button></div></form>`);
    $('#link').select();
  }
}

view.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'add') expenseDialog();
  if (act === 'edit') expenseDialog(ev.expenses.find(x => x.id === id));
  if (act === 'person') personDialog(ev.people.find(p => p.id === id));
  if (act === 'who') whoDialog();
  if (act === 'event') eventDialog();
  if (act === 'share') share();
  if (act === 'all') { only = null; renderEvent(); }
  if (act === 'filter') { only = only === id ? null : id; renderEvent(); }
});

// Pick up what other people add while the page is open.
let offline = false;
async function refresh() {
  if (document.hidden || !ev) return;
  try {
    const next = await call('GET', `/${eventId}?rev=${ev.rev}`);
    if (next.people) apply(next);
    if (offline) say('Back online');
    offline = false;
  } catch (e) {
    if (!offline) say(`${e.message} Showing the last totals received.`);
    offline = true;
  }
}

async function start() {
  if (!eventId) return renderHome();
  try { apply(await call('GET', `/${eventId}`)); }
  catch (e) {
    view.innerHTML = `<header class="band"><div class="wrap"><h1>Can't open this event</h1><p class="sub">${esc(e.message)}</p><br><a href="/">Go to your events</a></div></header>`;
    return;
  }
  if (!me()) whoDialog();
  setInterval(refresh, 4000);
  document.addEventListener('visibilitychange', refresh);
}
start();
