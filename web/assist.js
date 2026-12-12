import {call} from './api.js';
import {button, el, form, group, h, hour, p, panel} from './parts.js';

const labels = {
  booked: '尚未签到', queued: '等候中', called: '正在受理', served: '已办结',
  expired: '已过签到时段', cancelled: '已取消',
};
const relayLabels = {
  booked: '接力段未签到', queued: '接力等候中', called: '接力正在受理', served: '接力已办结',
  expired: '接力过期未到', cancelled: '接力已取消',
};

export function assist(host, place, signal, send, back) {
  const view = el('div', {'aria-live': 'polite'});
  const passCode = el('input', {name: 'code', required: true, pattern: '[a-f0-9]{16}',
    maxlength: 16, autocomplete: 'off', spellcheck: 'false'});
  const search = form(values => look(values.get('code')), el('label', {}, '到场代码', passCode),
    group(el('button', {type: 'submit'}, '核对票证'), button('回现场队列', back, {class: 'alt'})));
  host.replaceChildren(panel(h(2, place.name + ' · 协助签到'), search), view);
  let query;

  function timingLine(rule) {
    return rule.opens === undefined ? '' : '签到窗口 ' + hour(rule.opens) + '–' + hour(rule.until);
  }

  function renderFirst(ticket, rule) {
    const same = ticket.place.id === place.id;
    const note = same ? '到场站点与预约一致。' : '此票首段应在 ' + ticket.place.name + ' 签到。';
    const status = ticket.number ? '号码 ' + ticket.number + ' · ' + labels[ticket.state] : labels[ticket.state];
    const working = panel(h(3, status, {'data-assist-state': ticket.state, 'data-assist-leg': 'first'}),
      p(note), p(ticket.time + ' · ' + ticket.roleName),
      p(timingLine(rule), {class: 'muted'}));
    if (same && rule.allowed) {
      working.append(group(button('为此票签到', () => send('arrive',
        {key: ticket.key, station: place.id, revision: ticket.revision}, () => look(ticket.key)),
      {'data-assist-arrive': true})));
    }
    if (same && rule.ahead !== undefined) working.append(p('前方还有 ' + rule.ahead + ' 位。'));
    return working;
  }

  function renderRelay(ticket, relay, rule) {
    const status = relay.number !== null
      ? '接力号码 ' + relay.number + ' · ' + relayLabels[relay.state]
      : relayLabels[relay.state];
    const working = panel(h(3, status, {'data-assist-state': relay.state, 'data-assist-leg': 'relay',
      'data-assist-relay': relay.id}),
      p('跨站接力段 · ' + relay.place.name + ' · ' + relay.time + ' · ' + relay.roleName),
      p(timingLine(rule), {class: 'muted'}));
    if (ticket.state !== 'served') {
      const firstText = labels[ticket.state] ?? ticket.state;
      working.append(p('首段仍在「' + firstText + '」，须先在 ' + ticket.place.name +
        ' 完成前一段办理，接力站才能签到。', {class: 'error', 'data-assist-blocked': 'first_not_finished'}));
    } else if (relay.state === 'booked' && !rule.allowed) {
      working.append(p('当前不在接力签到时间窗内（' + timingLine(rule) + '）。', {class: 'muted'}));
    }
    if (rule.allowed) {
      working.append(group(button('为接力段签到', () => send('relayarrive',
        {key: ticket.key, station: place.id, relayId: relay.id, relayRevision: relay.revision},
        () => look(ticket.key)), {'data-assist-arrive': true})));
    }
    if (rule.ahead !== undefined) working.append(p('接力队列前方还有 ' + rule.ahead + ' 位。'));
    return working;
  }

  function render(result) {
    const {ticket} = result;
    if (ticket.place.id === place.id) {
      view.replaceChildren(renderFirst(ticket, result.arrival));
      return;
    }
    if (ticket.relay && ticket.relay.place.id === place.id) {
      view.replaceChildren(renderRelay(ticket, ticket.relay, result.relayArrival ?? {}));
      return;
    }
    const legs = [ticket.place.name + '（首段）'];
    if (ticket.relay) legs.push(ticket.relay.place.name + '（接力段）');
    view.replaceChildren(panel(h(3, '此票不属于本站'),
      p('这张代码的办理点为 ' + legs.join('、') + '，请到对应服务点核对。', {class: 'muted'})));
  }

  async function look(key) {
    query?.abort();
    query = new AbortController();
    const active = AbortSignal.any([signal, query.signal]);
    view.textContent = '正在核对预约…';
    try {
      const result = await call('ticket/' + key + '/arrival', {signal: active});
      if (!active.aborted) render(result);
    } catch (error) {
      if (!active.aborted) view.textContent = error.message;
    }
  }
}
