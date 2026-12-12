import {must, slot, station} from '../station/availability.js';
import {arrivalLead, ensureCurrent, observed} from './ticket.js';

export {arrivalLead} from './ticket.js';

const states = {arrive: 'queued', call: 'called', finish: 'served'};
const labels = {queued: '等候', called: '办理中', served: '已办结'};
const liveStages = ['queued', 'called', 'served'];

function row(ticket, leg, segmentId, number, stage, slotId, revision) {
  return {key: ticket.key, leg, segmentId, number, stage, slot: slotId, revision};
}

// Every physical queue row at one site: first segments plus relay segments.
// Numbers are issued from this site's own sequence, so a relay never inherits
// the first site's number.
export function doorRows(at, tickets) {
  station(at);
  const rows = [];
  for (const ticket of tickets) {
    const firstSpec = slot(ticket.slot);
    if (firstSpec.station === at && liveStages.includes(ticket.stage)) {
      rows.push(row(ticket, 'first', null, ticket.number, ticket.stage, ticket.slot, ticket.revision));
    }
    for (const relay of ticket.relays ?? []) {
      const relaySpec = slot(relay.slot);
      if (relaySpec.station === at && liveStages.includes(relay.stage)) {
        rows.push(row(ticket, 'relay', relay.id, relay.number, relay.stage, relay.slot, relay.revision));
      }
    }
  }
  return rows.sort((a, b) => a.number - b.number);
}

export function doorQueue(at, tickets) {
  return doorRows(at, tickets);
}

export function queue(at, tickets, now) {
  const site = station(at);
  const group = doorRows(at, tickets);
  const show = entry => ({number: entry.number, stage: entry.stage, label: labels[entry.stage],
    key: entry.key, revision: entry.revision, slot: entry.slot, leg: entry.leg, segmentId: entry.segmentId});
  return {site, now, waiting: group.filter(entry => entry.stage === 'queued').map(show),
    active: group.filter(entry => entry.stage === 'called').map(show),
    done: group.filter(entry => entry.stage === 'served').map(show)};
}

export function enter(ticket, operation, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const spec = slot(ticket.slot);
  must(station(input.station).id === spec.station, 'wrong_station', '请到预约卡标明的服务点办理');
  const current = observed(ticket, now);
  const rows = doorRows(spec.station, all);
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
    must(first?.key === ticket.key && first.leg === 'first', 'queue_order', '请选择最先到场的排队号', 409,
      {next: first?.number});
  } else {
    must(current === 'called', 'bad_stage', '该号码尚未进入办理');
  }
  return {...ticket, stage: states[operation], number, revision: ticket.revision + 1,
    events: [...ticket.events, {kind: operation, at: now, slot: ticket.slot, number}]};
}
