import {call} from './api.js';
import {button, el, form, group, h, hour, p, panel} from './parts.js';

const labels = {
  booked: '尚未签到', queued: '等候中', called: '正在受理', served: '已办结',
  expired: '已过签到时段', cancelled: '已取消',
};

export function assist(host, place, signal, send, back) {
  const view = el('div', {'aria-live': 'polite'});
  const passCode = el('input', {name: 'code', required: true, pattern: '[a-f0-9]{16}',
    maxlength: 16, autocomplete: 'off', spellcheck: 'false'});
  const search = form(values => look(values.get('code')), el('label', {}, '到场代码', passCode),
    group(el('button', {type: 'submit'}, '核对票证'), button('回现场队列', back, {class: 'alt'})));
  host.replaceChildren(panel(h(2, place.name + ' · 协助签到'), search), view);
  let query;

  function render(ticket, rule) {
    const same = ticket.place.id === place.id;
    const note = same ? '到场站点与预约一致。' : '此票应在 ' + ticket.place.name + ' 签到。';
    const timing = rule.opens === undefined ? '' : '签到窗口 ' + hour(rule.opens) + '–' + hour(rule.until);
    const status = ticket.number ? '号码 ' + ticket.number + ' · ' + labels[ticket.state] : labels[ticket.state];
    const working = panel(h(3, status, {'data-assist-state': ticket.state}),
      p(note), p(ticket.time + ' · ' + ticket.roleName),
      p(timing, {class: 'muted'}));
    if (same && rule.allowed) {
      working.append(group(button('为此票签到', () => send('arrive',
        {key: ticket.key, station: place.id, revision: ticket.revision}, () => look(ticket.key)),
      {'data-assist-arrive': true})));
    }
    if (same && rule.ahead !== undefined) working.append(p('前方还有 ' + rule.ahead + ' 位。'));
    view.replaceChildren(working);
  }

  async function look(key) {
    query?.abort();
    query = new AbortController();
    const active = AbortSignal.any([signal, query.signal]);
    view.textContent = '正在核对预约…';
    try {
      const result = await call('ticket/' + key + '/arrival', {signal: active});
      if (!active.aborted) render(result.ticket, result.arrival);
    } catch (error) {
      if (!active.aborted) view.textContent = error.message;
    }
  }
}
