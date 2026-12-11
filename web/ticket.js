import {arrivalLead} from '../station/timing.js';
import {button, el, group, h, hour, p, panel} from './parts.js';

const stages = {booked: '已预约', cancelled: '已取消', expired: '已过签到时段',
  queued: '已签到等候', called: '窗口办理中', served: '已办结'};

export function passView(host, ticket, options) {
  const key = el('code', {'data-code': ticket.key}, ticket.key);
  const reminders = [];
  const commands = [
    button('刷新预约卡', () => options.refresh(ticket.key), {class: 'alt'}),
    el('a', {href: '/api/ticket/' + ticket.key + '.txt', download: true}, '下载预约卡'),
    button('办理记录', () => options.history(ticket.key), {class: 'alt', 'data-history': ticket.key}),
  ];
  if (ticket.state === 'booked') {
    const tooEarly = ticket.now < ticket.start - arrivalLead;
    if (tooEarly) reminders.push(p('可从 ' + hour(ticket.start - arrivalLead) + ' 开始签到。', {class: 'muted'}));
    commands.unshift(button('在此站签到', () => options.send('arrive', {
      key: ticket.key, revision: ticket.revision, station: ticket.place.id,
    }), {disabled: tooEarly, 'data-arrive': true}));
    commands.push(button('更换预约时段', () => options.move(ticket), {'data-move': true, class: 'alt'}),
      button('取消预约', () => cancel(), {'data-cancel': true, class: 'alt'}));
  }
  const confirm = el('div', {'aria-live': 'polite'});
  function cancel() {
    confirm.replaceChildren(p('取消后该名额将释放。'), group(
      button('确认取消', () => options.send('cancel', {key: ticket.key, revision: ticket.revision})),
      button('保留预约', () => confirm.replaceChildren(), {class: 'alt'})));
  }
  host.replaceChildren(panel(h(2, '预约卡'), p(stages[ticket.state], {'data-stage': ticket.state}),
    p(ticket.place.name + ' · ' + ticket.time), p(ticket.place.note),
    p(ticket.roleName),
    p(ticket.number === null ? '签到后生成排队号' : '排队号 ' + ticket.number, {'data-queue-number': ticket.number ?? 0}),
    el('p', {}, '到场代码 ', key), ...reminders, group(...commands), confirm));
}
