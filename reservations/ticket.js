import {randomBytes} from 'node:crypto';
import {must, openSlot, group, slot} from '../station/availability.js';
import {findStation, occupations, span} from '../station/timetable.js';
import {transferGap} from '../station/timing.js';

export {arrivalLead, transferGap} from '../station/timing.js';

export function observed(ticket, now) {
  if (ticket.stage === 'booked' && now > slot(ticket.slot).end) return 'expired';
  return ticket.stage;
}

export function ensureCurrent(ticket, revision) {
  must(Number.isSafeInteger(revision) && revision === ticket.revision, 'old_ticket', '预约卡已经更新，请重新读取',
    409, {revision: ticket.revision});
}

export function tracking(raw) {
  must(typeof raw === 'string' && /^[a-f0-9]{16}$/u.test(raw), 'invalid_code', '请提供 16 位到场代码', 400);
  return raw;
}

export function booking(input, all, now) {
  const role = group(input.role);
  const found = openSlot(input.slot, role, all, now);
  const key = randomBytes(8).toString('hex');
  return {key, role, slot: found.id, revision: 0, stage: 'booked', number: null,
    events: [{kind: 'book', at: now, slot: found.id}], relays: []};
}

export function change(ticket, kind, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const state = observed(ticket, now);
  must(state === 'booked', state === 'expired' ? 'expired' : 'already_arrived',
    '只能变更尚未到场的有效预约');
  let chosen = ticket.slot;
  if (kind === 'move') {
    const next = slot(input.slot);
    must(next.id !== ticket.slot, 'unchanged_slot', '正在使用该时段');
    chosen = openSlot(next.id, ticket.role, all, now).id;
  }
  return {...ticket, slot: chosen, stage: kind === 'cancel' ? 'cancelled' : state, revision: ticket.revision + 1,
    events: [...ticket.events, {kind, at: now, slot: chosen, from: ticket.slot}]};
}

export function relayStateOf(relay, now) {
  if (relay.stage === 'booked' && now > slot(relay.slot).end) return 'expired';
  return relay.stage;
}

export function firstFinishAt(ticket) {
  for (let i = ticket.events.length - 1; i >= 0; i -= 1) {
    if (ticket.events[i].kind === 'finish') return ticket.events[i].at;
  }
  return null;
}

// Transfer interval rule for a relay chosen against the first segment.
// Returns null when the first segment is not in an appendable state.
export function relayRule(ticket, now) {
  if (!['queued', 'called', 'served'].includes(ticket.stage)) return null;
  if (ticket.stage === 'served') {
    const anchor = firstFinishAt(ticket);
    if (!Number.isSafeInteger(anchor)) return null;
    return {mode: 'finish', anchor, earliest: anchor + transferGap, gap: transferGap};
  }
  const anchor = slot(ticket.slot).end;
  return {mode: 'end', anchor, earliest: anchor + transferGap, gap: transferGap};
}

export function relayView(ticket, relay, now) {
  const spec = slot(relay.slot);
  const place = findStation(spec.station);
  return {
    id: relay.id, key: ticket.key, leg: 'relay', place, slot: spec.id, time: span(spec),
    start: spec.start, end: spec.end, role: ticket.role, roleName: occupations[ticket.role],
    revision: relay.revision, state: relayStateOf(relay, now), number: relay.number, now,
    createdAt: relay.createdAt, finishedAt: relay.finishedAt,
  };
}

export function present(ticket, now) {
  const spec = slot(ticket.slot);
  const place = findStation(spec.station);
  const relays = ticket.relays ?? [];
  return {
    key: ticket.key, place, slot: spec.id, time: span(spec), start: spec.start, end: spec.end,
    role: ticket.role, roleName: occupations[ticket.role], revision: ticket.revision,
    state: observed(ticket, now), number: ticket.number, now,
    relay: relays.length ? relayView(ticket, relays[relays.length - 1], now) : null,
    relayRule: relayRule(ticket, now),
  };
}

function decorate(event, leg, relayId) {
  const spec = slot(event.slot);
  const place = findStation(spec.station);
  return {...event, place: place.name, time: span(spec), leg, relayId: relayId ?? null};
}

export function history(ticket) {
  const first = ticket.events.map(event => decorate(event, 'first', null));
  const relay = (ticket.relays ?? []).flatMap(segment =>
    segment.events.map(event => decorate(event, 'relay', segment.id)));
  return [...first, ...relay].sort((a, b) => a.at - b.at);
}
