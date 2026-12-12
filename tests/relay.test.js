import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {visits} from '../ledger/session.js';
import {local, operations, temp, web} from './harness.js';
import {shiftSheet} from '../station/report.js';

function relaySend(desk, id, command, input) {
  const operationId = /^[a-zA-Z0-9-]{8,90}$/u.test(id) ? id : 'relay-op-' + id + '-0000';
  return desk.submit(command, operationId, input);
}

// Book + advance + self check-in of the first leg; returns the card view.
function arriveFirst(task, {slot = 'hall-a', role = 'parcel', at = 471} = {}) {
  const booked = task.book(slot, role);
  task.advance(at);
  return task.stage('arrive', booked);
}

test('relay append accepts first segments in queued, called and served states', t => {
  const desk = local(t);
  const task = operations(desk);

  const queued = arriveFirst(task); // hall-a #1, revision 1, clock 471
  const q = relaySend(desk, 'r-queued', 'relay',
    {key: queued.key, revision: queued.revision, slot: 'river-c'});
  assert.equal(q.ticket.key, queued.key);
  assert.equal(q.ticket.revision, queued.revision);
  assert.equal(q.ticket.relay.slot, 'river-c');
  assert.equal(q.ticket.relay.revision, 0);
  assert.equal(q.ticket.relay.state, 'booked');
  assert.equal(q.ticket.relay.number, null);
  assert.deepEqual(q.ticket.relay.place, {id: 'river', name: '新汀中转站', type: '流动车',
    note: '在调度广场东侧签到。'});
  assert.equal(q.ticket.relayRule.mode, 'end');
  assert.equal(q.ticket.relayRule.anchor, 510);
  assert.equal(q.ticket.relayRule.earliest, 525);

  const desk2 = local(t);
  const task2 = operations(desk2);
  const called = arriveFirst(task2, {slot: 'hall-b', at: 505});
  const calledNow = task2.stage('call', called); // revision 2
  const c = relaySend(desk2, 'r-called', 'relay',
    {key: calledNow.key, revision: calledNow.revision, slot: 'river-c'});
  assert.equal(c.ticket.state, 'called');
  assert.equal(c.ticket.relay.slot, 'river-c');
  assert.equal(c.ticket.relayRule.earliest, 555); // hall-b ends 540 + 15

  const desk3 = local(t);
  const task3 = operations(desk3);
  const waiting = arriveFirst(task3, {slot: 'hall-a', at: 471});
  const calling = task3.stage('call', waiting);
  task3.advance(525);
  const served = task3.stage('finish', calling); // actual finish at 08:45
  const s = relaySend(desk3, 'r-done', 'relay',
    {key: served.key, revision: served.revision, slot: 'river-b'});
  assert.equal(s.ticket.state, 'served');
  assert.equal(s.ticket.relay.slot, 'river-b'); // 09:00 == 08:45 + 15
  assert.equal(s.ticket.relayRule.mode, 'finish');
  assert.equal(s.ticket.relayRule.anchor, 525);
  assert.equal(s.ticket.relayRule.earliest, 540);
});

test('unsigned, cancelled and expired first segments cannot host a relay', t => {
  const desk = local(t);
  const task = operations(desk);
  const booked = task.book('hall-a');
  assert.throws(() => relaySend(desk, 'r-booked', 'relay',
    {key: booked.key, revision: 0, slot: 'river-c'}), error => error.code === 'relay_first_booked');

  const cancelled = task.book('hall-b');
  task.send('cancel', {key: cancelled.key, revision: 0});
  assert.throws(() => relaySend(desk, 'r-cancel', 'relay',
    {key: cancelled.key, revision: 1, slot: 'river-c'}), error => error.code === 'relay_first_cancelled');

  const gone = task.book('grove-b');
  task.advance(511);
  assert.equal(desk.read(gone.key).state, 'expired');
  assert.throws(() => relaySend(desk, 'r-expired', 'relay',
    {key: gone.key, revision: 0, slot: 'river-c'}), error => error.code === 'relay_first_expired');
});

test('relay enforces different station, same role, open shift and the 15-minute gap boundary', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task); // hall-a queued at 471; rule earliest 525
  const base = {key: first.key, revision: first.revision};

  assert.throws(() => relaySend(desk, 'r-same-site', 'relay', {...base, slot: 'hall-b'}),
    error => error.code === 'relay_same_station');
  assert.throws(() => relaySend(desk, 'r-role', 'relay', {...base, slot: 'river-a'}),
    error => error.code === 'role');
  for (const slot of ['grove-b', 'grove-c']) {
    assert.throws(() => relaySend(desk, 'r-gap-' + slot, 'relay', {...base, slot}),
      error => error.code === 'transfer_gap' && error.details.earliest === 525 &&
        error.details.mode === 'end' && error.details.gap === 15);
  }
  // Boundary inclusivity on the finish branch: finish 525 -> earliest 540 = river-b start.
  const calling = task.stage('call', first);
  task.advance(525);
  const served = task.stage('finish', calling);
  const boundary = relaySend(desk, 'r-boundary', 'relay',
    {key: served.key, revision: served.revision, slot: 'river-b'});
  assert.equal(boundary.ticket.relay.slot, 'river-b');
});

test('only one effective relay may exist and the relay reserves target capacity', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task);
  relaySend(desk, 'r-one', 'relay', {key: first.key, revision: first.revision, slot: 'river-b'});
  assert.throws(() => relaySend(desk, 'r-two', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-c'}), error => error.code === 'relay_exists');

  const rival = arriveFirst(task, {slot: 'grove-b', at: 472}); // grove-b ends 510 -> earliest 525
  const second = relaySend(desk, 'r-rival', 'relay',
    {key: rival.key, revision: rival.revision, slot: 'river-b'});
  assert.equal(second.ticket.relay.state, 'booked');
  const quote = desk.options('river', {role: 'parcel', start: null, end: null})
    .windows.find(row => row.id === 'river-b');
  assert.equal(quote.canBook, false);
  assert.equal(quote.reason, 'full');
  assert.throws(() => task.book('river-b'), error => error.code === 'full');
  const register = desk.register('river').slots.find(row => row.id === 'river-b');
  assert.equal(register.booked, 2);
});

test('relay change validates revision, slot identity and the same cross-station gap rules', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task); // hall-a queued, revision 1, earliest 525
  const relay = relaySend(desk, 'm-add', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-c'}).ticket.relay;

  assert.throws(() => relaySend(desk, 'm-stale', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 9, slot: 'river-b'}),
    error => error.code === 'old_ticket');
  assert.throws(() => relaySend(desk, 'm-same', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 0, slot: 'river-c'}),
    error => error.code === 'unchanged_relay_slot');
  assert.throws(() => relaySend(desk, 'm-same-site', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 0, slot: 'hall-d'}),
    error => error.code === 'relay_same_station');
  assert.throws(() => relaySend(desk, 'm-gap', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 0, slot: 'grove-c'}),
    error => error.code === 'transfer_gap');
  // Failed changes leave the relay untouched.
  const unchanged = desk.read(first.key).relay;
  assert.equal(unchanged.slot, 'river-c');
  assert.equal(unchanged.revision, 0);
  assert.equal(desk.history(first.key).filter(e => e.leg === 'relay').length, 1);
});

test('successful relay move keeps the code and first leg, transfers history and releases the old seat', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task); // hall-a #1 queued at 471, rev 1
  const relay = relaySend(desk, 'c-add', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-c'}).ticket.relay;
  const moved = relaySend(desk, 'c-move', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 0, slot: 'grove-d'}); // 540 >= 525
  assert.equal(moved.ticket.relay.slot, 'grove-d');
  assert.equal(moved.ticket.relay.revision, 1);

  const current = desk.read(first.key);
  assert.equal(current.state, 'queued');
  assert.equal(current.number, 1);
  assert.equal(current.revision, 1);
  assert.equal(current.slot, 'hall-a');
  assert.deepEqual(desk.door('hall').waiting.map(row => [row.key, row.number, row.leg]),
    [[first.key, 1, 'first']]);
  assert.deepEqual(desk.history(first.key).map(item => [item.leg, item.kind, item.slot, item.from]), [
    ['first', 'book', 'hall-a', undefined],
    ['first', 'arrive', 'hall-a', undefined],
    ['relay', 'book', 'river-c', undefined],
    ['relay', 'move', 'grove-d', 'river-c'],
  ]);
  assert.equal(desk.register('river').slots.find(row => row.id === 'river-c').booked, 0);
  assert.equal(desk.register('grove').slots.find(row => row.id === 'grove-d').booked, 1);

  // Once the first leg is finished and the relay is signed in, it can no longer move/cancel.
  task.advance(541);
  const firstCalled = task.stage('call', first);
  task.stage('finish', firstCalled);
  relaySend(desk, 'c-arrive', 'relayarrive',
    {key: first.key, station: 'grove', relayId: relay.id, relayRevision: 1});
  assert.throws(() => relaySend(desk, 'c-move-late', 'relaymove',
    {key: first.key, relayId: relay.id, relayRevision: 2, slot: 'river-b'}),
    error => error.code === 'bad_relay_stage');
  assert.throws(() => relaySend(desk, 'c-cancel-late', 'relaycancel',
    {key: first.key, relayId: relay.id, relayRevision: 2}), error => error.code === 'bad_relay_stage');
});

test('relay cancellation releases the seat, preserves first records and allows a new relay', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task);
  const relay = relaySend(desk, 'x-add', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-c'}).ticket.relay;
  const cancelled = relaySend(desk, 'x-cancel', 'relaycancel',
    {key: first.key, relayId: relay.id, relayRevision: 0});
  assert.equal(cancelled.ticket.relay.state, 'cancelled');
  assert.equal(cancelled.ticket.relay.revision, 1);
  const again = desk.read(first.key);
  assert.equal(again.state, 'queued');
  assert.equal(again.number, 1);
  assert.equal(again.relay.state, 'cancelled');
  assert.equal(desk.register('river').slots.find(row => row.id === 'river-c').cancelled, 1);
  assert.equal(desk.door('hall').waiting[0].key, first.key);
  assert.deepEqual(desk.history(first.key).filter(e => e.leg === 'first').map(e => e.kind),
    ['book', 'arrive']);

  const reseated = relaySend(desk, 'x-readd', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-b'});
  assert.equal(reseated.ticket.relay.slot, 'river-b');
  assert.equal(reseated.ticket.relay.revision, 0);
  assert.equal(desk.history(first.key).filter(e => e.kind === 'cancel').length, 1);
  assert.equal(desk.register('river').slots.find(row => row.id === 'river-c').cancelled, 1);
  assert.equal(desk.register('river').slots.find(row => row.id === 'river-b').booked, 1);
});

test('relay check-in is gated on first completion and receives the station independent number', t => {
  const desk = local(t);
  const task = operations(desk);
  const a = arriveFirst(task); // hall-a #1 at 471
  const aRelay = relaySend(desk, 'g-add', 'relay',
    {key: a.key, revision: a.revision, slot: 'river-c'}).ticket.relay;
  const r = task.book('river-a', 'driver'); // river station has its own first-leg worker
  task.advance(501);
  const rArrived = task.stage('arrive', r);
  assert.equal(rArrived.number, 1);

  task.advance(565); // river-c window 560–600 is open, but A's first is still queued
  const early = desk.arrival(a.key);
  assert.equal(early.relayArrival.allowed, false);
  assert.equal(early.relayArrival.blocked, 'first_not_finished');
  assert.throws(() => relaySend(desk, 'g-early-arrive', 'relayarrive',
    {key: a.key, station: 'river', relayId: aRelay.id, relayRevision: aRelay.revision}),
    error => error.code === 'first_not_finished');
  assert.throws(() => desk.submit('arrive', 'g-early-generic',
    {key: a.key, station: 'river', leg: 'relay', relayRevision: 0}),
    error => error.code === 'first_not_finished');
  assert.equal(desk.read(a.key).relay.number, null);

  const aCalled = task.stage('call', a);
  const aDone = task.stage('finish', aCalled);
  assert.equal(aDone.state, 'served');
  assert.equal(aDone.revision, 3);

  const arrival = relaySend(desk, 'g-relay-arrive', 'relayarrive',
    {key: a.key, station: 'river', relayId: aRelay.id, relayRevision: aRelay.revision});
  assert.equal(arrival.ticket.relay.state, 'queued');
  assert.equal(arrival.ticket.relay.number, 2); // river sequence after worker R's #1
  assert.equal(arrival.ticket.number, 1); // hall number never reused
  assert.equal(arrival.ticket.state, 'served');

  assert.throws(() => relaySend(desk, 'g-call-wrong', 'relaycall',
    {key: a.key, station: 'river', relayId: aRelay.id, relayRevision: 1}),
    error => error.code === 'queue_order');
  const rCalled = task.stage('call', rArrived);
  task.stage('finish', rCalled);
  const relayCalled = relaySend(desk, 'g-relay-call', 'relaycall',
    {key: a.key, station: 'river', relayId: aRelay.id, relayRevision: 1});
  assert.equal(relayCalled.ticket.relay.state, 'called');
  const relayDone = relaySend(desk, 'g-relay-finish', 'relayfinish',
    {key: a.key, station: 'river', relayId: aRelay.id, relayRevision: 2});
  assert.equal(relayDone.ticket.relay.state, 'served');
  assert.equal(relayDone.ticket.relay.finishedAt, 565);

  assert.deepEqual(desk.door('river').done.map(row => [row.number, row.leg, row.key]),
    [[1, 'first', r.key], [2, 'relay', a.key]]);
  assert.deepEqual(desk.door('hall').done.map(row => [row.number, row.leg, row.key]),
    [[1, 'first', a.key]]);
});

test('an un-signed relay expires alone while first facts, card and both summaries stay intact', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task);
  relaySend(desk, 'e-add', 'relay', {key: first.key, revision: first.revision, slot: 'river-c'});
  // The first segment is completed before the relay shift ends; the worker misses the relay.
  task.advance(505);
  const firstCalled = task.stage('call', first);
  task.stage('finish', firstCalled);
  task.advance(601);
  const view = desk.read(first.key);
  assert.equal(view.state, 'served');
  assert.equal(view.number, 1);
  assert.equal(view.relay.state, 'expired');
  assert.throws(() => relaySend(desk, 'e-arrive', 'relayarrive',
    {key: first.key, station: 'river', relayRevision: 0}), error => error.code === 'relay_expired');

  assert.equal(desk.register('river').slots.find(row => row.id === 'river-c').expired, 1);
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-a').served, 1);

  const relayBrief = desk.brief('river', 'river-c', null, null);
  assert.deepEqual(relayBrief.events.map(e => [e.kind, e.at]), [['book', 471]]);
  assert.equal(relayBrief.tally.find(item => item.kind === 'book').count, 1);
  const firstBrief = desk.brief('hall', 'hall-a', null, null);
  assert.deepEqual(firstBrief.events.map(e => e.kind), ['book', 'arrive', 'call', 'finish']);

  const card = desk.printable(first.key);
  assert.match(card, /当前状态 已办结/u);
  assert.match(card, /排队号 1/u);
  assert.match(card, /接力状态 过期未到/u);
  assert.match(card, /接力服务点 新汀中转站/u);
  assert.match(card, /首段办理记录/u);
  assert.match(card, /接力办理记录/u);
  assert.match(card, /07:51 · 签到 · 白沙服务点 · 08:00–08:30 · 1 号/u);
  assert.match(card, /08:25 · 办结 · 白沙服务点/u);
});

test('both station briefs and text sheets independently count relay lifecycle actions', t => {
  const desk = local(t);
  const task = operations(desk);
  const a = arriveFirst(task); // hall-a #1 at 471 rev 1
  const relay = relaySend(desk, 'b-add', 'relay',
    {key: a.key, revision: a.revision, slot: 'river-c'}).ticket.relay;
  relaySend(desk, 'b-move', 'relaymove',
    {key: a.key, relayId: relay.id, relayRevision: 0, slot: 'river-b'}); // relay rev 1
  task.advance(535);
  const aCalled = task.stage('call', a);
  task.stage('finish', aCalled); // first served at 08:55, first rev 3
  relaySend(desk, 'b-arrive', 'relayarrive',
    {key: a.key, station: 'river', relayId: relay.id, relayRevision: 1}); // relay rev 2, river #1
  relaySend(desk, 'b-call', 'relaycall',
    {key: a.key, station: 'river', relayId: relay.id, relayRevision: 2}); // relay rev 3
  relaySend(desk, 'b-finish', 'relayfinish',
    {key: a.key, station: 'river', relayId: relay.id, relayRevision: 3}); // relay rev 4

  const counts = brief => brief.tally.map(item => [item.kind, item.count]);
  assert.deepEqual(counts(desk.brief('river', 'river-b', null, null)), [
    ['book', 0], ['move', 1], ['moveOut', 0], ['arrive', 1], ['call', 1], ['finish', 1], ['cancel', 0],
  ]);
  assert.deepEqual(counts(desk.brief('river', 'river-c', null, null)), [
    ['book', 1], ['move', 0], ['moveOut', 1], ['arrive', 0], ['call', 0], ['finish', 0], ['cancel', 0],
  ]);
  assert.deepEqual(counts(desk.brief('hall', 'hall-a', null, null)), [
    ['book', 1], ['move', 0], ['moveOut', 0], ['arrive', 1], ['call', 1], ['finish', 1], ['cancel', 0],
  ]);

  const batch = desk.register('river');
  const sheet = shiftSheet({name: '新汀中转站'}, desk.brief('river', 'river-b', null, null),
    batch.slots, batch.now);
  assert.match(sheet, /新汀中转站 · 班次小结/u);
  assert.match(sheet, /改签转入 1/u);
  assert.match(sheet, /签到 1/u);
  assert.match(sheet, /受理 1/u);
  assert.match(sheet, /办结 1/u);
  assert.match(sheet, /已办结 1/u);
  assert.doesNotMatch(sheet, new RegExp(a.key, 'u'));

  const card = desk.printable(a.key);
  assert.match(card, /当前状态 已办结/u);
  assert.match(card, /首段办理记录/u);
  assert.match(card, /接力状态 已办结/u);
  assert.match(card, /接力站排队号 1/u);
  assert.match(card, /08:55 · 办结 · 白沙服务点/u);
  assert.match(card, /08:55 · 办结 · 新汀中转站/u);
});

test('relay aggregate persists across restart and command receipts are deduplicated', async t => {
  const file = join(await temp(t), 'relay.sqlite');
  const original = visits(file);
  let key;
  let relayId;
  try {
    const task = operations(original);
    const first = task.book('hall-a');
    original.submit('advance', 'clock-relay', {minute: 471});
    const arrived = task.stage('arrive', first);
    const added = original.submit('relay', 'relay-create-once',
      {key: arrived.key, revision: arrived.revision, slot: 'river-c'});
    key = added.ticket.key;
    relayId = added.ticket.relay.id;
    const replay = original.submit('relay', 'relay-create-once',
      {key, revision: arrived.revision, slot: 'river-c'});
    assert.equal(replay.reused, true);
    assert.equal(replay.ticket.relay.id, relayId);
    assert.throws(() => original.submit('relay', 'relay-create-once',
      {key, revision: arrived.revision, slot: 'river-b'}), {code: 'different_request'});
  } finally {
    original.close();
  }
  const reopened = local(t, file);
  const view = reopened.read(key);
  assert.equal(view.key, key);
  assert.equal(view.state, 'queued');
  assert.equal(view.relay.slot, 'river-c');
  assert.equal(view.relay.id, relayId);
  assert.equal(view.relay.state, 'booked');
});

test('generic move/cancel/arrive commands route to the relay when marked', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = arriveFirst(task);
  const relay = relaySend(desk, 'a-add', 'relay',
    {key: first.key, revision: first.revision, slot: 'river-c'}).ticket.relay;
  // Generic move with a relay marker and relay revision performs the relay change.
  const moved = desk.submit('move', 'alt-move-relay-01',
    {key: first.key, leg: 'relay', relayId: relay.id, revision: 0, slot: 'river-b'});
  assert.equal(moved.ticket.relay.slot, 'river-b');
  assert.equal(moved.ticket.relay.revision, 1);
  // Generic cancel carrying relayId cancels only the relay.
  const cancelled = desk.submit('cancel', 'alt-cancel-relay-01',
    {key: first.key, relayId: relay.id, relayRevision: 1});
  assert.equal(cancelled.ticket.relay.state, 'cancelled');
  assert.equal(desk.read(first.key).state, 'queued');
  // The transfer alias appends a fresh relay after cancellation.
  const transferred = desk.submit('transfer', 'alt-transfer-alias-01',
    {key: first.key, revision: first.revision, slot: 'river-b'});
  assert.equal(transferred.ticket.relay.slot, 'river-b');
});

test('HTTP relay actions share the receipt contract and expose the relay arrival gate', async t => {
  const {submit, read} = await web(t);
  const {value: booked} = await submit('book', {role: 'parcel', slot: 'hall-a'}, 'http-relay-book');
  const key = booked.ticket.key;
  await submit('advance', {minute: 471}, 'http-relay-clock');
  const arrived = await submit('arrive', {key, revision: 0, station: 'hall'}, 'http-relay-arrive');
  assert.equal(arrived.status, 201);
  const firstRevision = arrived.value.ticket.revision;
  const created = await submit('relay', {key, revision: firstRevision, slot: 'river-c'}, 'http-relay-create');
  assert.equal(created.status, 201);
  assert.equal(created.value.ticket.relay.slot, 'river-c');
  const replay = await submit('relay', {key, revision: firstRevision, slot: 'river-c'}, 'http-relay-create');
  assert.equal(replay.status, 200);
  assert.equal(replay.value.reused, true);
  const arrival = await read('/api/ticket/' + key + '/arrival');
  assert.equal(arrival.value.relayArrival.blocked, 'first_not_finished');
  const blocked = await submit('relayarrive',
    {key, station: 'river', relayId: created.value.ticket.relay.id, relayRevision: 0}, 'http-relay-gate');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.value.code, 'first_not_finished');
  const card = await read('/api/ticket/' + key);
  assert.equal(card.value.relay.place.id, 'river');
  assert.equal(card.value.relayRule.earliest, 525);
  // Hyphenated command aliases route to the same relay gate.
  const hyphen = await submit('relay-arrive',
    {key, station: 'river', relayId: created.value.ticket.relay.id, relayRevision: 0}, 'http-relay-hyphen');
  assert.equal(hyphen.status, 409);
  assert.equal(hyphen.value.code, 'first_not_finished');
});

test('two concurrent relay appends for the last seat are atomic', async t => {
  const {submit} = await web(t);
  async function eligible(code, slot, role = 'parcel') {
    const booked = await submit('book', {role, slot}, code + '-book');
    assert.equal(booked.status, 201);
    await submit('advance', {minute: 471}, code + '-clock');
    const arrived = await submit('arrive',
      {key: booked.value.ticket.key, revision: 0, station: booked.value.ticket.place.id}, code + '-arrive');
    assert.equal(arrived.status, 201);
    return {key: booked.value.ticket.key, revision: arrived.value.ticket.revision};
  }
  const a = await eligible('race-a', 'hall-a');
  const d = await eligible('race-d', 'hall-a');
  const e = await eligible('race-e', 'grove-b');
  // A's relay occupies the first of river-b's two seats.
  const first = await submit('relay', {...a, slot: 'river-b'}, 'race-relay-a');
  assert.equal(first.status, 201);
  const replies = await Promise.all([
    submit('relay', {...d, slot: 'river-b'}, 'race-relay-last-1'),
    submit('relay', {...e, slot: 'river-b'}, 'race-relay-last-2'),
  ]);
  assert.deepEqual(replies.map(item => item.status).sort(), [201, 409]);
  const miss = replies.find(item => item.status === 409);
  assert.equal(miss.value.code, 'full');
});
