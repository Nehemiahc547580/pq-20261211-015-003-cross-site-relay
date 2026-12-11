import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

const why = {closed: '已开班', role: '与岗位不匹配', full: '已满'};

export function selector(host, settings, choose) {
  const busy = el('div', {'aria-live': 'polite'});
  const role = el('select', {name: 'role', disabled: Boolean(settings.role)}, ...settings.roles.map(item => option(item.key, item.name)));
  role.value = settings.role ?? settings.initial?.role ?? settings.roles[0].key;
  const earliest = el('input', {type: 'time', name: 'start', value: settings.initial && hour(settings.initial.from)});
  const last = el('input', {type: 'time', name: 'end', value: settings.initial && hour(settings.initial.until)});
  const from = el('label', {}, '最早可到', earliest);
  const until = el('label', {}, '最迟离开', last);
  const filters = form(load, el('label', {}, '岗位', role), from, until,
    group(el('button', {type: 'submit', 'data-filter': true}, '查可赴时段')));
  host.replaceChildren(h(2, settings.place.name + ' · 预约时段', {'data-calendar': settings.place.id}),
    panel(filters), busy);

  let scoped;
  let newest;
  function makeParams(values) {
    const query = new URLSearchParams({role: role.value});
    for (const name of ['start', 'end']) {
      const value = parseHour(values.get(name));
      if (value) query.set(name, value);
    }
    return query;
  }

  async function load(values = new FormData(filters)) {
    newest = values;
    scoped?.abort();
    scoped = new AbortController();
    const signal = AbortSignal.any([settings.signal, scoped.signal]);
    busy.textContent = '正在读取时段…';
    try {
      const data = await call('slots/' + settings.place.id + '?' + makeParams(values), {signal});
      if (signal.aborted) return;
      const cards = data.windows.map(entry => {
        const active = settings.active === entry.id;
        const text = active ? '当前预约' : entry.canBook ? '可预约' : why[entry.reason];
        const control = button(settings.active ? '改签到此班' : '预约此班', async () => {
          control.disabled = true;
          await choose(entry.id, role.value, () => load(newest));
          if (!signal.aborted && control.isConnected) control.disabled = false;
        }, {'data-slot': entry.id, disabled: active || !entry.canBook});
        return el('li', {class: 'panel'}, h(3, entry.label), p(text, {class: 'muted'}), group(control));
      });
      busy.replaceChildren(p(data.place.note), p('查询时间 ' + hour(data.now), {class: 'muted'}),
        cards.length ? el('ul', {class: 'timeline'}, ...cards) : p('没有落在可赴时间内的班次。'));
    } catch (error) {
      if (!signal.aborted) busy.textContent = error.message;
    }
  }
  load();
  return load;
}
