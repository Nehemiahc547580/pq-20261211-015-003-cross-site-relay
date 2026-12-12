import {call, operate, ReplyError} from './api.js';
import {button, el, form, group, h, hour, p, panel, option} from './parts.js';

const areas = document.getElementById('sites');
const current = document.getElementById('now');
const notice = document.getElementById('notice');
const region = document.getElementById('task');
let screen;
let start;
let pending;
let busy = false;

function show(text, error = false) {
  notice.textContent = text;
  notice.className = error ? 'error' : '';
}

async function board() {
  const data = await call('sites');
  start = data;
  current.textContent = '演示时间 ' + hour(data.now);
  areas.replaceChildren(el('ul', {class: 'grid'}, ...data.sites.map(place => el('li', {class: 'panel'},
    h(3, place.name), p(place.type + (place.next === null ? ' · 今日已开班' : ' · 下一班 ' + hour(place.next))),
    group(button('查时段', () => calendar(place), {'data-site': place.id}))))));
}

function screenFor() {
  screen?.abort();
  screen = new AbortController();
  region.hidden = false;
  region.textContent = '正在打开…';
  return screen.signal;
}

async function confirm() {
  if (!pending || busy) return false;
  busy = true;
  const op = pending;
  show('正在办理…');
  try {
    const output = await operate(op.operation, op.id, op.input);
    pending = null;
    if (op.operation === 'advance') await board();
    if (!op.signal.aborted) await op.accept(output);
    show(output.reused ? '已找回原办理结果。' : '办理已确认。');
    return true;
  } catch (error) {
    if (error instanceof ReplyError && error.status < 500) pending = null;
    if (pending) {
      show('办理回执未到。', true);
      notice.append(' ', button('确认刚才的操作', confirm, {class: 'alt'}));
    } else if (error.name !== 'AbortError') {
      show(error.message, true);
      await op.refuse?.(error);
    }
    return false;
  } finally {
    busy = false;
  }
}

function send(signal, operation, input, accept, refuse) {
  if (signal.aborted || pending || busy) return false;
  pending = {signal, operation, input, accept, refuse, id: crypto.randomUUID()};
  return confirm();
}

async function calendar(place, pass, initial) {
  const signal = screenFor();
  const work = el('div', {});
  const choose = el('select', {'aria-label': '选择其他服务点'}, ...start.sites.map(entry => option(entry.id, entry.name)));
  choose.value = place.id;
  choose.addEventListener('change', () => calendar(start.sites.find(candidate => candidate.id === choose.value), pass, initial));
  region.replaceChildren(panel(el('label', {}, '服务点', choose),
    pass ? group(button('返回原预约', () => ticket(pass.key), {class: 'alt'})) : ''), work);
  try {
    const {selector} = await import('./calendar.js');
    if (signal.aborted) return;
    selector(work, {place, roles: start.roles, signal, role: pass?.role, active: pass?.slot, initial},
      (slot, role, reload) => send(signal, pass ? 'move' : 'book',
        pass ? {slot, key: pass.key, revision: pass.revision} : {slot, role},
        result => ticket(result.ticket.key), async error => {
          if (['closed', 'full', 'role'].includes(error.code)) await reload();
          if (error.code === 'old_ticket') await ticket(pass.key);
        }));
  } catch (error) {
    if (!signal.aborted) work.textContent = error.message;
  }
}

async function relayPlan(current) {
  const signal = screenFor();
  const work = el('div', {});
  region.replaceChildren(work);
  try {
    const kit = await import('./relay.js');
    if (signal.aborted) return;
    kit.plan(work, {
      ticket: current, sites: start.sites, signal,
      submit: (action, input, reload) => send(signal, action, input,
        output => ticket(output.ticket.key),
        async error => {
          if (['closed', 'full', 'role', 'transfer_gap', 'relay_same_station', 'relay_exists']
            .includes(error.code)) await reload?.();
          if (error.code === 'old_ticket') await ticket(current.key);
        }),
      back: () => ticket(current.key),
    });
  } catch (error) {
    if (!signal.aborted) work.textContent = error.message;
  }
}

async function ticket(key) {
  const signal = screenFor();
  try {
    const [{passView}, status] = await Promise.all([import('./ticket.js'), call('ticket/' + key, {signal})]);
    if (signal.aborted) return;
    passView(region, status, {move: current => calendar(current.place, current), refresh: ticket, history,
      relayPlan: current => relayPlan(current),
      send: (action, input) => send(signal, action, input, output => ticket(output.ticket.key),
        onError => onError.code === 'old_ticket' && ticket(key))});
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

async function history(key) {
  const signal = screenFor();
  try {
    const kit = await import('./history.js');
    if (!signal.aborted) await kit.history(region, key, signal, ticket);
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

function recover() {
  screenFor();
  const code = el('input', {name: 'key', maxlength: 16, required: true, pattern: '[a-f0-9]{16}', spellcheck: 'false'});
  region.replaceChildren(panel(h(2, '找回预约卡'), form(data => ticket(data.get('key')),
    el('label', {}, '到场代码', code), group(el('button', {type: 'submit'}, '查找预约')))));
}

async function staff() {
  const signal = screenFor();
  try {
    const kit = await import('./staff.js');
    if (!signal.aborted) await kit.staff(region, start.sites, signal,
      (operation, data, load) => send(signal, operation, data, load, load), report, assist);
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

async function assist(site) {
  const signal = screenFor();
  try {
    const module = await import('./assist.js');
    if (!signal.aborted) module.assist(region, site, signal,
      (operation, input, resume) => send(signal, operation, input, resume, resume), staff);
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

async function report(site) {
  const signal = screenFor();
  try {
    const module = await import('./report.js');
    if (!signal.aborted) await module.report(region, site, signal);
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

async function suggestions() {
  if (!start) return;
  const signal = screenFor();
  try {
    const module = await import('./suggestions.js');
    if (!signal.aborted) module.suggestions(region, start, signal, (site, offer) => calendar(site, null, offer));
  } catch (error) {
    if (!signal.aborted) region.textContent = error.message;
  }
}

document.getElementById('suggest').addEventListener('click', suggestions);
document.getElementById('recover').addEventListener('click', recover);
document.getElementById('staff').addEventListener('click', () => start && staff());
board().catch(error => show(error.message, true));
