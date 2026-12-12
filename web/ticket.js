import {arrivalLead} from '../station/timing.js';
import {button, el, group, h, hour, p, panel} from './parts.js';

const stages = {booked: '已预约', cancelled: '已取消', expired: '已过签到时段',
  queued: '已签到等候', called: '窗口办理中', served: '已办结'};

const relayStages = {booked: '接力段未签到', queued: '接力段已签到等候', called: '接力段正在受理',
  served: '接力段已办结', cancelled: '接力段已取消', expired: '接力段过期未到'};

const liveRelay = relay => relay && ['booked', 'queued', 'called', 'served'].includes(relay.state);

function ruleLine(rule) {
  if (!rule) return null;
  const basis = rule.mode === 'finish'
    ? '首段已于 ' + hour(rule.anchor) + ' 实际办结'
    : '首段班次 ' + hour(rule.anchor) + ' 结束';
  return p('跨站转场至少 ' + rule.gap + ' 分钟：' + basis + '，接力班次开始不得早于 ' + hour(rule.earliest) + '。',
    {class: 'muted', 'data-relay-rule': true});
}

function relayCard(ticket, options) {
  const relay = ticket.relay;
  const box = panel(h(3, relayStages[relay.state] ?? relay.state,
    {'data-relay-card': relay.id, 'data-relay-state': relay.state}));
  box.append(
    p(relay.place.name + ' · ' + relay.time, {'data-relay-place': true}),
    p(relay.roleName + ' · 与首段同一到场代码', {class: 'muted'}),
    p(relay.number === null ? '接力站签到后生成独立排队号' : '接力站排队号 ' + relay.number,
      {'data-relay-number': relay.number ?? 0}),
  );
  if (relay.state === 'booked') {
    const tooEarly = ticket.now < relay.start - arrivalLead;
    if (tooEarly) box.append(p('可从 ' + hour(relay.start - arrivalLead) + ' 开始接力签到。', {class: 'muted'}));
    const commands = [
      button('到接力站签到', () => options.send('relayarrive', {
        key: ticket.key, revision: ticket.revision, relayId: relay.id,
        relayRevision: relay.revision, station: relay.place.id,
      }), {disabled: tooEarly, 'data-relay-arrive': true}),
      button('改接力班', () => options.relayPlan(ticket), {class: 'alt', 'data-relay-move': true}),
      button('取消接力段', () => cancelRelay(), {class: 'alt', 'data-relay-cancel': true}),
    ];
    const confirm = el('div', {'aria-live': 'polite'});
    function cancelRelay() {
      confirm.replaceChildren(p('取消后释放接力班次名额，首站记录不受影响。'), group(
        button('确认取消接力段', () => options.send('relaycancel', {
          key: ticket.key, relayId: relay.id, relayRevision: relay.revision,
        }), {'data-relay-cancel-confirm': true}),
        button('保留接力段', () => confirm.replaceChildren(), {class: 'alt'})));
    }
    box.append(group(...commands), confirm);
  } else if (relay.state === 'queued') {
    box.append(p('首段已办结，请在' + relay.place.name + '按接力排队号等候。', {class: 'muted'}));
  }
  return box;
}

function relayEntry(ticket, options) {
  const host = el('div', {class: 'relay-stack', 'data-relay-stack': true});
  if (ticket.relay) host.append(relayCard(ticket, options));
  if (ticket.relayRule && !liveRelay(ticket.relay)) {
    const heading = ticket.relay && ['cancelled', 'expired'].includes(ticket.relay.state)
      ? '上一段接力已结束，可在同一代码下再追加一段'
      : '工友可在首站签到后追加跨站接力班次';
    const intro = panel(h(3, '跨站接力段', {'data-relay-entry': true}),
      p(heading), ruleLine(ticket.relayRule),
      group(button(ticket.relay ? '重新追加接力段' : '追加跨站接力班次',
        () => options.relayPlan(ticket), {'data-relay-add': true})));
    host.append(intro);
  }
  return host;
}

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
  const first = panel(h(2, '预约卡'), p(stages[ticket.state], {'data-stage': ticket.state}),
    p(ticket.place.name + ' · ' + ticket.time), p(ticket.place.note),
    p(ticket.roleName),
    p(ticket.number === null ? '签到后生成排队号' : '排队号 ' + ticket.number, {'data-queue-number': ticket.number ?? 0}),
    el('p', {}, '到场代码 ', key), ...reminders, group(...commands), confirm);
  host.replaceChildren(first, relayEntry(ticket, options));
}
