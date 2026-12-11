import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {visits} from '../ledger/session.js';
import {local, operations, temp} from './harness.js';

const filters = {role: 'parcel', start: null, end: null};

test('entry describes three separate service locations and offers a whole feasible time window', t => {
  const desk = local(t);
  const board = desk.board();
  assert.deepEqual(board.roles.map(item => item.key), ['parcel', 'rider', 'driver']);
  assert.deepEqual(board.sites.map(item => [item.type, item.next]), [['流动车', 450], ['流动车', 510], ['固定点', 480]]);
  assert.ok(board.sites.every(site => !Object.hasOwn(site, 'slots')));
  const window = desk.options('grove', {...filters, start: 470, end: 540});
  assert.deepEqual(window.windows.map(slot => [slot.id, slot.canBook]), [['grove-b', true], ['grove-c', true]]);
  const noOverlap = desk.options('grove', {...filters, start: 481, end: 539});
  assert.deepEqual(noOverlap.windows, []);
  const lastExact = desk.options('grove', {...filters, start: 510, end: 540});
  assert.deepEqual(lastExact.windows.map(row => row.id), ['grove-c']);
  const noRole = desk.options('grove', {...filters, role: 'driver'});
  assert.deepEqual(noRole.windows.map(item => item.reason), ['role', 'role', null, null]);
});

test('availability reports competing conditions while one booking uses only one location', t => {
  const desk = local(t);
  const task = operations(desk);
  const parcel = task.book('grove-b');
  assert.equal(parcel.place.id, 'grove');
  assert.equal(parcel.state, 'booked');
  assert.equal(parcel.revision, 0);
  assert.match(parcel.key, /^[a-f0-9]{16}$/u);
  const before = desk.options('grove', filters).windows.find(row => row.id === 'grove-b');
  assert.equal(before.reason, 'full');
  assert.throws(() => task.book('grove-b', 'driver'), {code: 'role'});
  assert.throws(() => task.book('grove-b'), {code: 'full'});
  const another = task.book('hall-a', 'driver');
  assert.notEqual(parcel.key, another.key);
  assert.equal(another.place.id, 'hall');
  task.advance(480);
  const passed = desk.options('grove', filters).windows.find(row => row.id === 'grove-b');
  assert.equal(passed.reason, 'closed');
  assert.throws(() => task.book('grove-b'), {code: 'closed'});
});

test('an unsuccessful reschedule holds the old place while a successful move releases it', t => {
  const desk = local(t);
  const task = operations(desk);
  const move = task.book('grove-b');
  const rival = task.book('grove-c');
  task.book('grove-c', 'driver');
  const request = {slot: rival.slot, key: move.key, revision: 0};
  assert.throws(() => task.send('move', request, 'retry-original-slot'), {code: 'full'});
  assert.equal(desk.read(move.key).slot, 'grove-b');
  assert.equal(desk.read(move.key).revision, 0);
  assert.equal(desk.history(move.key).length, 1);
  task.send('cancel', {key: rival.key, revision: 0});
  const next = task.send('move', request, 'retry-original-slot').ticket;
  assert.equal(next.slot, 'grove-c');
  assert.equal(next.revision, 1);
  assert.equal(next.key, move.key);
  assert.equal(task.book('grove-b').state, 'booked');
  assert.deepEqual(desk.history(move.key).map(item => [item.kind, item.slot, item.from]), [
    ['book', 'grove-b', undefined], ['move', 'grove-c', 'grove-b'],
  ]);
});

test('cross-location suggestions prioritize the preferred station and reveal only future options', t => {
  const desk = local(t);
  const ops = operations(desk);
  const request = {role: 'parcel', site: 'river', start: 470, end: 580};
  const result = desk.alternatives(request);
  assert.deepEqual(result.result.map(item => [item.site.id, item.first.id, item.more]),
    [['river', 'river-b', 0], ['grove', 'grove-b', 2], ['hall', 'hall-a', 2]]);
  assert.ok(result.result.every(item => Object.keys(item.first).length === 3));
  assert.equal(result.reasons.role, 1);
  ops.book('grove-b');
  const updated = desk.alternatives({...request, site: 'grove'});
  assert.equal(updated.result[0].first.id, 'grove-c');
  assert.equal(updated.reasons.full, 1);
  ops.advance(540);
  const last = desk.alternatives(request);
  assert.equal(last.result.length, 0);
  assert.ok(last.reasons.closed >= 1);
  assert.throws(() => desk.alternatives({...request, site: 'invalid'}), {code: 'missing_station'});
  assert.throws(() => desk.alternatives({...request, end: 400}), {code: 'invalid_window'});
});

test('earliest and latest arrival boundaries distinguish an expiration from a real queue position', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = task.book('grove-b');
  const later = task.book('hall-a');
  task.advance(469);
  assert.deepEqual(desk.arrival(first.key).arrival, {allowed: false, now: 469, number: null,
    opens: 470, until: 510, state: 'booked'});
  assert.throws(() => task.stage('arrive', first), error => error.code === 'too_early' && error.details.opens === 470);
  task.advance(470);
  assert.equal(desk.arrival(first.key).arrival.allowed, true);
  assert.throws(() => task.stage('arrive', first, 'hall'), {code: 'wrong_station'});
  const arrived = task.stage('arrive', first);
  assert.equal(arrived.number, 1);
  assert.equal(desk.arrival(first.key).arrival.ahead, 0);
  task.advance(511);
  assert.equal(desk.read(later.key).state, 'expired');
  assert.throws(() => task.stage('arrive', later), {code: 'expired'});
  assert.equal(desk.read(first.key).state, 'queued');
  assert.equal(desk.door('hall').waiting.length, 0);
  assert.equal(desk.door('grove').waiting.length, 1);
  assert.throws(() => task.send('cancel', {key: later.key, revision: 0}), {code: 'expired'});
});

test('server orders arrivals by on-site receipt, not reservation order or last caller', t => {
  const desk = local(t);
  const task = operations(desk);
  const earlyBooking = task.book('grove-c');
  const secondBooking = task.book('grove-c');
  task.advance(503);
  const firstArrival = task.stage('arrive', secondBooking);
  const lastArrival = task.stage('arrive', earlyBooking);
  assert.equal(firstArrival.number, 1);
  assert.equal(lastArrival.number, 2);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 1);
  assert.throws(() => task.stage('call', lastArrival), {code: 'queue_order'});
  const firstCalled = task.stage('call', firstArrival);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 1);
  assert.throws(() => task.stage('call', lastArrival), {code: 'occupied'});
  assert.throws(() => task.stage('finish', firstArrival), {code: 'old_ticket'});
  assert.throws(() => task.stage('finish', lastArrival), {code: 'bad_stage'});
  task.stage('finish', firstCalled);
  assert.equal(desk.arrival(lastArrival.key).arrival.ahead, 0);
  const last = task.stage('call', lastArrival);
  assert.equal(last.state, 'called');
  assert.equal(desk.door('grove').active.length, 1);
  assert.deepEqual(desk.door('grove').done.map(row => row.number), [1]);
});

test('the appointment code and exact receipt continue to work after restart and operation replay', async t => {
  const file = join(await temp(t), 'scheduling.sqlite');
  const original = visits(file);
  let created;
  let arrived;
  try {
    created = original.submit('book', 'persistent-ticket', {role: 'parcel', slot: 'grove-b'});
    original.submit('advance', 'set-clock-before', {minute: 479});
    arrived = original.submit('arrive', 'original-arrival',
      {key: created.ticket.key, revision: 0, station: 'grove'});
    assert.equal(arrived.ticket.number, 1);
  } finally {
    original.close();
  }
  const reopened = local(t, file);
  const task = operations(reopened);
  const read = reopened.read(created.ticket.key);
  assert.equal(read.now, 479);
  assert.equal(read.state, 'queued');
  const handled = task.stage('call', read);
  assert.equal(handled.state, 'called');
  const replay = reopened.submit('arrive', 'original-arrival',
    {station: 'grove', revision: 0, key: read.key});
  assert.deepEqual(replay, {...arrived, reused: true});
  assert.throws(() => reopened.submit('arrive', 'original-arrival',
    {station: 'hall', revision: 0, key: read.key}), {code: 'different_request'});
  assert.equal(reopened.read(read.key).state, 'called');
});

test('a shifted seat retains transfer history in both reports and exposes current handles only at desk', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = task.book('grove-b');
  const moved = task.send('move', {key: first.key, slot: 'hall-b', revision: 0}).ticket;
  task.advance(502);
  const arrived = task.stage('arrive', moved);
  const deskCount = desk.door('hall');
  assert.equal(deskCount.waiting[0].key, moved.key);
  assert.deepEqual(desk.door('grove').waiting, []);
  const outbound = desk.brief('grove', 'grove-b', 420, 502);
  assert.deepEqual(outbound.events.map(event => event.kind), ['book', 'moveOut']);
  const inbound = desk.brief('hall', 'hall-b', 420, 502);
  assert.deepEqual(inbound.events.map(event => event.kind), ['move', 'arrive']);
  assert.ok(inbound.events.every(event => !Object.hasOwn(event, 'key')));
  const history = desk.history(moved.key);
  assert.equal(history.at(-1).number, arrived.number);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-b').booked, 0);
  assert.equal(desk.register('hall').slots.find(item => item.id === 'hall-b').queued, 1);
  assert.throws(() => desk.brief('grove', 'hall-b', 420, 502), {code: 'wrong_station'});
});

test('finished staff counts and active obligations survive the clock going past the scheduled slots', t => {
  const desk = local(t);
  const task = operations(desk);
  const wait = task.book('grove-b');
  const gone = task.book('grove-c');
  const served = task.book('grove-c', 'driver');
  task.advance(505);
  const checked = task.stage('arrive', served);
  const call = task.stage('call', checked);
  task.stage('finish', call);
  task.advance(541);
  const report = desk.register('grove');
  const lateB = report.slots.find(row => row.id === 'grove-b');
  const lateC = report.slots.find(row => row.id === 'grove-c');
  assert.equal(desk.read(wait.key).state, 'expired');
  assert.equal(desk.read(gone.key).state, 'expired');
  assert.equal(lateB.expired, 1);
  assert.equal(lateC.expired, 1);
  assert.equal(lateC.served, 1);
  assert.equal(lateB.available, 0);
  assert.equal(lateC.available, 0);
  assert.equal(lateC.isOpen, false);
  assert.deepEqual(desk.door('grove').done.map(row => row.number), [1]);
  const onlyArrivalActions = desk.brief('grove', 'grove-c', 505, 505);
  assert.deepEqual(onlyArrivalActions.events.map(event => event.kind), ['arrive', 'call', 'finish']);
  assert.equal(onlyArrivalActions.tally.find(record => record.kind === 'finish').count, 1);
});

test('an existing receipt is independent of a later change, even after the target slot closes', t => {
  const desk = local(t);
  const task = operations(desk);
  const earlier = task.book('hall-a');
  const moved = {key: earlier.key, slot: 'hall-b', revision: 0};
  const result = task.send('move', moved, 'retained-move-identifier');
  task.advance(550);
  assert.equal(desk.read(earlier.key).state, 'expired');
  assert.deepEqual(task.send('move', moved, 'retained-move-identifier'), {...result, reused: true});
  assert.equal(result.ticket.state, 'booked');
  assert.throws(() => task.send('move', {...moved, revision: 1}), {code: 'expired'});
  assert.throws(() => task.send('cancel', moved, 'retained-move-identifier'), {code: 'different_request'});
  assert.equal(desk.history(earlier.key).length, 2);
  const report = desk.brief('hall', 'hall-b', null, null);
  assert.equal(report.events[0].kind, 'move');
  assert.equal(report.events[0].at, 420);
});
