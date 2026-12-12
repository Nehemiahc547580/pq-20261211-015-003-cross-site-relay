import {randomBytes} from 'node:crypto';
import {Decision, must, openSlot, slot, station} from '../station/availability.js';
import {arrivalLead} from '../station/timing.js';
import {ensureCurrent, relayRule, relayStateOf} from './ticket.js';
import {doorRows} from './door.js';

// 同一张 16 位到场代码下的跨站接力段：
// 首段必须已签到（等候/受理/办结），接力点必须不同，岗位相同，
// 选班时按首段班次结束（未办结）或实际办结时刻（已办结）留出 15 分钟转场。

export function relayBasis(ticket, now) {
  const stage = ticket.stage;
  if (stage === 'cancelled') {
    throw new Decision('relay_first_cancelled', '首段预约已取消，不能追加接力段', 409);
  }
  if (stage === 'booked') {
    if (now > slot(ticket.slot).end) {
      throw new Decision('relay_first_expired', '首段预约已过期，不能追加接力段', 409);
    }
    throw new Decision('relay_first_booked', '首站签到后才能追加跨站接力班次', 409);
  }
  must(['queued', 'called', 'served'].includes(stage), 'relay_first_state',
    '只有已签到等候、正在受理或已办结的首段才能追加接力段', 409);
  const rule = relayRule(ticket, now);
  must(rule, 'relay_rule_missing', '无法计算跨站转场间隔', 409);
  return rule;
}

export function activeRelay(ticket, now) {
  const list = ticket.relays ?? [];
  return list.find(segment => ['booked', 'queued', 'called', 'served'].includes(relayStateOf(segment, now))) ?? null;
}

export function resolveRelay(ticket, input) {
  const list = ticket.relays ?? [];
  const relay = input.relayId
    ? list.find(segment => segment.id === input.relayId)
    : (list.length ? list[list.length - 1] : null);
  must(relay, 'relay_missing', '没有找到这段接力班次', 404);
  return relay;
}

function chooseRelaySlot(ticket, candidateId, basis, all, now) {
  const spec = openSlot(candidateId, ticket.role, all, now);
  must(spec.station !== slot(ticket.slot).station, 'relay_same_station',
    '接力班次必须安排在不同于首段的服务点', 409, {firstStation: slot(ticket.slot).station});
  must(spec.start >= basis.earliest, 'transfer_gap',
    '跨站转场至少需要 15 分钟，请选择开始更晚的接力班次', 409,
    {earliest: basis.earliest, anchor: basis.anchor, mode: basis.mode, gap: basis.gap});
  return spec;
}

export function appendRelay(ticket, input, all, now) {
  ensureCurrent(ticket, input.revision);
  must(!activeRelay(ticket, now), 'relay_exists',
    '这张到场代码下已有有效接力段，请先改签或取消现有接力段', 409);
  const basis = relayBasis(ticket, now);
  const spec = chooseRelaySlot(ticket, input.slot, basis, all, now);
  const relay = {
    id: randomBytes(4).toString('hex'),
    slot: spec.id, revision: 0, stage: 'booked', number: null,
    createdAt: now, finishedAt: null,
    events: [{kind: 'book', at: now, slot: spec.id}],
  };
  ticket.relays ??= [];
  ticket.relays.push(relay);
  return ticket;
}

export function changeRelay(ticket, kind, input, all, now) {
  const relay = resolveRelay(ticket, input);
  const expected = Number.isSafeInteger(input.relayRevision) ? input.relayRevision : input.revision;
  must(Number.isSafeInteger(expected) && expected === relay.revision, 'old_ticket',
    '接力段预约卡已经更新，请重新读取', 409, {relayRevision: relay.revision});
  const state = relayStateOf(relay, now);
  must(state === 'booked', state === 'expired' ? 'relay_expired' : 'bad_relay_stage',
    state === 'expired' ? '接力段已过期，不能改签或取消' : '接力段已签到，只能在接力站现场办理');
  if (kind === 'relaycancel') {
    relay.stage = 'cancelled';
    relay.revision += 1;
    relay.events.push({kind: 'cancel', at: now, slot: relay.slot});
    return ticket;
  }
  const basis = relayBasis(ticket, now);
  const next = slot(input.slot);
  must(next.id !== relay.slot, 'unchanged_relay_slot', '正在使用该接力班次');
  const chosen = chooseRelaySlot(ticket, next.id, basis, all, now);
  relay.events.push({kind: 'move', at: now, slot: chosen.id, from: relay.slot});
  relay.slot = chosen.id;
  relay.revision += 1;
  return ticket;
}

// 接力段的签到/叫号/办结。队列行由 door.doorRows 统一按接力站顺序编号。
export function enterRelay(ticket, operation, input, all, now) {
  const relay = resolveRelay(ticket, input);
  const expected = Number.isSafeInteger(input.relayRevision) ? input.relayRevision : input.revision;
  must(Number.isSafeInteger(expected) && expected === relay.revision, 'old_ticket',
    '接力段预约卡已经更新，请重新读取', 409, {relayRevision: relay.revision});
  const spec = slot(relay.slot);
  must(station(input.station).id === spec.station, 'wrong_station',
    '请到接力班次标明的服务点办理');
  // 硬性闸门：首段必须已经实际办结，杜绝同一人同时挂在两站队列。
  must(ticket.stage === 'served', 'first_not_finished',
    '首段尚未办结，请先完成前一段办理，再到接力站签到', 409,
    {firstState: ticket.stage});
  const current = relayStateOf(relay, now);
  const stationRows = doorRows(spec.station, all);
  const active = stationRows.filter(entry => entry.stage === 'called');
  let number = relay.number;
  if (operation === 'arrive') {
    must(current === 'booked', current === 'expired' ? 'relay_expired' : 'bad_relay_stage',
      '当前接力段无法签到');
    must(now >= spec.start - arrivalLead, 'too_early', '可在接力班次开始前十分钟签到', 409,
      {opens: spec.start - arrivalLead});
    must(now <= spec.end, 'relay_ended', '接力班次已结束，不能签到', 409);
    number = (stationRows.at(-1)?.number ?? 0) + 1;
    relay.stage = 'queued';
    relay.number = number;
    relay.events.push({kind: 'arrive', at: now, slot: spec.id, number});
  } else if (operation === 'call') {
    must(current === 'queued', 'bad_relay_stage', '只可叫号等待中的接力号');
    must(!active.length, 'occupied', '请先完成正在受理的号码');
    const first = stationRows.find(entry => entry.stage === 'queued');
    must(first && first.key === ticket.key && first.leg === 'relay' && first.segmentId === relay.id,
      'queue_order', '请选择接力站最先到场的排队号', 409, {next: first?.number});
    relay.stage = 'called';
    relay.events.push({kind: 'call', at: now, slot: spec.id, number});
  } else {
    must(current === 'called', 'bad_relay_stage', '该接力号码尚未进入办理');
    relay.stage = 'served';
    relay.finishedAt = now;
    relay.events.push({kind: 'finish', at: now, slot: spec.id, number});
  }
  relay.revision += 1;
  return ticket;
}
