import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {visits} from '../ledger/session.js';
import {portal} from '../ledger/http.js';

export function local(t, path = ':memory:') {
  const desk = visits(path);
  t.after(() => desk.close());
  return desk;
}

export function operations(desk) {
  let sequence = 1;
  const send = (operation, data, key = 'flow-' + String(sequence++).padStart(8, '0')) => desk.submit(operation, key, data);
  const book = (slot, role = 'parcel') => send('book', {slot, role}).ticket;
  const advance = minute => send('advance', {minute});
  const stage = (name, ticket, station = ticket.place.id) =>
    send(name, {key: ticket.key, revision: ticket.revision, station}).ticket;
  return {book, advance, stage, send};
}

export async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'visit-validation-'));
  t.after(() => rm(path, {recursive: true, force: true}));
  return path;
}

export async function web(t, assets = 'unused') {
  const model = visits(':memory:');
  const app = portal(model, assets);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve()));
    model.close();
  });
  const origin = 'http://127.0.0.1:' + app.address().port;
  let sequence = 1;
  async function submit(action, data, id = 'http-flow-' + sequence++) {
    const response = await fetch(origin + '/api/actions/' + action, {
      method: 'POST', headers: {'content-type': 'application/json', 'x-operation': id},
      body: JSON.stringify(data),
    });
    return {status: response.status, value: await response.json()};
  }
  const fetchAt = (path, options) => fetch(origin + path, options);
  async function read(path) {
    const response = await fetchAt(path);
    return {status: response.status, value: await response.json()};
  }
  return {origin, submit, fetchAt, read};
}
