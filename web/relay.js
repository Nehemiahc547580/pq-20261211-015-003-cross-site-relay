import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

const why = {closed: '已开班', role: '与岗位不匹配', full: '已满'};

// 跨站接力班次选择器：只列与首段不同的服务点，并用首段转场规则在客户端
// 提前标出不满足 15 分钟间隔的班次；服务端在提交时再次强校验。
export function plan(host, {ticket, sites, signal, submit, back}) {
  const rule = ticket.relayRule;
  const moving = Boolean(ticket.relay && ticket.relay.state === 'booked');
  const current = moving ? ticket.relay : null;
  const busy = el('div', {'aria-live': 'polite'});

  const site = el('select', {'aria-label': '接力服务点', 'data-relay-site': true},
    ...sites.filter(item => item.id !== ticket.place.id).map(item => option(item.id, item.name)));
  const earliest = el('input', {type: 'time', name: 'start'});
  const last = el('input', {type: 'time', name: 'end'});
  const filters = form(load,
    el('label', {}, '接力服务点', site),
    el('label', {}, '同岗位（' + ticket.roleName + '，不可改）', el('p', {'data-relay-role': true}, ticket.roleName)),
    el('label', {}, '最早可到', earliest), el('label', {}, '最迟离开', last),
    group(button('查可赴接力班次', () => {}, {type: 'submit', 'data-relay-filter': true})));

  site.addEventListener('change', () => load(new FormData(filters)));

  const ruleText = rule ? p('转场下限 ' + hour(rule.earliest) + '（' +
    (rule.mode === 'finish' ? '按首段实际办结 ' + hour(rule.anchor) + ' + 15 分钟'
      : '按首班结束 ' + hour(rule.anchor) + ' + 15 分钟') + '）',
    {class: 'muted', 'data-relay-rule': true}) : p('当前首段状态不允许追加接力段。', {class: 'error'});

  host.replaceChildren(
    panel(h(2, moving ? '改接力班 · 同一代码' : '追加跨站接力班次', {'data-relay-planner': true,
      'data-relay-mode': moving ? 'move' : 'create'}),
      p('首段：' + ticket.place.name + ' · ' + ticket.time + ' · ' + ticket.roleName),
      ruleText,
      group(button('返回预约卡', () => back(), {class: 'alt', 'data-relay-back': true}))),
    panel(filters), busy);

  let newest;
  let scoped;

  function params(values) {
    const query = new URLSearchParams({role: ticket.role});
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
    const scope = AbortSignal.any([signal, scoped.signal]);
    busy.textContent = '正在读取接力班次…';
    try {
      const data = await call('slots/' + site.value + '?' + params(values), {signal: scope});
      if (scope.aborted) return;
      const cards = data.windows.map(entry => {
        const isCurrent = current?.slot === entry.id;
        const gapOk = rule ? entry.starts >= rule.earliest : true;
        const enabled = entry.canBook && gapOk && !isCurrent;
        let text;
        if (isCurrent) text = '当前接力班';
        else if (!entry.canBook) text = why[entry.reason] ?? '不可约';
        else if (!gapOk) text = '转场不足 15 分钟';
        else text = '可选定';
        const control = button(moving ? '改签到此班' : '选定为接力段', async () => {
          control.disabled = true;
          const action = moving ? 'relaymove' : 'relay';
          const input = moving
            ? {key: ticket.key, revision: ticket.revision, relayId: current.id,
              relayRevision: current.revision, slot: entry.id}
            : {key: ticket.key, revision: ticket.revision, slot: entry.id};
          await submit(action, input, () => load(newest));
          if (!scope.aborted && control.isConnected) control.disabled = false;
        }, {'data-relay-slot': entry.id, disabled: !enabled});
        return el('li', {class: 'panel'}, h(3, entry.label), p(text, {class: 'muted',
          'data-relay-slot-state': entry.id}), group(control));
      });
      busy.replaceChildren(p(data.place.note), p('查询时间 ' + hour(data.now), {class: 'muted'}),
        cards.length ? el('ul', {class: 'timeline'}, ...cards)
          : p('没有落在可赴时间内的接力班次。'));
    } catch (error) {
      if (!scope.aborted) busy.textContent = error.message;
    }
  }

  load();
}
