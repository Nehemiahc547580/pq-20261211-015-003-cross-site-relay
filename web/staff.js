import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

const groups = [
  {key: 'active', title: '办理中'}, {key: 'waiting', title: '等候区'}, {key: 'done', title: '已办结'},
];

function line(row, site, send, command, disabled) {
  const relayTag = row.leg === 'relay' ? ' · 接力段' : '';
  const entry = el('li', {}, h(3, '排队号 ' + row.number + relayTag),
    p(row.label + ' · ' + (row.leg === 'relay' ? '接力班次 ' : '') + row.slot));
  if (command) {
    entry.append(group(button(command === 'call' ? '叫号' : '确认办结', () => send(command, {
      station: site, key: row.key, revision: row.revision,
      ...(row.leg === 'relay' ? {leg: 'relay', relayId: row.segmentId} : {}),
    }), {disabled, ['data-' + command]: row.number, 'data-leg': row.leg ?? 'first'})));
  }
  return entry;
}

export async function staff(host, sites, scope, changed, openReport, assist) {
  const picker = el('select', {name: 'staff-site'}, ...sites.map(item => option(item.id, item.name)));
  const now = el('input', {name: 'minute', type: 'time', required: true});
  const queues = el('div', {'aria-live': 'polite'});
  const clock = form(values => changed('advance', {minute: Number(parseHour(values.get('minute')))}, reload),
    el('label', {}, '推进演示时钟', now), group(el('button', {type: 'submit', 'data-clock': true}, '更新时间')));
  host.replaceChildren(h(2, '现场工作台'), p('本机合成演示'),
    panel(el('label', {}, '当前服务点', picker), clock, group(button('刷新现场队列', reload, {class: 'alt'}),
      button('协助签到', () => assist(sites.find(item => item.id === picker.value)), {'data-assist': true, class: 'alt'}),
      button('班次小结', () => openReport(sites.find(item => item.id === picker.value)), {'data-report': true, class: 'alt'}))),
    queues);
  let local;
  picker.addEventListener('change', reload);
  async function reload() {
    local?.abort();
    local = new AbortController();
    const signal = AbortSignal.any([scope, local.signal]);
    const id = picker.value;
    queues.textContent = '正在查看现场…';
    try {
      const data = await call('desk/' + id, {signal});
      if (signal.aborted) return;
      now.min = hour(data.now);
      now.value = hour(data.now);
      const submit = (operation, body) => changed(operation, body, reload);
      const stages = groups.map(({key, title}) => {
        const cards = data[key].map((item, index) => line(item, id, submit,
          key === 'active' ? 'finish' : key === 'waiting' ? 'call' : null,
          key === 'waiting' && (index > 0 || data.active.length > 0)));
        return panel(h(3, title, {'data-queue': key}), cards.length
          ? el('ol', {class: 'timeline'}, ...cards) : p('暂无号码。'));
      });
      queues.replaceChildren(h(2, data.site.name, {'data-desk': id}), ...stages);
    } catch (error) {
      if (!signal.aborted) queues.textContent = error.message;
    }
  }
  await reload();
}
