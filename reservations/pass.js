import {time} from '../station/timetable.js';
import {arrivalLead} from '../station/timing.js';
import {history, relayView} from './ticket.js';

const stages = {
  booked: '尚未签到', queued: '已签到等候', called: '正在受理', served: '已办结',
  expired: '已过签到时段', cancelled: '已取消',
};
const relayStages = {
  booked: '尚未签到', queued: '已签到等候', called: '正在受理', served: '已办结',
  expired: '过期未到', cancelled: '已取消',
};
const journal = {book: '预约', move: '更换时段', cancel: '取消', arrive: '签到', call: '叫号', finish: '办结'};

export function arrival(ticket, queue) {
  const {state, number, now, start, end, key} = ticket;
  const waiting = queue.waiting;
  if (state === 'queued') {
    return {allowed: false, ahead: waiting.findIndex(row => row.key === key) + queue.active.length,
      now, state, number};
  }
  if (state === 'booked') {
    return {allowed: now >= start - arrivalLead && now <= end, opens: start - arrivalLead, until: end,
      now, state, number};
  }
  return {allowed: false, now, state, number};
}

// Arrival rule for a relay leg. The first segment must already be served;
// the relay's own ten-minute window is checked here and enforced server-side.
export function relayArrival(relay, queue, firstState) {
  const {state, number, now, start, end, key, id} = relay;
  if (state === 'queued') {
    const index = queue.waiting.findIndex(row => row.key === key && row.leg === 'relay' && row.segmentId === id);
    return {allowed: false, ahead: Math.max(0, index) + queue.active.length,
      now, state, number, firstState};
  }
  if (state === 'booked') {
    const inWindow = now >= start - arrivalLead && now <= end;
    return {allowed: inWindow && firstState === 'served', opens: start - arrivalLead, until: end,
      now, state, number, firstState, blocked: firstState !== 'served' ? 'first_not_finished' : null};
  }
  return {allowed: false, now, state, number, firstState};
}

function journalLine(entry) {
  return time(entry.at) + ' · ' + journal[entry.kind] + ' · ' + entry.place + ' · ' + entry.time +
    (entry.number ? ' · ' + entry.number + ' 号' : '');
}

export function printable(view, record) {
  const entries = history(record);
  const content = [
    '流动车到场调度台 · 预约卡',
    '到场代码 ' + view.key,
    '当前状态 ' + stages[view.state] + ' · 工作版 ' + view.revision,
    '服务点 ' + view.place.name,
    '预约时段 ' + view.time + ' · ' + view.roleName,
    '打印时点 ' + time(view.now),
  ];
  if (view.number) content.push('排队号 ' + view.number);
  if (view.state === 'booked') content.push('签到时间 ' + time(view.start - arrivalLead) + ' 至 ' + time(view.end));
  content.push('', view.place.note, '', '首段办理记录');
  for (const entry of entries.filter(item => item.leg === 'first')) content.push(journalLine(entry));

  const relays = record.relays ?? [];
  relays.forEach((relay, index) => {
    const relayData = relayView(record, relay, view.now);
    const relayEntries = entries.filter(item => item.leg === 'relay' && item.relayId === relay.id);
    content.push('', '── 跨站接力段 ' + (index + 1) + ' · 同一代码 ──',
      '接力状态 ' + relayStages[relayData.state] + ' · 接力工作版 ' + relayData.revision,
      '接力服务点 ' + relayData.place.name + '（首站为 ' + view.place.name + '）',
      '接力时段 ' + relayData.time + ' · ' + relayData.roleName);
    if (relayData.number) content.push('接力站排队号 ' + relayData.number);
    if (relayData.state === 'booked') {
      content.push('接力签到时间 ' + time(relayData.start - arrivalLead) + ' 至 ' + time(relayData.end));
    }
    content.push(relayData.place.note, '', '接力办理记录');
    for (const entry of relayEntries) content.push(journalLine(entry));
  });
  return content.join('\n') + '\n';
}
