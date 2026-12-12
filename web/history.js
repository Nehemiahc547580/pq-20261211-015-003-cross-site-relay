import {call} from './api.js';
import {button, el, group, h, hour, p, panel} from './parts.js';

const events = {book: '取得预约', move: '改签到新班', cancel: '撤销预约',
  arrive: '到场签到', call: '开始受理', finish: '现场办结'};

export async function history(host, key, signal, back) {
  const entries = await call('ticket/' + key + '/history', {signal});
  if (signal.aborted) return;
  const rows = entries.map(item => el('li', {},
    h(3, events[item.kind] + (item.leg === 'relay' ? '（接力段）' : ''),
      {'data-history-event': item.kind, 'data-history-leg': item.leg ?? 'first'}),
    p('办理 ' + hour(item.at) + ' · ' + item.place + (item.leg === 'relay' ? ' · 跨站接力' : '')),
    p('服务时段 ' + item.time + (item.number ? ' · 排队号 ' + item.number : ''), {class: 'muted'})));
  host.replaceChildren(panel(h(2, '预约办理记录'),
    el('ol', {class: 'timeline'}, ...rows), group(button('返回预约卡', () => back(key), {class: 'alt'}))));
}
