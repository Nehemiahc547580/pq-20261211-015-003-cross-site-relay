import {DatabaseSync} from 'node:sqlite';
import {initialTime} from '../station/timetable.js';
import {board, minute, must, showOptions} from '../station/availability.js';
import {booking, change, history, present, tracking} from '../reservations/ticket.js';
import {enter, queue} from '../reservations/door.js';
import {register, brief} from '../station/report.js';
import {alternatives} from '../station/suggest.js';
import {arrival, printable} from '../reservations/pass.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

const parse = row => JSON.parse(row.value);

export function visits(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, minute INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, input TEXT NOT NULL, value TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO clock VALUES (1,?)').run(initialTime);
  const moment = db.prepare('SELECT minute FROM clock WHERE id=1');
  const moveClock = db.prepare('UPDATE clock SET minute=? WHERE id=1');
  const now = () => moment.get().minute;
  const all = db.prepare('SELECT value FROM tickets');
  const find = db.prepare('SELECT value FROM tickets WHERE key=?');
  const append = db.prepare('INSERT INTO tickets VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const received = db.prepare('SELECT input,value FROM messages WHERE id=?');
  const save = db.prepare('INSERT INTO messages VALUES (?,?,?)');
  const tickets = () => all.all().map(parse);

  function ticket(key) {
    const row = find.get(tracking(key));
    must(row, 'not_found', '查不到这个预约代码', 404);
    return parse(row);
  }

  function submit(command, id, input) {
    must(typeof id === 'string' && /^[a-zA-Z0-9-]{8,90}$/u.test(id), 'request_key',
      '请提供本次办理编号', 400);
    const intent = JSON.stringify(canonical({command, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = received.get(id);
      if (prior) {
        must(prior.input === intent, 'different_request', '该操作号已用于不同的请求');
        db.exec('COMMIT');
        return {...parse(prior), reused: true};
      }
      let page = null;
      const active = now();
      if (command === 'advance') {
        const next = minute(input.minute);
        must(next > active, 'clock_reverse', '演示时间只能向后推进');
        moveClock.run(next);
      } else {
        const all = tickets();
        let record;
        if (command === 'book') record = booking(input, all, active);
        else if (command === 'move' || command === 'cancel') record = change(ticket(input.key), command, input, all, active);
        else {
          must(['arrive', 'call', 'finish'].includes(command), 'missing_action', '没有这样的操作', 404);
          record = enter(ticket(input.key), command, input, all, active);
        }
        append.run(record.key, JSON.stringify(record));
        page = present(record, active);
      }
      const result = {operation: command, now: now(), ticket: page};
      save.run(id, intent, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    submit,
    board: () => board(now()),
    options: (id, search) => showOptions(id, search, tickets(), now()),
    read: key => present(ticket(key), now()),
    history: key => history(ticket(key)),
    door: id => queue(id, tickets(), now()),
    register: id => ({now: now(), slots: register(id, tickets(), now())}),
    brief: (id, target, from, through) => brief(id, target, tickets(), now(), from, through),
    alternatives: request => alternatives(tickets(), now(), request),
    arrival: key => {
      const record = present(ticket(key), now());
      return {ticket: record, arrival: arrival(record, queue(record.place.id, tickets(), record.now))};
    },
    printable: key => {
      const record = ticket(key);
      return printable(present(record, now()), history(record));
    },
    close: () => db.close(),
  };
}
