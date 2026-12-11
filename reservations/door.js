import {must, slot, station} from '../station/availability.js';
import {arrivalLead, ensureCurrent, observed} from './ticket.js';

const states = {arrive: 'queued', call: 'called', finish: 'served'};
const labels = {queued: '等候', called: '办理中', served: '已办结'};

export function doorQueue(at, tickets) {
  station(at);
  return tickets.filter(ticket => slot(ticket.slot).station === at && ['queued', 'called', 'served'].includes(ticket.stage))
    .sort((a, b) => a.number - b.number);
}

export function queue(at, tickets, now) {
  const site = station(at);
  const group = doorQueue(at, tickets);
  const show = ticket => ({number: ticket.number, stage: ticket.stage, label: labels[ticket.stage],
    key: ticket.key, revision: ticket.revision, slot: ticket.slot});
  return {site, now, waiting: group.filter(ticket => ticket.stage === 'queued').map(show),
    active: group.filter(ticket => ticket.stage === 'called').map(show),
    done: group.filter(ticket => ticket.stage === 'served').map(show)};
}

export function enter(ticket, operation, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const spec = slot(ticket.slot);
  must(station(input.station).id === spec.station, 'wrong_station', '请到预约卡标明的服务点办理');
  const current = observed(ticket, now);
  const rows = doorQueue(spec.station, all);
  const present = rows.filter(entry => entry.stage === 'called');
  let number = ticket.number;
  if (operation === 'arrive') {
    must(current === 'booked', current === 'expired' ? 'expired' : 'bad_stage', '当前预约无法签到');
    must(now >= spec.start - arrivalLead, 'too_early', '可在预约开始前十分钟签到', 409,
      {opens: spec.start - arrivalLead});
    number = (rows.at(-1)?.number ?? 0) + 1;
  } else if (operation === 'call') {
    must(current === 'queued', 'bad_stage', '只可叫号等待中的预约');
    must(!present.length, 'occupied', '请先完成正在受理的号码');
    const first = rows.find(entry => entry.stage === 'queued');
    must(first?.key === ticket.key, 'queue_order', '请选择最先到场的排队号', 409, {next: first?.number});
  } else {
    must(current === 'called', 'bad_stage', '该号码尚未进入办理');
  }
  return {...ticket, stage: states[operation], number, revision: ticket.revision + 1,
    events: [...ticket.events, {kind: operation, at: now, slot: ticket.slot, number}]};
}
