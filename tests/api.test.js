import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {web, temp} from './harness.js';

test('navigation HTTP data provides no booking, application history, or participant identity', async t => {
  const dir = await temp(t);
  await writeFile(join(dir, 'index.html'), await readFile('web/index.html', 'utf8'));
  const {fetchAt, read} = await web(t, dir);
  const page = await fetchAt('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/u);
  assert.match(await page.text(), /流动车到场调度台/u);
  const lookup = await fetchAt('/api/sites');
  assert.equal(lookup.headers.get('cache-control'), 'no-store');
  const overview = await lookup.json();
  assert.equal(overview.now, 420);
  assert.deepEqual(overview.sites.map(item => item.id), ['grove', 'river', 'hall']);
  assert.ok(overview.sites.every(item => !Object.hasOwn(item, 'note') && !Object.hasOwn(item, 'tickets')));
  const details = await read('/api/slots/grove?role=parcel&start=480&end=510');
  assert.equal(details.status, 200);
  assert.deepEqual(details.value.windows.map(item => item.id), ['grove-b']);
  assert.equal(details.value.windows[0].canBook, true);
});

test('two HTTP attempts for the last seat are atomic and deduplicated', async t => {
  const {submit, read} = await web(t);
  const keys = ['last-chair-first', 'last-chair-second'];
  const input = {slot: 'grove-b', role: 'parcel'};
  const replies = await Promise.all(keys.map(key => submit('book', input, key)));
  assert.deepEqual(replies.map(item => item.status).sort(), [201, 409]);
  const win = replies.findIndex(item => item.status === 201);
  const miss = 1 - win;
  assert.equal(replies[miss].value.code, 'full');
  const ticket = replies[win].value.ticket;
  const retrieved = await read('/api/ticket/' + ticket.key);
  assert.equal(retrieved.value.key, ticket.key);
  assert.equal(retrieved.value.state, 'booked');
  const replay = await submit('book', {...input}, keys[win]);
  assert.deepEqual(replay, {status: 200, value: {...replies[win].value, reused: true}});
  const cancelled = await submit('cancel', {key: ticket.key, revision: ticket.revision});
  assert.equal(cancelled.status, 201);
  assert.equal(cancelled.value.ticket.state, 'cancelled');
  const recovered = await submit('book', input, keys[miss]);
  assert.equal(recovered.status, 201);
  assert.notEqual(recovered.value.ticket.key, ticket.key);
  const review = await read('/api/report/grove');
  const reserved = review.value.slots.find(slot => slot.id === ticket.slot);
  assert.equal(reserved.booked, 1);
  assert.equal(reserved.cancelled, 1);
});

test('ticket check-in through HTTP can be retrieved and downloaded without using a person identifier', async t => {
  const {submit, read, fetchAt} = await web(t);
  const {value: {ticket}} = await submit('book', {role: 'parcel', slot: 'grove-b'});
  const path = '/api/ticket/' + ticket.key;
  const early = await read(path + '/arrival');
  assert.equal(early.value.arrival.allowed, false);
  assert.equal(early.value.arrival.opens, 470);
  assert.equal(early.value.ticket.roleName, '快递员');
  const before = await fetchAt(path + '.txt');
  assert.equal(before.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(before.headers.get('content-disposition'), 'attachment; filename="arrival-pass.txt"');
  assert.match(await before.text(), /07:50 至 08:30/u);
  const clock = await submit('advance', {minute: 471});
  assert.equal(clock.value.now, 471);
  const arrives = await read(path + '/arrival');
  assert.equal(arrives.value.arrival.allowed, true);
  const work = {station: 'grove', key: ticket.key, revision: ticket.revision};
  const processed = await submit('arrive', work, 'original-arrival');
  assert.equal(processed.status, 201);
  assert.equal(processed.value.ticket.number, 1);
  const after = await fetchAt(path + '.txt');
  assert.match(await after.text(), /排队号 1/u);
  const records = await read(path + '/history');
  assert.deepEqual(records.value.map(entry => entry.kind), ['book', 'arrive']);
  assert.equal((await read('/api/ticket/0000000000000000')).status, 404);
  assert.equal((await read('/api/ticket/short')).status, 400);
});

test('wrong location or old revision cannot be substituted for a current ticket', async t => {
  const {submit, read} = await web(t);
  const {value: {ticket}} = await submit('book', {slot: 'hall-b', role: 'rider'});
  const moved = await submit('move', {slot: 'grove-d', key: ticket.key, revision: 0});
  assert.equal(moved.status, 201);
  assert.equal(moved.value.ticket.place.id, 'grove');
  assert.equal((await submit('advance', {minute: 532})).status, 201);
  const oldSite = await submit('arrive', {key: ticket.key, revision: 1, station: 'hall'});
  assert.equal(oldSite.value.code, 'wrong_station');
  const oldVersion = await submit('arrive', {key: ticket.key, revision: 0, station: 'grove'});
  assert.equal(oldVersion.value.code, 'old_ticket');
  const arrived = await submit('arrive', {key: ticket.key, revision: 1, station: 'grove'});
  assert.equal(arrived.status, 201);
  assert.equal(arrived.value.ticket.number, 1);
  const archived = await read('/api/desk/hall');
  assert.deepEqual(archived.value.waiting, []);
  const correct = await read('/api/desk/grove');
  assert.deepEqual(correct.value.waiting.map(row => row.number), [1]);
});

test('only elapsed time ranges and appropriate stations produce a report', async t => {
  const {submit, read, fetchAt} = await web(t);
  const {value: {ticket}} = await submit('book', {slot: 'hall-b', role: 'driver'});
  await submit('advance', {minute: 506});
  await submit('arrive', {key: ticket.key, revision: 0, station: 'hall'});
  const events = await read('/api/report/hall/hall-b?from=505&through=506');
  assert.equal(events.status, 200);
  assert.deepEqual(events.value.events.map(event => [event.at, event.kind]), [[506, 'arrive']]);
  assert.equal(events.value.total, 1);
  const sheet = await fetchAt('/api/report/hall/hall-b.txt?from=505&through=506');
  assert.equal(sheet.status, 200);
  assert.equal(sheet.headers.get('content-disposition'), 'attachment; filename="hall-b.txt"');
  const text = await sheet.text();
  assert.match(text, /08:25–08:26/u);
  assert.match(text, /08:26 · 签到 · 1 号/u);
  assert.doesNotMatch(text, new RegExp(ticket.key, 'u'));
  const wrongSite = await read('/api/report/grove/hall-b');
  assert.equal(wrongSite.value.code, 'wrong_station');
  const future = await read('/api/report/hall/hall-b?through=510');
  assert.equal(future.value.code, 'invalid_scope');
});

test('bad and oversized HTTP bodies leave the clock and receipt key reusable', async t => {
  const {fetchAt, submit, read} = await web(t);
  for (const [body, type, status, code] of [
    ['[]', 'application/json', 400, 'bad_data'],
    ['{', 'application/json', 400, 'bad_data'],
    ['x'.repeat(4200), 'application/json', 413, 'body_size'],
    ['{}', 'text/plain', 415, 'wrong_type'],
  ]) {
    const result = await fetchAt('/api/actions/advance', {
      method: 'POST', headers: {'content-type': type, 'x-operation': 'repeatable-time'}, body,
    });
    assert.equal(result.status, status);
    assert.equal((await result.json()).code, code);
  }
  assert.equal((await read('/api/sites')).value.now, 420);
  const correct = await submit('advance', {minute: 440}, 'repeatable-time');
  assert.equal(correct.status, 201);
  assert.equal(correct.value.now, 440);
  assert.equal((await submit('advance', {minute: 439})).value.code, 'clock_reverse');
  assert.equal((await fetchAt('/api/sites', {method: 'DELETE'})).status, 405);
});

test('candidate windows reject malformed clock inputs and match an explicitly selected time range', async t => {
  const {read} = await web(t);
  for (const [url, code] of [
    ['/api/slots/grove?role=invalid', 'unknown_role'],
    ['/api/slots/grove?role=parcel&start=-1', 'invalid_time'],
    ['/api/slots/grove?role=parcel&start=530&end=520', 'invalid_window'],
    ['/api/slots/grove?role=parcel&start=1440', 'invalid_time'],
    ['/api/slots/missing?role=parcel', 'missing_station'],
    ['/api/alternatives?role=parcel&start=01:00&end=600', 'invalid_time'],
  ]) {
    const result = await read(url);
    assert.ok(result.status >= 400 && result.status < 500);
    assert.equal(result.value.code, code);
  }
  const find = await read('/api/alternatives?role=rider&site=grove&start=450&end=490');
  assert.equal(find.status, 200);
  assert.deepEqual(find.value.result.map(row => row.first.id), ['grove-a']);
  const list = await read('/api/slots/grove?role=rider&start=450&end=490');
  assert.equal(list.value.windows[0].id, find.value.result[0].first.id);
});

test('alternative overview rechecks the preferred position before committing a second independent request', async t => {
  const {read, submit} = await web(t);
  const path = '/api/alternatives?role=parcel&site=grove&start=480&end=540';
  const selection = await read(path);
  assert.equal(selection.value.result[0].first.id, 'grove-b');
  assert.equal(selection.value.result[0].more, 1);
  const tentative = await submit('book', {role: 'parcel', slot: 'grove-b'});
  assert.equal(tentative.status, 201);
  const updated = await read(path);
  assert.equal(updated.value.result[0].first.id, 'grove-c');
  assert.equal(updated.value.reasons.full, 1);
  const miss = await submit('book', {role: 'parcel', slot: 'grove-b'});
  assert.equal(miss.value.code, 'full');
  const next = await submit('book', {role: 'parcel', slot: 'grove-c'});
  assert.equal(next.status, 201);
  assert.notEqual(tentative.value.ticket.key, next.value.ticket.key);
  assert.ok(updated.value.result.every(row => !JSON.stringify(row).includes(tentative.value.ticket.key)));
});
